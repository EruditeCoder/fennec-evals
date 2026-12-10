#!/usr/bin/env node
/**
 * The command line.
 *   fennec-evals run     replay every tape against the agent as it is now, and write a report
 *   fennec-evals show    print a run, or one case of it, as plain text
 *   fennec-evals check   read a folder of tapes: is each one usable, does any carry a credential
 *   fennec-evals init    write a starter config and keep tapes and reports out of git
 *
 * Exit codes: 0 nothing got worse, 1 something got worse (run) or a problem was found (check), 2 a usage error, a failure, or a
 * run that replayed nothing.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { checkPhrase, totalsLine, VERDICT_WORDS, writeReport } from './report.ts';
import { DEFAULT_CONCURRENCY, failed, runEvals, type CaseReport, type Config, type Report, type Verdict } from './run.ts';
import { findSecrets, loadTape, loadTapes, type Tape } from './tape.ts';

const NEEDS_NODE = 24;

/* text from a tape printed to a terminal: no control character survives, so a tape cannot move the cursor or recolour the screen,
   and no bidi control either, so a tape cannot reorder what a line seems to say. Every line that carries tape text goes through it */
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
const plain = (s: string): string => s.replace(CONTROLS, '?');

/* read beside this file: ../package.json is the repository's from src/ and the package's own from dist/ */
const version = (): string => (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

const EXIT_CODES = `Exit codes
  0  nothing got worse (run), or no problem was found (check)
  1  something got worse, a turn failed or a request was not the recorded one (run), or a problem was found (check)
  2  a usage error, or a failure (no config, no tapes, a config that throws)
  2  nothing was replayed (run): --only matched no tape, or the spend cap left out every tape. --no-fail does not change this
`;

const HELP = `fennec-evals: replay an agent's recorded turns against a change, and see what moved.

  fennec-evals run [options]             replay every tape against the agent as it is now, and write a report
  fennec-evals show <run> [--case <id>]  print a run, or one case of it, as plain text
  fennec-evals check [dir]               read a folder of tapes: is each one usable, does any carry a credential
  fennec-evals init                      write a starter config and keep tapes and reports out of git

  fennec-evals <command> --help          the options of one command
  fennec-evals --version                 the version

${EXIT_CODES}`;

const HELPS: Record<string, string> = {
  run: `fennec-evals run [options]

Replays every tape against the agent as it is now, and writes report.html, report.json and report.md into one folder.
When GITHUB_STEP_SUMMARY is set (as it is in GitHub Actions), report.md is appended to the file it names.

  --config <file>      the config (default: fennec.config.ts, .mjs or .js here)
  --tapes <dir>        the folder of tapes (default: the config's, else ./tapes)
  --variant <name>     a variant named in the config
  --exact              serve every model reply from the tape: no model is called, nothing is spent
  --repeat <n>         replay each tape n times (a model answers differently each time)
  --max-usd <x>        never spend more than this; tapes past it are not run, and the report says so
  --only <text>        only tapes whose id or kind contains this
  --concurrency <n>    how many tapes replay at once (default: ${DEFAULT_CONCURRENCY})
  --out <dir>          where the report goes (default: runs/<time>)
  --json               print one JSON object (the totals and each case's verdict) instead of the lines
  --no-fail            exit 0 even when something got worse (a run that replayed nothing still exits 2)
  -h, --help           this help

${EXIT_CODES}`,
  show: `fennec-evals show <run> [--case <id>]

Prints a run as plain text: the totals and one line for each case. <run> is a folder a run wrote, or its report.json.

  --case <id>          print one case: its verdict, its checks in the recording and now, the first difference, the cost
  -h, --help           this help

Exits 0 when it could read the run, 2 when it could not.
`,
  check: `fennec-evals check [dir]

Reads every tape in a folder (default: ./tapes) and the folders under it. Says which tapes cannot be read and which carry something
shaped like a credential, naming the place and never the value.

  -h, --help           this help

Exits 0 when every tape is usable and none carries a credential, 1 when one does not, 2 on a usage error.
`,
  init: `fennec-evals init

Writes a starter fennec.config.ts (unless one is here) and adds tapes/ and runs/ to .gitignore. Running it twice is harmless.

  -h, --help           this help
`,
};

type Flags = Record<string, string | boolean | undefined>;
type Options = Record<string, { type: 'string' | 'boolean' }>;

/** the flags of one command. A flag it does not know, or a value it cannot take, is a usage error that points to --help */
function parse(cmd: string, argv: string[], options: Options, positionals = 0): { a: Flags; pos: string[] } {
  const more = '. Run "fennec-evals ' + cmd + ' --help" for the options.';
  try {
    const r = parseArgs({ args: argv, options, allowPositionals: true, strict: true });
    if (r.positionals.length > positionals) throw new Error((positionals ? 'fennec-evals ' + cmd + ' takes ' + positionals + ' name' : 'fennec-evals ' + cmd + ' takes no name') + ', and was given "' + r.positionals.slice(positionals).join('" "') + '"' + more);
    return { a: r.values as Flags, pos: r.positionals };
  } catch (e) {
    const code = (e as { code?: string }).code, quoted = /'([^']+)'/.exec(e instanceof Error ? e.message : '')?.[1] ?? '';
    if (code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') throw new Error('Unknown option ' + quoted + more);
    if (code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') throw new Error((/argument missing/.test((e as Error).message) ? 'The option ' + quoted.replace(/ <value>$/, '') + ' needs a value' : 'The option ' + quoted + ' takes no value') + more);
    throw e;
  }
}

const CONFIG_NAMES = ['fennec.config.ts', 'fennec.config.mjs', 'fennec.config.js'];

async function loadConfig(file: string | undefined): Promise<Config> {
  const path = file ? resolve(file) : CONFIG_NAMES.map(n => resolve(n)).find(existsSync);
  if (!path || !existsSync(path)) throw new Error(file ? 'No config at ' + file + '.' : 'No config here. Run "fennec-evals init" to write one, or pass --config.');
  let mod: { default?: Config; config?: Config };
  try { mod = await import(pathToFileURL(path).href) as typeof mod; }
  catch (e) {
    if ((e as { code?: string }).code === 'ERR_UNKNOWN_FILE_EXTENSION') throw new Error(path + ' could not be loaded: a .ts config needs Node ' + NEEDS_NODE + ' or later with type stripping on (this is ' + process.version + '). Use a .mjs config, or a newer Node.');
    throw e;
  }
  const cfg = mod.default ?? mod.config;
  if (!cfg || typeof cfg.turn !== 'function') throw new Error(path + ' must export a config with a `turn` function (as its default export).');
  return cfg;
}

const SIGN: Record<Verdict, string> = { worse: 'v', better: '+', changed: '~', same: '=', left: '?', mismatch: '#', error: 'x', skipped: '-' };

const whole = (flag: string, v: string | boolean | undefined, fallback: number): number => {
  const n = v === undefined ? fallback : Number(v);
  if (!Number.isInteger(n) || n < 1) throw new Error('--' + flag + ' takes a whole number, 1 or more.');
  return n;
};

async function run(argv: string[]): Promise<number> {
  const { a } = parse('run', argv, {
    config: { type: 'string' }, tapes: { type: 'string' }, variant: { type: 'string' }, exact: { type: 'boolean' }, repeat: { type: 'string' }, 'max-usd': { type: 'string' },
    only: { type: 'string' }, out: { type: 'string' }, concurrency: { type: 'string' }, json: { type: 'boolean' }, 'no-fail': { type: 'boolean' },
  });
  const only = a.only as string | undefined, variant = a.variant as string | undefined, json = !!a.json;
  const repeat = whole('repeat', a.repeat, 1), concurrency = whole('concurrency', a.concurrency, DEFAULT_CONCURRENCY);
  const maxUsd = a['max-usd'] !== undefined ? Number(a['max-usd']) : undefined;
  if (maxUsd !== undefined && !(maxUsd >= 0)) throw new Error('--max-usd takes an amount in dollars.');
  const cfg = await loadConfig(a.config as string | undefined);
  const dir = resolve((a.tapes as string | undefined) ?? cfg.tapes ?? 'tapes');
  if (!existsSync(dir)) throw new Error('No folder of tapes at ' + dir + '. Record a turn first (see the README), or pass --tapes.');
  let tapes: Tape[] = loadTapes(dir);
  if (only) tapes = tapes.filter(t => t.id.includes(only) || (t.kind ?? '').includes(only));
  /* a gate that tested nothing must not pass: no tape to replay is exit 2 whatever --no-fail says */
  if (!tapes.length) throw new Error(only ? 'No tape matches --only ' + only + '.' : 'No tape in ' + dir + '.');

  const report = await runEvals(cfg, {
    tapes, mode: a.exact ? 'exact' : 'live', variant, repeat, maxUsd, concurrency,
    onCase: json ? undefined : (c, done, of) => process.stdout.write(plain('  ' + SIGN[c.verdict] + ' ' + String(done).padStart(String(of).length) + '/' + of + '  ' + c.id.slice(0, 36).padEnd(36) + '  ' + VERDICT_WORDS[c.verdict] + '\n')),
  });
  const stamp = report.at.replace(/[:.]/g, '-').slice(0, 19);
  const named = join('runs', stamp + (variant ? '-' + variant.replace(/[^A-Za-z0-9_-]+/g, '_') : a.exact ? '-exact' : ''));
  let out = resolve((a.out as string | undefined) ?? named);
  /* the default folder is stamped to the second: a run that lands on one already there takes the next free name (-2, -3 ...).
     The folder is claimed with a mkdir that fails when it exists, so two runs at once cannot both take the same one */
  if (a.out === undefined) for (let k = 2; !claim(out); k++) out = resolve(named + '-' + k);
  const page = writeReport(report, out);
  /* in GitHub Actions the run's summary lands on the job's page */
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, readFileSync(join(out, 'report.md'), 'utf8') + '\n');
  const worse = failed(report);
  if (json) {
    process.stdout.write(JSON.stringify({
      tool: 'fennec-evals', version: version(), failed: worse, mode: report.mode, variant: report.variant, totals: report.totals,
      report: { html: page, json: join(out, 'report.json'), md: join(out, 'report.md') },
      cases: report.cases.map(c => ({ id: c.id, ...(c.kind ? { kind: c.kind } : {}), verdict: c.verdict, why: c.why })),
    }, null, 2) + '\n');
  } else {
    process.stdout.write('\n' + totalsLine(report) + '\n');
    if (report.totals.spent !== null && report.mode === 'live') process.stdout.write('Spent $' + report.totals.spent.toFixed(4) + '.\n');
    process.stdout.write('Report: ' + page + '\n');
  }
  /* every case left out by the spend cap: the report says so, and the exit says nothing was tested */
  if (report.cases.every(c => !c.runs.length)) {
    const n = report.cases.length;
    process.stderr.write('Nothing was replayed: the spend cap left out ' + (n === 1 ? 'the one tape' : 'all ' + n + ' tapes') + '.\n');
    return 2;
  }
  return worse && !a['no-fail'] ? 1 : 0;
}

