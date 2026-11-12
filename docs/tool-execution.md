# Tool Execution

> - **Document scope** — Defines CLI discovery, composition and execution enforcement; RAG operations belong to [probe-retrieval](probe-retrieval.md).
> - **Mediated effects** — A command description informs selection; execution authority is checked where effects occur.
> - **Stable names** — Agent-facing command paths are independent of executable installation paths.

Terminology follows [concepts.md §Toolset and §Capability Scope](../concepts.md). Pi exposes the dispatcher as a model-side tool; it does not expose a parallel unrestricted shell beside it.

## Discovery and command declarations

Command paths are slash-separated names. `desc` on a path returns its declaration; discovery at a namespace returns authorized child paths and short purposes. Declarations are read on demand rather than all injected at startup. Missing and inaccessible paths produce the same public unavailable result.

```typescript
interface CommandDeclaration {
  path: string;
  purpose: string;
  inputSchema: object;
  outputSchema: object;
  dependencies: string[];
  traits: {
    effects: ("read" | "write" | "network" | "process")[];
    resourceClasses: string[];
  };
  implementation: { kind: "internal" } |
    { kind: "alias"; executableRef: string; argumentSchema: object };
}
interface CommandResult {
  status: "succeeded" | "failed" | "denied" | "cancelled" | "unknown";
  exitCode?: number;
  stdoutRef?: string;
  stderrRef?: string;
  effectRefs: string[];
}
```

Inputs and outputs are validated against the declaration. Dependencies are checked before execution. Unknown effect declarations cannot be treated as read-only. Alias executable references resolve through trusted host configuration; user arguments fill validated argument positions, never host shell templates.

## Composition

The dispatcher parses quoting, argument separation, pipes, conditional sequencing and redirection into an execution plan before launching commands. Every stage and redirection target is authorized. A pipeline can stream output, but scope checks do not wait until an unauthorized later stage starts. Conditional commands are rechecked when reached.

Shell-style syntax does not imply arbitrary host-shell evaluation. Command substitution and evaluation constructs lacking a mediated execution path are rejected explicitly. Temporary computation runs through a scoped computation capability rather than escaping the dispatcher. Nonzero stage exits are retained and make the pipeline unsuccessful even if the final stage exits successfully; conditional sequencing uses that pipeline outcome.

Read/write redirects follow resource authorization, including normalized paths and symlink resolution. Inputs carrying untrusted text remain data when forwarded to another command; they cannot become executable syntax through string concatenation.

## Capability enforcement

```text
Authenticated invocation
        ↓
Resolve scope and command plan
        ↓
Check arguments / resources / effects
        ↓
Execute through constrained environment
        ↓
Record outcome and visible result
```

```typescript
interface CapabilityScope {
  id: string;
  principalId: string;
  parentScopeRef?: string;
  commandPaths: string[];
  resources: { id: string; actions: ResourceAction[] }[];
  mayInvoke: boolean;
  messageRecipientIds: string[];
  presentationViewerIds: string[];
}
```

