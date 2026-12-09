/**
 * Recording. An agent's turn is a function of its input and two ports: one that calls a model, one that runs a tool. Wrap the ports
 * and every call lands on a tape, in the order it started. Recording only reads: a request, a reply and a tool result pass through
 * unchanged.
 */
import { randomUUID } from 'node:crypto';
import { digest } from './canonical.ts';
import { TAPE_VERSION, toolDigest, type ModelCall, type Tape, type ToolCall } from './tape.ts';
import { costOf, readModel, readUsage, type Prices, type Usage } from './usage.ts';

/** one model call: the request body your provider takes, the reply body it gives. `label` names the call when a turn makes several kinds */
export type ModelPort = (request: any, label?: string) => Promise<any>;
/** one tool call */
export type ToolPort = (name: string, input: any) => Promise<any>;
export interface Ports { model: ModelPort; tool: ToolPort }
/** an agent's turn: everything it does to the outside world goes through the two ports */
export type Turn<I = any, O = any> = (input: I, ports: Ports) => Promise<O>;

export interface RecordOptions {
  agent: string;
  kind?: string;
  id?: string;
  meta?: Record<string, unknown>;
  /** dollars per million tokens by model; without it a tape carries tokens and no cost */
  prices?: Prices;
  /** reads tokens from a reply, for a provider whose reply is neither the Anthropic nor the OpenAI shape */
  usageOf?: (reply: unknown, request: unknown) => Usage | null;
  /** every call costs nothing (an exact replay serves replies from a tape) */
  free?: boolean;
  now?: () => number;
}

/** a JSON copy: what was sent is kept as it was when sent, whatever the agent does to the object afterwards */
export const copy = <T>(v: T): T => (v === undefined ? (null as T) : JSON.parse(JSON.stringify(v)));
const words = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 2000);

export interface Recorder {
  ports: Ports;
  /** the calls recorded so far, appended to as the turn runs (a call is listed from the moment it starts) */
  readonly calls: ModelCall[];
  readonly tools: ToolCall[];
  /** closes the tape. Give the turn's input and what it returned, or the error it threw */
  finish(input: unknown, output: unknown, error?: unknown): Tape;
}

export function recorder(live: Ports, o: RecordOptions): Recorder {
  const now = o.now ?? Date.now;
  const started = now();
  const calls: ModelCall[] = [], tools: ToolCall[] = [];
  let seq = 0;

  const model: ModelPort = async (request, label) => {
    const c: ModelCall = { seq: seq++, request: copy(request), digest: '', reply: null, model: null, usage: null, usd: null, ms: 0 };
    c.digest = digest(c.request);
    if (label) c.label = label;
    calls.push(c);
    const t0 = now();
    try {
      const reply = await live.model(request, label);
      c.reply = copy(reply);
      c.model = readModel(c.request, c.reply);
      c.usage = o.usageOf ? o.usageOf(c.reply, c.request) : readUsage(c.reply);
      c.usd = o.free ? 0 : costOf(c.model, c.usage, o.prices);
      return reply;
    } catch (e) {
      c.error = words(e);
      c.model = readModel(c.request, null);
      throw e;
    } finally {
      c.ms = now() - t0;
    }
  };

  const tool: ToolPort = async (name, input) => {
    const c: ToolCall = { seq: seq++, name, input: copy(input), digest: '', result: null, ms: 0 };
    c.digest = toolDigest(name, c.input);
    tools.push(c);
    const t0 = now();
    try {
      const result = await live.tool(name, input);
      c.result = copy(result);
      return result;
    } catch (e) {
      c.error = words(e);
      throw e;
    } finally {
      c.ms = now() - t0;
    }
  };

  return {
    ports: { model, tool },
    calls, tools,
    finish(input, output, error) {
      /* a call that failed got no reply and has nothing to price: the turn's cost is that of the calls that came back */
      const usd = calls.every(c => c.usd !== null || c.error !== undefined) ? calls.reduce((n, c) => n + (c.usd ?? 0), 0) : null;
      const t: Tape = { v: TAPE_VERSION, id: o.id ?? randomUUID(), agent: o.agent, at: new Date(started).toISOString(), ms: now() - started, input: copy(input), output: copy(output), calls, tools, usd };
      if (o.kind) t.kind = o.kind;
      if (error !== undefined) t.error = words(error);
      if (o.meta) t.meta = copy(o.meta);
      return t;
    },
  };
}

/**
 * Runs one turn and returns its tape. A turn that throws still gives a tape (its `error` set), and the error is handed back as
 * `threw` and never thrown from here: the record of a failed turn is the one you most want to keep.
 */
export async function record<I, O>(turn: Turn<I, O>, input: I, live: Ports, o: RecordOptions): Promise<{ tape: Tape; output?: O; threw?: unknown }> {
  const r = recorder(live, o);
  try {
    const output = await turn(input, r.ports);
    return { tape: r.finish(input, output), output };
  } catch (e) {
    return { tape: r.finish(input, null, e), threw: e };
  }
}
