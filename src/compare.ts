/**
 * Comparing a recorded turn with its replay: the same checks run on both, the outputs diffed line by line, the tool calls set side
 * by side. A check is a function of a tape, so it can read the output, the tool calls, the cost: anything the turn left behind.
 */
import { pretty } from './canonical.ts';
import type { Tape } from './tape.ts';

export interface CheckOutcome { pass: boolean; note?: string }
export interface Check {
  name: string;
  run: (t: Tape) => boolean | CheckOutcome | Promise<boolean | CheckOutcome>;
}

/** runs one check on one tape. A check that throws has failed, and says why */
export async function runCheck(c: Check, t: Tape): Promise<CheckOutcome> {
  try {
    const r = await c.run(t);
    return typeof r === 'boolean' ? { pass: r } : { pass: !!r.pass, ...(r.note ? { note: String(r.note) } : {}) };
  } catch (e) {
    return { pass: false, note: 'the check threw: ' + (e instanceof Error ? e.message : String(e)) };
  }
}

/** what a turn returned, as text a person can read and a diff can split: a string as it is, anything else as indented JSON */
export function textOf(output: unknown): string {
  if (output === null || output === undefined) return '';
  return typeof output === 'string' ? output : pretty(output);
}

export interface DiffLine { t: ' ' | '-' | '+'; s: string }

/** a line diff. Small inputs get the shortest edit; very large ones keep their common start and end and replace the middle whole */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before === '' ? [] : before.split('\n'), b = after === '' ? [] : after.split('\n');
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const am = a.slice(head, a.length - tail), bm = b.slice(head, b.length - tail);
  const out: DiffLine[] = a.slice(0, head).map(s => ({ t: ' ' as const, s }));
  if (am.length * bm.length > 4_000_000) {
    out.push(...am.map(s => ({ t: '-' as const, s })), ...bm.map(s => ({ t: '+' as const, s })));
  } else {
    /* longest common subsequence, filled from the end so the walk below reads it forwards */
    const w = bm.length + 1, lcs = new Uint32Array((am.length + 1) * w);
    for (let i = am.length - 1; i >= 0; i--) for (let j = bm.length - 1; j >= 0; j--) {
      lcs[i * w + j] = am[i] === bm[j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
    }
    let i = 0, j = 0;
    while (i < am.length && j < bm.length) {
      if (am[i] === bm[j]) { out.push({ t: ' ', s: am[i]! }); i++; j++; }
      else if (lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!) out.push({ t: '-', s: am[i++]! });
      else out.push({ t: '+', s: bm[j++]! });
    }
    while (i < am.length) out.push({ t: '-', s: am[i++]! });
    while (j < bm.length) out.push({ t: '+', s: bm[j++]! });
  }
  out.push(...a.slice(a.length - tail).map(s => ({ t: ' ' as const, s })));
  return out;
}

export interface PathStep { name: string; input: string; served?: 'tape' | 'nearest' | 'fallback'; error?: boolean }

const short = (v: unknown, max = 160): string => {
  const s = typeof v === 'string' ? v : JSON.stringify(v ?? null);
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
};

/** the tool calls of a turn in order: the path it took through its tools */
export function toolPath(t: Tape): PathStep[] {
  return [...t.tools].sort((a, b) => a.seq - b.seq).map(c => ({ name: c.name, input: short(c.input), ...(c.served && c.served !== 'tape' ? { served: c.served } : {}), ...(c.error ? { error: true } : {}) }));
}

/** the first step at which two paths part, or -1 when they are the same path */
export function pathsPart(a: PathStep[], b: PathStep[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (!a[i] || !b[i] || a[i]!.name !== b[i]!.name || a[i]!.input !== b[i]!.input) return i;
  }
  return -1;
}

/** what became of one check across the replays of one tape */
export type CheckChange = 'fixed' | 'broke' | 'pass' | 'fail' | 'flaky';
export interface CheckReport {
  name: string;
  before: boolean;
  /** how many of the replays that finished passed it */
  passed: number;
  of: number;
  change: CheckChange;
  /** the notes the check gave, one per distinct note (the recorded turn's first) */
  notes: string[];
}

export function checkChange(before: boolean, passed: number, of: number): CheckChange {
  if (of === 0) return before ? 'pass' : 'fail';
  if (passed === of) return before ? 'pass' : 'fixed';
  if (passed === 0) return before ? 'broke' : 'fail';
  return 'flaky';
}
