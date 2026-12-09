/**
 * Canonical JSON and its digest: how two requests are told to be the same request.
 *
 * The rule: object keys sorted, keys whose value is undefined dropped, no whitespace; arrays in order with undefined written as
 * null; a non-finite number written as null. Anything JSON cannot hold (a function, a symbol, a bigint) is refused, never dropped.
 */
import { createHash } from 'node:crypto';

export function canonical(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return '[' + v.map(x => canonical(x)).join(',') + ']';
  switch (typeof v) {
    case 'string': case 'boolean': return JSON.stringify(v);
    case 'number': return Number.isFinite(v) ? JSON.stringify(v) : 'null';
    case 'object': {
      const o = v as Record<string, unknown>;
      return '{' + Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canonical(o[k])).join(',') + '}';
    }
    default: throw new TypeError('canonical: a ' + typeof v + ' has no canonical form');
  }
}

/** sha256 of the canonical form, hex */
export function digest(v: unknown): string {
  return createHash('sha256').update(canonical(v)).digest('hex');
}

/** canonical JSON again, indented, for people to read and for line diffs */
export function pretty(v: unknown): string {
  return JSON.stringify(JSON.parse(canonical(v)), null, 2);
}

export interface Difference { path: string; before: unknown; after: unknown }

/**
 * A difference cut down to what a person needs to see: two long strings (a system prompt of a hundred thousand characters with one
 * sentence changed) become the stretch around the first character that differs, and the path says which character that is. Anything
 * else long is cut to its start. A report carries these, never the whole values.
 */
export function excerpt(d: Difference, max = 320): Difference {
  if (typeof d.before === 'string' && typeof d.after === 'string') {
    if (d.before.length <= max && d.after.length <= max) return d;
    let p = 0;
    const n = Math.min(d.before.length, d.after.length);
    while (p < n && d.before[p] === d.after[p]) p++;
    const from = Math.max(0, p - 60);
    const cut = (s: string): string => (from > 0 ? '…' : '') + s.slice(from, from + max) + (s.length > from + max ? '…' : '');
    return { path: d.path + ' (character ' + (p + 1) + ')', before: cut(d.before), after: cut(d.after) };
  }
  const short = (v: unknown): unknown => {
    const s = typeof v === 'string' ? v : JSON.stringify(v ?? null);
    return s.length > max ? s.slice(0, max) + '…' : v;
  };
  return { path: d.path, before: short(d.before), after: short(d.after) };
}

/**
 * The first place two values differ, as a path a person can find ("messages[2].content"), or null when they are the same request.
 * This is what turns "the digest changed" into "the system prompt changed".
 */
export function firstDifference(before: unknown, after: unknown, path = ''): Difference | null {
  if (before === undefined) before = null;
  if (after === undefined) after = null;
  if (before === after) return null;
  const ba = Array.isArray(before), aa = Array.isArray(after);
  if (ba && aa) {
    const b = before as unknown[], a = after as unknown[];
    for (let i = 0; i < Math.min(b.length, a.length); i++) {
      const d = firstDifference(b[i], a[i], path + '[' + i + ']');
      if (d) return d;
    }
    if (b.length !== a.length) {
      const i = Math.min(b.length, a.length);
      return { path: path + '[' + i + ']', before: b[i] ?? null, after: a[i] ?? null };
    }
    return null;
  }
  if (!ba && !aa && before && after && typeof before === 'object' && typeof after === 'object') {
    const b = before as Record<string, unknown>, a = after as Record<string, unknown>;
    for (const k of [...new Set([...Object.keys(b), ...Object.keys(a)])].sort()) {
      const d = firstDifference(b[k], a[k], path ? path + '.' + k : k);
      if (d) return d;
    }
    return null;
  }
  return { path: path || '(the whole value)', before, after };
}
