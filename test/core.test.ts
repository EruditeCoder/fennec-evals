import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  canonical, digest, firstDifference, findSecrets, loadTapes, record, redact, replay, saveTape, SecretInTape, tapeFileName, tapeProblems,
  readUsage, costOf, type ModelPort, type Ports, type Tape, type ToolPort, type Turn,
} from '../src/index.ts';

/* a folder of its own for a test, removed when this file's tests end */
const temps: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), 'fennec-evals-')); temps.push(d); return d; };
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

/* a tiny agent: asks the model, runs the tools it names, returns the last text. The model here is a script */
interface Step { tool?: [string, unknown]; say?: string }
const scripted = (plan: (system: string, results: unknown[]) => Step): ModelPort => async req => {
  const s = plan(req.system, req.results);
  return { model: 'test-model', step: s, usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 50 } };
};
const agent = (system: string): Turn<{ q: string }, string> => async (input, { model, tool }) => {
  const results: unknown[] = [];
  for (let i = 0; i < 5; i++) {
    const reply = await model({ model: 'test-model', system, q: input.q, results: [...results] });
    if (reply.step.say !== undefined) return reply.step.say;
    results.push(await tool(reply.step.tool[0], reply.step.tool[1]));
  }
  throw new Error('did not finish');
};
const world: ToolPort = async (name, input) => {
  if (name === 'price') return { item: input.item, usd: input.item === 'tent' ? 120 : 15 };
  if (name === 'boom') throw new Error('the shelf fell over');
  throw new Error('no tool ' + name);
};
const lookThenSay = scripted((_s, r) => (r.length ? { say: 'It costs ' + (r[0] as { usd: number }).usd } : { tool: ['price', { item: 'tent' }] }));
const live = (model: ModelPort): Ports => ({ model, tool: world });
const taped = async (system = 'v1', model = lookThenSay): Promise<Tape> => (await record(agent(system), { q: 'how much is the tent' }, live(model), { agent: 'shop', id: 'case-1' })).tape;

test('canonical: key order does not matter, undefined is dropped, and a function is refused', () => {
  assert.equal(canonical({ b: 1, a: [undefined, 2], c: undefined }), '{"a":[null,2],"b":1}');
  assert.equal(digest({ a: 1, b: 2 }), digest({ b: 2, a: 1 }));
  assert.notEqual(digest({ a: 1 }), digest({ a: 2 }));
  assert.throws(() => canonical({ f: () => 1 }), /no canonical form/);
});

test('firstDifference names the place, and finds none in equal values', () => {
  assert.equal(firstDifference({ m: [{ c: 'a' }, { c: 'b' }] }, { m: [{ c: 'a' }, { c: 'b' }] }), null);
  assert.deepEqual(firstDifference({ m: [{ c: 'a' }, { c: 'b' }] }, { m: [{ c: 'a' }, { c: 'x' }] }), { path: 'm[1].c', before: 'b', after: 'x' });
  assert.equal(firstDifference({ m: [1] }, { m: [1, 2] })?.path, 'm[1]');
  assert.equal(firstDifference({ a: 1 }, { a: 1, b: 2 })?.path, 'b');
});

test('record: one tape with every call in the order it started, and nothing changed on the way through', async () => {
  const { tape, output } = await record(agent('v1'), { q: 'how much is the tent' }, live(lookThenSay), { agent: 'shop', prices: { 'test-': { input: 1, output: 10, cacheRead: 0.1 } } });
  assert.equal(output, 'It costs 120');
  assert.deepEqual(tapeProblems(tape), []);
  assert.deepEqual([tape.calls.map(c => c.seq), tape.tools.map(c => c.seq)], [[0, 2], [1]]);
  assert.deepEqual(tape.tools[0]!.result, { item: 'tent', usd: 120 });
  assert.deepEqual(tape.calls[0]!.usage, { input: 100, output: 10, cacheRead: 50, cacheWrite: 0 });
  /* two calls of 100 in, 10 out, 50 cached at $1, $10 and $0.10 a million */
  assert.ok(Math.abs(tape.usd! - 2 * (100 * 1 + 10 * 10 + 50 * 0.1) / 1e6) < 1e-12);
});

test('record: a request is kept as it was when sent, whatever the agent does to it afterwards', async () => {
  const messages = [{ role: 'user', text: 'hi' }];
  const turn: Turn = async (_i, { model }) => { await model({ messages }); messages.push({ role: 'assistant', text: 'later' }); return 'done'; };
  const { tape } = await record(turn, null, { model: async () => ({}), tool: world }, { agent: 'a' });
  assert.equal((tape.calls[0]!.request as { messages: unknown[] }).messages.length, 1);
  assert.deepEqual(tapeProblems(tape), []);
});

