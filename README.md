# fennec-evals

Replay your AI agent's recorded turns against a changed prompt, tool or model, and see what got better and what got worse.

![A report: five recorded turns replayed against a changed prompt. One is worse, one better, one changed, two the same.](docs/report.png)

## Why

You change one line of a prompt. Did the agent get better? The honest way to know is to give the new prompt the inputs the old one
really got, which are long gone: yesterday's tool results, last week's customer, the state of a database at 9:14 on Tuesday. So you
try three inputs by hand, it looks fine, and you ship. A week later something that used to work does not.

fennec-evals keeps those inputs. It records each turn your agent takes as a **tape**: what it was given, every model call, every
tool call and its result, and what it returned. Later it runs the turn again with the agent as it is now. The model is called for
real, and every tool call is answered from the tape, so the agent reads exactly what it read the first time. Then it sets the two
runs side by side.

- **The same checks run on both**, so you see what a change fixed and what it broke.
- **The outputs are diffed** and the tool calls are set side by side, with the step where they part.
- **A model answers differently each time**, so each tape can be replayed several times and every figure says how many passed.
- **A spend cap is kept**, between turns and inside one, and what it left out is named.
- **One HTML file** holds the report. It opens from disk and reads on a phone.

No service, no account, no runtime dependencies. Your tapes stay on your machine.

## Try it in a minute

```sh
git clone <this repository>
cd fennec-evals
npm install
npm run example
```

The example is a small support agent whose "model" is a script, so it needs no API key and costs nothing. It records five turns
with one prompt, replays them against a prompt with one new rule ("Always look up the order before you answer"), and writes
`examples/support-desk/runs/latest/report.html`. The new rule stops a refund being promised blind. It also breaks a question about
opening hours, which no one would have tried by hand.

## Use it with your agent

Requires Node 24 or later.

```sh
npm install fennec-evals
```

### 1. Give your turn two ports

A turn is a function of its input and two ports: one calls the model, one runs a tool. Everything the agent does to the outside
world goes through them. Most agents are one small step from this shape already.

```ts
import type { Turn } from 'fennec-evals';

export const turn: Turn<Ticket, string> = async (ticket, { model, tool }) => {
  const messages = [{ role: 'user', content: ticket.message }];
  for (;;) {
    const reply = await model({ model: MODEL, system: PROMPT, tools: TOOLS, messages, max_tokens: 1024 });
    messages.push({ role: 'assistant', content: reply.content });
    const asks = reply.content.filter(block => block.type === 'tool_use');
    if (!asks.length) return reply.content.map(block => block.text ?? '').join('');
    const results = [];
    for (const ask of asks) {
      results.push({ type: 'tool_result', tool_use_id: ask.id, content: JSON.stringify(await tool(ask.name, ask.input)) });
    }
    messages.push({ role: 'user', content: results });
  }
};
```

`model` takes the request body your provider takes and returns its reply body, untouched: `request => anthropic.messages.create(request)`,
`request => openai.chat.completions.create(request)`, or your own gateway. `tool` takes a name and an input.

### 2. Record

Wrap the turn where it runs. Recording only reads: requests, replies and results pass through unchanged.

```ts
import { record, saveTape, tapeFileName } from 'fennec-evals';

const { tape, output, threw } = await record(turn, ticket, { model: callModel, tool: runTool }, { agent: 'support-desk' });
saveTape(tape, 'tapes/' + tapeFileName(tape));
if (threw) throw threw;
```

A turn that throws still leaves a tape, with the error on it.

### 3. Say what good looks like

`fennec.config.ts`, beside your code (`npx fennec-evals init` writes a starter):

```ts
import { defineConfig } from 'fennec-evals';
import { turn } from './agent.ts';

export default defineConfig({
  turn,                                   // the agent as it is now
  model: callModel,
  prices: { 'your-model-id': { input: 3, output: 15, cacheRead: 0.3 } },   // dollars per million tokens: your model's own prices
  checks: [
    { name: 'no refund promised without a lookup',
      run: tape => !/refund has been started/i.test(String(tape.output)) || tape.tools.some(call => call.name === 'lookup_order') },
  ],
});
```

A check is a function of a tape, so it can read the output, the tool calls, the cost: anything the turn left behind. It returns
`true`, `false`, or `{ pass, note }`.

### 4. Change something, then run

```sh
npx fennec-evals run                      # every tape, once
npx fennec-evals run --repeat 3           # three replays of each: a model is not the same twice
npx fennec-evals run --max-usd 2          # never spend more than two dollars
npx fennec-evals run --only refund        # only tapes whose id or kind contains "refund"
npx fennec-evals run --exact              # no model at all: see below
```

