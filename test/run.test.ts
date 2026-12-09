import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  blindJudge, checkChange, failed, judgePrompt, lineDiff, readVerdict, record, renderReport, runEvals, safeJson,
  type Check, type Config, type ModelPort, type Tape, type Turn,
} from '../src/index.ts';
import { beforeIsA } from '../src/judge.ts';

const PRICES = { m: { input: 1000, output: 1000 } };
/* an agent whose answer is whatever its model says; the model is a function of the question, so each test decides what "now" answers */
const turn: Turn<{ q: string }, string> = async (input, { model }) => (await model({ model: 'm', q: input.q })).text;
const answers = (f: (q: string) => string): ModelPort => async req => ({ model: 'm', text: f(req.q), usage: { input_tokens: 500, output_tokens: 500 } });
const tapes = async (qs: string[], f: (q: string) => string): Promise<Tape[]> =>
  Promise.all(qs.map(async q => (await record(turn, { q }, { model: answers(f), tool: async () => null }, { agent: 'a', id: q, prices: PRICES })).tape));
const polite: Check = { name: 'says please', run: t => String(t.output).includes('please') };
const cfg = (f: (q: string) => string, extra: Partial<Config> = {}): Config => ({ turn, model: answers(f), checks: [polite], prices: PRICES, ...extra });
const verdicts = (r: { cases: Array<{ id: string; verdict: string }> }): Record<string, string> => Object.fromEntries(r.cases.map(c => [c.id, c.verdict]));

test('lineDiff: the shortest edit, and equal texts have no change', () => {
  assert.deepEqual(lineDiff('a\nb\nc', 'a\nx\nc').map(l => l.t + l.s), [' a', '-b', '+x', ' c']);
  assert.deepEqual(lineDiff('a\nb', 'a\nb').filter(l => l.t !== ' '), []);
  assert.deepEqual(lineDiff('', 'new').map(l => l.t + l.s), ['+new']);
  assert.deepEqual(lineDiff('one\ntwo\nthree', 'two').map(l => l.t + l.s), ['-one', ' two', '-three']);
});

test('checkChange: fixed, broke, flaky, and no finished run changes nothing', () => {
  assert.deepEqual([checkChange(false, 3, 3), checkChange(true, 0, 3), checkChange(true, 2, 3), checkChange(true, 3, 3), checkChange(false, 0, 3), checkChange(true, 0, 0)], ['fixed', 'broke', 'flaky', 'pass', 'fail', 'pass']);
});

test('a batch: each case gets the verdict its checks and output earn, and a worse one fails the run', async () => {
  const recorded = await tapes(['broke', 'fixed', 'reworded', 'untouched'], q => (q === 'fixed' ? 'no' : 'yes please'));
  const now = (q: string): string => (q === 'broke' ? 'no' : q === 'reworded' ? 'yes, please' : 'yes please');
  const r = await runEvals(cfg(now), { tapes: recorded });
  assert.deepEqual(verdicts(r), { broke: 'worse', fixed: 'better', reworded: 'changed', untouched: 'same' });
  assert.deepEqual(r.totals.verdicts, { worse: 1, better: 1, changed: 1, same: 1 });
  assert.equal(failed(r), true);
  assert.match(r.cases[0]!.why, /says please passed in the recording and fails now/);
  assert.deepEqual(r.cases[2]!.runs[0]!.diff.map(l => l.t), ['-', '+']);
  /* the control: with nothing changed, nothing is worse and the run passes */
  const calm = await runEvals(cfg(q => (q === 'fixed' ? 'no' : 'yes please')), { tapes: recorded });
  assert.deepEqual([calm.totals.verdicts, failed(calm)], [{ same: 4 }, false]);
});

test('repeat: a check that passes some of the time is counted, and from a passing recording that is worse', async () => {
  const recorded = await tapes(['q'], () => 'yes please');
  let n = 0;
  const r = await runEvals(cfg(() => (n++ % 3 === 0 ? 'no' : 'yes please')), { tapes: recorded, repeat: 3 });
  const k = r.cases[0]!.checks[0]!;
  assert.deepEqual([k.passed, k.of, k.change, r.cases[0]!.verdict], [2, 3, 'flaky', 'worse']);
  assert.match(r.cases[0]!.why, /now passes 2 of 3/);
});

test('the spend cap: a tape whose replay would cross it is not run, the report says so, and less than the cap is spent', async () => {
  const recorded = await tapes(['a', 'b', 'c'], () => 'yes please');
  assert.equal(recorded[0]!.usd, 1);
  let calls = 0;
  const r = await runEvals(cfg(() => { calls++; return 'yes please'; }), { tapes: recorded, maxUsd: 2.5, concurrency: 1 });
  assert.deepEqual(verdicts(r), { a: 'same', b: 'same', c: 'skipped' });
  assert.equal(calls, 2);
  assert.equal(r.totals.spent, 2);
  assert.match(r.cases[2]!.why, /would pass the spend cap of \$2\.50/);
  await assert.rejects(runEvals({ turn, model: answers(() => '') }, { tapes: recorded, maxUsd: 1 }), /needs prices/);
});

test('the spend cap holds inside a turn: a replay that runs on past its recording is refused its next call, and the run says so', async () => {
  const recorded = await tapes(['q'], () => 'yes please');
  let calls = 0;
  /* now the agent keeps asking the model, and swallows the refusal: a runaway that ends in its own words */
  const runaway: Turn<{ q: string }, string> = async (input, { model }) => { try { for (;;) await model({ model: 'm', q: input.q }); } catch { return 'I stopped'; } };
  const r = await runEvals({ turn: runaway, model: async req => { calls++; return answers(() => 'more')(req); }, prices: PRICES }, { tapes: recorded, maxUsd: 3 });
  assert.equal(calls, 3);
  assert.equal(r.totals.spent, 3);
  assert.deepEqual([r.cases[0]!.verdict, r.cases[0]!.runs[0]!.error], ['error', 'Stopped by the spend cap of $3.00 before it finished.']);
});