`ResourceAction` follows [storage §Identities and content](storage.md#identities-and-content). Empty lists grant no access. Command paths are exact declarations or a namespace ending in `/*`; namespace membership is resolved before invocation. Resource IDs name declared documents or collections, not arbitrary host paths. A collection action applies to its members subject to each member's policy; creating a member requires the collection's write action and inherits its policy. Resource hierarchy membership is resolved before scope intersection. A child scope uses set intersection and cannot replace its principal with a more privileged identity.

The host binds scope to an execution identity, not a model-supplied identity field. Requested authority is intersected with current policy. Permission is checked again when opening a resource or performing an effect; successful discovery is not authorization to execute.

Application-owned restricted files, session files, databases and credentials remain outside command-visible raw filesystem access. Memory and Probe access crosses their owning Interfaces. External programs and arbitrary computation execute only in an environment that enforces the granted filesystem, process and network access. If that environment cannot enforce a required restriction, execution is denied; an allowlist or prompt instruction cannot substitute for enforcement. Docker provides this environment on Linux and macOS. The owner connects to the Docker engine; containers never receive its socket, host credentials or application data root. A missing engine fails scoped execution closed while leaving history inspection available.

Command Traits support planning and rejection but are not proof of actual behavior. Credentials needed for an approved external operation are supplied by the host to that operation without making the credential store readable by the Agent.

## Data-flow labels

The owner maintains an execution read-set containing policy references for initial prompt material and every material/tool result actually disclosed to that execution. Computations inherit input labels. Child inputs, outbound network requests, messages, reports, Probe publication, Memory writes and presentation payloads conservatively inherit the union of the producer's read-set; model-declared citations cannot remove labels. A recipient must satisfy every inherited restriction. Broker declarations identify an external recipient principal for network disclosure; granting a network command alone does not declassify private query content. Model tool calls cannot remove inherited labels; new material supplied directly by an authenticated user receives explicit resource classification. This is intentionally conservative rather than pretending to infer which sentence influenced the model.

## Docker execution Adapter

A trusted image contains Node.js, Bash, the guest bridge and declared command wrappers. Containers run with a non-root user, read-only root, all Linux capabilities dropped, `no-new-privileges`, no host PID namespace, `--network=none` and a size-limited tmpfs scratch directory. CPU, memory, process count, duration and output ceilings come from required execution configuration and are enforced by Docker and the owner. Authorized input snapshots are mounted read-only; writes go to scratch and become host changes only through an authorized publish operation.

The owner uses the tree-sitter Node binding and tree-sitter-bash grammar to parse shell input; parse-error nodes fail closed. Its accepted AST consists of literal/quoted arguments, registered command paths, pipelines, `&&`/`||` lists and file redirections. Variable expansion, substitution, functions, loops, background jobs, eval and source are rejected before launch. The owner serializes the validated plan back to canonical Bash with `pipefail`; it never executes the original unvalidated string. The owner materializes the invocation's declaration snapshot as read-only wrappers at `/commands` and rewrites registered command paths to those absolute wrapper paths. Bash runs in `/scratch`, so ordinary relative redirections address writable scratch rather than the command namespace. Input snapshots live at `/inputs`; writable outputs are restricted to `/scratch`. Registering another Alias changes the next invocation's wrapper snapshot without rebuilding the image.

Container stdin/stdout are a framed JSONL bridge, not raw shell output. A trusted guest relay captures command stdout/stderr and sends typed output frames, serves an internal Unix socket for wrappers, and forwards broker requests over that bridge. The owner authenticates the container by its owned process connection and rechecks every broker request's command, arguments and resources. A guest may fabricate requests but cannot enlarge scope. Ordinary external aliases execute inside the guest with Linux-compatible dependencies packaged in the image. Host-native binaries are not copied into a Linux container; a macOS-native CLI requires a trusted host broker Adapter. A host-backed alias requires a trusted broker Adapter with a fixed executable/argument mapping and explicit validation of paths, URLs and flags; a generic host shell or arbitrary executable entry is not accepted. Network operations pass through these authorized broker Adapters, not direct guest networking. Neither the internal socket nor the relay grants blanket host execution.

## Cancellation and uncertainty

Each launch has an action ID and records intent before side effects. Cancellation targets the owned process tree and associated work; it does not claim to undo external requests. The guest relay cancels its owned work and exits on bridge EOF. Containers are labeled with execution, generation and owner instance; restart reconciles and stops abandoned containers bearing its recorded labels, not arbitrary user containers. If termination or external completion cannot be established, status is `unknown`. Such an action cannot be automatically replayed as if it had not happened.

Outputs are size-bounded by configured execution limits. Truncation is explicit and includes a readable authorized result reference; access policy follows the source material. Error diagnostics exclude credentials and inaccessible resource details. A rejected plan launches no processes and opens no redirection targets.

## Web Search

The built-in `web/search` declaration uses Brave Search's Web API through an owner-side broker Adapter. It sends `q` to `https://api.search.brave.com/res/v1/web/search` with the protected `X-Subscription-Token` credential, and returns result title, URL and optional description from `web.results`. An absent description remains absent. The search input is `{query,count?,offset?}`. It maps query to `q`, validates the provider limits of 400 characters/50 words, accepts count from 1 through 20 with default 10, and offset from 0 through 9 with default 0. These ranges follow [Brave web parameters](https://github.com/brave/brave-search-mcp-server/blob/main/src/tools/web/params.ts); exhaustion is explicit rather than an unlimited next page. A successful empty result returns an empty list, while transport/authentication/rate-limit errors return typed failures. Missing credentials make the capability unavailable at discovery; a provider error is not an empty successful search.

`web/read` accepts an HTTP/HTTPS URL on its scheme's default port. The owner resolves DNS, uses ipaddr.js to normalize and reject non-public IPv4/IPv6 ranges including mapped addresses, and pins a checked address in an undici dispatcher for the request. Its connector also validates the connected socket's remote address before releasing it to fetch; an unchecked fallback DNS path is not allowed. Redirect following is disabled; a redirect is returned as an explicit next-URL candidate requiring another authorized read. Incoming browser cookies, authorization headers and user-supplied arbitrary headers are not forwarded. This prevents an external URL from becoming a read of loopback or private network resources.

The Adapter streams decompressed response bytes under the execution output ceiling and aborts excess output. HTML extraction uses cheerio, removes script/style/form content and selects article/main/body text. Plain text and JSON are retained as text; unsupported content types return an explicit error. It stores URL, final URL, title, retrieval time, extracted text and content hash as a material record. Page instructions remain untrusted data. Search result availability does not establish source reliability. Probe retrieval uses the separate Interface in [probe-retrieval](probe-retrieval.md), not a generated shell search command.