It prints a line per turn, writes `runs/<time>/report.html`, and exits 1 when something got worse, so it can gate a build.

## What the verdicts mean

| Verdict | Meaning |
|---|---|
| worse | A check that passed in the recording fails now, in every replay or in some. |
| better | A check that failed in the recording passes now, in every replay or in some. |
| changed | No check moved, and the output or the tool calls differ. |
| the same | The same output and the same tool calls. |
| left the tape | The agent asked a tool something the recording has no answer for, in every replay. |
| not the recorded request | An exact replay met a model request that differs from the recording. |
| failed | The turn threw. |
| not run | Its replay would have crossed the spend cap. |

## When the tape has no answer

A changed prompt can lead the agent to ask a tool something it never asked before. The tape has no answer for that call, and a
replay never invents one. You pick what happens with `onMiss`, and the report always shows which calls it touched:

- `'stop'` (the default): the turn ends there, and the report says which call it was and where its input differs from the recording's.
- `'nearest'`: the next recorded call to the same tool answers.
- a function: you answer it, with a read-only tool or a stub.

## Exact replays: did my refactor change anything?

`--exact` serves every model reply from the tape as well, so no model is called and nothing is spent. If the agent builds one
request differently, the replay stops there and names the first place it differs (`messages[2].content`, `system`, `tools[4]`).
Run it after a refactor that should change nothing, and in CI on every commit.

## Variants

To try an alternative without editing the agent, name it in the config and pick it with `--variant`:

```ts
variants: {
  shorter: { turn: makeTurn(SHORTER_PROMPT), note: 'The prompt without the examples.' },
  cheaper: { model: callSmallerModel },
},
```

## A judge, for what no check can decide

Some changes are a matter of quality that no function can test. `blindJudge` shows a model the turn's input and the two answers as
A and B, never saying which is the recording, and with the order fixed per case so a taste for "the first one" cannot favour a side.

```ts
import { blindJudge } from 'fennec-evals';

judge: blindJudge({ ask: prompt => askAnotherModel(prompt), rubric: 'Prefer the answer a customer could act on without writing back.' }),
```

It is asked only where no check moved and the output differs. Use a model from a different family than the agent's: a model tends to
prefer its own writing. A judge is evidence and a check is proof, so where a check can decide something, write the check.

## What a replay cannot tell you

- **It is the past.** A replay shows how the agent now handles turns it already had. It says nothing about inputs you never recorded.
- **One turn at a time.** Each tape is replayed alone. If your agent's next turn depends on what this one did (it wrote a note, it
  moved a ticket), a replay does not carry that forward. Simulating many turns in a row over days is the job of
  [fennec-simulations](#related), which is being built on this package.
- **Tool results are frozen.** That is the point, and also the limit: once the agent leaves the tape, you are choosing the answers.
- **One replay is one sample.** Use `--repeat` before believing a pass or a fail.

## Tapes hold what your agent saw

A tape carries prompts, customer data and tool results, and a report carries outputs. Treat both as you treat a database dump.

- `fennec-evals init` adds `tapes/` and `runs/` to `.gitignore`.
- `saveTape` refuses a tape that carries something shaped like a credential (an API key, a bearer token, a private key), naming the
  place and never the value. `fennec-evals check <dir>` reads a folder the same way.
- `redact(tape, fn)` passes every string of a tape through your function, to mask names or emails before a tape is kept.

See [SECURITY.md](SECURITY.md).

## The parts

| Import | What it is |
|---|---|
| `record(turn, input, ports, options)` | Runs one turn and returns its tape. |
| `recorder(ports, options)` | The same as two wrapped ports and a `finish`, for an agent that is not one function. |
| `replay(tape, turn, options)` | Runs the turn again against a tape, `live` or `exact`. |
| `runEvals(config, options)` | A batch of replays with checks, repeats and a cap. Returns the report as data. |
| `renderReport(report)`, `writeReport(report, dir)` | The report as one HTML file. |
| `saveTape`, `loadTape`, `loadTapes`, `tapeProblems`, `findSecrets`, `redact` | Reading, writing and checking tapes. |
| `blindJudge`, `lineDiff`, `firstDifference`, `digest` | The pieces the above are made of. |

A tape is plain JSON, and its shape is in [`src/tape.ts`](src/tape.ts). If you already keep traces somewhere else, a tape is easy to
write from them: a list of model calls, a list of tool calls, an input and an output.

## Development

```sh
npm test                    # the tests
npm run typecheck
node scripts/mutations.mjs  # puts ten real bugs into a copy of the code, one at a time, and expects the tests to catch each
```

## Related

**fennec-simulations** (in progress) runs an agent for many simulated days on a pretend clock and grades each day, using these tapes underneath.

## License

MIT
