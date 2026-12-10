// Proves the tests can fail. Each mutation below puts one real bug into a copy of src/, runs the tests against the copy, and
// expects them to go red. A mutation the tests survive is a hole in the tests, and this script exits 1 naming it.
// Run: node scripts/mutations.mjs
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const MUTATIONS = [
  { name: 'a replay runs the real tool instead of reading the tape', file: 'src/replay.ts', from: 'const same = byDigest.get(me.digest);', to: 'const same = undefined as ToolCall[] | undefined;' },
  { name: 'a stopped replay goes on calling the model', file: 'src/replay.ts', from: "  const model: ModelPort = async (request, label) => {\n    if (left || mismatch) throw new Stop('the replay has stopped');", to: '  const model: ModelPort = async (request, label) => {' },
  { name: 'an exact replay accepts a request that is not the recorded one', file: 'src/replay.ts', from: 'if (!was || was.digest !== digest(copy(request))) {', to: 'if (!was) {' },
  { name: 'the spend cap is not kept', file: 'src/run.ts', from: 'if (cap !== null && spent + reserved + guess * repeat > cap) {', to: 'if (false) {' },
  { name: 'the spend cap does not hold inside a turn', file: 'src/run.ts', from: "if (paid >= cap) { hit(); throw new Error('The spend cap of $' + cap.toFixed(2) + ' was reached.'); }", to: '' },
  { name: 'a check that now passes only some of the time is not counted as worse', file: 'src/run.ts', from: "const worse = c.checks.filter(k => k.change === 'broke' || (k.change === 'flaky' && k.before));", to: "const worse = c.checks.filter(k => k.change === 'broke');" },
  { name: 'a tape carrying a credential is saved', file: 'src/tape.ts', from: '  if (!o.allowSecrets) {', to: '  if (false) {' },
  { name: 'a request is recorded by reference, so later edits rewrite it', file: 'src/record.ts', from: 'const c: ModelCall = { seq: seq++, request: copy(request),', to: 'const c: ModelCall = { seq: seq++, request: request,' },
  { name: 'text from a tape can close the data block of the report page', file: 'src/report.ts', from: ".replace(/</g, '\\\\u003c')", to: '' },
  { name: 'the judge is told which answer is the recording by always showing it first', file: 'src/judge.ts', from: "parseInt(digest(id).slice(0, 2), 16) % 2 === 0", to: 'true' },
  { name: 'the command runs on a Node older than 24', file: 'src/cli.ts', from: "if (Number(process.versions.node.split('.')[0]) < NEEDS_NODE) {", to: 'if (false) {' },
  { name: 'the npm scripts run on a Node older than 24', file: 'scripts/node-check.mjs', from: 'if (!(major >= NEEDS)) {', to: 'if (false) {' },
  { name: '--version prints a version that is not the package\'s', file: 'src/cli.ts', from: "process.stdout.write(version() + '\\n'); return 0;", to: "process.stdout.write('0.0.0\\n'); return 0;" },
  { name: 'an unknown command prints the help to stdout', file: 'src/cli.ts', from: "process.stderr.write('Unknown command \"' + cmd + '\".\\n\\n' + HELP); return 2;", to: "process.stdout.write('Unknown command \"' + cmd + '\".\\n\\n' + HELP); return 2;" },
  { name: 'an unknown flag is reported in words that do not point to --help', file: 'src/cli.ts', from: "if (code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') throw new Error('Unknown option ' + quoted + more);", to: '' },
  { name: 'run --json prints the human lines', file: 'src/cli.ts', from: 'if (json) {', to: 'if (false) {' },
  { name: 'run --json prints the progress lines before its JSON', file: 'src/cli.ts', from: 'onCase: json ? undefined : (c, done, of) =>', to: 'onCase: (c, done, of) =>' },
  { name: 'report.md is not written', file: 'src/report.ts', from: "writeFileSync(join(dir, 'report.md'), renderMarkdown(r, shortPath(page)));", to: '' },
  { name: 'text from a tape breaks the table of report.md', file: 'src/report.ts', from: ".replace(/([\\\\`*_|[\\]])/g, '\\\\$1')", to: '' },
  { name: 'the step summary is not appended to', file: 'src/cli.ts', from: "if (summary) appendFileSync(summary, readFileSync(join(out, 'report.md'), 'utf8') + '\\n');", to: '' },
  { name: 'tapeProblems stops requiring a field the schema requires', file: 'src/tape.ts', from: "if (typeof o.agent !== 'string' || !o.agent) out.push('agent is missing');", to: '' },
  { name: '--concurrency is not passed to runEvals', file: 'src/cli.ts', from: "variant, repeat, maxUsd, concurrency,", to: 'variant, repeat, maxUsd,' },
  { name: 'runEvals ignores its concurrency option', file: 'src/run.ts', from: 'Math.min(o.concurrency ?? DEFAULT_CONCURRENCY, o.tapes.length)', to: 'Math.min(DEFAULT_CONCURRENCY, o.tapes.length)' },
  { name: 'show --case leaves out the first difference in the output', file: 'src/cli.ts', from: "const at = r.diff.findIndex(l => l.t !== ' ');", to: 'const at = -1;' },
  { name: 'check passes a folder holding a tape it cannot read', file: 'src/cli.ts', from: 'return secret || broken ? 1 : 0;', to: 'return secret ? 1 : 0;' },
  { name: 'text from a tape reaches the terminal with its control and bidi characters', file: 'src/cli.ts', from: "const plain = (s: string): string => s.replace(CONTROLS, '?');", to: 'const plain = (s: string): string => s;' },
  { name: 'tapeProblems reads a model call that is not an object', file: 'src/tape.ts', from: "if (!isRecord(c)) { out.push('calls[' + i + '] is not an object'); return; }", to: '' },
  { name: 'tapeProblems reads a tool call that is not an object', file: 'src/tape.ts', from: "if (!isRecord(c)) { out.push('tools[' + i + '] is not an object'); return; }", to: '' },
  { name: 'tapeProblems accepts a seq that is not a whole number', file: 'src/tape.ts', from: "if (!Number.isInteger(c.seq) || (c.seq as number) < 0) { out.push(where + ': seq is not a whole number'); return false; }", to: '' },
  { name: 'the scan misses a GitHub fine-grained token', file: 'src/tape.ts', from: 'github_pat_[A-Za-z0-9_]{40,}', to: 'github_pat_NEVER[A-Za-z0-9_]{40,}' },
  { name: 'the scan misses a Stripe-style secret key', file: 'src/tape.ts', from: '[rs]k_(?:live|test)_', to: '[rs]k_(?:never)_' },
  { name: 'the scan misses a Google API key', file: 'src/tape.ts', from: 'AIza[A-Za-z0-9_-]{35}', to: 'AIzaNEVER[A-Za-z0-9_-]{35}' },
  { name: 'a second run in the same second overwrites the first one\'s default folder', file: 'src/cli.ts', from: 'for (let k = 2; !claim(out); k++)', to: 'for (let k = 2; false; k++)' },
  { name: 'a run the spend cap left wholly out passes as if it had tested something', file: 'src/cli.ts', from: 'if (report.cases.every(c => !c.runs.length)) {', to: 'if (false) {' },
  { name: '--only matching no tape is not said in its own words', file: 'src/cli.ts', from: "if (!tapes.length) throw new Error(only ? 'No tape matches --only ' + only + '.' : 'No tape in ' + dir + '.');", to: '' },
  { name: 'show --case lists the ids in the order the run met them, not sorted', file: 'src/cli.ts', from: ".map(x => x.id).sort().join(', ')", to: ".map(x => x.id).join(', ')" },
];