/** makes a folder that is not there yet; false when it is already there */
function claim(dir: string): boolean {
  mkdirSync(dirname(dir), { recursive: true });
  try { mkdirSync(dir); return true; }
  catch (e) { if ((e as { code?: string }).code === 'EEXIST') return false; throw e; }
}

const usd = (x: number | null): string => (x === null ? 'not priced (the config has no prices for its model)' : '$' + x.toFixed(4));
const brief = (v: unknown, max = 200): string => { const s = typeof v === 'string' ? v : JSON.stringify(v ?? null); return s.length > max ? s.slice(0, max - 1) + '…' : s; };

/** where the replay first parts from the recording, in a few lines */
function firstDifference(c: CaseReport): string[] {
  const r = c.runs.find(x => x.mismatch) ?? c.runs.find(x => x.left) ?? c.runs.find(x => x.diff.some(l => l.t !== ' ')) ?? c.runs.find(x => x.parts >= 0) ?? c.runs.find(x => x.error);
  if (!r) return [c.runs.length ? 'None: the same output and the same tool calls.' : 'None: the case was not run.'];
  if (r.mismatch) {
    const d = r.mismatch.difference;
    return d ? ['Model call ' + (r.mismatch.call + 1) + ' differs at ' + d.path + '.', '  recorded: ' + brief(d.before), '  now:      ' + brief(d.after)] : ['Model call ' + (r.mismatch.call + 1) + ' is one the recording does not have.'];
  }
  if (r.left) return ['It asked ' + r.left.name + ' something the tape has no answer for: ' + brief(r.left.input), ...(r.left.nearest?.difference ? ['  the closest recorded call differs at ' + r.left.nearest.difference.path] : [])];
  const at = r.diff.findIndex(l => l.t !== ' ');
  if (at >= 0) {
    const out = at > 0 ? ['  ' + brief(r.diff[at - 1]!.s)] : [];
    for (let i = at; i < r.diff.length && r.diff[i]!.t !== ' ' && out.length < 12; i++) out.push(r.diff[i]!.t + ' ' + brief(r.diff[i]!.s));
    return ['The output, recorded (-) and now (+):', ...out];
  }
  if (r.parts >= 0) {
    const was = c.before.path[r.parts], now = r.path[r.parts];
    return ['The tool calls part at step ' + (r.parts + 1) + ':', '  recorded: ' + (was ? was.name + ' ' + was.input : 'nothing'), '  now:      ' + (now ? now.name + ' ' + now.input : 'nothing')];
  }
  return ['The turn failed: ' + r.error];
}

