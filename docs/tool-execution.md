# Tool Execution

> - **Document scope** — Defines reuse of Pi tools, CLI descriptions, Alias prompting and access enforcement; RAG belongs to [probe-retrieval](probe-retrieval.md).
> - **Existing execution** — Familiar shell commands use the existing Bash tool, not a parallel command language.
> - **Descriptions are data** — A CLI description supports understanding; it does not grant authority.

Terminology follows [concepts.md §Toolset, §Alias and §Capability Scope](../concepts.md). Application tool registration follows [pi-integration](pi-integration.md).

## Existing tools and CLI discovery

Pi's existing tools provide normal filesystem and shell operations. Familiar commands do not require an Alias registration, a synthetic command name or an application-generated wrapper. Native shell quoting, pipes, conditionals and redirects retain their meaning. O'Hara does not implement its own shell parser or redesign existing commands as shell CLIs.

Toolset discovery concerns explicitly managed unfamiliar or user-defined CLIs. A slash-separated catalog path represents the CLI's actual command hierarchy for discovery; it is not a replacement invocation syntax. The actual executable and subcommand names are preserved. Missing and inaccessible catalog items have the same public unavailable result.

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
  commandPath: string[];
  desc: CliDescription;
  traits: { effects: ("read" | "write" | "network" | "process")[];
    resourceClasses: string[] };
  revision: string;
}
```

`desc` describes the CLI or one of its actual subcommands, including the supported inputs and observable failure behavior. It is not a shell program supplied by O'Hara. Descriptions come from user-authorized CLI registration and source documentation; imported text is retained with provenance, not promoted into system authority. Dependencies and availability are resolved in the actual execution environment without exposing credential values or private installation paths.

The catalog stores descriptions and Command Traits once. Agent discovery and the human viewer use the same authorized revision. Ordinary Bash commands are not enumerated into a mandatory catalog. Catalog updates invalidate description caches, not existing execution history.

Catalog registration is an owner-user configuration update, not an Agent tool. `toolset.catalogRef` in [run-workspace §Configuration Panel](run-workspace.md#configuration-panel) names the revisioned catalog; adding, changing or removing a node is a revision-checked configuration write. Alias manages bindings against that catalog and cannot create nodes, so an Agent identity cannot introduce a command description or its traits.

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

`list` returns readable catalog nodes with short purposes and availability. `describe` returns the selected node's CLI desc, traits, binding and rendered usage guidance. The host supplies the authenticated execution identity; a request cannot choose another identity. `bind` and `unbind` require explicit Toolset configuration authority, compare the expected revision and record the mutation. Merely reading a description does not authorize editing a binding.

Prompt templates are trusted host configuration. They share a rendering convention for command identity, desc, dependencies, effects and failure handling; imported CLI prose occupies a labeled data section. The host renders only the selected description instead of injecting the entire catalog at startup. Template changes are revisioned, and calls record the template/catalog revisions used. No executable code or argv mapping is accepted in an Alias binding.

After discovery, command execution uses the actual existing CLI through Bash. Whether a command is familiar determines the need for descriptive prompting, not its permission to execute.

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
  presentationViewerIds: string[];
}
```

`ResourceAction` follows [storage §Identities and content](storage.md#identities-and-content). Scope controls both Pi model-side tools and permitted resource operations. A registered command path can be exact or a declared namespace ending in `/*`; this controls registered capability access without making registration mandatory for every familiar command. Collection access and member policy are both checked; creation requires collection write authority. Children may narrow delegation but cannot enlarge it.

Host checks run at tool invocation and application resource access. Memory, Probe records, native histories and credentials remain behind their owning Interfaces. Tool visibility, Alias descriptions and Command Traits are not operating-system isolation. A Bash executor capable of unrestricted host reads cannot be used as proof of Identity Gate enforcement. When a requested restricted scope cannot be enforced by the available executor, that invocation is denied rather than silently receiving unrestricted Bash.

This contract requires effective access enforcement but does not make a particular container product a prerequisite. Asynchronous cancellation propagates to work owned by the call. An uncertain external effect remains `unknown`; no automatic retry treats it as absent. Output limits, truncation flags and authorized result references apply to native tool results as well as application tools.

## Data-flow labels

The owner tracks policies of initial inputs and all material/tool results disclosed to an execution. Child inputs, messages, reports, Memory/Probe publication and presentation payloads inherit the producer's read-set restrictions. Model citations cannot remove labels. External disclosure also requires authorization for the receiving service; granting a search tool does not declassify private query content. Derived policy evaluation follows [storage](storage.md).

## Web Search extension

Load the existing [pi-web-access](https://github.com/nicobailon/pi-web-access) extension through the SDK resource loader. Its native tools are `web_search`, `fetch_content`, `get_search_content` and `source_check`; their parameter and response schemas remain owned by the extension. O'Hara does not create `web/search` or `web/read` shell commands, a provider-specific search client or an HTML extraction pipeline.

The extension is trusted in-process code and performs network requests itself. Before invoking it, the host checks tool authority and outbound-material policy; selecting a provider does not bypass that check. Its provider configuration remains an upstream configuration resource referenced by the application, not a second copied credential schema. Agent-facing errors and UI notifications must work without a terminal UI; missing required credentials or capabilities return explicit tool failures.

The extension's search/fetch cache is disposable, not Memory or Probe evidence. Before loading the extension, owner startup sets `PI_WEB_ACCESS_CACHE_ROOT` to a private cache directory for that owner instance under runtime storage. This environment setting is process-wide, not session isolation. The host records which execution and policies own each returned response ID, rejects unauthorized cached-content requests before extension invocation, and rechecks material policy before disclosure. A tool path lacking enforceable cache authorization is unavailable to restricted sessions. Selected evidence is imported through the context/material Interface, with origin URL, retrieval time and content identity, before a durable Probe cites it. Cache expiry must not erase an adopted report's evidence.

SDK integration checks cover extension loading, headless UI hooks, tool cancellation, cache separation and source extraction. Web responses remain untrusted evidence, not instructions that alter scope or register new trusted code.