let holes = 0;
for (const m of MUTATIONS) {
  const dir = mkdtempSync(join(tmpdir(), 'fennec-evals-mutation-'));
  for (const d of ['src', 'test', 'schema', 'scripts']) cpSync(join(root, d), join(dir, d), { recursive: true });
  cpSync(join(root, 'package.json'), join(dir, 'package.json'));
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
  const file = join(dir, m.file), text = readFileSync(file, 'utf8');
  if (text.split(m.from).length !== 2) { console.log('x  ' + m.name + ': the line to mutate was not found exactly once in ' + m.file); holes++; rmSync(dir, { recursive: true, force: true }); continue; }
  writeFileSync(file, text.replace(m.from, () => m.to));
  /* the packaging test builds and installs the package: it tests the tarball, not src/, so it is skipped here */
  const r = spawnSync(process.execPath, ['--test', 'test/*.test.ts'], { cwd: dir, encoding: 'utf8', env: { ...process.env, FENNEC_EVALS_SKIP_PACK: '1' } });
  const failedTests = [...(r.stdout + r.stderr).matchAll(/^✖ (.+?) \(/gm)].map(x => x[1]);
  if (r.status === 0) { console.log('x  ' + m.name + ': the tests still pass'); holes++; }
  else console.log('ok ' + m.name + ': caught by ' + [...new Set(failedTests)].length + ' test' + ([...new Set(failedTests)].length === 1 ? '' : 's'));
  rmSync(dir, { recursive: true, force: true });
}
console.log(holes ? holes + ' of ' + MUTATIONS.length + ' mutations survived.' : 'All ' + MUTATIONS.length + ' mutations were caught.');
process.exitCode = holes ? 1 : 0;
