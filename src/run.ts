/**
 * A batch: every tape replayed against the agent as it is now, the checks run on the recording and on each replay, and one report.
 *
 * A model answers differently each time, so one replay is one sample. `repeat` replays each tape several times and every figure
 * says how many of those passed. `maxUsd` is a spend cap: a tape whose replay would cross it is not run, and the report says so.
 */
import { checkChange, lineDiff, pathsPart, runCheck, textOf, toolPath, type Check, type CheckReport, type DiffLine, type PathStep } from './compare.ts';
import type { Judge, JudgeResult } from './judge.ts';
import type { ModelPort, Turn } from './record.ts';
import { replay, type Miss, type Mismatch, type Mode, type ReplayOptions } from './replay.ts';
import type { Tape } from './tape.ts';
import { addUsage, costOf, NO_USAGE, readModel, readUsage, type Prices, type Usage } from './usage.ts';
import { excerpt } from './canonical.ts';

export interface Variant { turn?: Turn; model?: ModelPort; onMiss?: ReplayOptions['onMiss']; note?: string }

export interface Config {
  /** the agent's turn as it is now */
  turn: Turn;
  /** the live model. Not needed for exact replays */
  model?: ModelPort;
  /** the folder of tapes; ./tapes when not given */
  tapes?: string;
  checks?: Check[];
  judge?: Judge;
  prices?: Prices;
  usageOf?: ReplayOptions['usageOf'];
  onMiss?: ReplayOptions['onMiss'];
  /** named alternatives to try, each overriding the turn, the model or onMiss */
  variants?: Record<string, Variant>;
}
/** for a config file: gives your editor the types and changes nothing */
export const defineConfig = (c: Config): Config => c;

export type Verdict = 'worse' | 'better' | 'changed' | 'same' | 'left' | 'mismatch' | 'error' | 'skipped';

export interface TurnView { text: string; path: PathStep[]; usd: number | null; usage: Usage; calls: number; ms: number; error?: string }
export interface RunView extends TurnView {
  diff: DiffLine[];
  /** the step at which this run's tool path parts from the recording's; -1 when it is the same path */
  parts: number;
  left: Miss | null;
  misses: Miss[];
  mismatch: Mismatch | null;
}
export interface CaseReport {
  id: string;
  kind?: string;
  at: string;
  verdict: Verdict;
  /** the verdict in a sentence */
  why: string;
  checks: CheckReport[];
  before: TurnView;
  runs: RunView[];
  judge?: JudgeResult;
}
export interface Totals {
  tapes: number;
  /** how many cases got each verdict; a verdict nobody got is absent */
  verdicts: Partial<Record<Verdict, number>>;
  /** dollars: what the recorded turns cost, and what their replays cost on average per run (over the cases that were run) */
  usdBefore: number | null;
  usdAfter: number | null;
  /** dollars this batch spent in all */
  spent: number | null;
  usageAfter: Usage;
}
export interface Report {
  v: 1;
  tool: 'fennec-evals';
  at: string;
  agent: string | null;
  mode: Mode;
  variant: string | null;
  note?: string;
  repeat: number;
  maxUsd: number | null;
  checks: string[];
  totals: Totals;
  cases: CaseReport[];
}

/** how many tapes replay at once when nothing says otherwise: the cases are independent, the model is the slow part */
export const DEFAULT_CONCURRENCY = 4;

export interface RunOptions {
  tapes: Tape[];
  mode?: Mode;
  variant?: string;
  repeat?: number;
  maxUsd?: number;
  /** how many tapes replay at once (default: DEFAULT_CONCURRENCY) */
  concurrency?: number;
  now?: () => number;
  onCase?: (c: CaseReport, done: number, of: number) => void;
}

const viewOf = (t: Tape): TurnView => ({
  text: textOf(t.output), path: toolPath(t), usd: t.usd, usage: t.calls.reduce((u, c) => addUsage(u, c.usage), NO_USAGE), calls: t.calls.length, ms: t.ms,
  ...(t.error ? { error: t.error } : {}),
});

