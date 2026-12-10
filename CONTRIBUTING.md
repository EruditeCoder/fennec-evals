# Contributing

Thank you for helping. Issues and pull requests are welcome.

## Set up

Node 24 or later (`.nvmrc` says which).

```sh
npm install
npm test
npm run example
```

## Before you open a pull request

```sh
npm run typecheck && npm test && node scripts/mutations.mjs && npm run example
```

`scripts/mutations.mjs` puts one real bug at a time into a copy of the code and expects the tests to catch it. **A new behaviour
comes with a test, and with a line in `scripts/mutations.mjs` that breaks it.** A mutation the tests survive is a hole in the tests,
and the script fails naming it.

## How the code is written

[AGENTS.md](AGENTS.md) has the map of the source and the rules it keeps. The ones most often missed:

- No runtime dependencies.
- The source runs under Node's type stripping: imports end in `.ts`, and only erasable TypeScript is used (no enums, no parameter
  properties).
- A replay never runs a real tool on its own, and never invents a tool result.
- No number is guessed: a cost with no price is `null`, never an estimate.
- Nothing from a tape is ever set as HTML in the report.
- Copy is plain sentences in sentence case, with no em dash.

## Tapes and data

Never attach a real tape, report or run to an issue or a pull request: they hold prompts and customer data. Build a small
made-up one instead; `examples/support-desk` shows how. Tests build credential-shaped strings at run time, so no file in the
repository looks like a leak.

## Security

Report a vulnerability privately, as [SECURITY.md](SECURITY.md) says, not in a public issue.

## Commits

Each commit message is one sentence ending in a full stop, saying what changed and why.
