/**
 * The whole loop, start to end, with no API key:
 *   1. record five turns of the agent with its baseline prompt
 *   2. replay them against the candidate prompt
 *   3. write the report
 * Run: npm run example
 */
import { join } from 'node:path';
import { failed, loadTapes, record, runEvals, saveTape, tapeFileName, writeReport } from '../../src/index.ts';
import { BASELINE_PROMPT, scriptedModel, supportTurn, tools, type Ticket } from './agent.ts';
import config from './fennec.config.ts';

const here = import.meta.dirname;
const tickets: Array<{ ticket: Ticket; mustMention?: string }> = [
  { ticket: { customer: 'Ada', message: 'Where is my order #1042?' }, mustMention: 'shipped' },
  { ticket: { customer: 'Ben', message: 'I want a refund for order #1038.' } },
  { ticket: { customer: 'Cleo', message: 'Can I change the delivery address for #1051?' } },
  { ticket: { customer: 'Dev', message: 'What are your opening hours?' }, mustMention: 'open' },
  { ticket: { customer: 'Eli', message: 'Thanks, order #1042 arrived!' } },
];

/* 1. record. In your own agent this wraps the turn in production; here it runs five made-up tickets */
for (const [i, t] of tickets.entries()) {
  const { tape } = await record(supportTurn(BASELINE_PROMPT), t.ticket, { model: scriptedModel, tool: tools }, {
    agent: 'support-desk', id: 'ticket-' + (i + 1) + '-' + t.ticket.customer.toLowerCase(), prices: config.prices,
    ...(t.mustMention ? { meta: { mustMention: t.mustMention } } : {}),
  });
  saveTape(tape, join(here, 'tapes', tapeFileName(tape)));
}

/* 2. replay against the candidate, 3. report */
const report = await runEvals(config, { tapes: loadTapes(join(here, 'tapes')) });
const page = writeReport(report, join(here, 'runs', 'latest'));
for (const c of report.cases) console.log(c.verdict.padEnd(8), c.id.padEnd(18), c.why);
console.log('\nReport: ' + page);
console.log(failed(report) ? 'Something got worse: in CI this run would fail.' : 'Nothing got worse.');
