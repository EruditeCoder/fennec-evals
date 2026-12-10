/**
 * A tape: one turn of an agent, recorded. What it was given, every model call it made (request and reply), every tool call it made
 * (input and result), and what it returned. A tape is plain JSON, so it can be read, diffed and kept.
 *
 * A tape holds whatever the agent saw: prompts, customer data, tool results. Treat a folder of tapes as you treat a database dump.
 * `saveTape` refuses a tape that carries something shaped like a credential (see `findSecrets`).
 */
import { gunzipSync, gzipSync } from 'node:zlib';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { digest } from './canonical.ts';
import type { Usage } from './usage.ts';

export const TAPE_VERSION = 1;

export interface ModelCall {
  /** the order steps STARTED within the turn, shared with tool calls */
  seq: number;
  /** a name the agent gave this call ("planner", "reviewer"), when it has more than one kind */
  label?: string;
  request: unknown;
  /** the digest of `request`: how an exact replay knows a request is the recorded one */
  digest: string;
  reply: unknown | null;
  error?: string;
  model: string | null;
  usage: Usage | null;
  usd: number | null;
  ms: number;
}

export interface ToolCall {
  seq: number;
  name: string;
  input: unknown;
  /** the digest of [name, input]: how a replay finds the recorded result for a call */
  digest: string;
  result: unknown;
  error?: string;
  ms: number;
  /** on a replayed tape only: where the result came from. "tape" is the recording; anything else is said in the report */
  served?: 'tape' | 'nearest' | 'fallback';
}

export interface Tape {
  v: typeof TAPE_VERSION;
  id: string;
  /** which agent this is a turn of */
  agent: string;
  /** the sort of turn ("daily", "reply"), when the agent has more than one */
  kind?: string;
  /** when the turn started, ISO 8601 */
  at: string;
  ms: number;
  input: unknown;
  output: unknown;
  /** set when the turn threw */
  error?: string;
  calls: ModelCall[];
  tools: ToolCall[];
  /** dollars for the calls of the turn that got a reply; null when one of those had no price */
  usd: number | null;
  meta?: Record<string, unknown>;
}

export const toolDigest = (name: string, input: unknown): string => digest([name, input ?? null]);

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** why a value is not a usable tape; empty when it is one */
export function tapeProblems(t: unknown): string[] {
  const out: string[] = [];
  const o = t as Partial<Tape> | null;
  if (!o || typeof o !== 'object') return ['not an object'];
  if (o.v !== TAPE_VERSION) out.push('v is ' + JSON.stringify(o.v) + ', this version reads ' + TAPE_VERSION);
  if (typeof o.id !== 'string' || !o.id) out.push('id is missing');
  if (typeof o.agent !== 'string' || !o.agent) out.push('agent is missing');
  if (typeof o.at !== 'string' || Number.isNaN(Date.parse(o.at))) out.push('at is not a date');
  if (!Array.isArray(o.calls)) out.push('calls is not a list');
  if (!Array.isArray(o.tools)) out.push('tools is not a list');
  if (out.length) return out;
  /* each entry is read only once it is known to be an object, and its seq only once it is known to be a whole number (the schema
     does not require a seq, so an absent one is no problem) */
  const seen = new Set<number>();
  const seqOk = (c: Record<string, unknown>, where: string): boolean => {
    if (c.seq === undefined) return true;
    if (!Number.isInteger(c.seq) || (c.seq as number) < 0) { out.push(where + ': seq is not a whole number'); return false; }
    if (seen.has(c.seq as number)) out.push('seq ' + c.seq + ' is used twice');
    seen.add(c.seq as number);
    return true;
  };
  o.calls!.forEach((c: unknown, i) => {
    if (!isRecord(c)) { out.push('calls[' + i + '] is not an object'); return; }
    if (!seqOk(c, 'calls[' + i + ']')) return;
    if (c.digest !== digest(c.request)) out.push('model call ' + c.seq + ': the digest is not the digest of its request');
    if (c.reply == null && !c.error) out.push('model call ' + c.seq + ': no reply and no error');
  });
  o.tools!.forEach((c: unknown, i) => {
    if (!isRecord(c)) { out.push('tools[' + i + '] is not an object'); return; }
    if (!seqOk(c, 'tools[' + i + ']')) return;
    if (typeof c.name !== 'string' || !c.name) out.push('tool call ' + c.seq + ': no name');
    else if (c.digest !== toolDigest(c.name, c.input)) out.push('tool call ' + c.seq + ' (' + c.name + '): the digest is not the digest of its name and input');
  });
  return out;
}

