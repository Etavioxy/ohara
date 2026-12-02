# Tool Execution

> - **Document scope** — Defines reuse of Pi tools, CLI descriptions, Alias prompting and access enforcement; RAG belongs to [probe-retrieval](probe-retrieval.md).
> - **Existing execution** — Familiar shell commands use the existing Bash tool, not a parallel command language.
> - **Descriptions are data** — A CLI description supports understanding; it does not grant authority.

Terminology follows [concepts.md §Toolset, §Alias and §Capability Scope](../concepts.md). Application tool registration follows [pi-integration](pi-integration.md).

## Existing tools and CLI discovery

Pi's existing tools provide normal filesystem and shell operations. Familiar commands do not require an Alias registration, a synthetic command name or an application-generated wrapper. Native shell quoting, pipes, conditionals and redirects retain their meaning. O'Hara does not implement its own shell parser or redesign existing commands as shell CLIs.

Toolset discovery concerns explicitly managed unfamiliar or user-defined CLIs. A slash-separated catalog path is a classification path, and the same path is both the discovery identifier and the invocation identifier.

The toolset root is the `toolset/` directory under the data root, whose location [storage §Layout and ownership](storage.md#layout-and-ownership) owns. A root that does not exist reads as no registered entries: a data root with no managed CLI registered yet is a normal starting state, not a fault. A root that exists but holds no entries reads as empty too. The host neither creates the directory on the user's behalf nor refuses to start because it is empty. A root this host cannot read is a different answer: permission denied, or a path the filesystem will not address, is a catalog the host did not see rather than one with no entries, so it is reported and the entry point does not start on a partial catalog. The rule applies at every depth, because a category that cannot be entered hides its executables the same way the root does.

The last segment is the executable name. Every preceding segment is a category the executable belongs to. `finance/tax/e-tax` means the executable `e-tax`, filed under `tax`, filed under `finance`. The executable name is preserved exactly; the categories are the catalog's own filing, not part of the command.

Subcommands and arguments do not enter the path. They follow it as argv. `pdfcpu` invoked with `validate` is `_ work/design/client-a/pdfcpu validate`, not `_ work/design/client-a/pdfcpu/validate`. The path identifies which executable runs; everything after it is passed through unchanged.

Categories are ordered from general to specific, and a catalog is filed by environment, by domain, by purpose, by project, or by a mix of those naming logics. `finance/tax/e-tax` is domain-then-purpose; `work/design/client-a/pdfcpu` is environment-then-domain-then-project. No single axis is privileged, a catalog may combine them at different levels, and depth follows the filing rather than a fixed number of segments.

`commandPaths` matches classification paths, not command namespaces. An entry is either an exact path or a category ending in `/*`, and `*` occupies the final segment only, so it covers the executables filed under that category. A grant of `finance/tax/*` admits every executable filed there; a grant of `finance/tax/e-tax` admits that one entry. Neither says anything about the same executable invoked from a different path.

## Invocation entry

A catalog path is not resolved by the shell. `finance/tax/e-tax` contains slashes, so bash would treat it as a relative filesystem path and execute whatever file happens to sit there — which lets an Agent create that file and run unregistered code under a registered name. The path therefore reaches the CLI through a fixed entry point instead.

```console
$ _ work/design/client-a/pdfcpu validate brief.pdf
$ _ finance/tax/e-tax submit return.csv
```

The paths above are illustrative. A catalog entry exists only for a CLI the Agent invokes; a tool the host runs internally, such as the backup exporter in [storage §Storage Extension and backup](storage.md#storage-extension-and-backup), is not a catalog node and does not appear here.

`_` is a single executable on `PATH`, not a shell alias, so it works in non-interactive shells and does not depend on `expand_aliases`. It is equivalent to `ohara tool`: `_ work/design/client-a/pdfcpu validate brief.pdf` and `ohara tool work/design/client-a/pdfcpu validate brief.pdf` are the same invocation, and `_` exists so the common case does not carry the prefix. It takes the classification path as its first argument, resolves it under the toolset root, rejects a path that escapes that root, checks the resolved path against the catalog it read, and only then executes the executable named by the last segment. That last check is the catalog's own listing, so it establishes that the path names something registered rather than that this caller may run it. `commandPaths` is the execution's grant and is enforced where a tool call names its execution; an entry point admits any registered path, and it executes on behalf of an execution only when it is named one. Everything after the path is passed through unchanged, so subcommands, pipes, redirection, quoting and exit codes behave as they would for the underlying command.

A path whose last segment is a category rather than an executable is a discovery request, not an invocation: `_ work/design` lists that category's children and executes nothing. Because `_` is the only entry, a large catalog adds one `PATH` entry rather than one per node.

The shell never parses the catalog path, so a file placed at a matching relative path is never executed. `_` is not a shell parser either — bash still parses the whole command line; `_` parses only its own first argument.

## Terminal boundary

The authorized command entry point is a stable boundary: `_` and `ohara tool` are the only ways an execution reaches a catalog executable, and both resolve the path under the toolset root and check it against the catalog before executing. A later terminal surface invokes through this entry rather than opening a second execution path.

The boundary does not include multiplexing, session persistence or terminal emulation. Those are absent rather than stubbed: no interface offers an entry for them and no placeholder implies they are coming. Keeping the entry point is not availability of a terminal.

## CLI descriptions

```typescript
interface CliDescription {
  purpose: string;
  usage: string;
  inputs: string;
  outputs: string;
  dependencies: string[];
  sideEffects: string[];
  failureBehavior: string;
}
interface CliCatalogNode {
  id: string;
  cliId: string;
  parentId?: string;
  classificationPath: string[];
  desc: CliDescription;
  traits: { effects: ("read" | "write" | "network" | "process")[];
    resourceClasses: string[] };
  revision: string;
}
```

`desc` describes the CLI or one of its actual subcommands, including the supported inputs and observable failure behavior. It is not a shell program supplied by O'Hara. Descriptions come from user-authorized CLI registration and source documentation; imported text is retained with provenance, not promoted into system authority. Dependencies and availability are resolved in the actual execution environment without exposing credential values or private installation paths.

The catalog stores descriptions and Command Traits once. Agent discovery and the human viewer use the same authorized revision. Ordinary Bash commands are not enumerated into a mandatory catalog. Catalog updates invalidate description caches, not existing execution history.

The two sources join on the classification path and answer different questions. The toolset root decides which executables exist and where they sit; the revisioned configuration decides what each one is described as. A path present in configuration but absent from the root is an unavailable node, shown with the badge [toolset-browser §Empty, failure and waiting states](views/toolset-browser.md#empty-failure-and-waiting-states) defines, not a deleted one: removing an executable does not rewrite the description its author wrote, and restoring the file restores the node. A path present in the root but absent from configuration is a node with no description, which reads as unregistered rather than as usable.

Catalog registration is a host-user configuration update, not an Agent tool. `toolset.catalogRef` in [app-configuration §Host payload](views/app-configuration.md#host-payload) names the revisioned catalog; adding, changing or removing a node is a revision-checked configuration write. Alias manages bindings against that catalog and cannot create nodes, so an Agent identity cannot introduce a command description or its traits.

## Command Traits

`effects` declares what a command does to its environment; `resourceClasses` names the resource classes it reaches. Both are declared evidence, not authority: they narrow what a scope permits and never widen it.

| Effect | Meaning |
| --- | --- |
| `read` | Reads host or application state without changing it. |
| `write` | Changes host files or application state. |
| `network` | Makes outbound network requests. |
| `process` | Spawns, signals or terminates processes. |

A node whose effects are exactly `["read"]` is declared read-only; any other combination is declared state-changing. A scope admitting only read-only commands rejects a state-changing node before invocation. A scope admitting state-changing commands does not thereby admit every command path.

`resourceClasses` entries name the classes a command reaches, such as `filesystem`, `network`, `process` or `credential`. A class absent from the execution's resource grants is not reachable through that command; an unrecognized class grants nothing.

Registration requires a non-empty `effects` set. A node whose traits cannot be resolved is unavailable rather than defaulted to read-only.

Traits are checked before invocation and never replace the executor's own enforcement. A command declaring `read` still runs under the execution's filesystem and network restrictions, so an incorrect declaration cannot become the sole safety mechanism.

## Alias tool

Alias is a model-side tool named `alias`, not a shell abbreviation or parameter-rewriting Adapter. It binds managed CLIs to a centrally maintained prompting template. It does not rename `jq` into an invented application command, proxy every Bash invocation, or execute the CLIs it describes.

```typescript
type AliasOperation =
  | { operation: "list"; parentId?: string }
  | { operation: "describe"; nodeId: string }
  | { operation: "bind"; cliId: string; promptTemplateRef: string;
      expectedRevision: string }
  | { operation: "unbind"; cliId: string; expectedRevision: string };

interface AliasBinding {
  cliId: string;
  promptTemplateRef: string;
  revision: string;
}
interface AliasDescription {
  nodeId: string;
  desc: CliDescription;
  traits: CliCatalogNode["traits"];
  binding?: AliasBinding;
  renderedGuidance: string;
  catalogRevision: string;
}
```

`AliasOperation` is the required set, not a closed one. An implementation may declare further operations; the host validates every incoming operation against the declared set and rejects an undeclared one rather than passing it through. Adding an operation is a contract change recorded in this document, not a runtime extension point.

`list` returns readable catalog nodes with purposes and availability. `describe` returns the selected node's CLI desc, traits, binding and rendered usage guidance. The host supplies the authenticated execution identity; a request cannot choose another identity. `bind` and `unbind` require explicit Toolset configuration authority, compare the expected revision and record the mutation. Merely reading a description does not authorize editing a binding.

Prompt templates are trusted host configuration. They share a rendering convention for command identity, desc, dependencies, effects and failure handling; imported CLI prose occupies a labeled data section. The host renders only the selected description instead of injecting the entire catalog at startup. Template changes are revisioned, and calls record the template/catalog revisions used. No executable code or argv mapping is accepted in an Alias binding.

A managed CLI executes through `_`. A familiar command that is not in the catalog executes through Bash directly, with its own name and no entry point. Whether a command is familiar determines the need for descriptive prompting, not its permission to execute.

## Capability enforcement

```typescript
interface CapabilityScope {
  id: string;
  principalId: string;
  parentScopeRef?: string;
  toolNames: string[];
  commandPaths: string[];
  resources: { id: string; actions: ResourceAction[] }[];
  mayInvoke: boolean;
  messageRecipientIds: string[];
  presentationRecipientIds: string[];
}
```

`ResourceAction` follows [storage §Identities and content](storage.md#identities-and-content). Scope controls both Pi model-side tools and permitted resource operations. A `commandPaths` entry is a classification path, exact or a category ending in `/*`; it admits the executables filed under that path and does not admit a subcommand tree, because subcommands are argv rather than path segments. Matching is against the path resolved under the toolset root, never against the string the caller supplied, so a relative path that resolves elsewhere does not inherit a registered name's authority. Collection access and member policy are both checked; creation requires collection write authority. Children may narrow delegation but cannot enlarge it.

Host checks run at tool invocation and application resource access. Memory, Probe records, native histories and credentials remain behind their owning Interfaces. Tool visibility, Alias descriptions and Command Traits are not operating-system isolation. A Bash executor capable of unrestricted host reads cannot be used as proof of Identity Gate enforcement. When a requested restricted scope cannot be enforced by the available executor, that invocation is denied rather than silently receiving unrestricted Bash.

This contract requires effective access enforcement but does not make a particular container product a prerequisite. Asynchronous cancellation propagates to work owned by the call. An uncertain external effect remains `unknown`; no automatic retry treats it as absent. Output limits, truncation flags and authorized result references apply to native tool results as well as application tools.

## Data-flow labels

The host tracks policies of initial inputs and all material/tool results disclosed to an execution. Child inputs, messages, reports, Memory/Probe publication and presentation payloads inherit the producer's read-set restrictions. Model citations cannot remove labels. External disclosure also requires authorization for the receiving service; granting a search tool does not declassify private query content. Derived policy evaluation follows [storage](storage.md).

## Web Search extension

Load the existing [pi-web-access](https://github.com/nicobailon/pi-web-access) extension through the SDK resource loader. Its native tools are `web_search`, `fetch_content`, `get_search_content` and `source_check`; their parameter and response schemas remain owned by the extension. O'Hara does not create `web/search` or `web/read` shell commands, a provider-specific search client or an HTML extraction pipeline.

## Skills and MCP tools

Skills and MCP servers are extensions loaded through the same resource loader, and their tools enter the same authorization path as local Toolset entries. Mechanics of discovery, connection lifecycle and the shared authorization rule belong to [pi-integration §Skills and MCP](pi-integration.md#skills-and-mcp).

An MCP-provided tool is admitted only when its name appears in the effective `toolNames` and the invocation satisfies the same scope check as a local tool. A skill's declared capabilities are not added to `CapabilityScope`; a skill that describes a resource the scope does not carry cannot reach it. Neither source can widen a child's delegation beyond its parent's.

A connection failure, an unavailable server and a failed invocation are distinct explicit states. None of them is reported as an absent tool, because a caller that cannot distinguish "not granted" from "temporarily unreachable" would retry the wrong thing.

The extension is trusted in-process code and performs network requests itself. Before invoking it, the host checks tool authority and outbound-material policy; selecting a provider does not bypass that check. Its provider configuration remains an upstream configuration resource referenced by the application, not a second copied credential schema. Agent-facing errors and UI notifications must work without a terminal UI; missing required credentials or capabilities return explicit tool failures.

The extension's search/fetch cache is disposable, not Memory or Probe evidence. Before loading the extension, host startup sets `PI_WEB_ACCESS_CACHE_ROOT` to a private cache directory for that host instance under runtime storage. This environment setting is process-wide, not session isolation. The host records which execution and policies own each returned response ID, rejects unauthorized cached-content requests before extension invocation, and rechecks material policy before disclosure. A tool path lacking enforceable cache authorization is unavailable to restricted sessions. Selected evidence is imported through the context/material Interface, with origin URL, retrieval time and content identity, before a durable Probe cites it. Cache expiry must not erase an adopted report's evidence.

SDK integration checks cover extension loading, headless UI hooks, tool cancellation, cache separation and source extraction. Web responses remain untrusted evidence, not instructions that alter scope or register new trusted code.
