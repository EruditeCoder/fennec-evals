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
];

let holes = 0;
for (const m of MUTATIONS) {
  const dir = mkdtempSync(join(tmpdir(), 'fennec-evals-mutation-'));
  for (const d of ['src', 'test']) cpSync(join(root, d), join(dir, d), { recursive: true });
  cpSync(join(root, 'package.json'), join(dir, 'package.json'));
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
  const file = join(dir, m.file), text = readFileSync(file, 'utf8');
  if (text.split(m.from).length !== 2) { console.log('x  ' + m.name + ': the line to mutate was not found exactly once in ' + m.file); holes++; rmSync(dir, { recursive: true, force: true }); continue; }
  writeFileSync(file, text.replace(m.from, () => m.to));
  const r = spawnSync(process.execPath, ['--test', 'test/*.test.ts'], { cwd: dir, encoding: 'utf8' });
  const failedTests = [...(r.stdout + r.stderr).matchAll(/^✖ (.+?) \(/gm)].map(x => x[1]);
  if (r.status === 0) { console.log('x  ' + m.name + ': the tests still pass'); holes++; }
  else console.log('ok ' + m.name + ': caught by ' + [...new Set(failedTests)].length + ' test' + ([...new Set(failedTests)].length === 1 ? '' : 's'));
  rmSync(dir, { recursive: true, force: true });
}
console.log(holes ? holes + ' of ' + MUTATIONS.length + ' mutations survived.' : 'All ' + MUTATIONS.length + ' mutations were caught.');
process.exitCode = holes ? 1 : 0;