function showCase(r: Report, c: CaseReport): string {
  const lines = [c.id + (c.kind ? ' (' + c.kind + ')' : ''), 'Verdict: ' + c.verdict + '. ' + c.why, ''];
  lines.push(c.checks.length ? 'Checks, in the recording and now:' : 'Checks: none set.');
  for (const k of c.checks) { lines.push('  ' + checkPhrase(k)); for (const n of k.notes) lines.push('    note: ' + n); }
  if (c.judge) lines.push('Judge: ' + (c.judge.winner === 'tie' ? 'no preference' : 'preferred ' + (c.judge.winner === 'after' ? 'the new answer' : 'the recording')) + (c.judge.why ? ': ' + c.judge.why : '.'));
  lines.push('', 'First difference:', ...firstDifference(c).map(l => '  ' + l), '');
  const after = c.runs.length && c.runs.every(x => x.usd !== null) ? c.runs.reduce((n, x) => n + x.usd!, 0) / c.runs.length : null;
  lines.push('Cost: ' + usd(c.before.usd) + ' recorded, ' + (c.runs.length ? usd(after) + ' now' + (c.runs.length > 1 ? ' (the average of ' + c.runs.length + ' runs)' : '') : 'nothing now (not run)') + (r.mode === 'exact' ? ' (an exact replay spends nothing)' : '') + '.');
  return lines.join('\n') + '\n';
}

