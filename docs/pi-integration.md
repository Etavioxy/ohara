# Pi Integration

> - **Document scope** — Defines source-module integration, session ownership and extension loading; execution transitions belong to [run-lifecycle](run-lifecycle.md).
> - **Embedded execution** — O'Hara owns Agent sessions, not a terminal client wrapped around another product.
> - **Upstream locality** — Pi-specific API knowledge stays in the integration Module.

Terminology follows [concepts.md §Agent Run and §RLM Runtime](../concepts.md). TypeScript and Node.js host the application; pnpm manages its source-module dependencies. Pi modules are built and imported with the application. Running O'Hara does not require a globally installed `pi` command, a Pi CLI subprocess or Pi RPC.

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
O'Hara headless owner
        ├─ main AgentSession
        ├─ child AgentSession
        └─ fork AgentSession
```

Each execution generation owns a separate `AgentSession`, `SessionManager`, native session file, resolved model and tool scope. Independent sessions do not require independent operating-system processes. Session independence is not filesystem, network or credential isolation; enforcement follows [tool-execution](tool-execution.md).

The owner keeps session references and event subscriptions alive independently of viewers. Browser detach releases a viewer subscription, not the session. Only one live session writer may own a native session file. Owner shutdown cancels and disposes its sessions; closing a browser never calls session disposal.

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

The host resolves the profile, scoped tools, settings and resource loader, then injects them into `createAgentSession`. A new execution uses `SessionManager.create`; continuation opens the deliberately selected file with `SessionManager.open`, never an implicit most-recent session. Host-private paths are resolved by the owner and cannot be chosen through an unauthenticated browser payload.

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

`capabilities` names what the profile can do, such as `tool_use`, `vision` or `long_context`. A caller that requires a capability absent from the resolved profile fails before the session is created; the host does not substitute another provider or silently drop the requirement. An unresolvable reference, a revoked credential or a model the provider no longer serves is an explicit launch failure.

Resolution reads the revision pinned by the launch, so a configuration edit does not change a running execution's model identity. Credential values are read at request time from protected host configuration and never enter the resolved profile record, a prompt or a viewer payload.

## Session calls

Use `session.prompt` for initial/idle input and `session.steer` or `session.followUp` for explicitly selected active-delivery behavior. A prompt promise resolving marks that SDK operation's completion, not goal fulfillment. Extension-handled input that starts no Agent work must not leave a waiter expecting a new turn.

`session.subscribe` returns an unsubscribe function. `message_end` identifies a completed native message; `agent_settled` identifies no further automatic Pi continuation. `agent_end` alone is not a final-idle signal. The owner normalizes events with execution/generation identity and preserves native entry references before exposing the projection described in [storage](storage.md).

`session.abort` stops work and waits for idle; `session.waitForIdle` waits without requesting cancellation. `session.dispose` is owner lifecycle cleanup, not viewer detach. Promise rejection, provider failure and extension failure become explicit execution outcomes. The event loop continues servicing child sessions and HTTP/WebSocket while an asynchronous tool waits.

## Resource loading

The owner supplies an application-controlled ResourceLoader: instructions, tools, extension paths and settings are explicit. The SDK's default discovery is not an access policy. Project context files, user extensions, prompt templates, skills and MCP integrations are not silently inherited merely because a session has a working directory.

`cwd` controls the session's project/tool context; `agentDir` controls its private Pi resources. They are resolved independently of a browser's directory input. Provider secrets stay in protected host configuration and are not put into prompts, native public outputs or viewer payloads.

For trusted extensions, `DefaultResourceLoader` supports `additionalExtensionPaths` and `extensionFactories`, followed by `reload`. When this loader is used, its resolved resources must satisfy the explicit resource policy before the session is created. Extensions are trusted in-process code and are not sandboxed by their tool declarations.

An enabled extension requiring `session_start` receives lifecycle binding through `await session.bindExtensions({})` before work begins. Tool registration alone is not evidence that lifecycle initialization ran. A replacement AgentSession gets fresh subscriptions and the required lifecycle binding; old-session listeners are not reused. The host does not assume that terminal UI handlers exist in an SDK session.

## Application tools

RLM, Memory, RAG, Goal Harness, messaging, Alias and presentation tools invoke their owning TypeScript Modules directly from asynchronous tool callbacks. Cancellation and results follow that callback's lifetime and the owning Module's durable request identity.

Pi extension tools use `registerTool` and its TypeBox-compatible parameter schema. Application validation shares those schema declarations. The callback receives tool-call identity and cancellation, checks current authority and awaits the Module result. A missing host capability returns a tool failure, not a raw filesystem or shell fallback.

Existing Pi Bash/tool execution is reused subject to [tool-execution](tool-execution.md). Familiar commands are not re-registered as application CLI wrappers. Web tools are loaded from pi-web-access under that document's extension contract.

## Native continuation

`SessionManager` remains authoritative for native history; assigning Agent message arrays is not a persistence mechanism. Safe leaf selection, branch construction and application continuation state follow [run-lifecycle §Checkpoints](run-lifecycle.md#checkpoints). Session creation over the resulting native file uses the construction/resource rules above.

## Verification seam

Vitest exercises session ownership, cancellation, event normalization and request reconciliation through a controllable session implementation. Separate integration checks exercise real Pi source modules and pi-web-access with the same configuration path. Playwright covers browser attachment and controls according to [run-workspace](run-workspace.md). Test fixtures are not evidence of provider or extension compatibility.

## Upstream references

- [Pi SDK](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sdk.md)
- [Full-control SDK example](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/examples/sdk/12-full-control.ts)
- [SessionManager source](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/session-manager.ts)
- [Extensions](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)
