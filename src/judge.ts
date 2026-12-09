/**
 * A blind judge for the cases no check decides: it is shown the turn's input and two answers, named A and B, and never told which
 * is the recording. Which answer is A is fixed by the case's id, so a run can be repeated and a model's taste for "the first one"
 * cannot favour one side across a batch.
 *
 * Use a judge from a different model family than the agent's: a model tends to prefer its own writing. A judge is evidence, and
 * a check is proof: when a check can decide something, write the check.
 */
import { digest, pretty } from './canonical.ts';

export interface JudgeCase { id: string; input: unknown; before: string; after: string }
export interface JudgeResult { winner: 'before' | 'after' | 'tie'; why: string }
export type Judge = (c: JudgeCase) => Promise<JudgeResult>;

/** which answer is shown first: true when the recording is A */
export const beforeIsA = (id: string): boolean => parseInt(digest(id).slice(0, 2), 16) % 2 === 0;

export function judgePrompt(rubric: string, c: JudgeCase): string {
  const a = beforeIsA(c.id) ? c.before : c.after, b = beforeIsA(c.id) ? c.after : c.before;
  return [
    'You are judging two answers to the same task. Judge only by the rubric.',
    '', 'RUBRIC', rubric.trim(),
    '', 'THE TASK THE AGENT WAS GIVEN', typeof c.input === 'string' ? c.input : pretty(c.input),
    '', 'ANSWER A', a,
    '', 'ANSWER B', b,
    '', 'Reply with one word on the first line: A, B or TIE. Then one sentence saying why.',
  ].join('\n');
}

/** reads a judge's reply. A reply that names no side is a tie, and says it could not be read */
export function readVerdict(reply: string, c: JudgeCase): JudgeResult {
  const lines = reply.trim().split('\n').map(l => l.trim()).filter(Boolean);
  const first = (lines[0] ?? '').replace(/[^A-Za-z]/g, '').toUpperCase();
  const why = lines.slice(1).join(' ').slice(0, 600);
  if (first === 'TIE') return { winner: 'tie', why };
  if (first === 'A' || first === 'B') return { winner: (first === 'A') === beforeIsA(c.id) ? 'before' : 'after', why };
  return { winner: 'tie', why: 'The judge did not name a side: ' + reply.trim().slice(0, 200) };
}

/** a judge from any function that sends a prompt to a model and returns its text */
export function blindJudge(o: { ask: (prompt: string) => Promise<string>; rubric: string }): Judge {
  return async c => readVerdict(await o.ask(judgePrompt(o.rubric, c)), c);
}