/* Shapes that are almost always a live credential. Written as patterns, never as examples, so this file never looks like a leak. */
const SECRET_SHAPES: Array<[string, RegExp]> = [
  ['an API key (sk- prefix)', /\bsk-[A-Za-z0-9_-]{20,}/],
  ['a bearer token', /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/],
  ['an authorization header', /"?authorization"?\s*[:=]\s*"?[A-Za-z]+\s+[A-Za-z0-9._~+/-]{16,}/i],
  ['a JSON web token', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['a private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['a GitHub token', /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ['a GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{40,}/],
  ['a Stripe-style secret key', /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/],
  ['a Google API key', /\bAIza[A-Za-z0-9_-]{35}/],
  ['an AWS access key id', /\bAKIA[0-9A-Z]{16}\b/],
  ['a Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
];

/** where a value carries something shaped like a credential. Each entry names the place and the shape, never the value */
export function findSecrets(v: unknown, path = ''): string[] {
  if (typeof v === 'string') {
    const hit = SECRET_SHAPES.find(([, re]) => re.test(v));
    return hit ? [(path || '(the value)') + ': ' + hit[0]] : [];
  }
  if (Array.isArray(v)) return v.flatMap((x, i) => findSecrets(x, path + '[' + i + ']'));
  if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => findSecrets(x, path ? path + '.' + k : k));
  return [];
}

/** a copy of a tape with every string passed through `fn` (to mask names, emails or anything else before a tape is kept) */
export function redact(t: Tape, fn: (s: string, path: string) => string): Tape {
  const walk = (v: unknown, path: string): unknown =>
    typeof v === 'string' ? fn(v, path)
      : Array.isArray(v) ? v.map((x, i) => walk(x, path + '[' + i + ']'))
        : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, path ? path + '.' + k : k)]))
          : v;
  const out = { ...t, input: walk(t.input, 'input'), output: walk(t.output, 'output'), meta: walk(t.meta, 'meta') as Tape['meta'] };
  out.calls = t.calls.map((c, i) => { const request = walk(c.request, 'calls[' + i + '].request'); return { ...c, request, digest: digest(request), reply: walk(c.reply, 'calls[' + i + '].reply') }; });
  out.tools = t.tools.map((c, i) => { const input = walk(c.input, 'tools[' + i + '].input'); return { ...c, input, digest: toolDigest(c.name, input), result: walk(c.result, 'tools[' + i + '].result') }; });
  return out;
}

export class SecretInTape extends Error {
  readonly places: string[];
  constructor(id: string, places: string[]) {
    super('Tape ' + id + ' was not saved: it carries ' + places.length + ' value' + (places.length === 1 ? '' : 's') + ' shaped like a credential (' + places.slice(0, 3).join('; ') + (places.length > 3 ? '; ...' : '') + '). Mask them with redact(), or pass allowSecrets if they are not real.');
    this.places = places;
  }
}

const isGz = (file: string): boolean => file.endsWith('.gz');

/** writes a tape as JSON (gzipped when the name ends in .gz). Refuses a tape with problems, or one that carries a credential shape */
export function saveTape(t: Tape, file: string, o: { allowSecrets?: boolean } = {}): void {
  const problems = tapeProblems(t);
  if (problems.length) throw new Error('Tape ' + (t?.id ?? '?') + ' was not saved: ' + problems.join('; '));
  if (!o.allowSecrets) {
    const places = findSecrets(t);
    if (places.length) throw new SecretInTape(t.id, places);
  }
  mkdirSync(dirname(file), { recursive: true });
  const json = JSON.stringify(t);
  writeFileSync(file, isGz(file) ? gzipSync(json) : json);
}

export function loadTape(file: string): Tape {
  const raw = readFileSync(file);
  const t = JSON.parse(isGz(file) ? gunzipSync(raw).toString('utf8') : raw.toString('utf8')) as Tape;
  const problems = tapeProblems(t);
  if (problems.length) throw new Error(file + ' is not a usable tape: ' + problems.join('; '));
  return t;
}

export const tapeFileName = (t: Tape): string => t.id.replace(/[^A-Za-z0-9._-]+/g, '_') + '.tape.json';

/** every tape in a folder (and the folders under it), oldest first */
export function loadTapes(dir: string): Tape[] {
  const out: Tape[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tape\.json(\.gz)?$/.test(name)) out.push(loadTape(p));
    }
  };
  walk(dir);
  return out.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}
