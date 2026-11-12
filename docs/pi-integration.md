# Pi Integration

> - **Document scope** — Defines Pi integration and extension seams; execution transitions belong to [run-lifecycle](run-lifecycle.md).
> - **Single execution owner** — A long-lived headless process owns Pi processes and their pipes; viewers own subscriptions.
> - **Upstream locality** — Pi protocol knowledge stays in one Adapter, rather than spreading across callers.

Terminology follows [concepts.md §Agent Run and §Toolset](../concepts.md). TypeScript declarations in these documents are application Interface contracts. The owner and CLI run on Node.js with pnpm-managed packages; Zod validates external payloads. Browser transport is defined in [run-workspace](run-workspace.md).

## Reused facilities

| Facility | Role |
| --- | --- |
| coding-agent RPC | Process control |
| AgentSession | Session lifecycle |
| SessionManager | Native records |
| Tools / extensions | Capability hooks |
| pi-agent-core | Agent loop |
| pi-ai | Model access |

pi-agent-core and pi-ai are reused through coding-agent, not driven independently. The application launches coding-agent in RPC mode. It does not run another Agent loop beside Pi or use Pi TUI as its workspace. pi-durable is not a dependency.

## Process ownership

```text
CLI / Web viewer
        ⇅ application Interface
Headless execution owner
        ├─ Pi Adapter ⇄ main Pi process
        ├─ Pi Adapter ⇄ child Pi process
        └─ Pi Adapter ⇄ fork Pi process
```

The owner keeps stdin and stdout open independently of viewers. Browser disconnect releases observation, not the Pi handle. Pi RPC stdin EOF initiates shutdown; it is not a detach operation. The owner permits only one Pi writer per session file and rejects a second launch against a live file.

Each child uses the same Pi implementation as the main execution, with its own process, session, resolved model and tool exposure. It is not an upstream subagent mode. [rlm-runtime](rlm-runtime.md) owns parent/child behavior.

## Adapter Interface

```typescript
interface PiExecution {
  executionId: string;
  sessionId: string;
  submit(requestId: string, text: string,
    delivery: "prompt" | "steer" | "follow_up"): Promise<"started" | "queued" | "handled">;
  observe(listener: (event: PiObservation) => void): () => void;
  abort(requestId: string): Promise<void>;
  readEntries(afterEntryId?: string): Promise<NativeEntryPage>;
  readState(): Promise<{ sessionId: string; sessionFile: string; leafId?: string }>;
  listForkMessages(): Promise<{ entryId: string; text: string }[]>;
  forkAtUserEntry(entryId: string): Promise<{ cancelled: boolean; text?: string }>;
  close(): Promise<void>;
}
declare function launchPiExecution(spec: {
  executionId: string; sessionPath: string; modelProfileRef: string;
  scopeRef: string; configurationRef: string; systemPromptRef: string;
}): Promise<PiExecution>;
```

`PiObservation` carries `executionId`, upstream event type and payload, and a native entry reference when available. `NativeEntryPage` preserves native entry identities and tree links. These are Adapter outputs, not a browser wire protocol. `readState`, `listForkMessages` and `forkAtUserEntry` map to `get_state`, `get_fork_messages` and `fork`; the last accepts an eligible user entry, not an arbitrary tool position. Owner-private paths in this Interface are not exposed to the browser.

Requests carry correlation IDs. A submit acknowledgment means accepted, not completed. The Adapter records `started`, `queued` or `handled` disposition; `handled` starts no Agent run and must not leave a waiter expecting a settle event. The Adapter distinguishes upstream responses, progress events, settled execution and process failure. It uses the RPC settled signal rather than interpreting a text fragment or an intermediate agent-end event as final completion. Unknown event types remain diagnosable and cannot silently settle work.

stdout is decoded as LF-delimited JSON, retaining partial frames across reads; stderr is separate diagnostic output. Malformed frames, EOF and process exits produce explicit Adapter failures. After an ambiguous disconnect, a state-changing request is not automatically resent.

`observe` supplies live observations, not durable replay. History/reconnect semantics belong to [run-workspace](run-workspace.md); durable positions belong to [storage](storage.md). `close` is an owner shutdown operation, not unsubscribe.

## Extension seam

Application tools are registered through Pi's tool/extension facilities and delegate to the owning Modules. The RLM tool returns through the pending Pi tool call; the RAG harness is a separate model-side tool. CLI execution delegates to [tool-execution](tool-execution.md), without exposing an unrestricted alternate shell.

Pi's built-in tools are explicitly selected or replaced with mediated tools. Loading coding-agent does not authorize its default filesystem/process capabilities. Extensions are trusted host code: untrusted per-project extensions are not automatically loaded. Model choice and settings are resolved before process launch; secrets enter through protected host configuration, not prompt text or trajectory payloads.

The Adapter forwards compaction events and native branch operations without translating the session file into an application-specific format. It exposes a continuation position only when the native entry and application continuation state are durable; see [run-lifecycle §Checkpoints](run-lifecycle.md#checkpoints).

## Host bridge

The owner starts `pi --mode rpc` with an explicit session file, application system prompt and extension. It supplies `--no-context-files --no-extensions --no-skills --no-prompt-templates --no-mcp --no-builtin-tools` and explicitly loads the trusted extension with `-e`; explicit extensions remain available when automatic discovery is disabled. Node spawn uses argument arrays. `PI_CODING_AGENT_DIR` and the child working directory point to execution-private runtime directories, so host project settings are not inherited. Provider credentials are provisioned separately from Agent-readable resources.

The trusted extension connects to the owner's loopback HTTP endpoint using `OHARA_OWNER_ORIGIN` and a per-execution `OHARA_EXECUTION_TOKEN` supplied at spawn. `POST /internal/tools` accepts `{id,toolCallId,method,params}` and asynchronously returns `{id,result}` or `{id,error:{code,message}}`. The owner authenticates the bearer token, binds it to execution/generation and ignores identity fields in params. A repeated ID reconciles the recorded call instead of launching it again. `POST /internal/tools/:id/cancel` carries explicit cancellation; a dropped HTTP connection alone does not discard an accepted call. Tokens are revoked when that generation terminates and are never forwarded to computation containers. This Interface does not use browser session credentials.

The owner continues draining Pi stdout/stderr while extension requests await child work. The extension writes no bridge frames to RPC stdout. Bridge HTTP has its own input-size limit from execution configuration and rejects unknown methods before dispatch.

The trusted extension registers `tools`, `context`, `rlm`, `memory`, `rag`, `agent_message`, `goal` and `present`. Each is a small model-side entry with an operation-discriminated payload validated by its owning Module. Registration uses Pi's `registerTool` extension hook; execution uses the hook's tool-call ID and abort signal. An unavailable bridge produces a tool failure rather than direct filesystem fallback. Owner-only observable transition events use the bridge too, without adding a checkpoint operation to the Agent's tool list.

Extension tool parameter schemas use Pi's TypeBox registration contract; the extension converts the application-owned JSON Schema into that supported schema representation. Zod remains authoritative for application input validation, so these are not independently maintained rule sets. `execute(toolCallId, params, signal, onUpdate, ctx)` awaits the local bridge and returns Pi text content plus structured details. Aborts cancel the corresponding bridge call.

## Upstream references

- [Pi SDK](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sdk.md)
- [Pi RPC](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md)
- [RPC commands](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc-commands.md)
- [Extensions](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)
- [CLI](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/cli.md)
- [Subagent example](https://github.com/earendil-works/pi/tree/main/packages/coding-agent/examples/extensions/subagent)
