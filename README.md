# O'Hara

A personal agent that runs on your machine. You give it a goal in two files you
write yourself; it works through the goal in a Pi Agent session, and you watch
what it did afterwards.

O'Hara is not a chat window and not a workflow engine. It owns the session, the
storage and the observation surface, and it leaves the reasoning to the model.

## What works today

This is a foundation, not a finished product. The parts below run end to end:

| Capability | State |
| --- | --- |
| Start an execution and drive it to a terminal state | works |
| Durable storage: executions, generations, events, records | works |
| Host lease, so two hosts cannot write the same data root | works |
| HTTP control surface with a local credential | works |
| Observation WebSocket with snapshots and events | works |
| Pairing-token exchange for the browser | works |
| Managed CLI catalog and `_` invocation entry | works |
| Memory, Probe retrieval, recursion, archive and backup | modules exist, not yet wired into the host |

The last row is the honest part: those modules have tests and no production
caller yet. Do not expect `ohara` to remember things across runs or to search its
own notes.

## Requirements

- Node.js 26 or newer
- pnpm 11 or newer
- A C toolchain, for `better-sqlite3`

## Install

```bash
pnpm install
pnpm build
```

`pnpm build` writes `dist/`. The two executables are `dist/cli/main.js` (installed
as `ohara`) and `dist/cli/invocation-entry.js` (installed as `_`).

To put them on your `PATH`:

```bash
pnpm link --global
```

## Your two input files

O'Hara reads two files from its data root. You write them; the agent only reads
them.

| File | What it is |
| --- | --- |
| `about-me.md` | Who you are, in your own words. Constraints, preferences, what you already know. |
| `whither.md` | Where you want to go. The goal, and what would count as reaching it. |

The data root is `$XDG_DATA_HOME/ohara`, or `~/.local/share/ohara` when
`XDG_DATA_HOME` is unset. Set `OHARA_DATA_ROOT` to an absolute path to use
somewhere else.

```bash
mkdir -p ~/.local/share/ohara
$EDITOR ~/.local/share/ohara/about-me.md
$EDITOR ~/.local/share/ohara/whither.md
```

Both files are read at the moment a run starts. Editing them afterwards does not
change a run that is already going.

## Configure a model

A run needs a model provider. O'Hara reads provider configuration and credentials
from its own environment, never from a request.

```bash
export OHARA_PROVIDER_ANTHROPIC='{"name":"Anthropic","api":"anthropic-messages","baseUrl":"https://api.anthropic.com","models":[{"id":"claude-sonnet-4-20250514","name":"Claude Sonnet 4","input":["text"],"cost":{"input":3,"output":15,"cacheRead":0.3,"cacheWrite":3.75},"reasoning":true,"contextWindow":200000,"maxTokens":8192}]}'
export OHARA_CREDENTIAL_CREDENTIAL_ANTHROPIC='sk-ant-...'
```

The credential variable name is derived from the credential reference in the
Model Profile: `ohara://credential/anthropic` becomes
`OHARA_CREDENTIAL_CREDENTIAL_ANTHROPIC`.

A Model Profile is a row in the host's configuration store, not a flag. It names
a provider, a model, a credential reference and the capabilities the model has.

**This is the current gap.** The store has `recordConfiguration` and
`readConfiguration`, and nothing writes a profile yet: there is no subcommand and
no configuration file for it. Until that lands, a run cannot resolve a model and
fails before a session exists. The provider and credential variables above are
the half that is ready.

## Run it

Start the host:

```bash
ohara serve
```

It prints one JSON object and keeps running:

```json
{"origin":"http://127.0.0.1:4511","port":4511,"instanceId":"..."}
```

The port is the one it actually bound. If 4511 is taken it tries the next, so
read the `origin` rather than assuming.

In another terminal, start a run:

```bash
ohara start --about-me ohara://input/about-me --whither ohara://input/whither
```

`--prompt` is optional; without it the run starts from the two input files alone.

The other subcommands act on a run that already exists:

```bash
ohara status <execution-id>
ohara wake <execution-id> --prompt "keep going"
ohara stop <execution-id>
ohara resume <execution-id> --checkpoint <checkpoint-id>
ohara fork <execution-id> --checkpoint <checkpoint-id> --question "..."
```

`resume` and `fork` need a checkpoint, and nothing creates one yet: the
checkpoint service has tests and no production caller. They refuse an unknown
checkpoint rather than starting a generation with nothing behind it.

Every subcommand prints one JSON object on stdout and reports its outcome through
the exit code:

| Exit code | Meaning |
| --- | --- |
| `0` | accepted, or the read succeeded |
| `2` | malformed arguments |
| `3` | no host is reachable |
| `4` | the expected revision does not match |
| `5` | the action was rejected |

A rejected action still prints its JSON body, so you distinguish a rejection from
a transport failure by the exit code rather than by reading the message.

## Watch what happened

The host serves an observation WebSocket at `/api/observe`. A browser obtains a
session token by exchanging a one-time pairing token at `POST /auth/exchange`;
the token is consumed on first use.

The workspace SPA lives in `web/`:

```bash
cd web && pnpm install && pnpm build
```

`ohara serve` does not yet serve the built assets: the host accepts an
`assetsDirectory` option, and the composition root does not pass one. Until it
does, open the built `web/dist/index.html` through a static server of your own
and point it at the host's origin.

## Managed CLIs

O'Hara can run command-line tools you have registered, without inventing a
wrapper for each one. Put them under the toolset root and invoke them through
`_`:

```bash
_ finance/tax/e-tax submit return.csv
```

The slash-separated path is a classification path: the last segment is the
executable, the earlier segments are the categories it is filed under. Arguments
after the path are passed through unchanged.

A path whose last segment is a category lists its children and runs nothing:

```bash
_ finance/tax
```

`ohara tool <path> [args...]` resolves the same catalog. The two entry points do
not yet agree on their failure exit code — `_` reports `5` and `ohara tool`
reports `3` — so prefer `_` when you script against the exit code.

The toolset root is `$OHARA_TOOLSET_ROOT`, or `<data root>/toolset`. A root that
holds no catalog entries is an error rather than an empty catalog: an entry point
that resolves nothing looks like a working one while every path is unavailable.

## Where your data lives

Everything is under the data root:

```text
<data root>/
├─ state.sqlite          executions, generations, events, records
├─ objects/              content-addressed payloads
├─ sessions/             native Pi session files
├─ runtime/              endpoint record, credential, host lease
├─ about-me.md           your input
└─ whither.md            your input
```

The host takes a lease on `runtime/host.lock` before it opens the database. A
second host on the same data root fails explicitly rather than becoming a second
writer.

## Development

```bash
pnpm typecheck
pnpm test
pnpm test:unit
pnpm test:integration
pnpm test:e2e
```

`pnpm test:e2e` runs the end-to-end scenarios under `tests/e2e/`. They start a
real host process against a temporary data root and replace only the model
provider, so a scenario is repeatable and costs nothing.

## Documentation

The contracts are in `docs/`. Start with:

- [`concepts.md`](concepts.md) — the vocabulary
- [`spec.md`](spec.md) — what the system is and what it is not
- [`docs/run-lifecycle.md`](docs/run-lifecycle.md) — how a run moves between states
- [`docs/storage.md`](docs/storage.md) — what is stored and where
- [`docs/run-workspace.md`](docs/run-workspace.md) — the HTTP and WebSocket surface

Each has a `.zh.md` counterpart.
