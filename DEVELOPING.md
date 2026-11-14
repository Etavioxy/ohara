# Developing O'Hara

How to build, test and check this repository. What the system is belongs to [README](README.md); the contracts belong to [docs/](docs/).

Toolchain requirements are in [README §Requirements](README.md#requirements).

## Build

Install and build are in [README §Install](README.md#install). This section covers what a developer builds beyond that.

The application package builds separately:

```bash
pnpm --filter @ohara/app build
```

## Check

```bash
pnpm typecheck
pnpm test
```

`pnpm test` runs every suite. To run one layer:

```bash
pnpm test:unit
pnpm test:integration
pnpm test:e2e
```

`pnpm test:e2e` starts a real host process against a temporary data root and replaces only the model provider, so a scenario is repeatable and costs nothing.

The application package has its own type check:

```bash
pnpm --filter @ohara/app typecheck
```

## Layout

```text
src/          host: sessions, storage, control, tools, recursion
app/          shared application package
tests/        unit, integration and end-to-end suites
docs/         implementation contracts
```

`src/` and `app/` are separate packages in one workspace. The host never imports the application; the application reaches the host over HTTP and WebSocket.

## Adding a contract

A behaviour change starts in the document that owns it, not in code. If the document and the code disagree, one of them is wrong and the change is not finished until they agree.

Each document has a `.zh.md` counterpart with the same structure. Both change together.

## Adding a test

A test replaces the decision source at the seam that owns it — a model response, a clock, a transport — and never injects a finished projection or a component's internal state. [docs/testing/AGENTS.md](docs/testing/AGENTS.md) states the rules; [docs/testing/verification.md](docs/testing/verification.md) records what each area's checks establish.

## Commits

Write commit messages in English, in the imperative, with a Conventional Commits prefix. Keep each commit to one change; a commit that mixes a rename with a behaviour change is two commits.