function showRun(r: Report, file: string): string {
  const head = (r.agent ?? 'Agent') + ', ' + (r.mode === 'exact' ? 'exact replay' : 'live replay') + (r.variant ? ', variant ' + r.variant : '') + (r.repeat > 1 ? ', ' + r.repeat + ' runs a case' : '') + ', ' + r.at;
  const lines = [head, totalsLine(r)];
  if (r.totals.spent !== null && r.mode === 'live') lines.push('Spent $' + r.totals.spent.toFixed(4) + '.');
  lines.push('');
  const w = Math.min(36, Math.max(...r.cases.map(c => c.id.length), 4));
  for (const c of r.cases) lines.push(SIGN[c.verdict] + ' ' + c.verdict.padEnd(8) + ' ' + c.id.slice(0, w).padEnd(w) + '  ' + c.why);
  lines.push('', 'One case in full: fennec-evals show ' + file + ' --case <id>');
  return lines.join('\n') + '\n';
}

function show(argv: string[]): number {
  const { a, pos } = parse('show', argv, { case: { type: 'string' } }, 1);
  if (!pos[0]) throw new Error('Name a run: a folder a run wrote, or its report.json. Run "fennec-evals show --help" for more.');
  const file = existsSync(pos[0]) && statSync(pos[0]).isDirectory() ? join(pos[0], 'report.json') : pos[0];
  if (!existsSync(file)) throw new Error('No report at ' + resolve(file) + '.');
  const r = JSON.parse(readFileSync(file, 'utf8')) as Report;
  if (!r || r.tool !== 'fennec-evals' || !Array.isArray(r.cases)) throw new Error(resolve(file) + ' is not a fennec-evals report.');
  const id = a.case as string | undefined;
  if (id === undefined) { process.stdout.write(plain(showRun(r, pos[0]))); return 0; }
  const c = r.cases.find(x => x.id === id);
  /* the ids sorted, so the list reads the same whatever order the run met its tapes in */
  if (!c) throw new Error(plain('No case "' + id + '" in this run. It has: ' + (r.cases.map(x => x.id).sort().join(', ') || 'none') + '.'));
  process.stdout.write(plain(showCase(r, c)));
  return 0;
}

