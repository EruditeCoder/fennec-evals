/**
 * A small support agent for a made-up shop, to show the whole loop with no API key: its "model" is a script that follows the rules
 * it finds in its system prompt, so every run is free and gives the same answer each time. Swap `scriptedModel` for a real model
 * call and nothing else here changes.
 */
import type { ModelPort, ToolPort, Turn } from '../../src/index.ts';

export interface Ticket { customer: string; message: string }

export const BASELINE_PROMPT = 'You are the support desk for the Example Shop. Be kind and exact.';
/* The change being tried: one new rule. It fixes refunds promised blind, and (see the report) it breaks a question about opening hours. */
export const CANDIDATE_PROMPT = BASELINE_PROMPT + ' Always look up the order before you answer.';

const ORDERS: Record<string, { status: string; delivered_days_ago: number | null }> = {
  '1038': { status: 'delivered', delivered_days_ago: 45 },
  '1042': { status: 'shipped', delivered_days_ago: null },
  '1051': { status: 'packing', delivered_days_ago: null },
};

/** the shop's real tools. Both only read */
export const tools: ToolPort = async (name, input) => {
  if (name === 'lookup_order') return ORDERS[String(input.order)] ?? { status: 'unknown', delivered_days_ago: null };
  if (name === 'store_hours') return { open: '9:00', close: '18:00', days: 'Monday to Saturday' };
  throw new Error('no tool named ' + name);
};

interface Block { type: 'text' | 'tool_use' | 'tool_result'; text?: string; id?: string; name?: string; input?: Record<string, unknown>; content?: string }
interface Message { role: 'user' | 'assistant'; content: string | Block[] }
interface Request { model: string; system: string; messages: Message[] }

const sizeOf = (v: unknown): number => Math.ceil(JSON.stringify(v).length / 4);

/** the stand-in model: reads the prompt's rules and the conversation, and decides the next step the way a model would */
export const scriptedModel: ModelPort = async (request: Request) => {
  const first = request.messages[0]!.content as string;
  const results = request.messages.flatMap(m => (Array.isArray(m.content) ? m.content : [])).filter(b => b.type === 'tool_result');
  const order = /#(\d{4})/.exec(first)?.[1];
  const mustLookUp = /always look up the order/i.test(request.system);
  const wants = /refund/i.test(first) ? 'refund' : /where is/i.test(first) ? 'tracking' : /address/i.test(first) ? 'address' : /hours|open/i.test(first) ? 'hours' : 'other';

  const say = (text: string) => ({ model: request.model, content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: sizeOf(request), output_tokens: sizeOf(text) } });
  const call = (name: string, input: Record<string, unknown>) => ({ model: request.model, content: [{ type: 'tool_use', id: 'call_' + (results.length + 1), name, input }], stop_reason: 'tool_use', usage: { input_tokens: sizeOf(request), output_tokens: 12 } });

  if (!results.length) {
    if (mustLookUp && !order) return say('Happy to help. Could you send me your order number first?');
    if (order && (mustLookUp || wants === 'tracking' || wants === 'address')) return call('lookup_order', { order });
    if (wants === 'hours') return call('store_hours', {});
    if (wants === 'refund') return say('I am sorry about that. A refund for order #' + order + ' has been started and will reach you in 5 days.');
    return say('Glad to hear it. Thank you for shopping with us.');
  }
  const found = JSON.parse(results[results.length - 1]!.content!) as Record<string, unknown>;
  if (wants === 'hours') return say('We are open ' + found.days + ', ' + found.open + ' to ' + found.close + '.');
  if (wants === 'tracking') return say('Order #' + order + ' is ' + found.status + '.');
  if (wants === 'address') return say(found.status === 'packing' ? 'Order #' + order + ' has not left yet, so the address can still be changed. What should it be?' : 'Order #' + order + ' is already ' + found.status + ', so the address can no longer be changed.');
  if (wants === 'refund') {
    const days = found.delivered_days_ago as number | null;
    return say(days !== null && days > 30 ? 'Order #' + order + ' arrived ' + days + ' days ago, which is past our 30 day refund window, so I cannot refund it.' : 'A refund for order #' + order + ' has been started and will reach you in 5 days.');
  }
  return say('Glad to hear order #' + order + ' is ' + found.status + '. Thank you for shopping with us.');
};

/** the agent's turn: the ordinary loop. Call the model, run the tools it asks for, stop when it answers in words */
export const supportTurn = (system: string): Turn<Ticket, string> => async (ticket, { model, tool }) => {
  const messages: Message[] = [{ role: 'user', content: ticket.message }];
  for (let step = 0; step < 6; step++) {
    const reply = await model({ model: 'scripted-1', system, messages });
    const blocks = reply.content as Block[];
    messages.push({ role: 'assistant', content: blocks });
    const asks = blocks.filter(b => b.type === 'tool_use');
    if (!asks.length) return blocks.map(b => b.text ?? '').join('');
    const answers: Block[] = [];
    for (const a of asks) answers.push({ type: 'tool_result', id: a.id!, content: JSON.stringify(await tool(a.name!, a.input)) });
    messages.push({ role: 'user', content: answers });
  }
  throw new Error('the agent did not finish in 6 steps');
};
