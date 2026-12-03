# Pi Integration

> - **Document scope** — Defines source-module integration, session ownership and extension loading; execution transitions belong to [run-lifecycle](run-lifecycle.md).
> - **Embedded execution** — O'Hara owns Agent sessions, not a terminal client wrapped around another product.
> - **Upstream locality** — Pi-specific API knowledge stays in the integration Module.

Terminology follows [concepts.md §Agent Run and §RLM Runtime](../concepts.md). Pi modules are built and imported with the application. Running O'Hara does not require a globally installed `pi` command, a Pi CLI subprocess or Pi RPC.

## Reused modules

| Module | Reused facility |
| --- | --- |
| pi-coding-agent | Session SDK |
| pi-agent-core | Agent loop |
| pi-ai | Model access |

`createAgentSession` and `SessionManager` are imported from `@earendil-works/pi-coding-agent`. The session SDK uses the lower-level Agent/model modules; O'Hara does not implement another model invocation loop. Pi TUI and pi-durable do not own application execution.

## Session ownership

```text
Browser workspace
        ⇅ HTTP / WebSocket
O'Hara host process
        ├─ main AgentSession
        ├─ child AgentSession
        └─ fork AgentSession
```

Each execution generation owns a separate `AgentSession`, `SessionManager`, native session file, resolved model and tool scope. Independent sessions do not require independent operating-system processes. Session independence is not filesystem, network or credential isolation; enforcement follows [tool-execution](tool-execution.md).

The host keeps session references and event subscriptions alive independently of viewers. Browser detach releases a viewer subscription, not the session. Only one live session writer may own a native session file. Host shutdown cancels and disposes its sessions; closing a browser never calls session disposal.

## Construction

```typescript
import { createAgentSession, SessionManager }
  from "@earendil-works/pi-coding-agent";

interface SessionLaunch {
  executionId: string;
  cwd: string;
  agentDir: string;
  modelProfileRef: string;
  scopeRef: string;
  configurationRef: string;
  sourceSessionPath?: string;
}
```

The host resolves the profile, scoped tools, settings and resource loader, then injects them into `createAgentSession`. A new execution uses `SessionManager.create`; continuation opens the deliberately selected file with `SessionManager.open`, never an implicit most-recent session. Host-private paths are resolved by the host and cannot be chosen through an unauthenticated browser payload.

## Model Profile resolution

A Model Profile is a revisioned configuration entry, not a provider name embedded in a call. Resolution takes `modelProfileRef`, reads the pinned revision, and produces the provider, concrete model, invocation settings and credential reference that `createAgentSession` receives.

```typescript
interface ResolvedModelProfile {
  profileId: string;
  revision: string;
  provider: string;
  model: string;
  settings: Record<string, unknown>;
  credentialRef: string;
  capabilities: string[];
}
```

`capabilities` names what the profile can do, such as `tool_use`, `vision` or `long_context`; a capability absent from this list is not available. A caller that requires a capability absent from the resolved profile fails before the session is created; the host does not substitute another provider or silently drop the requirement. An unresolvable reference, a revoked credential or a model the provider no longer serves is an explicit launch failure.

A built-in provider resolves without any extra declaration: when `provider` names an entry in Pi's own catalog, the host resolves the model by that name and supplies only the value taken from the credential reference. A custom provider needs a provider configuration on the host side, whose convention and shape [app-configuration §Credentials and permissions](views/app-configuration.md#credentials-and-permissions) owns. In both cases the name is the whole input: the host looks up what that name refers to and does not infer from surrounding configuration what the user meant by it.

Resolution reads the revision pinned by the launch, so a configuration edit does not change a running execution's model identity. Credential values are read at request time from protected host configuration and never enter the resolved profile record, a prompt or a viewer payload.