const plural = (n: number, one: string, many = one + 's'): string => n + ' ' + (n === 1 ? one : many);

/* what a report keeps of a miss and a mismatch: the place and a stretch around it, never a whole prompt or a whole tool input */
const briefInput = (v: unknown): unknown => { const s = JSON.stringify(v ?? null); return s.length > 400 ? s.slice(0, 400) + '…' : v; };
const briefMiss = (m: Miss): Miss => ({ ...m, input: briefInput(m.input), nearest: m.nearest ? { input: briefInput(m.nearest.input), difference: m.nearest.difference ? excerpt(m.nearest.difference) : null } : null });
const briefMismatch = (m: Mismatch | null): Mismatch | null => (m && m.difference ? { ...m, difference: excerpt(m.difference) } : m);

/** the verdict for one case, with its sentence. Checks decide first; the judge only where no check does */
export function decide(c: Pick<CaseReport, 'checks' | 'before' | 'runs' | 'judge'>, mode: Mode): { verdict: Verdict; why: string } {
  const n = c.runs.length;
  const mism = c.runs.find(r => r.mismatch);
  if (mism?.mismatch) {
    const d = mism.mismatch.difference;
    return { verdict: 'mismatch', why: 'Model call ' + (mism.mismatch.call + 1) + (d ? ' is not the recorded request: it differs at ' + d.path + '.' : ' is one the recording does not have.') };
  }
  const failed = c.runs.filter(r => r.error);
  if (failed.length === n) return { verdict: 'error', why: 'The turn failed' + (n > 1 ? ' in all ' + n + ' runs' : '') + ': ' + failed[0]!.error };
  const left = c.runs.filter(r => r.left);
  if (left.length === n) {
    const m = left[0]!.left!;
    return { verdict: 'left', why: 'It asked ' + m.name + ' something the recording has no answer for' + (m.nearest?.difference ? ' (its input differs at ' + m.nearest.difference.path + ')' : m.nearest ? '' : ' (the tool was never called in the recording)') + ', so there is no output to compare.' };
  }
  const done = c.runs.filter(r => !r.left && !r.error);
  const aside = n - done.length ? ' ' + plural(n - done.length, 'run') + ' of ' + n + ' did not finish.' : '';
  const worse = c.checks.filter(k => k.change === 'broke' || (k.change === 'flaky' && k.before));
  if (worse.length) return { verdict: 'worse', why: worse.map(k => k.name + (k.change === 'broke' ? ' passed in the recording and fails now' : ' passed in the recording and now passes ' + k.passed + ' of ' + k.of)).join('; ') + '.' + aside };
  const better = c.checks.filter(k => k.change === 'fixed' || (k.change === 'flaky' && !k.before));
  if (better.length) return { verdict: 'better', why: better.map(k => k.name + (k.change === 'fixed' ? ' failed in the recording and passes now' : ' failed in the recording and now passes ' + k.passed + ' of ' + k.of)).join('; ') + '.' + aside };
  if (c.judge && c.judge.winner !== 'tie') return { verdict: c.judge.winner === 'after' ? 'better' : 'worse', why: 'No check changed. The judge preferred ' + (c.judge.winner === 'after' ? 'the new answer' : 'the recording') + (c.judge.why ? ': ' + c.judge.why : '.') + aside };
  const differs = done.filter(r => r.text !== c.before.text).length, parts = done.filter(r => r.parts >= 0).length;
  if (differs || parts) {
    const what = [differs ? 'the output differs' + (done.length > 1 ? ' in ' + differs + ' of ' + done.length + ' runs' : '') : '', parts ? 'the tool calls differ' + (done.length > 1 ? ' in ' + parts + ' of ' + done.length : '') : ''].filter(Boolean).join(' and ');
    return { verdict: 'changed', why: (c.checks.length ? 'Every check reads as it did, and ' : 'No check is set, and ') + what + '.' + aside };
  }
  return { verdict: 'same', why: (mode === 'exact' ? 'Every request was the recorded one and the output is the same.' : 'The same output and the same tool calls.') + aside };
}