function check(argv: string[]): number {
  const { pos } = parse('check', argv, {}, 1);
  const dir = resolve(pos[0] ?? 'tapes');
  if (!existsSync(dir)) throw new Error('No folder at ' + dir + '.');
  /* every tape file on its own, so one that cannot be read is named and the rest are still read */
  const files: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tape\.json(\.gz)?$/.test(name)) files.push(p);
    }
  };
  walk(dir);
  let secret = 0, broken = 0;
  for (const f of files) {
    let t: Tape;
    try { t = loadTape(f); }
    catch (e) { broken++; process.stdout.write(plain('x ' + f + ': not a usable tape (' + (e instanceof SyntaxError ? 'not JSON' : (e instanceof Error ? e.message.replace(f + ' is not a usable tape: ', '') : String(e))) + ')\n')); continue; }
    const places = findSecrets(t);
    if (places.length) { secret++; process.stdout.write(plain('x ' + t.id + ': shaped like a credential at ' + places.slice(0, 5).join('; ') + '\n')); }
  }
  const n = files.length;
  process.stdout.write(n + ' tape' + (n === 1 ? '' : 's') + ' read, ' + (secret ? secret + ' carrying something shaped like a credential' : 'none carrying anything shaped like a credential') + (broken ? ', ' + broken + ' not usable.' : '.') + '\n');
  return secret || broken ? 1 : 0;
}

const STARTER = `import { defineConfig } from 'fennec-evals';

export default defineConfig({
  // Your agent's turn: (input, { model, tool }) => output. Everything it does to the outside world goes through the two ports.
  turn: async (input, { model, tool }) => {
    throw new Error('Put your agent\\'s turn here.');
  },
  // The live model: takes the request body your provider takes and returns its reply body.
  model: async request => {
    throw new Error('Call your model here.');
  },
  // Each check runs on the recorded turn and on its replay, so you see what a change fixed and what it broke.
  checks: [
    { name: 'gives an answer', run: tape => typeof tape.output === 'string' && tape.output.length > 0 },
  ],
});
`;
const IGNORE = ['# fennec-evals: tapes and reports hold whatever your agent saw (prompts, customer data). They stay out of git.', 'tapes/', 'runs/'];

function init(argv: string[]): number {
  parse('init', argv, {});
  if (existsSync('fennec.config.ts')) process.stdout.write('fennec.config.ts is already here: left as it is.\n');
  else { writeFileSync('fennec.config.ts', STARTER); process.stdout.write('Wrote fennec.config.ts.\n'); }
  const have = existsSync('.gitignore') ? readFileSync('.gitignore', 'utf8') : '';
  const lines = have.split('\n').map(l => l.trim());
  const missing = IGNORE.filter(l => !lines.includes(l));
  if (missing.some(l => !l.startsWith('#'))) { appendFileSync('.gitignore', (have && !have.endsWith('\n') ? '\n' : '') + missing.join('\n') + '\n'); process.stdout.write('Added tapes/ and runs/ to .gitignore.\n'); }
  return 0;
}

const COMMANDS: Record<string, (argv: string[]) => number | Promise<number>> = { run, show, check, init };

async function main(): Promise<number> {
  if (Number(process.versions.node.split('.')[0]) < NEEDS_NODE) {
    process.stderr.write('fennec-evals needs Node ' + NEEDS_NODE + ' or later (this is ' + process.version + ').\n');
    return 2;
  }
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === '--version' || cmd === '-v') { process.stdout.write(version() + '\n'); return 0; }
  if (cmd === undefined || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    process.stdout.write(cmd === 'help' && rest[0] && HELPS[rest[0]] ? HELPS[rest[0]]! : HELP);
    return 0;
  }
  const command = Object.hasOwn(COMMANDS, cmd) ? COMMANDS[cmd] : undefined;
  if (!command) { process.stderr.write('Unknown command "' + cmd + '".\n\n' + HELP); return 2; }
  const end = rest.indexOf('--');
  if ((end < 0 ? rest : rest.slice(0, end)).some(x => x === '--help' || x === '-h')) { process.stdout.write(HELPS[cmd]!); return 0; }
  return command(rest);
}

main().then(code => { process.exitCode = code; }, e => { process.stderr.write(plain(e instanceof Error ? e.message : String(e)) + '\n'); process.exitCode = 2; });