A model name written into configuration must resolve to an entry in the catalog. A name the catalog does not offer is an explicit launch failure rather than a fallback to a neighbouring model: the name is the model identity the user selected, and substituting it would leave "which model did I choose" without an answer. That rule has no exception, so the profile [onboarding](onboarding.md) writes resolves the same way, and a name it cannot resolve is reported as the startup failure it is rather than silently repaired.

### Which profile a launch resolves

A launch names the profile it runs. There is no document-level selection: a document declares profiles and chooses none of them, because a profile a document prefers is a default under another spelling, and the same reasoning that removed `[profiles.default]` removes `selected_profile` with it.

```typescript
// src/cli/configured-profile.ts
configuredProfile(dataRoot: string, profileId: string): ModelProfileRecord | undefined
profileRefusalOf(value: Record<string, unknown>, profileId: string, environment?): Promise<string | undefined>
```

A launch that names no profile fails with the accepted ids listed, because the alternative is to pick one, and a pick is a default under a shorter route than the one this section removed.

`profileRefusalOf` judges the named profile rather than a selected one, so the gate refuses a launch whose profile the catalog does not serve and says which name it rejected. A name the document does not declare is its own refusal, because it is a launch asking for something the file does not hold — a different fact from a profile the catalog stopped serving.

Env overrides name a profile rather than replace the document: `OHARA_MODEL_PROFILE` holds a whole reference, `ohara://configuration/<id>?revision=<n>`, and `OHARA_PROFILE_<ID>` holds that profile's payload as JSON, the id upper-cased with every run of characters outside `[A-Z0-9]` replaced by `_` — the same derivation `OHARA_PROVIDER_<ID>` uses. The document wins for an id it declares, and the environment is read for an id it does not, so a scenario can supply a profile before a document exists without shadowing one the user wrote. [app-configuration §Configuration file](views/app-configuration.md#configuration-file) restricts profile ids to lowercase letters, digits and `-`, which is what keeps the derived variable an upper-cased spelling of the id. Both forms are the automation path, not a second configuration surface: neither is written by the panel, and neither changes what the document says. A host given one value serves a scripted purpose, where every launch it runs is the same model and a per-command argument would state the same name again.

## Session calls

Use `session.prompt` for initial/idle input and `session.steer` or `session.followUp` for explicitly selected active-delivery behavior. A prompt promise resolving marks that SDK operation's completion, not goal fulfillment. Extension-handled input that starts no Agent work must not leave a waiter expecting a new turn.

`session.subscribe` returns an unsubscribe function. `message_end` identifies a completed native message; `agent_settled` identifies no further automatic Pi continuation. `agent_end` alone is not a final-idle signal. The host normalizes events with execution/generation identity and preserves native entry references before exposing the projection described in [storage](storage.md).

`session.abort` stops work and waits for idle; `session.waitForIdle` waits without requesting cancellation. `session.dispose` is host lifecycle cleanup, not viewer detach. Promise rejection, provider failure and extension failure become explicit execution outcomes. The event loop continues servicing child sessions and HTTP/WebSocket while an asynchronous tool waits.

## Resource loading

The host supplies an application-controlled ResourceLoader: instructions, tools, extension paths and settings are explicit. The SDK's default discovery is not an access policy. Project context files, user extensions, prompt templates, skills and MCP integrations are not silently inherited merely because a session has a working directory.

`cwd` controls the session's project/tool context; `agentDir` controls its private Pi resources. They are resolved independently of a browser's directory input. Provider secrets stay in protected host configuration and are not put into prompts, native public outputs or viewer payloads.

For trusted extensions, `DefaultResourceLoader` supports `additionalExtensionPaths` and `extensionFactories`, followed by `reload`. When this loader is used, its resolved resources must satisfy the explicit resource policy before the session is created. Extensions are trusted in-process code and are not sandboxed by their tool declarations.

An enabled extension requiring `session_start` receives lifecycle binding through `await session.bindExtensions({})` before work begins. Tool registration alone is not evidence that lifecycle initialization ran. A replacement AgentSession gets fresh subscriptions and the required lifecycle binding; old-session listeners are not reused. The host does not assume that terminal UI handlers exist in an SDK session.

