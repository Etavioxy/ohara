# O'Hara

A personal agent that runs on your machine. You give it a goal in two files you
write yourself; it works through the goal in a Pi Agent session, and you watch
what it did afterwards.

O'Hara is not a chat window and not a workflow engine. It owns the session, the
storage and the observation surface, and it leaves the reasoning to the model.

## Requirements

- Node.js 26 or newer
- pnpm 11 or newer
- A C toolchain, for `better-sqlite3`

## Install

```bash
pnpm install
pnpm build
pnpm link --global
```

## Uninstall

```bash
pnpm unlink --global
```

That removes the two executables from your `PATH` and leaves your data root
alone. To remove the data too:

```bash
rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/ohara"
```

That destroys every recorded execution, so it is not part of the uninstall
command.

## Your two input files

| File | What it is |
| --- | --- |
| `AboutMe.md` | Who you are, in your own words. Constraints, preferences, what you already know. |
| `Whither.md` | Where you want to go. The goal, and what would count as reaching it. |

Both live in the data root: `$XDG_DATA_HOME/ohara`, or `~/.local/share/ohara`
when `XDG_DATA_HOME` is unset. `OHARA_DATA_ROOT` overrides it with an absolute
path.

You write them; the agent only reads them.

## Configure a model

```bash
ohara onboard
```

It asks for a provider, a credential and a model, then sends one real completion
to prove the setup works. If that completion fails, it prints the provider's
error and the command to retry.

For automation:

```bash
ohara onboard --non-interactive --accept-risk \
  --provider anthropic --model claude-sonnet-4-5 \
  --credential-stdin
```

`--accept-risk` is required and is not implied by `--non-interactive`.

Details are in [`docs/onboarding.md`](docs/onboarding.md).

## What the system does

O'Hara runs as a host process. The desktop application starts it on first launch
and attaches to it afterwards; you do not start it by hand.

- The host binds a loopback port and publishes its endpoint and a local
  credential into `runtime/`.
- It takes a lease, so a second host on the same data root fails instead of
  becoming a second writer.
- A run moves through running, waiting, stopping and a terminal state.
- Every transition is recorded before it is reported.
- Stopping settles when the execution acknowledges it, not when the request is
  sent.
- The host keeps running when no client is attached.

## Managed CLIs

Registered command-line tools live under the toolset root and are invoked through
one entry point:

```bash
_ finance/tax/e-tax submit return.csv
```

The path is a classification path: the last segment is the executable, the
earlier segments are the categories it is filed under. Arguments after the path
pass through unchanged. A path whose last segment is a category lists its
children and runs nothing.

The toolset root is `$OHARA_TOOLSET_ROOT`, or `<data root>/toolset`. A root that
does not exist, or holds no entries, reads as no registered CLIs — a normal
starting state. A root the host cannot read is reported instead.

## Where your data lives

```text
<data root>/
├─ state.sqlite          executions, generations, events, records
├─ objects/              content-addressed payloads
├─ sessions/             native Pi session files
├─ secrets/              provider credentials
├─ runtime/              endpoint record, credential, host lease
├─ AboutMe.md            your input
└─ Whither.md            your input
```

## Features

- **Recursive work** — an execution spawns child invocations, and those spawn
  their own. The result is a tree, not a single turn.
- **Probe reuse** — a finished analysis is retained with tags and a brief, and a
  later execution can find it and build on it instead of starting over.
- **Git Memory** — long-term memory is a Git repository. Every write is a
  revision, and any past state can be read back.
- **Trajectory** — the recursive structure behind a result is readable as a
  timeline, not a black box.
- **Fork** — an execution can branch from a checkpoint into an independent
  route that does not disturb the source.
- **Managed CLIs** — command-line tools are filed under a classification path and
  invoked through one entry point, without a wrapper per tool.

## Development

Build, test and contract conventions are in [DEVELOPING.md](DEVELOPING.md).

## Documentation

The contracts are in `docs/`. Start with:

- [`concepts.md`](concepts.md) — the vocabulary
- [`spec.md`](spec.md) — what the system is and what it is not
- [`docs/run-lifecycle.md`](docs/run-lifecycle.md) — how a run moves between states
- [`docs/storage.md`](docs/storage.md) — what is stored and where
- [`docs/host-connection-protocol.md`](docs/host-connection-protocol.md) — the HTTP and WebSocket surface
- [`docs/views/run-workspace.md`](docs/views/run-workspace.md) — the run view

Each has a `.zh.md` counterpart.
