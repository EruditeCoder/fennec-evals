# fennec-evals

Replay your AI agent's recorded turns against a changed prompt, tool or model, and see what got better and what got worse.

[![CI](https://github.com/EruditeCoder/fennec-evals/actions/workflows/ci.yml/badge.svg)](https://github.com/EruditeCoder/fennec-evals/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/fennec-evals)](https://www.npmjs.com/package/fennec-evals)
![Node 24 or later](https://img.shields.io/badge/node-%E2%89%A524-informational)
[![MIT](https://img.shields.io/badge/license-MIT-informational)](LICENSE)

[Try it](#try-it-in-a-minute) · [Use it with your agent](#use-it-with-your-agent) · [Command line](#command-line) · [For coding agents](#for-coding-agents) · [Tape format](#the-tape-format)

![Five recorded turns of a support agent, replayed against one changed prompt: one got worse, one better, one changed, two the same, and the run exits 1.](docs/overview.png)

## Try it in a minute

Requires Node 24 or later.

```sh
git clone https://github.com/EruditeCoder/fennec-evals
cd fennec-evals
npm install
npm run example
```

The example is a small support agent whose model is a script, so it needs no API key and costs nothing. It records five turns, then
replays them against a prompt with one new rule ("Always look up the order before you answer"), and writes
`examples/support-desk/runs/latest/report.html`. Open it: the new rule stops a refund being promised blind, and it also breaks a
question about opening hours, which nobody would have tried by hand.

> **Using a coding agent?** Point it at [`AGENTS.md`](AGENTS.md) and the [`record-tapes`](skills/record-tapes/SKILL.md) skill. It
> can wire your agent, record a turn and write your first check.

## Why

You change one line of a prompt. To know whether the agent got better, you need to give the new prompt the inputs the old one really
got: yesterday's tool results, last week's customer, the state of a database at 9:14 on Tuesday. Those are gone, so you try three
inputs by hand, ship, and a week later something that used to work does not.

fennec-evals keeps those inputs. It records each turn your agent takes as a **tape**: what it was given, every model call, every tool
call with its result, and what it returned. Later it runs the turn again with the agent as it is now. The model is called for real,
and every tool call is answered from the tape, so the agent reads exactly what it read the first time and no real tool is run. Then
it sets the two side by side.

- **The same checks run on both**, so you see what a change fixed and what it broke.
- **Outputs are diffed** and the tool calls set side by side, with the step where they part.
- **A model answers differently each time**, so a tape can be replayed several times and every figure says how many passed.
- **A spend cap holds**, between turns and inside one, and the report names what it left out.
- **A refactor can be checked for free**: an exact replay serves the model's replies from the tape too, and names the first place
  a request differs.
- **One HTML file** holds the report. It opens from disk, loads nothing and reads on a phone.

No service, no account, no runtime dependencies. Your tapes stay on your machine.

## Use it with your agent

```sh
npm install fennec-evals
```

### 1. Give your turn two ports

A turn is a function of its input and two ports: `model` calls the model, `tool` runs a tool. Everything the agent does to the
outside world goes through them. Most agents are one small step from this shape already.

```ts
import type { Turn } from 'fennec-evals';

export const turn: Turn<Ticket, string> = async (ticket, { model, tool }) => {
  const messages: any[] = [{ role: 'user', content: ticket.message }];
  for (;;) {
    const reply = await model({ model: MODEL, system: PROMPT, tools: TOOLS, messages, max_tokens: 1024 });
    messages.push({ role: 'assistant', content: reply.content });
    const asks = reply.content.filter((block: any) => block.type === 'tool_use');
    if (!asks.length) return reply.content.map((block: any) => block.text ?? '').join('');
    const results = [];
    for (const ask of asks) {
      results.push({ type: 'tool_result', tool_use_id: ask.id, content: JSON.stringify(await tool(ask.name, ask.input)) });
    }
    messages.push({ role: 'user', content: results });
  }
};
```

`model` takes the request body your provider takes and returns its reply body, untouched:

| You use | Your `model` port | Tokens and cost read |
|---|---|---|
| Anthropic SDK | `request => anthropic.messages.create(request)` | yes |
| OpenAI SDK | `request => openai.chat.completions.create(request)` | yes |
| A gateway or another SDK | any function from a request body to a reply body | with your own `usageOf` |

### 2. Record

Wrap the turn where it runs. Recording only reads: requests, replies and results pass through unchanged.

```ts
import { record, saveTape, tapeFileName } from 'fennec-evals';

const { tape, threw } = await record(turn, ticket, { model: callModel, tool: runTool }, { agent: 'support-desk' });
saveTape(tape, 'tapes/' + tapeFileName(tape));
if (threw) throw threw;
```

A turn that throws still leaves a tape, with the error on it. For an agent that is not one function, `recorder(ports, { agent })` gives you
the two wrapped ports and a `finish`.

### 3. Say what good looks like

`fennec.config.ts`, beside your code (`npx fennec-evals init` writes a starter and adds `tapes/` and `runs/` to `.gitignore`):

```ts
import { defineConfig } from 'fennec-evals';
import { turn } from './agent.ts';

export default defineConfig({
  turn,                                   // the agent as it is now
  model: callModel,
  prices: { 'your-model-id': { input: 3, output: 15, cacheRead: 0.3 } },   // dollars per million tokens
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
npx fennec-evals run --exact              # no model at all: did my refactor change anything?
```

It prints a line per turn, writes `runs/<time>/report.html`, and exits 1 when something got worse, so it can gate a build.

## Command line

| Command | What it does |
|---|---|
| `fennec-evals run` | Replays every tape against the agent as it is now and writes a report. |
| `fennec-evals show <run> [--case <id>]` | Prints a finished run, or one case, as plain text. |
| `fennec-evals check [dir]` | Reads a folder of tapes and reports any that is damaged or carries something shaped like a credential. |
| `fennec-evals init` | Writes a starter `fennec.config.ts` and keeps `tapes/` and `runs/` out of git. |

`run` takes:

| Flag | Meaning |
|---|---|
| `--config <file>` | The config. Default: `fennec.config.ts`, `.mjs` or `.js` here. |
| `--tapes <dir>` | The folder of tapes. Default: the config's, else `./tapes`. |
| `--variant <name>` | A variant named in the config. |
| `--exact` | Serve every model reply from the tape. No model is called and nothing is spent. |
| `--repeat <n>` | Replay each tape n times. Ignored with `--exact`: an exact replay is always the same. |
| `--max-usd <x>` | Never spend more than this. Needs `prices`. Tapes past it are not run, and the report says so. |
| `--only <text>` | Only tapes whose id or kind contains this. |
| `--concurrency <n>` | How many tapes replay at once. Default 4. |
| `--json` | Print one JSON object instead of a line per turn: the totals, the report's paths, and each case's verdict and reason. |
| `--out <dir>` | Where the report goes. Default: `runs/<time>`. |
| `--no-fail` | Exit 0 even when something got worse. |

Every command takes `--help`, and `fennec-evals --version` prints the version.

| Exit code | Meaning |
|---|---|
| 0 | Nothing got worse (`run`), or no tape has a problem (`check`). |
| 1 | Something got worse, a turn failed, or an exact replay met a request that was not the recorded one (`run`); or a tape has a problem (`check`). |
| 2 | A usage error, or a failure: no config, no tapes, a config that throws, or nothing was replayed (every tape past the spend cap, or an `--only` that matches none). |

## Configuration

| Field | What it is |
|---|---|
| `turn` | The agent's turn as it is now. Required. |
| `model` | The live model port. Not needed with `--exact`. |
| `tapes` | The folder of tapes. Default `./tapes`. |
| `checks` | `{ name, run(tape) }` each. `run` returns `true`, `false` or `{ pass, note }`. |
| `judge` | Asked where no check moved and the output differs. See [the judge](#a-judge-for-what-no-check-can-decide). |
| `prices` | Dollars per million tokens, by model id or a prefix of it. Without prices, costs are left blank, never guessed. `cacheRead` and `cacheWrite` are charged at the `input` price when not given. |
| `usageOf` | Reads tokens from a reply your provider shapes its own way. |
| `onMiss` | What happens when the tape has no answer for a tool call. See [below](#when-the-tape-has-no-answer). |
| `variants` | Named alternatives, each overriding `turn`, `model` or `onMiss`. Pick one with `--variant`. |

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
replay never invents one. You choose what happens with `onMiss`, and the report always shows which calls it touched:

- `'stop'` (the default): the turn ends there, and the report says which call it was and where its input differs from the recording's.
- `'nearest'`: the next recorded call to the same tool answers.
- a function: you answer it, with a read-only tool or a stub.

## Exact replays

`--exact` serves every model reply from the tape as well, so no model is called and nothing is spent. If the agent now builds a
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
A and B, never saying which is the recording, with the order fixed per case so a taste for "the first one" cannot favour a side.

```ts
import { blindJudge } from 'fennec-evals';

judge: blindJudge({ ask: prompt => askAnotherModel(prompt), rubric: 'Prefer the answer a customer could act on without writing back.' }),
```

It is asked only where no check moved and the output differs. Use a model from a different family than the agent's: a model tends
to prefer its own writing. A judge is evidence and a check is proof, so where a check can decide something, write the check.

## What a run leaves behind

Each run writes a folder (`runs/<time>/` unless you pass `--out`):

| File | For |
|---|---|
| `report.html` | People. One file with everything in it; open it from disk. |
| `report.json` | Programs and coding agents. The same report as data: totals, and each case with its verdict, checks, runs and diffs. |
| `report.md` | Pull requests. A short summary: the totals, and a table of the cases that got worse or better with their checks. |

When the `GITHUB_STEP_SUMMARY` environment variable is set, as it is in a GitHub Actions job, the summary is also added to the
job's page. A job that gates on regressions:

```yaml
- run: npm ci
- run: npx fennec-evals run --exact        # free: did any request change?
- run: npx fennec-evals run --repeat 3 --max-usd 2
  env:
    ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

Keep tapes where your CI can read them and nobody else can: they hold what your agent saw.

## The tape format

A tape is plain JSON: an input, a list of model calls (each request, reply, usage and a digest of the request), a list of tool calls
with their results, and an output. Its shape is defined in [`src/tape.ts`](src/tape.ts) and published as a JSON Schema in
[`schema/tape.v1.schema.json`](schema/tape.v1.schema.json).

If you already keep traces somewhere else, a tape is easy to write from them. A tape written today stays readable by every 0.x
release: a change that would break that gets a new version number in the tape and a reader for the old one.

## What a replay cannot tell you

- **It is the past.** A replay shows how the agent now handles turns it already had. It says nothing about inputs you never recorded.
- **One turn at a time.** Each tape is replayed alone. If your agent's next turn depends on what this one did, a replay does not
  carry that forward. Running an agent over many days is what [fennec-simulations](https://github.com/EruditeCoder/fennec-simulations)
  is for; it is built on these tapes.
- **Tool results are frozen.** That is the point, and also the limit: once the agent leaves the tape, you are choosing the answers.
- **One replay is one sample.** Use `--repeat` before believing a pass or a fail.

## Tapes hold what your agent saw

A tape carries prompts, customer data and tool results, and a report carries outputs. Treat both as you treat a database dump.

- `fennec-evals init` adds `tapes/` and `runs/` to `.gitignore`.
- `saveTape` refuses a tape that carries something shaped like a credential (an API key, a bearer token, a private key), naming the
  place and never the value. `fennec-evals check <dir>` reads a folder the same way.
- `redact(tape, fn)` passes every string of a tape through your function, to mask names or emails before a tape is kept.
- fennec-evals makes no network request of its own. The only calls that leave are the ones your `model` port makes.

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

## Questions

**Does a replay run my tools?** No. Every tool call is answered from the tape. A call the tape has no answer for stops the turn,
unless you pass `onMiss`.

**Why is a cost blank?** No price list ships with the package, because one goes stale. Give `prices` and costs appear.

**Is a replay deterministic?** An exact replay is: no model is called. A live replay calls the model, which answers differently each
time; use `--repeat` and read how many of the replays passed.

**Which Node versions?** 24 or later. The package runs TypeScript configs directly, which needs Node's type stripping.

## For coding agents

- [`AGENTS.md`](AGENTS.md): how to use fennec-evals in a project, and how to work in this repository.
- [`llms.txt`](llms.txt): a short map of the package for a model to read first.
- [`skills/record-tapes`](skills/record-tapes/SKILL.md): a step by step skill that wires an agent, records a turn and writes a
  first check.
- `report.json` and `fennec-evals show` give a run in a form an agent can read without opening the HTML.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). In short:

```sh
npm test                    # the tests
npm run typecheck
node scripts/mutations.mjs  # puts real bugs into a copy of the code, one at a time, and expects the tests to catch each
```

## License

[MIT](LICENSE)
