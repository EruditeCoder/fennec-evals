import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { record, renderMarkdown, runEvals, saveTape, tapeFileName, type ModelPort, type Turn } from '../src/index.ts';

/* The command as a person or a CI job runs it: a child process on src/cli.ts, in a folder of its own. */
const root = join(import.meta.dirname, '..');
const cli = join(root, 'src', 'cli.ts');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
const temps: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), 'fennec-evals-cli-')); temps.push(d); return d; };
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

interface Ran { code: number | null; out: string; err: string }
const sh = (cwd: string, args: string[], env: Record<string, string> = {}, nodeArgs: string[] = []): Ran => {
  const base: Record<string, string | undefined> = { ...process.env };
  delete base.GITHUB_STEP_SUMMARY; /* the tests decide where a summary goes, also when they run inside GitHub Actions */
  const r = spawnSync(process.execPath, [...nodeArgs, cli, ...args], { cwd, encoding: 'utf8', env: { ...base, ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

/* a folder with three recorded turns and a config whose scripted model says please, unless TEST_ANSWER says otherwise. The model
   writes the most calls it had in flight at once to most.txt, so a test can see how many tapes replayed together */
const CONFIG = `import { writeFileSync } from 'node:fs';
let inFlight = 0, most = 0;
export default {
  turn: async (input, { model }) => (await model({ model: 'm', q: input.q })).text,
  model: async () => {
    inFlight++; most = Math.max(most, inFlight); writeFileSync('most.txt', String(most));
    await new Promise(r => setTimeout(r, 40));
    inFlight--;
    return { model: 'm', text: process.env.TEST_ANSWER ?? 'yes please' };
  },
  checks: [{ name: 'says please', run: t => String(t.output).includes('please') }],
};
`;
const turn: Turn<{ q: string }, string> = async (input, { model }) => (await model({ model: 'm', q: input.q })).text;
const polite: ModelPort = async () => ({ model: 'm', text: 'yes please' });
async function project(): Promise<string> {
  const d = temp();
  writeFileSync(join(d, 'fennec.config.mjs'), CONFIG);
  /* recorded one second apart, so the tapes load in the order one, two, three: not the order of their ids */
  for (const [i, q] of ['one', 'two', 'three'].entries()) {
    const { tape } = await record(turn, { q }, { model: polite, tool: async () => null }, { agent: 'cli-test', id: 'case-' + q });
    saveTape({ ...tape, at: new Date(Date.UTC(2026, 0, 2, 3, 4, i)).toISOString() }, join(d, 'tapes', tapeFileName(tape)));
  }
  return d;
}

/* a Node older than 24, as far as the process can tell */
const OLD_NODE = "Object.defineProperty(process, 'versions', { value: { ...process.versions, node: '22.1.0' } });\nObject.defineProperty(process, 'version', { value: 'v22.1.0' });\n";

test('cli: --version and -v print the version from package.json', () => {
  const d = temp();
  for (const flag of ['--version', '-v']) assert.deepEqual(sh(d, [flag]), { code: 0, out: pkg.version + '\n', err: '' });
});

test('cli: a Node older than 24 is refused with a sentence, by the command (exit 2) and by the npm script check (exit 1)', () => {
  const d = temp();
  writeFileSync(join(d, 'old-node.mjs'), OLD_NODE);
  const r = sh(d, ['--version'], {}, ['--import', './old-node.mjs']);
  assert.deepEqual(r, { code: 2, out: '', err: 'fennec-evals needs Node 24 or later (this is v22.1.0).\n' });
  const s = spawnSync(process.execPath, ['--import', './old-node.mjs', join(root, 'scripts', 'node-check.mjs')], { cwd: d, encoding: 'utf8' });
  assert.deepEqual([s.status, s.stderr], [1, 'fennec-evals needs Node 24 or later (this is v22.1.0).\n']);
  assert.equal(spawnSync(process.execPath, [join(root, 'scripts', 'node-check.mjs')], { encoding: 'utf8' }).status, 0);
});

test('cli: --help lists the commands and the exit codes; run --help is the help of run', () => {
  const d = temp();
  const h = sh(d, ['--help']);
  assert.equal(h.code, 0);
  for (const s of ['fennec-evals run [options]', 'fennec-evals show <run>', 'fennec-evals check [dir]', 'fennec-evals init', 'Exit codes', '2  a usage error']) assert.ok(h.out.includes(s), 'the help has no "' + s + '"');
  const r = sh(d, ['run', '--help']);
  assert.equal(r.code, 0);
  for (const s of ['--concurrency <n>', '--json', 'GITHUB_STEP_SUMMARY', 'Exit codes']) assert.ok(r.out.includes(s), 'run --help has no "' + s + '"');
  assert.ok(!r.out.includes('fennec-evals check [dir]'), 'run --help printed the whole help');
  assert.equal(sh(d, ['check', '-h']).out.split('\n')[0], 'fennec-evals check [dir]');
});

test('cli: an unknown command prints the help to stderr and exits 2; an unknown flag names itself and points to --help', () => {
  const d = temp();
  const r = sh(d, ['frobnicate']);
  assert.equal(r.code, 2);
  assert.equal(r.out, '');
  assert.match(r.err, /^Unknown command "frobnicate"\./);
  assert.ok(r.err.includes('fennec-evals run [options]') && r.err.includes('Exit codes'), 'the help did not go to stderr');
  const f = sh(d, ['run', '--frobnicate']);
  assert.deepEqual([f.code, f.err], [2, 'Unknown option --frobnicate. Run "fennec-evals run --help" for the options.\n']);
  assert.equal(sh(d, ['run', '--concurrency', '0']).code, 2);
});

test('cli: init twice is harmless', () => {
  const d = temp();
  const first = sh(d, ['init']), second = sh(d, ['init']);
  assert.deepEqual([first.code, second.code], [0, 0]);
  assert.match(second.out, /already here: left as it is/);
  const ignore = readFileSync(join(d, '.gitignore'), 'utf8');
  assert.equal(ignore.split('\n').filter(l => l === 'tapes/').length, 1);
  assert.equal(ignore.split('\n').filter(l => l === 'runs/').length, 1);
});

test('cli: check exits 1 on a tape carrying something shaped like a credential, names the place and never prints the value', async () => {
  const d = await project();
  assert.equal(sh(d, ['check']).code, 0);
  const key = ['sk', 'fake'.padEnd(28, 'x')].join('-');
  const { tape } = await record(turn, { q: 'key' }, { model: async () => ({ text: 'your key is ' + key }), tool: async () => null }, { agent: 'cli-test', id: 'leaky' });
  saveTape(tape, join(d, 'tapes', tapeFileName(tape)), { allowSecrets: true });
  const r = sh(d, ['check', 'tapes']);
  assert.equal(r.code, 1);
  assert.match(r.out, /x leaky: shaped like a credential at output: an API key/);
  assert.ok(!r.out.includes(key) && !r.err.includes(key), 'the value was printed');
  /* a file that is not a tape is a problem too, and the rest are still read */
  const e = await project();
  writeFileSync(join(e, 'tapes', 'broken.tape.json'), '{ not json');
  const b = sh(e, ['check']);
  assert.equal(b.code, 1);
  assert.match(b.out, /broken\.tape\.json: not a usable tape \(not JSON\)/);
  assert.match(b.out, /^4 tapes read, none carrying anything shaped like a credential, 1 not usable\.$/m);
});

test('cli: run exits 0 when nothing got worse and 1 when a check got worse, and writes report.md beside the page', async () => {
  const d = await project();
  const calm = sh(d, ['run', '--out', 'runs/calm']);
  assert.equal(calm.code, 0, calm.err);
  assert.match(calm.out, /3 turns: 3 the same\./);
  const md = readFileSync(join(d, 'runs', 'calm', 'report.md'), 'utf8');
  assert.match(md, /^## fennec-evals: cli-test\n\n3 turns: 3 the same\.\n/);
  assert.match(md, /No case got worse or better\./);
  assert.match(md, /Report: `runs\/calm\/report\.html`/);

  const worse = sh(d, ['run', '--out', 'runs/worse'], { TEST_ANSWER: 'no' });
  assert.equal(worse.code, 1, worse.err);
  assert.match(worse.out, /3 turns: 3 worse\./);
  const wmd = readFileSync(join(d, 'runs', 'worse', 'report.md'), 'utf8');
  assert.match(wmd, /\| Case \| Verdict \| Checks \|/);
  assert.match(wmd, /\| case-one \| worse \| says please: passed in the recording, fails now \|/);
  assert.ok(existsSync(join(d, 'runs', 'worse', 'report.html')) && existsSync(join(d, 'runs', 'worse', 'report.json')));
  assert.equal(sh(d, ['run', '--out', 'runs/nofail', '--no-fail'], { TEST_ANSWER: 'no' }).code, 0);
});

test('cli: run --json prints one JSON object and nothing else', async () => {
  const d = await project();
  const r = sh(d, ['run', '--json', '--out', 'runs/j'], { TEST_ANSWER: 'no' });
  assert.equal(r.code, 1, r.err);
  const o = JSON.parse(r.out) as { failed: boolean; totals: { tapes: number; verdicts: Record<string, number> }; cases: Array<{ id: string; verdict: string; why: string }>; report: { html: string; md: string } };
  assert.equal(o.failed, true);
  assert.deepEqual(o.totals.verdicts, { worse: 3 });
  assert.deepEqual(o.cases.map(c => c.id + ' ' + c.verdict).sort(), ['case-one worse', 'case-three worse', 'case-two worse']);
  assert.ok(o.cases.every(c => /passed in the recording and fails now/.test(c.why)));
  assert.ok(existsSync(o.report.md));
});

test('cli: GITHUB_STEP_SUMMARY gets report.md appended, and what was in it stays', async () => {
  const d = await project();
  const summary = join(d, 'summary.md');
  writeFileSync(summary, 'An earlier step.\n');
  assert.equal(sh(d, ['run', '--out', 'runs/s'], { GITHUB_STEP_SUMMARY: summary, TEST_ANSWER: 'no' }).code, 1);
  const md = readFileSync(join(d, 'runs', 's', 'report.md'), 'utf8');
  assert.equal(readFileSync(summary, 'utf8'), 'An earlier step.\n' + md + '\n');
  /* without the variable nothing is written anywhere else */
  writeFileSync(summary, '');
  sh(d, ['run', '--out', 'runs/t']);
  assert.equal(readFileSync(summary, 'utf8'), '');
});

test('cli: run --concurrency sets how many tapes replay at once', async () => {
  const d = await project();
  assert.equal(sh(d, ['run', '--out', 'runs/c1', '--concurrency', '1']).code, 0);
  assert.equal(readFileSync(join(d, 'most.txt'), 'utf8'), '1');
  assert.equal(sh(d, ['run', '--out', 'runs/c4']).code, 0);
  assert.equal(readFileSync(join(d, 'most.txt'), 'utf8'), '3');
});

test('report.md: text from a tape cannot break the table or become markup', async () => {
  const id = 'a|b <img src=x>\nnext';
  const { tape } = await record(turn, { q: 'q' }, { model: polite, tool: async () => null }, { agent: 'cli-test', id });
  const r = await runEvals({ turn, model: async () => ({ text: 'no' }), checks: [{ name: 'says *please*', run: t => String(t.output).includes('please') }] }, { tapes: [tape] });
  const row = renderMarkdown(r).split('\n').find(l => l.includes('worse |'))!;
  assert.equal(row, '| a\\|b &lt;img src=x&gt; next | worse | says \\*please\\*: passed in the recording, fails now |');
});

test('cli: show prints a run and one case as plain text', async () => {
  const d = await project();
  sh(d, ['run', '--out', 'runs/x'], { TEST_ANSWER: 'no' });
  const all = sh(d, ['show', 'runs/x']);
  assert.equal(all.code, 0, all.err);
  assert.match(all.out, /^cli-test, live replay, /);
  assert.match(all.out, /^v worse +case-two +says please passed in the recording and fails now\.$/m);
  const one = sh(d, ['show', join('runs', 'x', 'report.json'), '--case', 'case-two']);
  assert.equal(one.code, 0, one.err);
  for (const s of ['case-two\n', 'Verdict: worse.', '  says please: passed in the recording, fails now', 'First difference:', '- yes please', '+ no', 'Cost: not priced']) assert.ok(one.out.includes(s), 'show --case has no "' + s + '":\n' + one.out);
  const none = sh(d, ['show', 'runs/x', '--case', 'case-nine']);
  assert.deepEqual([none.code, none.err], [2, 'No case "case-nine" in this run. It has: case-one, case-three, case-two.\n']);
  mkdirSync(join(d, 'empty'));
  assert.equal(sh(d, ['show', 'empty']).code, 2);
});

test('cli: text from a tape reaches the terminal with no escape sequence and no bidi control, from run, check and show', async () => {
  /* built from char codes, so this file holds none of them */
  const ESC = String.fromCharCode(0x1b), BEL = String.fromCharCode(7), RLO = String.fromCharCode(0x202e), LRI = String.fromCharCode(0x2066);
  const unsafe = new RegExp('[' + ESC + RLO + LRI + BEL + ']');
  const d = await project();
  const id = 'evil' + ESC + '[31m' + RLO + 'case', key = 'k' + ESC + ']0;title' + BEL + LRI;
  const secret = ['sk', 'fake'.padEnd(28, 'x')].join('-');
  const { tape } = await record(turn, { q: 'four', [key]: secret }, { model: polite, tool: async () => null }, { agent: 'cli-test', id });
  saveTape(tape, join(d, 'tapes', tapeFileName(tape)), { allowSecrets: true });
  /* a tape that is not usable, whose problem quotes a tool name holding the same */
  writeFileSync(join(d, 'tapes', 'broken.tape.json'), JSON.stringify({ ...tape, id: 'broken', input: null, tools: [{ seq: 9, name: 'tool' + ESC + '[2J' + RLO, input: null, digest: '0', result: null, ms: 0 }] }));
  const checked = sh(d, ['check']);
  assert.equal(checked.code, 1);
  assert.match(checked.out, /^x evil\?\[31m\?case: shaped like a credential at input\.k\?\]0;title\?\?: an API key/m);
  assert.match(checked.out, /broken\.tape\.json: not a usable tape \(tool call 9 \(tool\?\[2J\?\)/);
  rmSync(join(d, 'tapes', 'broken.tape.json'));
  const ran = sh(d, ['run', '--out', 'runs/e']);
  assert.equal(ran.code, 0, ran.err);
  assert.match(ran.out, /evil\?\[31m\?case/);
  const shown = sh(d, ['show', 'runs/e', '--case', 'nope']);
  assert.equal(shown.code, 2);
  assert.match(shown.err, /It has: case-one, case-three, case-two, evil\?\[31m\?case\./);
  for (const [what, r] of [['check', checked], ['run', ran], ['show --case nope', shown]] as const) {
    assert.ok(!unsafe.test(r.out) && !unsafe.test(r.err), what + ' printed a control character from the tape');
  }
});

/* a clock that always says the same second, so two runs land on the same default folder name */
const FIXED_CLOCK = "Date.now = () => Date.parse('2026-01-02T03:04:05.000Z');\n";

test('cli: two runs in the same second each keep their own default folder (-2, -3 ...)', async () => {
  const d = await project();
  writeFileSync(join(d, 'clock.mjs'), FIXED_CLOCK);
  const outs = [1, 2, 3].map(() => {
    const r = sh(d, ['run'], {}, ['--import', './clock.mjs']);
    assert.equal(r.code, 0, r.err);
    return /^Report: (.+)$/m.exec(r.out)![1]!;
  });
  const names = ['2026-01-02T03-04-05', '2026-01-02T03-04-05-2', '2026-01-02T03-04-05-3'];
  assert.deepEqual(outs, names.map(n => join(realpathSync(d), 'runs', n, 'report.html')));
  for (const n of names) assert.ok(existsSync(join(d, 'runs', n, 'report.json')), n + ' has no report');
  /* --out is taken as given: the caller chose it */
  sh(d, ['run', '--out', 'runs/mine'], {}, ['--import', './clock.mjs']);
  sh(d, ['run', '--out', 'runs/mine'], {}, ['--import', './clock.mjs']);
  assert.ok(!existsSync(join(d, 'runs', 'mine-2')));
});

test('cli: a run that replayed nothing exits 2 with the reason, --no-fail or not', async () => {
  const d = await project();
  const only = sh(d, ['run', '--only', 'refund', '--no-fail']);
  assert.deepEqual([only.code, only.out, only.err], [2, '', 'No tape matches --only refund.\n']);
  /* tapes that cost something, and a cap below the cheapest: every tape is left out */
  const e = temp();
  writeFileSync(join(e, 'fennec.config.mjs'), "export default { turn: async (input, { model }) => (await model({ model: 'm', q: input.q })).text, model: async () => ({ model: 'm', text: 'yes please' }), prices: { m: { input: 1, output: 1 } } };\n");
  const paid: ModelPort = async () => ({ model: 'm', text: 'yes please', usage: { input_tokens: 1000, output_tokens: 0 } });
  for (const q of ['one', 'two', 'three', 'four', 'five']) {
    const { tape } = await record(turn, { q }, { model: paid, tool: async () => null }, { agent: 'cli-test', id: 'paid-' + q, prices: { m: { input: 1, output: 1 } } });
    saveTape(tape, join(e, 'tapes', tapeFileName(tape)));
  }
  for (const flags of [[], ['--no-fail'], ['--json']]) {
    const r = sh(e, ['run', '--max-usd', '0.0001', ...flags]);
    assert.deepEqual([r.code, r.err], [2, 'Nothing was replayed: the spend cap left out all 5 tapes.\n'], flags.join(' '));
  }
  /* a cap that lets them run is no such case */
  assert.equal(sh(e, ['run', '--max-usd', '1']).code, 0);
});
