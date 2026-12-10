/**
 * Tokens and cost, read from a model reply.
 *
 * Two reply shapes are read without any setup: the Anthropic Messages shape (usage.input_tokens, cache_read_input_tokens, ...) and
 * the OpenAI chat completions shape (usage.prompt_tokens, prompt_tokens_details.cached_tokens, ...). Anything else: pass your own
 * `usageOf`. No price list ships with this package, because a price list goes stale: cost is shown only when you give prices.
 */

/** tokens for one call. `input` is the part of the prompt that was NOT read from a cache */
export interface Usage { input: number; output: number; cacheRead: number; cacheWrite: number }

/** dollars per million tokens. `cacheRead` and `cacheWrite`, when not given, are priced as `input` (see `costOf`) */
export interface Price { input: number; output: number; cacheRead?: number; cacheWrite?: number }
/** keyed by model id, or by a prefix of it ("claude-sonnet" prices every model whose id starts with it; the longest match wins) */
export type Prices = Record<string, Price>;

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export function readUsage(reply: unknown): Usage | null {
  const u = (reply as { usage?: Record<string, unknown> } | null)?.usage;
  if (!u || typeof u !== 'object') return null;
  if ('input_tokens' in u || 'output_tokens' in u) {
    return { input: num(u.input_tokens), output: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens) };
  }
  if ('prompt_tokens' in u || 'completion_tokens' in u) {
    const cached = num((u.prompt_tokens_details as Record<string, unknown> | undefined)?.cached_tokens);
    return { input: Math.max(0, num(u.prompt_tokens) - cached), output: num(u.completion_tokens), cacheRead: cached, cacheWrite: 0 };
  }
  return null;
}

/** the model a call used: what the reply says it was, else what the request asked for */
export function readModel(request: unknown, reply: unknown): string | null {
  const a = (reply as { model?: unknown } | null)?.model, b = (request as { model?: unknown } | null)?.model;
  return typeof a === 'string' ? a : typeof b === 'string' ? b : null;
}

/** dollars for one call, or null when no price covers the model (never a guess) */
export function costOf(model: string | null, usage: Usage | null, prices: Prices | undefined): number | null {
  if (!model || !usage || !prices) return null;
  const key = Object.keys(prices).filter(k => model.startsWith(k)).sort((a, b) => b.length - a.length)[0];
  if (key === undefined) return null;
  const p = prices[key]!;
  return (usage.input * p.input + usage.output * p.output + usage.cacheRead * (p.cacheRead ?? p.input) + usage.cacheWrite * (p.cacheWrite ?? p.input)) / 1_000_000;
}

export function addUsage(a: Usage, b: Usage | null | undefined): Usage {
  return b ? { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite } : a;
}
export const NO_USAGE: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