test('exact mode: an unchanged agent is the same at no cost; a changed one is a mismatch and fails the run', async () => {
  const recorded = await tapes(['q'], () => 'yes please');
  const same = await runEvals({ turn, checks: [polite] }, { tapes: recorded, mode: 'exact' });
  assert.deepEqual([same.cases[0]!.verdict, same.totals.spent], ['same', 0]);
  const changed: Turn<{ q: string }, string> = async (input, { model }) => (await model({ model: 'm', q: input.q, extra: true })).text;
  const off = await runEvals({ turn: changed }, { tapes: recorded, mode: 'exact' });
  assert.equal(off.cases[0]!.verdict, 'mismatch');
  assert.match(off.cases[0]!.why, /differs at extra/);
  assert.equal(failed(off), true);
});

test('a mismatch deep in a long prompt is reported as the stretch around it, and the report does not carry the prompt twice', async () => {
  const long = 'rule. '.repeat(20_000);
  const prompted = (system: string): Turn<{ q: string }, string> => async (input, { model }) => (await model({ model: 'm', system, q: input.q })).text;
  const { tape } = await record(prompted(long + 'Be brief.'), { q: 'q' }, { model: answers(() => 'ok'), tool: async () => null }, { agent: 'a', id: 'long' });
  const r = await runEvals({ turn: prompted(long + 'Be thorough.') }, { tapes: [tape], mode: 'exact' });
  const d = r.cases[0]!.runs[0]!.mismatch!.difference!;
  assert.equal(d.path, 'system (character ' + (long.length + 4) + ')');
  assert.ok(String(d.before).endsWith('Be brief.') && String(d.after).endsWith('Be thorough.'));
  assert.ok(JSON.stringify(r).length < 5000, 'the report is ' + JSON.stringify(r).length + ' characters');
});

test('variants: a named one replaces the turn, and an unknown name is refused with the names there are', async () => {
  const recorded = await tapes(['q'], () => 'yes please');
  const rude: Turn<{ q: string }, string> = async () => 'no';
  const c = cfg(() => 'yes please', { variants: { rude: { turn: rude, note: 'Never says please.' } } });
  const r = await runEvals(c, { tapes: recorded, variant: 'rude' });
  assert.deepEqual([r.cases[0]!.verdict, r.variant, r.note], ['worse', 'rude', 'Never says please.']);
  await assert.rejects(runEvals(c, { tapes: recorded, variant: 'kind' }), /No variant named "kind"\. The config has: rude/);
});

test('the judge: asked only where no check moved and the output differs, blind to which answer is the recording', async () => {
  const recorded = await tapes(['moved', 'reworded', 'same'], q => (q === 'moved' ? 'no' : 'yes please'));
  const seen: string[] = [];
  const judge = blindJudge({ rubric: 'Prefer the longer answer.', ask: async p => { seen.push(p); const a = /ANSWER A\n(.*)\n/.exec(p)![1]!, b = /ANSWER B\n(.*)\n/.exec(p)![1]!; return (a.length > b.length ? 'A' : 'B') + '\nIt is longer.'; } });
  const r = await runEvals(cfg(q => (q === 'reworded' ? 'yes please, gladly' : 'yes please'), { judge }), { tapes: recorded });
  assert.equal(seen.length, 1);
  assert.ok(!/recording|before|after/i.test(seen[0]!.replace('Prefer the longer answer.', '')));
  assert.deepEqual(r.cases[1]!.judge, { winner: 'after', why: 'It is longer.' });
  assert.deepEqual(verdicts(r), { moved: 'better', reworded: 'better', same: 'same' });
  assert.match(r.cases[1]!.why, /No check changed\. The judge preferred the new answer/);
});

test('the judge: which side is A depends on the case, both orders occur, and a reply naming no side is a tie', () => {
  const ids = Array.from({ length: 40 }, (_, i) => 'case-' + i);
  const firsts = new Set(ids.map(beforeIsA));
  assert.equal(firsts.size, 2);
  const c = { id: ids.find(beforeIsA)!, input: 'task', before: 'OLD', after: 'NEW' };
  assert.ok(judgePrompt('r', c).indexOf('OLD') < judgePrompt('r', c).indexOf('NEW'));
  assert.equal(readVerdict('A\nbecause', c).winner, 'before');
  assert.equal(readVerdict('B', { ...c, id: ids.find(i => !beforeIsA(i))! }).winner, 'before');
  assert.equal(readVerdict('I like both', c).winner, 'tie');
});

test('the report page: text from a tape cannot close the data block or become markup', async () => {
  const nasty = '</script><img src=x onerror=alert(1)><!-- ' + String.fromCharCode(0x2028);
  const recorded = await tapes(['q'], () => nasty);
  const html = renderReport(await runEvals(cfg(() => nasty + ' please'), { tapes: recorded }));
  const data = /<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(html)![1]!;
  assert.ok(!data.includes('<'));
  assert.ok(!data.includes(String.fromCharCode(0x2028)));
  assert.equal(JSON.parse(data).cases[0].before.text, nasty);
  assert.equal(html.split('<img').length, 1);
  assert.equal(safeJson('<'), '"\\u003c"');
});
