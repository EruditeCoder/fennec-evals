# Security

## What this package handles

fennec-evals records what an AI agent sends and receives, and plays it back. So the sensitive thing here is not the code, it is the
data that passes through it: a **tape** holds every prompt, every model reply, every tool input and every tool result of a turn, and
a **report** holds the outputs and tool inputs of the turns it compares.

fennec-evals runs on your machine, as a library and a command. It makes no network request of its own: the only calls that leave
are the ones your own `model` function makes, and, if you set `onMiss` to a function, the ones that function makes.

## What protects what

| Risk | Defence |
|---|---|
| A tape or a report committed to a repository | `fennec-evals init` adds `tapes/` and `runs/` to `.gitignore`. This repository ignores them and `*.tape.json` everywhere. |
| A credential recorded into a tape (a key pasted into a prompt, an authorization header passed through a tool) | `saveTape` scans a tape for credential shapes (API keys with an `sk-` prefix, bearer tokens, authorization headers, JSON web tokens, private key blocks, GitHub tokens classic and fine-grained, AWS access key ids, Slack tokens, Stripe-style secret and restricted keys, Google API keys) and refuses to write it. The error names where the value sits and never prints it. `fennec-evals check <dir>` scans a folder the same way. |
| Personal data in a tape | `redact(tape, fn)` passes every string through your function before you save. The scan above does not look for personal data: only you know what yours looks like. |
| A replay running a tool for real (sending an email, charging a card) | In a replay, tools are answered from the tape and never run. A call the tape has no answer for stops the turn. A real tool runs only if you pass one as `onMiss`: pass only tools that read. |
| A replay spending more than you meant | `--max-usd` is checked before a tape's replays start, counting the ones already running: a tape whose replay would cross it is not run, and the report says so. It is checked again before every model call inside a replay, so a turn that runs on past its recording is refused its next call once the cap is reached. A call's cost is known only when it returns, so the calls already in flight can carry it a little past. It needs `prices`, and is refused without them. |
| Text in a tape running as script when the report is opened (a tape holds text from other people's systems: web pages, emails, tool output) | The report's data is embedded as JSON with every `<` escaped, so it cannot close its block, and the page draws it with `textContent` only. Nothing from a tape is ever set as HTML. The page loads nothing from the network. |
| Text in a tape taking over the terminal when the command prints it (escape sequences that move the cursor or recolour the screen, bidi controls that reorder what a line seems to say) | Every line `run`, `show`, `check` and the command's errors print from a tape has its control characters and bidi controls replaced with `?`. |
| A hand-edited or damaged tape passing as a recording | Each call carries a digest of its request. `loadTape` refuses a tape whose digests do not match its contents. This catches accidents. It is not a signature: someone who can edit a tape can recompute a digest. |

## What it does not protect

- **The scan is a net, not a guarantee.** It knows common credential shapes. A secret with no telling shape (a password, an
  internal token format) passes it. Do not put secrets in prompts or tool results in the first place, and keep tapes where you keep
  other private data.
- **A config file is code.** `fennec-evals run` imports your `fennec.config.ts` and runs it, as any build tool runs its config.
  Do not run one you have not read.
- **A check and a judge see everything on the tape.** If your judge calls a model at another provider, the turn's input and both
  outputs go there.

## Reporting a problem

Please open a private security advisory on the repository rather than a public issue.
