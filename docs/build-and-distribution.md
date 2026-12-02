# Build and Distribution

> - **Document scope** — Defines how the repository becomes an npm package, a standalone binary and a macOS bundle: what each contains, how the executables become runnable, and which SQLite driver each runtime uses. The shell's windows and native capabilities belong to [desktop-app](desktop-app.md).
> - **One core, three carriers** — The three forms share one source tree and one workspace build, and differ only in runtime, driver and carrier.
> - **Anchored on upstream** — Form shape, package fields and the driver seam follow Pi's npm and binary channels.
> - **No native artifact** — None of the three forms compiles anything on the target machine.
> - **Build output is a package input** — `dist/` and `app/dist/` are products of the build and members of the packages.
> - **Executability belongs to the entry file** — A file is runnable because its first line names an interpreter, not because a build step chmods it.

Terminology follows [concepts.md §Run Executable](../concepts.md). Packaging follows Pi field by field; the driver seam follows the mechanism recorded under §Storage driver.

## Distribution form

One source tree yields three distribution forms, and none of them compiles anything on the target machine:

| Form | Runtime | Driver | Artifact |
| --- | --- | --- | --- |
| npm package | Node | `node:sqlite` | `ohara-<version>.tgz` |
| standalone binary | Bun | `bun:sqlite` | `dist/ohara` |
| macOS bundle | Electron shell, Bun host | `bun:sqlite` | `O'Hara.app` |

The first two forms are driven by the `bin` entry and the third by the bundle. All three share one source tree and one `app/dist` build product, and the shell is a package of its own with its own manifest, lockfile and dependencies, because Electron cannot join the workspace the host runs under.

Neither of the first two forms requires a C toolchain. Installing a package that compiled a native addon would fail wherever build scripts are blocked, which is the default for pnpm consumers; a compiled archive would fail outright, since the Bun runtime refuses a Node addon and an archived bundle has no module root to resolve a prebuilt `.node` against.

Pi publishes both channels from one tree, and its npm package records the shape O'Hara copies:

```json
"engines": { "node": ">=22.19.0" },
"bin": { "pi": "dist/bundle/cli.js" },
"prepublishOnly": "npm run clean && npm run build"
```

`bin` names a Node-runnable file that begins with `#!/usr/bin/env node`, and the binary channel is a separate entry compiled by `bun build --compile`. That second entry performs its runtime setup and then loads the shared implementation:

```js
// @earendil-works/pi-coding-agent/dist/bun/cli.js
import "./sandbox-env-setup.js";
import "./runtime-setup.js";
import "../cli.js";
```

`runtime-setup.js` registers statically imported modules into seams the shared core leaves open, because a compiled bundle cannot follow a computed import specifier. Pi's own source states the rule:

> `setBedrockProviderModule` — "Used by the Bun binary build, where the variable-specifier import cannot be bundled; the build registers a statically imported module instead."

O'Hara applies the same principle to a smaller surface: both drivers sit behind one dynamic-import seam in a single module, and no second entry file exists.

A literal specifier is resolvable at build time, so `bun build --compile` and `bun build --target=bun` accept the module while leaving the unused branch as an unresolved specifier that never runs. A default-target `bun build` refuses the module outright with `Could not resolve: "node:sqlite"`, because that target resolves against a Node module set. The binary channel therefore compiles with `--compile` or `--target=bun`, and the binary opening its database is what establishes that the surviving branch is the right one.

## Package manifest

```json
{
  "name": "ohara",
  "type": "module",
  "bin": {
    "ohara": "./dist/cli/main.js",
    "_": "./dist/cli/invocation-entry.js"
  },
  "files": ["dist", "!dist/ohara", "app/dist", "docs", "concepts.md", "spec.md", "README.md", "DEVELOPING.md"],
  "engines": { "node": ">=26.0.0" },
  "scripts": {
    "build": "tsc -p tsconfig.build.json",
    "build:app": "pnpm --filter @ohara/app build",
    "build:binary": "pnpm run build && pnpm run build:app && bun build --compile ./dist/cli/main.js --outfile dist/ohara",
    "prepack": "pnpm run build && pnpm run build:app"
  }
}
```

