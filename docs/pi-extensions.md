# Pi Extensions

> - **Document scope** — Defines how a Pi extension is described, fetched, installed, updated and hooked, and the `ohara pi` command family that does it; session construction and tool registration belong to [pi-integration](pi-integration.md), and the configuration file to [app-configuration](views/app-configuration.md).
> - **Compatibility, not the model** — Pi extensions are a compatibility surface. O'Hara's own extension system is a separate design; this document covers only the Pi side.
> - **Wrap, do not reimplement** — The host wraps Pi's own install mechanism. What it adds is the fetch policy, the grant and the command record; what it does not add is a competing way to install Pi extensions.
> - **Commands are read, not derived** — The host never guesses how a repository is built. An Agent reads the repository and records the commands; the host executes them.
> - **Installation is not authorization** — An installed extension is not an authorized one, and its declared tools still pass Capability Scope.

Terminology follows [concepts.md §Pi Extension](../concepts.md). A Pi extension is a distributable unit that adds capability to Pi. It is installed, updated and registered through [run-lifecycle §Run Executable](run-lifecycle.md#run-executable), which owns the process that loads it.

## Why the host does not build

Repositories differ: one needs a package manager, another a build step, a third a native module. A host that derived an install recipe would work for the layouts its authors anticipated and fail for every other one.

So the host records the commands an Agent read out of the repository and executes them on the user's behalf. That is what makes one mechanism work across authors who never agreed on a layout, and it is also what lets an extension add a hook the host has no concept of.

This is a property of the compatibility surface, not of O'Hara's own extension design. A first-party extension has a layout O'Hara defines, so it can be built by the host; a third-party Pi extension does not, so it cannot.

```typescript
interface PiExtension {
  extensionId: string;
  name: string;
  description: string;
  source: {
    kind: "github" | "local";
    /** Repository URL for a github source; an absolute path for a local one. */
    location: string;
    /** Optional pinned ref; absent means the default branch. */
    ref?: string;
  };
  version?: string;
  commands: {
    install: string;
    update: string;
    /** How the host learns the installed version, when the extension reports one. */
    version?: string;
    /** Additional hooks the extension needs, keyed by the host's hook name. */
    hooks?: Record<string, string>;
  };
  /** Who supplied the commands; the host records provenance for each. */
  commandProvenance: { field: string; by: "agent" | "user"; at: string }[];
  declaredTools: string[];
  state: "available" | "installing" | "installed" | "failed" | "update_available";
  installedVersion?: string;
  lastError?: { code: string; message: string; at: string };
}
```

`source.location` is a repository URL, not a tarball URL and not a package name: the host records where the extension comes from so a later update resolves the same origin. `ref` pins a branch, tag or commit; an unpinned extension updates to whatever the default branch holds, which is a choice the user makes rather than a default the host assumes.

`commands` are recorded, never derived. Each command is a shell invocation with the extension's directory as its working directory, and none is interpolated with user input. `hooks` carries commands the extension needs at points the host names — a post-install step, a session-start step — so an extension can attach behaviour the host has no built-in concept for.

`commandProvenance` records who supplied each command. A command an Agent read out of a repository and a command a user typed are both valid, and a reader can tell them apart.

`commands.version` is optional. When present, the host runs it after install or update to learn the installed version; when absent, `installedVersion` stays unknown rather than being guessed from the repository.

Installation and registration are separate steps. An installed extension is not an authorized one: `declaredTools` is a declaration, and every tool still passes the scope check in [tool-execution §Capability enforcement](tool-execution.md#capability-enforcement). Installing an extension never widens a scope.

A failed install records `lastError` and leaves the extension `failed`; it does not silently retry. A failed update leaves the previously installed version in place and reports the failure, because a half-updated extension is worse than a stale one.

## Installation credential

Recording commands is a configuration write, and a configuration write that leads to shell execution is exactly what an attacker would want. The host therefore requires a credential for it.

```typescript
interface InstallationGrant {
  grantId: string;
  extensionId: string;
  /** The only fields this grant may write. */
  fields: ("install" | "update" | "version" | "hooks")[];
  issuedAt: string;
  expiresAt: string;
  /** Bound to the conversation that requested it. */
  conversationId: string;
}
```

The grant is issued when the application opens the assisted-installation conversation and is injected into that conversation's prompt. It is scoped to one extension and to the command fields, so a compromised or confused Agent cannot use it to rewrite an unrelated extension or to touch any other configuration.

A write without a valid grant is refused with `installation_grant_required`, and the refusal names the extension. A grant that has expired, that names a different extension, or that was issued for a different conversation is refused the same way; the host does not explain which check failed, because that distinction only helps someone probing.

The grant is not a provider credential and is not stored in the configuration file. It lives for the conversation that requested it and is discarded when that conversation ends.

## Fetch policy

The host fetches extension sources through a configured proxy rather than reaching the network directly. The proxy is deployment configuration, not a per-extension setting, so an extension cannot choose to bypass it.

```typescript
interface ExtensionFetchPolicy {
  proxyUrl?: string;
  allowedHosts: string[];
  timeoutMs: number;
}
```

A source whose host is not in `allowedHosts` is refused before any request is made. The refusal names the host, so a user can tell a policy denial from a network failure.

The policy is configured explicitly in the configuration file, not inherited from an environment variable the host happens to have:

```toml
[extensions.fetch]
proxy_url = "http://127.0.0.1:7890"
allowed_hosts = ["github.com", "codeload.github.com"]
timeout_ms = 60000
```

An unset `proxy_url` means a direct connection, which is a decision the user made by leaving it unset rather than a fallback the host chose.

## Command family

Extension management is `ohara pi`, a subcommand family of the executable. It is not a passthrough to a Pi CLI: the host defines a finite set of operations, validates each argument, and owns the help text. A Pi command that has no O'Hara operation is not reachable through this family.

```console
$ ohara pi list
$ ohara pi add <extension-id> --source <github-url> [--ref <ref>]
$ ohara pi install <extension-id> --grant <grant-id>
$ ohara pi update <extension-id> --grant <grant-id>
$ ohara pi remove <extension-id>
$ ohara pi commands <extension-id> --grant <grant-id> --install <command> --update <command> [--version <command>]
$ ohara pi hook <extension-id> run <hook-name>
```

Each subcommand prints one JSON object, following the same exit-code contract as the other control subcommands.

| Subcommand | Does | Requires grant |
| --- | --- | --- |
| `list` | Lists recorded extensions with state and installed version | No |
| `add` | Records a source; leaves the extension `available` | No |
| `install` | Resolves the source through the fetch policy, then runs the recorded install command | Yes |
| `update` | Same, for the recorded update command | Yes |
| `remove` | Removes the record; does not delete files the extension installed | No |
| `commands` | Writes the command fields | Yes |
| `hook` | Runs one recorded hook in the extension directory | No |

`add` and `install` are separate so a user can register an extension without installing it, and so an Agent can fill in the commands before anything runs.

`install` and `update` are the only paths that execute a recorded command. They resolve the source through `ExtensionFetchPolicy` first, so a blocked host fails before any shell runs.

The subcommand family is the whole surface. There is no separate host-side function an Agent could reach, because a second entry point would be a second place to enforce the grant and the fetch policy.

### Help text

The family owns its help. `ohara pi --help` lists the seven operations above with their arguments and the grant requirement, and each subcommand's help names the fields it writes. Help is generated from the same declarations the parser validates against, so a documented argument and an accepted argument cannot drift apart.

The help does not mention Pi's own CLI commands. A user who wants those reads Pi's documentation; this family documents only what O'Hara offers.

## Assisted installation

An extension that ships no commands is installed with an Agent's help. The application opens a task-free conversation — a `fork` view with no source task and no assignment — and asks the Agent to inspect the repository and propose the commands.

```text
user: install this extension
  │
  ├─ host records source, state = available
  ├─ host issues an InstallationGrant for this extension
  ├─ opens a task-free fork conversation, prompt carries the grant
  ├─ agent reads the repository, proposes install/update/version/hooks
  ├─ agent writes them through `ohara pi commands --grant`
  ├─ user reviews the recorded commands
  └─ host runs `ohara pi install --grant`
```

The conversation is a normal `fork` view: it has no task, no goal and no return slot, and it does not become a `Run`. Its only product is the command set the user confirms.

An Agent that cannot determine how an extension is built says so and records nothing. A guessed command is worse than no command, because it fails at install time with an error that looks like the extension's fault.

## Verification

Checks use a local fixture repository and a stub fetch policy, so no check reaches the network.

A recorded command runs in the extension directory and its exit code is reported. A source whose host is outside `allowedHosts` is refused before any process starts. A write without a grant is refused with `installation_grant_required`, and a grant naming a different extension is refused the same way. A failed install leaves the extension `failed` with `lastError` and does not retry. A failed update leaves the previous version installed. `ohara pi --help` lists exactly the seven operations, and no subcommand accepts an argument its help does not document.