test('record: a turn that throws still leaves a tape, with the error and the failed tool call on it', async () => {
  const turn: Turn = async (_i, { tool }) => tool('boom', {});
  const r = await record(turn, null, live(lookThenSay), { agent: 'shop' });
  assert.match(String(r.threw), /shelf fell over/);
  assert.equal(r.tape.error, 'the shelf fell over');
  assert.equal(r.tape.tools[0]!.error, 'the shelf fell over');
  assert.equal(r.tape.usd, 0);
});

test('a tape without prices has tokens and no cost: never a guess', async () => {
  const tape = await taped();
  assert.equal(tape.usd, null);
  assert.equal(costOf('other-model', tape.calls[0]!.usage, { 'test-': { input: 1, output: 1 } }), null);
  assert.deepEqual(readUsage({ usage: { prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 40 } } }), { input: 60, output: 7, cacheRead: 40, cacheWrite: 0 });
  assert.equal(readUsage({ text: 'no usage here' }), null);
});

test('exact replay: the same agent is served from the tape with no model, and costs nothing', async () => {
  const tape = await taped();
  let called = 0;
  const r = await replay(tape, agent('v1'), { mode: 'exact', model: async () => { called++; return {}; } });
  assert.equal(called, 0);
  assert.equal(r.mismatch, null);
  assert.equal(r.tape.output, 'It costs 120');
  assert.equal(r.tape.usd, 0);
  assert.equal(r.tape.meta?.replayOf, 'case-1');
});

test('exact replay: a changed prompt stops at the first model call and names where the request differs', async () => {
  const r = await replay(await taped(), agent('v2'), { mode: 'exact' });
  assert.deepEqual(r.mismatch, { call: 0, difference: { path: 'system', before: 'v1', after: 'v2' } });
  assert.equal(r.tape.output, null);
  assert.equal(r.tape.error, undefined);
});

test('live replay: the model is called for real and the tool is answered from the tape, never run', async () => {
  const tape = await taped();
  let asked = 0;
  const model = scripted((s, r) => { asked++; return r.length ? { say: s + ': ' + (r[0] as { usd: number }).usd + ' dollars' } : { tool: ['price', { item: 'tent' }] }; });
  const r = await replay(tape, agent('v2'), { model, onMiss: async () => { throw new Error('the real tool must not run'); } });
  assert.equal(asked, 2);
  assert.equal(r.tape.output, 'v2: 120 dollars');
  assert.deepEqual(r.misses, []);
  assert.equal(r.tape.tools[0]!.served, 'tape');
});

test('live replay: a call the tape never saw stops the turn, says which call and how its input differs, and spends no more', async () => {
  const tape = await taped();
  let asked = 0;
  const model = scripted((_s, r) => { asked++; return r.length ? { say: 'done' } : { tool: ['price', { item: 'stove' }] }; });
  const r = await replay(tape, agent('v2'), { model });
  assert.equal(r.left?.name, 'price');
  assert.deepEqual(r.left?.nearest?.difference, { path: 'item', before: 'tent', after: 'stove' });
  assert.equal(asked, 1);
  assert.equal(r.tape.output, null);
  assert.equal(r.tape.error, undefined);
});

test('live replay: an agent that swallows the stop still cannot go on calling the model', async () => {
  const tape = await taped();
  let asked = 0;
  const stubborn: Turn = async (_i, { model, tool }) => {
    await model({ q: 1 });
    try { await tool('price', { item: 'stove' }); } catch { /* the agent carries on */ }
    try { await model({ q: 2 }); } catch { return 'I recovered'; }
    return 'never';
  };
  const r = await replay(tape, stubborn, { model: async () => { asked++; return {}; } });
  assert.equal(asked, 1);
  assert.ok(r.left);
  assert.equal(r.tape.output, null);
});

test('live replay: onMiss "nearest" and a fallback function both answer, and both are marked', async () => {
  const tape = await taped();
  const model = scripted((_s, r) => (r.length ? { say: 'It costs ' + (r[0] as { usd: number }).usd } : { tool: ['price', { item: 'stove' }] }));
  const near = await replay(tape, agent('v2'), { model, onMiss: 'nearest' });
  assert.equal(near.tape.output, 'It costs 120');
  assert.deepEqual([near.left, near.misses[0]!.served, near.tape.tools[0]!.served], [null, 'nearest', 'nearest']);
  const fell = await replay(tape, agent('v2'), { model, onMiss: world });
  assert.equal(fell.tape.output, 'It costs 15');
  assert.deepEqual([fell.misses.length, fell.tape.tools[0]!.served], [1, 'fallback']);
});

