#!/usr/bin/env node
/**
 * The command line.
 *   fennec-evals run     replay every tape against the agent as it is now, and write a report
 *   fennec-evals check   read a folder of tapes: is each one usable, does any carry a credential
 *   fennec-evals init    write a starter config and keep tapes and reports out of git
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { writeReport } from './report.ts';
import { failed, runEvals, type Config, type Verdict } from './run.ts';
import { findSecrets, loadTapes, type Tape } from './tape.ts';

const HELP = `fennec-evals: replay an agent's recorded turns against a change, and see what moved.

  fennec-evals run [options]
      --config <file>   the config (default: fennec.config.ts, .mjs or .js here)
      --tapes <dir>     the folder of tapes (default: the config's, else ./tapes)
      --variant <name>  a variant named in the config
      --exact           serve every model reply from the tape: no model is called, nothing is spent
      --repeat <n>      replay each tape n times (a model answers differently each time)
      --max-usd <x>     never spend more than this; tapes past it are not run, and the report says so
      --only <text>     only tapes whose id or kind contains this
      --out <dir>       where the report goes (default: runs/<time>)
      --no-fail         exit 0 even when something got worse

  fennec-evals check [dir]
  fennec-evals init
`;

const CONFIG_NAMES = ['fennec.config.ts', 'fennec.config.mjs', 'fennec.config.js'];

async function loadConfig(file: string | undefined): Promise<Config> {
  const path = file ? resolve(file) : CONFIG_NAMES.map(n => resolve(n)).find(existsSync);
  if (!path || !existsSync(path)) throw new Error(file ? 'No config at ' + file + '.' : 'No config here. Run "fennec-evals init" to write one, or pass --config.');
  const mod = await import(pathToFileURL(path).href) as { default?: Config; config?: Config };
  const cfg = mod.default ?? mod.config;
  if (!cfg || typeof cfg.turn !== 'function') throw new Error(path + ' must export a config with a `turn` function (as its default export).');
  return cfg;
}

const WORDS: Record<Verdict, string> = { worse: 'worse', better: 'better', changed: 'changed', same: 'the same', left: 'left the tape', mismatch: 'not the recorded request', error: 'failed', skipped: 'not run' };
const SIGN: Record<Verdict, string> = { worse: 'v', better: '+', changed: '~', same: '=', left: '?', mismatch: '#', error: 'x', skipped: '-' };

async function run(argv: string[]): Promise<number> {
  const { values: a } = parseArgs({
    args: argv,
    options: { config: { type: 'string' }, tapes: { type: 'string' }, variant: { type: 'string' }, exact: { type: 'boolean' }, repeat: { type: 'string' }, 'max-usd': { type: 'string' }, only: { type: 'string' }, out: { type: 'string' }, 'no-fail': { type: 'boolean' } },
  });
  const cfg = await loadConfig(a.config);
  const dir = resolve(a.tapes ?? cfg.tapes ?? 'tapes');
  if (!existsSync(dir)) throw new Error('No folder of tapes at ' + dir + '. Record a turn first (see the README), or pass --tapes.');
  let tapes: Tape[] = loadTapes(dir);
  if (a.only) tapes = tapes.filter(t => t.id.includes(a.only!) || (t.kind ?? '').includes(a.only!));
  if (!tapes.length) throw new Error('No tape ' + (a.only ? 'matching "' + a.only + '" ' : '') + 'in ' + dir + '.');
  const repeat = a.repeat ? Number(a.repeat) : 1, maxUsd = a['max-usd'] !== undefined ? Number(a['max-usd']) : undefined;
  if (!Number.isInteger(repeat) || repeat < 1) throw new Error('--repeat takes a whole number, 1 or more.');
  if (maxUsd !== undefined && !(maxUsd >= 0)) throw new Error('--max-usd takes an amount in dollars.');

  const report = await runEvals(cfg, {
    tapes, mode: a.exact ? 'exact' : 'live', variant: a.variant, repeat, maxUsd,
    onCase: (c, done, of) => process.stdout.write('  ' + SIGN[c.verdict] + ' ' + String(done).padStart(String(of).length) + '/' + of + '  ' + c.id.slice(0, 36).padEnd(36) + '  ' + WORDS[c.verdict] + '\n'),
  });
  const stamp = report.at.replace(/[:.]/g, '-').slice(0, 19);
  const page = writeReport(report, resolve(a.out ?? join('runs', stamp + (a.variant ? '-' + a.variant.replace(/[^A-Za-z0-9_-]+/g, '_') : a.exact ? '-exact' : ''))));
  const v = report.totals.verdicts;
  const parts = (Object.keys(WORDS) as Verdict[]).filter(k => v[k]).map(k => v[k] + ' ' + WORDS[k]);
  process.stdout.write('\n' + tapes.length + ' turn' + (tapes.length === 1 ? '' : 's') + ': ' + parts.join(', ') + '.\n');
  if (report.totals.spent !== null && report.mode === 'live') process.stdout.write('Spent $' + report.totals.spent.toFixed(4) + '.\n');
  process.stdout.write('Report: ' + page + '\n');
  return failed(report) && !a['no-fail'] ? 1 : 0;
}

function check(argv: string[]): number {
  const dir = resolve(argv[0] ?? 'tapes');
  if (!existsSync(dir)) throw new Error('No folder at ' + dir + '.');
  const tapes = loadTapes(dir);
  let bad = 0;
  for (const t of tapes) {
    const places = findSecrets(t);
    if (places.length) { bad++; process.stdout.write('x ' + t.id + ': shaped like a credential at ' + places.slice(0, 5).join('; ') + '\n'); }
  }
  process.stdout.write(tapes.length + ' tape' + (tapes.length === 1 ? '' : 's') + ' read, ' + (bad ? bad + ' carrying something shaped like a credential.' : 'none carrying anything shaped like a credential.') + '\n');
  return bad ? 1 : 0;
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

function init(): number {
  if (existsSync('fennec.config.ts')) process.stdout.write('fennec.config.ts is already here: left as it is.\n');
  else { writeFileSync('fennec.config.ts', STARTER); process.stdout.write('Wrote fennec.config.ts.\n'); }
  const have = existsSync('.gitignore') ? readFileSync('.gitignore', 'utf8') : '';
  const lines = have.split('\n').map(l => l.trim());
  const missing = IGNORE.filter(l => !lines.includes(l));
  if (missing.some(l => !l.startsWith('#'))) { appendFileSync('.gitignore', (have && !have.endsWith('\n') ? '\n' : '') + missing.join('\n') + '\n'); process.stdout.write('Added tapes/ and runs/ to .gitignore.\n'); }
  return 0;
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'run') return run(rest);
  if (cmd === 'check') return check(rest);
  if (cmd === 'init') return init();
  process.stdout.write(HELP);
  return cmd && cmd !== 'help' && cmd !== '--help' && cmd !== '-h' ? 2 : 0;
}

main().then(code => { process.exitCode = code; }, e => { process.stderr.write((e instanceof Error ? e.message : String(e)) + '\n'); process.exitCode = 2; });