export async function runEvals(cfg: Config, o: RunOptions): Promise<Report> {
  const mode = o.mode ?? 'live', repeat = mode === 'exact' ? 1 : Math.max(1, Math.floor(o.repeat ?? 1));
  const variant = o.variant ? cfg.variants?.[o.variant] : undefined;
  if (o.variant && !variant) throw new Error('No variant named "' + o.variant + '". The config has: ' + (Object.keys(cfg.variants ?? {}).join(', ') || 'none') + '.');
  const turn = variant?.turn ?? cfg.turn, model = variant?.model ?? cfg.model, onMiss = variant?.onMiss ?? cfg.onMiss;
  if (mode === 'live' && !model) throw new Error('A live replay needs a model: set `model` in the config, or run with --exact.');
  const cap = o.maxUsd ?? null;
  if (cap !== null && mode === 'live' && !cfg.prices) throw new Error('A spend cap needs prices: set `prices` in the config, or the cap could not be kept.');
  const checks = cfg.checks ?? [], now = o.now ?? Date.now;

  let spent = 0, reserved = 0, priced = 0, pricedRuns = 0, done = 0;
  /* the cap inside a turn: dollars paid so far, counted call by call as replies come back. A replay that runs longer than its
     recording (an agent that keeps reading) is refused its next model call once the cap is reached, so no turn can run past it by
     more than the calls already in flight */
  let paid = 0;
  const capped = (hit: () => void): typeof model => (!model || cap === null || mode !== 'live' ? model : async (request, label) => {
    if (paid >= cap) { hit(); throw new Error('The spend cap of $' + cap.toFixed(2) + ' was reached.'); }
    const reply = await model(request, label);
    paid += costOf(readModel(request, reply), cfg.usageOf ? cfg.usageOf(reply, request) : readUsage(reply), cfg.prices) ?? 0;
    return reply;
  });
  const cases: CaseReport[] = new Array(o.tapes.length);

  const one = async (rec: Tape, i: number): Promise<void> => {
    const before = viewOf(rec);
    const base: CaseReport = { id: rec.id, at: rec.at, verdict: 'skipped', why: '', checks: [], before, runs: [], ...(rec.kind ? { kind: rec.kind } : {}) };
    /* what one replay is expected to cost: what the recording cost, else the average so far */
    const guess = mode === 'exact' ? 0 : (rec.usd ?? (pricedRuns ? priced / pricedRuns : 0));
    if (cap !== null && spent + reserved + guess * repeat > cap) {
      base.why = 'Not run: its ' + plural(repeat, 'replay') + ' would pass the spend cap of $' + cap.toFixed(2) + ' ($' + spent.toFixed(2) + ' spent so far).';
      cases[i] = base;
      o.onCase?.(base, ++done, o.tapes.length);
      return;
    }
    reserved += guess * repeat;
    const beforeChecks = await Promise.all(checks.map(c => runCheck(c, rec)));
    const after: Array<Array<{ pass: boolean; note?: string }> | null> = [];
    let firstDone: Tape | null = null;
    for (let r = 0; r < repeat; r++) {
      let atCap = false;
      const rp = await replay(rec, turn, { mode, model: capped(() => { atCap = true; }), onMiss, prices: cfg.prices, usageOf: cfg.usageOf, now });
      /* said on the run whatever the agent did with the refusal (an agent may catch it and end in its own words) */
      if (atCap) rp.tape.error = 'Stopped by the spend cap of $' + cap!.toFixed(2) + ' before it finished.';
      reserved -= guess;
      if (rp.tape.usd !== null) { spent += rp.tape.usd; priced += rp.tape.usd; pricedRuns++; }
      const v = viewOf(rp.tape);
      const finished = !rp.left && !rp.mismatch && !rp.tape.error;
      base.runs.push({ ...v, diff: finished ? lineDiff(before.text, v.text) : [], parts: pathsPart(before.path, v.path), left: rp.left ? briefMiss(rp.left) : null, misses: rp.misses.map(briefMiss), mismatch: briefMismatch(rp.mismatch) });
      after.push(finished ? await Promise.all(checks.map(c => runCheck(c, rp.tape))) : null);
      if (finished && !firstDone) firstDone = rp.tape;
    }
    const finishedRuns = after.filter((a): a is NonNullable<typeof a> => a !== null);
    base.checks = checks.map((c, k) => {
      const passed = finishedRuns.filter(a => a[k]!.pass).length;
      const notes = [...new Set([beforeChecks[k]!.note, ...finishedRuns.map(a => a[k]!.note)].filter((s): s is string => !!s))];
      return { name: c.name, before: beforeChecks[k]!.pass, passed, of: finishedRuns.length, change: checkChange(beforeChecks[k]!.pass, passed, finishedRuns.length), notes };
    });
    /* the judge is asked only where no check moved and there is something to weigh: it costs a model call */
    const moved = base.checks.some(k => k.change === 'broke' || k.change === 'fixed' || k.change === 'flaky');
    if (cfg.judge && firstDone && !moved && textOf(firstDone.output) !== before.text) {
      try { base.judge = await cfg.judge({ id: rec.id, input: rec.input, before: before.text, after: textOf(firstDone.output) }); }
      catch (e) { base.judge = { winner: 'tie', why: 'The judge failed: ' + (e instanceof Error ? e.message : String(e)) }; }
    }
    Object.assign(base, decide(base, mode));
    cases[i] = base;
    o.onCase?.(base, ++done, o.tapes.length);
  };

  /* a small pool: the cases are independent, the model is the slow part */
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(o.concurrency ?? DEFAULT_CONCURRENCY, o.tapes.length)) }, async () => {
    while (next < o.tapes.length) { const i = next++; await one(o.tapes[i]!, i); }
  });
  await Promise.all(workers);

  const ran = cases.filter(c => c.runs.length);
  const verdicts: Totals['verdicts'] = {};
  for (const c of cases) verdicts[c.verdict] = (verdicts[c.verdict] ?? 0) + 1;
  const allPriced = (xs: Array<number | null>): xs is number[] => xs.length > 0 && xs.every(x => x !== null);
  const beforeUsd = ran.map(c => c.before.usd), afterUsd = ran.map(c => (c.runs.every(r => r.usd !== null) ? c.runs.reduce((n, r) => n + r.usd!, 0) / c.runs.length : null));
  const report: Report = {
    v: 1, tool: 'fennec-evals', at: new Date(now()).toISOString(), agent: o.tapes[0]?.agent ?? null, mode, variant: o.variant ?? null, repeat, maxUsd: cap, checks: checks.map(c => c.name),
    totals: {
      tapes: cases.length, verdicts,
      usdBefore: allPriced(beforeUsd) ? beforeUsd.reduce((a, b) => a + b, 0) : null,
      usdAfter: allPriced(afterUsd) ? afterUsd.reduce((a, b) => a + b, 0) : null,
      spent: mode === 'exact' ? 0 : pricedRuns === ran.reduce((n, c) => n + c.runs.length, 0) && pricedRuns > 0 ? spent : null,
      usageAfter: ran.reduce((u, c) => c.runs.reduce((x, r) => addUsage(x, r.usage), u), NO_USAGE),
    },
    cases,
  };
  if (variant?.note) report.note = variant.note;
  return report;
}

/** worth failing a build over: something got worse, a turn failed, or an exact replay met a request that is not the recorded one */
export const failed = (r: Report): boolean => !!(r.totals.verdicts.worse || r.totals.verdicts.error || r.totals.verdicts.mismatch);
