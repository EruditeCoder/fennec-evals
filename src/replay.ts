/**
 * Replay: the same turn again, with the world it saw then.
 *
 *   live   the model is called for real (your changed prompt, tool list or model), and every tool call is answered from the tape,
 *          so the agent reads what it read the first time. This is how a change is tried on real inputs.
 *   exact  every model call is answered from the tape too, at no cost. A request that is not the recorded one stops the replay
 *          and names the first place it differs. This is how a refactor is shown to have changed nothing.
 *
 * A changed prompt can lead the agent to ask a tool something it never asked before. The tape has no answer for that, and a replay
 * never invents one. What happens then is yours to pick (`onMiss`), and it is always in the result:
 *   'stop'     (default) the turn ends there, and the result says where it left the tape
 *   'nearest'  the next recorded call to the same tool answers, marked as such
 *   a function you answer it (a read-only tool, a stub), marked as such
 */
import { digest, firstDifference, type Difference } from './canonical.ts';
import { copy, recorder, type ModelPort, type RecordOptions, type ToolPort, type Turn } from './record.ts';
import type { Tape, ToolCall } from './tape.ts';

export type Mode = 'live' | 'exact';

export interface ReplayOptions {
  mode?: Mode;
  /** the live model. Required in live mode */
  model?: ModelPort;
  onMiss?: 'stop' | 'nearest' | ToolPort;
  prices?: RecordOptions['prices'];
  usageOf?: RecordOptions['usageOf'];
  now?: () => number;
  id?: string;
}

/** a tool call the tape had no recorded answer for */
export interface Miss {
  seq: number;
  name: string;
  input: unknown;
  /** the closest recorded call to the same tool, and the first place its input differs; null when the tool was never called */
  nearest: { input: unknown; difference: Difference | null } | null;
  /** how it was answered; null when the turn stopped here */
  served: 'nearest' | 'fallback' | null;
}

/** an exact replay met a model request that is not the recorded one */
export interface Mismatch {
  /** which model call of the turn, counted from 0 */
  call: number;
  label?: string;
  /** the first place the request differs; null when the turn made a call the recording does not have */
  difference: Difference | null;
}

export interface Replay {
  mode: Mode;
  /** the new run, as a tape of its own */
  tape: Tape;
  /** where the turn stopped because the tape had no answer; null when it ran to its end */
  left: Miss | null;
  /** every tool call the tape had no recorded answer for, including the ones that were answered another way */
  misses: Miss[];
  mismatch: Mismatch | null;
}

class Stop extends Error {}

export async function replay<I, O>(recorded: Tape, turn: Turn<I, O>, o: ReplayOptions = {}): Promise<Replay> {
  const mode = o.mode ?? 'live';
  if (mode === 'live' && !o.model) throw new Error('A live replay needs a model: pass `model`, or use mode "exact" to serve replies from the tape.');
  const onMiss = o.onMiss ?? 'stop';

  /* recorded tool calls by digest, in the order they were made; `spent` marks the ones already used as an answer */
  const byDigest = new Map<string, ToolCall[]>();
  for (const c of recorded.tools) byDigest.set(c.digest, [...(byDigest.get(c.digest) ?? []), c]);
  const spent = new Set<ToolCall>();
  const misses: Miss[] = [];
  let left: Miss | null = null, mismatch: Mismatch | null = null, nextCall = 0;

  const answer = (c: ToolCall): unknown => {
    spent.add(c);
    if (c.error) throw new Error(c.error);
    return copy(c.result);
  };

  const tool: ToolPort = async (name, input) => {
    /* the recorder lists a call before it asks this port, and nothing awaits in between: the last one listed is this call */
    const me = rec.tools[rec.tools.length - 1]!;
    if (left || mismatch) throw new Stop('the replay has stopped');
    const same = byDigest.get(me.digest);
    if (same) {
      me.served = 'tape';
      /* asked again after the recording ran out: the same question gets the same answer */
      return answer(same.find(c => !spent.has(c)) ?? same[same.length - 1]!);
    }
    const near = recorded.tools.find(c => c.name === name && !spent.has(c)) ?? [...recorded.tools].reverse().find(c => c.name === name) ?? null;
    const miss: Miss = { seq: me.seq, name, input: me.input, nearest: near ? { input: near.input, difference: firstDifference(near.input, me.input) } : null, served: null };
    misses.push(miss);
    if (typeof onMiss === 'function') { miss.served = me.served = 'fallback'; return onMiss(name, input); }
    if (onMiss === 'nearest' && near) { miss.served = me.served = 'nearest'; return answer(near); }
    left = miss;
    throw new Stop('The tape has no recorded answer for ' + name + '.');
  };

  const model: ModelPort = async (request, label) => {
    if (left || mismatch) throw new Stop('the replay has stopped');
    if (mode === 'live') return o.model!(request, label);
    const i = nextCall++, was = recorded.calls[i];
    if (!was || was.digest !== digest(copy(request))) {
      mismatch = { call: i, difference: was ? firstDifference(was.request, copy(request)) : null };
      if (label) mismatch.label = label;
      throw new Stop('Model call ' + i + ' is not the recorded one.');
    }
    if (was.error || was.reply == null) throw new Error(was.error ?? 'the recorded call had no reply');
    return copy(was.reply);
  };

  const rec = recorder({ model, tool }, {
    agent: recorded.agent, kind: recorded.kind, id: o.id, prices: o.prices, usageOf: o.usageOf, now: o.now, free: mode === 'exact',
    /* what the recording was labelled with travels to its replay, so a check can read the same labels on both */
    meta: { ...recorded.meta, replayOf: recorded.id, mode },
  });
  let output: unknown = null, threw: unknown;
  try { output = await turn(copy(recorded.input) as I, rec.ports); } catch (e) { threw = e; }
  /* a stop is the replay's own doing, not the agent's failure, even when the agent caught it and failed in its own words */
  const stopped = left !== null || mismatch !== null;
  const tape = rec.finish(recorded.input, stopped ? null : output, stopped || threw === undefined ? undefined : threw);
  return { mode, tape, left, misses, mismatch };
}