test('live replay: the same question asked more often than recorded gets the same answer; a recorded tool failure fails again', async () => {
  const twice: Turn = async (_i, { tool }) => [await tool('price', { item: 'tent' }), await tool('price', { item: 'tent' })];
  const r = await replay(await taped(), twice, { model: async () => ({}) });
  assert.deepEqual((r.tape.output as Array<{ usd: number }>).map(x => x.usd), [120, 120]);
  const failing: Turn = async (_i, { tool }) => { try { await tool('boom', {}); return 'fine'; } catch (e) { return 'caught: ' + (e as Error).message; } };
  const rec = await record(failing, null, live(lookThenSay), { agent: 'shop' });
  assert.equal((await replay(rec.tape, failing, { model: async () => ({}) })).tape.output, 'caught: the shelf fell over');
});

test('a live replay without a model is refused before anything runs', async () => {
  await assert.rejects(replay(await taped(), agent('v1')), /needs a model/);
});

test('tapes: saved and loaded whole, gzip included; a broken tape is refused with its reason', async () => {
  const dir = temp();
  const tape = await taped();
  saveTape(tape, join(dir, tapeFileName(tape)));
  saveTape({ ...tape, id: 'case-2', at: '2020-01-01T00:00:00.000Z' }, join(dir, 'older', 'case-2.tape.json.gz'));
  assert.deepEqual(loadTapes(dir).map(t => t.id), ['case-2', 'case-1']);
  assert.deepEqual(loadTapes(dir)[1], tape);
  const bent = JSON.parse(JSON.stringify(tape)) as Tape;
  (bent.calls[0]!.request as { system: string }).system = 'edited by hand';
  assert.match(tapeProblems(bent).join(), /digest is not the digest of its request/);
  assert.throws(() => saveTape(bent, join(dir, 'bent.tape.json')), /was not saved/);
});

test('tapes: one carrying a credential shape is not saved, the report names the place and never the value, and redact clears it', async () => {
  /* built at run time, so no key-shaped text sits in this file */
  const key = ['sk', 'fake' + 'x'.repeat(28)].join('-');
  const turn: Turn = async (_i, { model }) => { await model({ headers: { note: 'my key is ' + key } }); return 'ok'; };
  const { tape } = await record(turn, null, { model: async () => ({}), tool: world }, { agent: 'a' });
  const places = findSecrets(tape);
  assert.deepEqual(places, ['calls[0].request.headers.note: an API key (sk- prefix)']);
  const dir = temp();
  assert.throws(() => saveTape(tape, join(dir, 'x.tape.json')), (e: unknown) => e instanceof SecretInTape && !e.message.includes(key));
  const clean = redact(tape, s => s.replace(key, '[masked]'));
  assert.deepEqual([findSecrets(clean), tapeProblems(clean)], [[], []]);
  saveTape(clean, join(dir, 'x.tape.json'));
  assert.deepEqual(findSecrets({ text: 'a skeleton key and a task-list are not credentials' }), []);
});

test('the credential scan knows GitHub fine-grained tokens, Stripe-style secret and restricted keys, and Google API keys', () => {
  /* built at run time from pieces, so no key-shaped text sits in this file */
  const run = (s: string, n: number): string => s.repeat(n);
  const shapes: Array<[string, string]> = [
    [['github', 'pat', run('A1b2', 6) + '_' + run('c3D4', 15)].join('_'), 'a GitHub fine-grained token'],
    ...['live', 'test'].flatMap(env => ['sk', 'rk'].map(p => [[p, env, run('Ab12', 6)].join('_'), 'a Stripe-style secret key'] as [string, string])),
    ['AI' + 'za' + run('Sy-_0', 7), 'a Google API key'],
  ];
  for (const [value, label] of shapes) assert.deepEqual(findSecrets({ note: 'here: ' + value }), ['note: ' + label], label + ' was not found in ' + value.slice(0, 6));
  /* near misses: too short, or a word that only starts the same way */
  for (const near of [['github', 'pat', 'short'].join('_'), ['sk', 'live', 'short'].join('_'), ['sk', 'prod', run('Ab12', 6)].join('_'), 'AI' + 'za' + 'short']) assert.deepEqual(findSecrets({ note: near }), [], near);
});
