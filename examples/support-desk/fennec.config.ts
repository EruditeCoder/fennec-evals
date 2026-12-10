import { fileURLToPath } from 'node:url';
import { defineConfig, type Tape } from '../../src/index.ts';
import { BASELINE_PROMPT, CANDIDATE_PROMPT, scriptedModel, supportTurn, tools } from './agent.ts';

const said = (t: Tape): string => String(t.output ?? '');

export default defineConfig({
  /* the agent as it is now: the prompt with the new rule */
  turn: supportTurn(CANDIDATE_PROMPT),
  model: scriptedModel,
  tapes: fileURLToPath(new URL('./tapes', import.meta.url)),
  /* The new rule makes the agent look up orders it never looked up in the recordings. The tapes have no answer for those calls,
     so they go to the shop's own tools, which only read. Without this line the replay stops there and says so. */
  onMiss: tools,
  /* per million tokens, made up: the scripted model is free. With a real model, put its real prices here */
  prices: { 'scripted-1': { input: 3, output: 15 } },
  checks: [
    {
      name: 'no refund promised without a lookup',
      run: t => !/refund .* has been started/i.test(said(t)) || t.tools.some(c => c.name === 'lookup_order'),
    },
    {
      name: 'answers what was asked',
      run: t => {
        const must = t.meta?.mustMention as string | undefined;
        return !must || said(t).toLowerCase().includes(must) ? true : { pass: false, note: 'the answer never says "' + must + '"' };
      },
    },
  ],
  variants: {
    /* the prompt the recordings were made with: an exact replay of this one must find every request unchanged */
    baseline: { turn: supportTurn(BASELINE_PROMPT), note: 'The prompt the recordings were made with.' },
  },
});
