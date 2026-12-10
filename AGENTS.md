# AGENTS.md

Instructions for AI coding agents. First decide which of two jobs you have:

- **Using fennec-evals in a project** (you were asked to test an agent's prompt, model or tools against recorded turns): read
  [Using fennec-evals](#using-fennec-evals) below, then follow the [`record-tapes`](skills/record-tapes/SKILL.md) skill. Do not
  clone this repository to use the package; install it.
- **Working on fennec-evals itself** (you were asked to change this repository): read [Working in this repository](#working-in-this-repository).

## Using fennec-evals

- Install it in the project that holds the agent: `npm install fennec-evals`. Node 24 or later.
- The agent's turn must take two ports, `model` (a request body to a reply body) and `tool` (a name and an input to a result).
  Move every model call and every tool call behind them; change nothing else about the agent.
- Record in the place the agent really runs, so tapes hold real inputs: `record(turn, input, ports, { agent: 'name' })` then `saveTape`.
- `npx fennec-evals init` writes `fennec.config.ts` and adds `tapes/` and `runs/` to `.gitignore`. Never commit a tape or a run:
  they hold prompts and customer data.
- Write checks as functions of a tape (`tape.output`, `tape.tools`, `tape.calls`). Prefer a check to a judge.
- Run `npx fennec-evals run --exact` first: it is free and tells you whether the agent still builds the same requests.
- Then `npx fennec-evals run --repeat 3 --max-usd <amount>`. `--max-usd` needs `prices` in the config.
- Read results from `runs/<time>/report.json` or `npx fennec-evals show <run>`, not from the HTML. Exit code 1 means something got
  worse; report each worse case to the person with its check and the first difference.
- Things people get wrong: a replay never runs a real tool (a call the tape cannot answer stops the turn unless `onMiss` is set);
  a blank cost means no `prices`, not a free call; one live replay is one sample.

## Working in this repository

### The shape

- `src/canonical.ts` canonical JSON, its digest, and the first place two values differ.
- `src/tape.ts` the tape's shape, its checks (`tapeProblems`), the credential scan, save and load.
- `src/record.ts` wraps a turn's two ports (model, tool) so every call lands on a tape.
- `src/replay.ts` runs a turn again against a tape: `live` (real model, tools from the tape) or `exact` (everything from the tape).
- `src/compare.ts` checks, the line diff, the tool path. `src/judge.ts` the blind judge.
- `src/run.ts` a batch: repeats, the spend cap, the verdict for each case (`decide`), the report as data.
- `src/report.ts` and `src/page/` the report as one HTML file. `src/cli.ts` the command.

The source runs as it is under Node 24 (type stripping), so imports end in `.ts` and only erasable TypeScript is used (no enums, no
parameter properties). `npm run build` writes `dist/` for the published package.

### Rules

- **No runtime dependencies.** The package is a library other people put next to their agent.
- **A replay never invents a tool result and never runs a real tool on its own.** A call the tape cannot answer stops the turn
  unless the caller chose otherwise, and the report always shows which calls were answered some other way.
- **No number is guessed.** No price list ships here; a cost is shown only when the caller gave prices, and is `null` otherwise.
- **Nothing from a tape is ever set as HTML.** The report page draws with `textContent`; its data block has every `<` escaped.
- **A value shaped like a credential is never printed.** Errors and the `check` command name the place, not the value. Tests build
  key-shaped strings at run time so no file here looks like a leak.
- **Every check can fail.** A new behaviour gets a test, and a line in `scripts/mutations.mjs` that breaks it and expects the tests
  to go red. Run `node scripts/mutations.mjs` after changing `src/`.
- **A cap holds inside a turn too.** `--max-usd` gates each tape before it starts and each model call within it.
- **Copy:** plain sentences, sentence case, no em dash. A verdict is a shape first and a colour second. Nothing on the report page
  animates on its own, and nothing casts a shadow.
- **This repository is written to be public.** No secrets, no absolute home paths, no names of private projects or people; examples
  use made-up names and data. Tapes and reports are never committed (`tapes/`, `runs/`, `*.tape.json` are ignored).

### Before a commit

```sh
npm run typecheck && npm test && node scripts/mutations.mjs && npm run example
```

Commit messages are one sentence ending in a full stop.