## Extension boundary

Extension registration and loading are a stable boundary: a later integration registers through the same loader and the same resource policy, so adding one does not change the execution contract. The boundary carries registration, resolution against the resource policy, lifecycle binding and teardown.

```typescript
interface ExtensionRegistration {
  extensionId: string;
  source: "builtin" | "path" | "factory";
  requiresSessionStart: boolean;
  declaredTools: string[];
}
```

A registration declares the tools it may add; the declaration is not an authorization. Every declared tool still passes the scope check in [tool-execution §Capability enforcement](tool-execution.md#capability-enforcement) before it can be invoked, and a registration cannot widen a child's delegation.

The boundary does not include a marketplace, third-party distribution or inter-plugin dependency resolution. Those are absent rather than stubbed: no interface offers an entry for them and no placeholder implies they are coming. Keeping the boundary is not availability of a plugin ecosystem.

Distribution, installation and the `ohara pi` command family belong to [pi-extensions](pi-extensions.md).

## Application tools

RLM, Memory, RAG, Goal Harness, messaging, Alias and presentation tools invoke their owning TypeScript Modules directly from asynchronous tool callbacks. Cancellation and results follow that callback's lifetime and the owning Module's durable request identity.

Pi extension tools use `registerTool` and its TypeBox-compatible parameter schema. Application validation shares those schema declarations. The callback receives tool-call identity and cancellation, checks current authority and awaits the Module result. A missing host capability returns a tool failure, not a raw filesystem or shell fallback.

Existing Pi Bash/tool execution is reused subject to [tool-execution](tool-execution.md). Familiar commands are not re-registered as application CLI wrappers. Web tools are loaded from pi-web-access under that document's extension contract.

## Skills and MCP

Skills and MCP servers use Pi's existing extension capability. Neither changes the execution contract.

A skill is a discoverable, listable set of instructions loaded on demand. An execution sees the available skills and their descriptions and reads full content when needed, rather than having every skill body injected into each call. A skill's availability is bounded by Capability Scope; discovering a skill does not grant the capabilities it describes.

An MCP server is an external tool server reached over the MCP protocol. Connection, tool discovery and invocation follow MCP's own semantics; the host owns the connection lifecycle and authorization, and an execution sees only the tools granted to it. An MCP-provided tool is authorized the same way as a local Toolset entry: discoverable is not executable, and a declared capability is not an actual permission.

Both are extensions and neither relaxes the core contract: connecting an MCP server does not widen Capability Scope, and loading a skill does not grant new resource access. A connection failure, an unavailable server and a failed tool invocation are explicit states, never silently degraded into "this tool does not exist".

## Native continuation

`SessionManager` remains authoritative for native history; assigning Agent message arrays is not a persistence mechanism. Safe leaf selection, branch construction and application continuation state follow [run-lifecycle §Checkpoints](run-lifecycle.md#checkpoints). Session creation over the resulting native file uses the construction/resource rules above.

## Verification seam

Vitest exercises session ownership, cancellation, event normalization and request reconciliation through a controllable session implementation. Separate integration checks exercise real Pi source modules and pi-web-access with the same configuration path. Playwright covers browser attachment and controls according to [run-workspace](views/run-workspace.md). Test fixtures are not evidence of provider or extension compatibility. [agent-scenario-generator](testing/agent-scenario-generator.md) supplies a scripted session adapter for UI exploration and a separate scripted model-response adapter beneath real Pi for native/session checks. Both share the scenario definition; a session substitute cannot satisfy the native-continuation lane.

## Upstream references

- [Pi SDK](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sdk.md)
- [Full-control SDK example](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/examples/sdk/12-full-control.ts)
- [SessionManager source](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/session-manager.ts)
- [Extensions](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)
