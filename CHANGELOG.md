# Changelog

## 0.1.0

The first release.

- Record an agent's turn as a tape through two ports, `model` and `tool`.
- Replay tapes against the agent as it is now: live (the model called, tools from the tape) or exact (nothing called).
- Checks on the recording and on each replay, with verdicts: worse, better, changed, the same, left the tape, not the recorded
  request, failed, not run.
- `--repeat`, a spend cap that holds between turns and inside one, variants, a blind judge.
- One self-contained HTML report, with report.json and report.md beside it, and the summary added to GitHub's job summary.
- A credential scan on every saved tape, `redact`, and `fennec-evals check`.
- The tape format as a JSON Schema.