`files` is a whitelist because the alternative publishes whatever the ignore files happen not to exclude: sources, tests, workspace configuration and emitted source maps all ship. A whitelist states the package contents directly.

`!dist/ohara` keeps the binary channel's executable out of the npm tarball. `build:binary` writes it into `dist/`, the same directory `files` names, so a tarball packed after a binary build would carry a 75 MB executable and a package of 25 MB instead of 0.9 MB. The npm package and the standalone binary are separate forms, so each carries only its own artifact.

The engine floor is the one [README §Requirements](../README.md#requirements) states, declared here so an unsupported install fails at install time rather than at the first `node:sqlite` import.

`prepack` makes the tarball self-sufficient: `pnpm pack` runs both builds, so the package never carries a stale CLI or a missing workspace.

The two executables keep the relationship [tool-execution §Invocation entry](tool-execution.md#invocation-entry) defines: `ohara` is the subcommand surface and `_` is the same entry without the prefix.

## Storage driver

`src/storage/execution-store.ts` owns the one place a driver is named. Callers reach the database through four operations, so a module above the store never names a driver import:

```typescript
pragma(name: string): unknown;
query<T>(sql: string, ...parameters: unknown[]): T[];
run(sql: string, ...parameters: unknown[]): RunResult;
transaction<T>(work: () => T): T;

interface RunResult { changes: number; lastInsertRowid: number }
```

`RunResult` is the store's own type rather than either driver's, because a return type that named a driver would make every caller depend on which one was chosen.

| Aspect | `node:sqlite` | `bun:sqlite` |
| --- | --- | --- |
| open | `new Database(path, { readOnly })` | `new Database(path, { readonly })` |
| pragma | no method; read via `query`, set via `exec` | no method; read via `query`, set via `exec` |
| transaction | no method; `savepoint` | `transaction(fn)`, nested; `savepoint` also |
| FTS5 | built in | built in |

Both drivers expose `prepare`, `exec` and `run`/`get`/`all` with the same meanings, return rows without a prototype, and report `lastInsertRowid` as a number, so the table holds only the parts that do not already agree.

`transaction` is implemented with savepoints rather than a driver's own transaction method, because savepoints are what both drivers accept and they nest the way the durability contract requires: an inner failure rolls the inner work back and leaves the enclosing commit intact. Callers nest transactions — `AuditLog.record` runs a change inside one — so a form that cannot nest is not usable.

The read-only option is spelled differently in each driver, and only one of them rejects an unknown key. `bun:sqlite` raises `Misspelled option "readOnly" should be "readonly"`; `node:sqlite` accepts an unknown key silently and opens a writable handle. A read-only open that accepted a write would turn a backup export into a writer, so each open passes the spelling its driver requires.

`pragma` is read and written through SQL rather than a driver method because neither driver has one, and the values [storage §Layout and ownership](storage.md#layout-and-ownership) requires are ordinary pragma statements.

Type declarations exist for one driver only. `node:sqlite` is typed by `@types/node`, which the workspace already installs; `bun:sqlite` is typed by nothing, and `tsc` reports `TS2307: Cannot find module 'bun:sqlite'` until an ambient declaration gives it a shape. The declaration is the store's own, so it states the four operations the store uses rather than copying the runtime's whole surface.

## Package contents

```text
ohara-<version>.tgz
├─ package.json          manifest above
├─ dist/                 compiled host, CLI and modules
│   └─ cli/
│       ├─ main.js       `ohara`
│       └─ invocation-entry.js   `_`
├─ app/dist/             built workspace the host serves
├─ docs/                 implementation contracts
├─ concepts.md           vocabulary
├─ spec.md               technical specification
├─ README.md             what the system is, install and uninstall
└─ DEVELOPING.md         build, test and contract conventions
```

`src/` is absent. The package carries compiled output, not the sources it was compiled from.

## Build pipeline

```text
pnpm install
     │
     ├─ pnpm build                    tsc -p tsconfig.build.json  →  dist/
     ├─ pnpm build:app                vite build                  →  app/dist/
     ├─ pnpm pack                     prepack runs both           →  ohara-<version>.tgz
     │
     └─ pnpm build:binary             bun build --compile         →  dist/ohara
```

`build:binary` runs both builds first, because the executable serves the workspace and a binary compiled before `app/dist/` exists would carry no assets.

## Standalone binary

```text
dist/ohara                 one executable, Bun runtime and modules embedded
app/dist/                  assets the executable serves, resolved beside it
```

A compiled archive exposes no real directory, so `import.meta.dirname` resolves inside the archive and points at no filesystem location. The executable therefore locates its assets from `process.execPath`, which is the file's own path both under `bun run` and when compiled. The CLI resolves the directory before it constructs a host, so the npm package and the standalone binary both serve the workspace from a directory that exists rather than from a path that is assumed.

Assets are not embedded in the executable. Pi's binary channel copies its themes, templates and images beside the binary for the same reason, and the consequence carries over here: the directory and the executable ship together, and an asset directory missing from the distribution is a workspace the host cannot serve.

## Desktop bundle

```text
O'Hara.app/Contents/
├─ MacOS/O'Hara                 the Electron shell
└─ Resources/ohara/
   ├─ ohara                     the host, a Bun-compiled binary
   └─ app/dist/                 the workspace, resolved beside its parent
```

The tree lists only what O'Hara decides; the remaining bundle structure belongs to electron-builder.

`Resources/ohara/ohara` is the same file the standalone binary form produces, and `Resources/ohara/app/dist` is the same build output that is an npm package member. The shell supplies windows and native capabilities only, and the host still runs as its own process, so the database driver remains `bun:sqlite`.

The resource level serves both readers of that directory. The host resolves `app/dist` beside its executable, per [§Standalone binary](#standalone-binary), and the shell's fixed-origin handler serves the same directory for the window, per [desktop-app §Workspace origin](desktop-app.md#workspace-origin). Flattening it to `Resources/ohara/app-dist` breaks both at once: the host starts normally while serving no workspace, and the window opens on a handler that resolves no document, so the failure presents as a blank interface rather than as a startup error.

The bundle membership is not the npm package's allow-list: the npm package ships `docs/` and `concepts.md` as implementation contracts, while the bundle carries no `src/`, `tests/` or `docs/`.

On macOS a bundle without Developer ID signing and notarization opens only after the user allows it in system settings. A refusal presents as an application that will not open, which is indistinguishable from a missing dependency.


## Entry executability

A `bin` target becomes runnable through two properties that come from different places.

| Property | Source | Consequence |
| --- | --- | --- |
| Interpreter | First line of the emitted file | Each entry source begins with `#!/usr/bin/env node` |
| Execute bit | The packer, on the `bin` target | `npm pack` and `pnpm pack` set `0755` |

`tsc` keeps a shebang that is already present and emits the file without an execute bit, whether the source was `0644` or `0755`. The packer then marks every file a `bin` field names as executable, and the installed link resolves to it. Both entries need the shebang in the TypeScript source, and neither needs a `chmod` step in `build`.

A file whose first line is a comment is read as a shell script when executed directly. The failure is the shell's, not Node's: it reports the first path-shaped line as `line 1: <path>: is a directory` and keeps parsing the remaining JavaScript as shell.

## Ignore files and packing

Version control and packing read different rules, and a nested ignore file is where the two meet. The package root's `.gitignore` filters which paths a `files` whitelist can name; an ignore file below the root is read by the packer as that subtree's packing rule, and it overrides `files`.

With `files` naming `app/dist` and `app/.gitignore` containing `dist/`, the packed tarball holds `dist/` and omits `app/dist/`, so the installed host serves no workspace. The same file with no rule in it, or a `.npmignore` beside it, leaves the built workspace in the package while `app/dist/` stays out of version control.

Both directories are therefore version-ignored and both ship. `app/.gitignore` carries the git rule, and `app/.npmignore` is what packing reads for that subtree; it states no exclusion, because the root `files` list is what decides the package contents.
