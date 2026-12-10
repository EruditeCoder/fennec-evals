import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { record, tapeProblems, type ModelPort, type Turn } from '../src/index.ts';

/* The JSON Schema of a tape and tapeProblems say the same thing twice, once for other tools and once for this one. These tests read
   the schema's `required` lists (no validator: the package has no dependencies) and hold the two to each other. */
const root = join(import.meta.dirname, '..');
interface Def { required?: string[]; anyOf?: Array<{ required?: string[] }>; properties?: Record<string, unknown>; $defs?: Record<string, Def> }
const schema = JSON.parse(readFileSync(join(root, 'schema', 'tape.v1.schema.json'), 'utf8')) as Def & { $id: string };
const dir = join(import.meta.dirname, 'fixtures', 'schema-tapes');
const fixtures = readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => ({ name: f, tape: JSON.parse(readFileSync(join(dir, f), 'utf8')) as unknown }));
const full = fixtures.find(f => f.name === 'valid-full.json')!.tape as Record<string, unknown> & { calls: Array<Record<string, unknown>>; tools: Array<Record<string, unknown>> };

test('the schema: a draft 2020-12 schema of version 1 with its published address, and every field it names described', () => {
  assert.equal((schema as { $schema?: string }).$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.$id, 'https://raw.githubusercontent.com/EruditeCoder/fennec-evals/main/schema/tape.v1.schema.json');
  for (const def of [schema, schema.$defs!.modelCall!, schema.$defs!.toolCall!]) {
    for (const [k, p] of Object.entries(def.properties!)) assert.ok(typeof (p as { description?: string }).description === 'string', k + ' has no description');
  }
});

test('the fixtures: tapeProblems accepts exactly the valid ones', () => {
  const valid = fixtures.filter(f => f.name.startsWith('valid-')), invalid = fixtures.filter(f => f.name.startsWith('invalid-'));
  assert.ok(valid.length >= 3 && invalid.length >= 8, 'the fixtures are missing');
  assert.equal(valid.length + invalid.length, fixtures.length);
  for (const f of valid) assert.deepEqual(tapeProblems(f.tape), [], f.name);
  for (const f of invalid) assert.ok(tapeProblems(f.tape).length > 0, f.name + ' was accepted');
});

test('the fixtures: an entry that is not an object, or a seq that is not a whole number, is named, never a crash', () => {
  const problems = (name: string): string[] => tapeProblems(fixtures.find(f => f.name === name)!.tape);
  assert.deepEqual(problems('invalid-call-null.json'), ['calls[0] is not an object']);
  assert.deepEqual(problems('invalid-tool-a-string.json'), ['tools[0] is not an object']);
  assert.deepEqual(problems('invalid-seq-not-a-number.json'), ['tools[0]: seq is not a whole number']);
  const t = fixtures.find(f => f.name === 'valid-minimal.json')!.tape as Record<string, unknown>;
  assert.deepEqual(tapeProblems({ ...t, calls: [7, [], 'x'], tools: [null, true] }), ['calls[0] is not an object', 'calls[1] is not an object', 'calls[2] is not an object', 'tools[0] is not an object', 'tools[1] is not an object']);
});

/* the fields a schema object requires of this value: its `required`, and the fields of an anyOf branch when that branch is the only
   one the value meets (a model call with a reply and no error must keep its reply) */
const requiredHere = (def: Def, o: Record<string, unknown>): Set<string> => {
  const out = new Set(def.required ?? []);
  const met = (def.anyOf ?? []).filter(b => (b.required ?? []).every(k => o[k] !== undefined && o[k] !== null));
  if (met.length === 1) for (const k of met[0]!.required ?? []) out.add(k);
  return out;
};

test('the schema and tapeProblems require the same fields: removing a field is refused exactly when the schema requires it', () => {
  const places: Array<{ where: string; def: Def; value: Record<string, unknown>; without: (k: string) => unknown }> = [
    { where: 'the tape', def: schema, value: full, without: k => { const t = { ...full }; delete t[k]; return t; } },
    { where: 'a model call', def: schema.$defs!.modelCall!, value: full.calls[0]!, without: k => { const c = { ...full.calls[0]! }; delete c[k]; return { ...full, calls: [c, ...full.calls.slice(1)] }; } },
    { where: 'a tool call', def: schema.$defs!.toolCall!, value: full.tools[0]!, without: k => { const c = { ...full.tools[0]! }; delete c[k]; return { ...full, tools: [c] }; } },
  ];
  for (const p of places) {
    const required = requiredHere(p.def, p.value);
    assert.ok(required.size > 0, p.where + ': the schema requires nothing');
    for (const k of required) assert.ok(k in p.value, p.where + ': the fixture has no ' + k + ', so the requirement is not tested');
    for (const k of Object.keys(p.value)) {
      const refused = tapeProblems(p.without(k)).length > 0;
      assert.equal(refused, required.has(k), p.where + ': without ' + k + ', tapeProblems ' + (refused ? 'refuses' : 'accepts') + ' it and the schema ' + (required.has(k) ? 'requires' : 'does not require') + ' it');
    }
  }
});

test('the schema names every field the recorder writes', async () => {
  const model: ModelPort = async (req, label) => { if (label === 'fails') throw new Error('down'); return { model: 'm', text: String(req.q), usage: { input_tokens: 1, output_tokens: 1 } }; };
  const turn: Turn<{ q: string }, string> = async (input, { model: m, tool }) => {
    await m({ model: 'm', q: input.q }, 'planner');
    try { await m({ model: 'm', q: 'again' }, 'fails'); } catch { /* recorded with its error */ }
    try { await tool('shelf', { item: 'tent' }); } catch { /* recorded with its error */ }
    return (await tool('price', { item: 'tent' })) as string;
  };
  const tool = async (name: string): Promise<unknown> => { if (name === 'shelf') throw new Error('fell over'); return 'ok'; };
  const { tape } = await record(turn, { q: 'q' }, { model, tool }, { agent: 'a', kind: 'k', id: 'i', meta: { m: 1 }, prices: { m: { input: 1, output: 1 } } });
  const named = (def: Def, o: object, where: string): void => { for (const k of Object.keys(o)) assert.ok(k in def.properties!, where + ' writes ' + k + ', which the schema does not name'); };
  named(schema, tape, 'a tape');
  for (const c of tape.calls) named(schema.$defs!.modelCall!, c, 'a model call');
  for (const c of tape.tools) named(schema.$defs!.toolCall!, c, 'a tool call');
  assert.ok(tape.calls.some(c => c.error) && tape.tools.some(c => c.error) && tape.calls.some(c => c.label), 'the recording did not cover errors and labels');
});
