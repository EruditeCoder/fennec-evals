---
name: record-tapes
description: Wire an AI agent for fennec-evals, record its first turns as tapes, write a first check, and replay them against a change. Use when someone wants to know whether a prompt, model or tool change made their agent better or worse on real inputs.
---

# Record tapes and replay them

You are adding fennec-evals to a project that has an AI agent. When you are done, the person can change their agent and run one
command to see which recorded turns got better and which got worse.

## Before you start

- Node 24 or later (`node --version`). If it is older, stop and say so.
- Find the agent's turn: the function that takes one request (a ticket, a message, a job) and calls a model, maybe in a loop with
  tools. Read it whole before you change it.
- Find where it runs in real use (a server route, a worker, a script). That is where tapes get recorded.

## 1. Install

```sh
npm install fennec-evals
npx fennec-evals init
```

`init` writes `fennec.config.ts` and adds `tapes/` and `runs/` to `.gitignore`. Check `.gitignore` now: a tape holds prompts and
customer data and is never committed.

## 2. Give the turn two ports

Change the turn's signature to `(input, { model, tool })` and send every model call through `model` and every tool call through
`tool`. Change nothing else about what the agent does.

- `model` takes the request body the provider takes and returns its reply body, untouched. With the Anthropic SDK:
  `request => client.messages.create(request)`. With the OpenAI SDK: `request => client.chat.completions.create(request)`.
- `tool` takes a name and an input and returns the result. Wrap the agent's existing tool dispatch.
- If the agent is not one function, use `recorder(ports, { agent })`: it gives two wrapped ports and a `finish(input, output)`.

Verify: the agent still works exactly as before in its own tests or a manual run.

## 3. Record

Where the agent runs, wrap the call:

```ts
import { record, saveTape, tapeFileName } from 'fennec-evals';

const { tape, output, threw } = await record(turn, input, { model, tool }, { agent: '<agent name>' });
saveTape(tape, 'tapes/' + tapeFileName(tape));
if (threw) throw threw;
```

`saveTape` refuses a tape that carries something shaped like a credential and names where it sits. If that happens, find why a key
is in a prompt or a tool result and fix that; do not work around the check. To mask personal data, pass the tape through
`redact(tape, fn)` before saving.

Record a handful of real turns (five to twenty), then run:

```sh
npx fennec-evals check tapes
```

It must report no problem.

## 4. Write one check

In `fennec.config.ts`, set `turn`, `model`, and one check for the thing the person cares about most. A check is a function of a
tape: it can read `tape.output`, `tape.tools` (name, input, result) and `tape.calls`.

```ts
checks: [{ name: 'answers with the order status', run: tape => /shipped|delivered|processing/i.test(String(tape.output)) }],
```

Ask the person what a good answer is if you cannot tell from the code. Add `prices` for the model ids the agent uses, in dollars per
million tokens, so costs and the spend cap work.

## 5. Replay

```sh
npx fennec-evals run --exact
```

Free: no model is called. Every case should be "the same". If one is "not the recorded request", the agent builds its requests
differently from when it was recorded; the report names the first place. Fix that before going on, or record again.

Then make the change the person asked for (a prompt, a model, a tool) and run:

```sh
npx fennec-evals run --repeat 3 --max-usd 1
```

## 6. Report back

Read `runs/<time>/report.json` or `npx fennec-evals show <run dir>`. Tell the person, in this order:

1. How many cases got worse, better, changed and stayed the same, out of how many, and how many replays each.
2. Each worse case: its id, the check that broke, and the first difference.
3. What it cost.
4. Where the report is (`runs/<time>/report.html`).

Do not call a change safe on one live replay of each case: say how many replays passed.
