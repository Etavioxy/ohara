# Host Connection Protocol

> - **Document scope** — Defines endpoint discovery, authentication, HTTP operations and observation frames for local and remote clients; execution payloads belong to [run-lifecycle](run-lifecycle.md), local interface state to [app-workspace](app-workspace.md).
> - **Host authority** — Remote access changes transport, not the host that owns execution and policy.
> - **Reconciled delivery** — A broken connection never proves that a submitted action failed.

Web and Electron consume one application protocol over HTTP and WebSocket, not Pi CLI/RPC. A connection profile binds an endpoint to an enrolled host identity and trust policy. A backup destination is not an execution host. Credential-bearing messages and authorization headers are excluded from logs.

## Discovery and trust

The local host binds `127.0.0.1` starting at the configured port, default `4511`. Only `EADDRINUSE` advances to the next integer port; other errors fail startup. Port-range exhaustion fails explicitly. Once ready, the host prints its actual origin and writes PID, stable `hostId`, restart-specific `instanceId` and actual origin to the private runtime directory in [storage](storage.md). CLI and desktop discover this address instead of assuming a port. An unavailable endpoint requires lease/liveness reconciliation before another host is started.

Loopback mode rejects non-loopback Host values to resist DNS rebinding and does not expose a public listener. Remote mode is an explicit deployment behind authenticated TLS termination or a user-configured secure tunnel to the same private host. It has an exact configured public authority and trusted client-origin allowlist; enabling it is not a wildcard CORS or unauthenticated bind option. HTTPS pages cannot connect to an insecure remote HTTP endpoint. Certificate failure, origin mismatch and host-identity change block connection rather than offering silent downgrade. The remote deployment administrator provisions trust and enrollment out of band.

The static Web application may be served by its host; Electron serves packaged assets from its own fixed application origin and connects only for data. Cross-origin clients require explicit origin enrollment. CORS permits only configured origins, methods and headers; reflected arbitrary origins, credentialed wildcard access and ambient cookies are forbidden. `Origin: null` is not a trusted desktop identity. Native CLI requests without Origin use the host-only local credential, not browser-session privileges.

## Pairing and session lifetime

Run Executable obtains a single-use pairing token from the host. A local workspace link can carry it in `/#pair=token`; the client removes the fragment immediately, exchanges it at `POST /auth/exchange`, and never persists that fragment in navigation history. For remote enrollment the same short-lived token is delivered over the trusted channel, not an insecure query parameter. Exchange consumes it atomically and binds a session to the authenticated principal, host, permitted origin and current instance.

Browser bearer tokens live in origin-scoped `sessionStorage`; desktop holds them in the native session broker, not page snapshots. HTTP uses Authorization. Tokens are never loopback cookies, URL query parameters, ordinary workspace history or agent-visible resource content. Logout revokes the session and clears protected caches. Host restart requires session reauthentication; durable host identity alone is not an active session. Only protected credential references appear in configuration. Provider-secret provisioning is external host administration, not an App form, ordinary configuration response or general resource edit; the management protocol does not add a provider-key endpoint.

## Negotiation

After exchange, `GET /api/host` returns:

```typescript
interface HostHello {
  hostId: string;
  instanceId: string;
  protocol: { major: number; minor: number };
  capabilities: string[];
  configurationRevision: string;
}
```

The initial protocol is major 1, minor 0. A different major blocks mutation and reports `protocol_incompatible`. A newer minor is usable only for understood fields and advertised capabilities; a missing capability disables its feature rather than falling back to unrestricted access. Capability names include `run_control`, `observe`, `resource_edit`, `unified_search`, `probe_tags` and `workspace_queries`. A connection can be useful with a subset; unknown capabilities are ignored. Every request is tied to the selected host; a page move never silently retargets it.

## HTTP surface

```text
POST   /auth/exchange                Consume pairing token
POST   /auth/logout                  Revoke session
GET    /api/host                     Authenticated identity and capabilities
POST   /api/requests                 Durable execution control
GET    /api/requests/:id             Reconcile a durable mutation
GET    /api/executions/:id/history   Native history page
GET    /api/configuration            Host configuration revision
PUT    /api/configuration            Revision-checked configuration update
PUT    /api/policies/:id             Host-user authority update
GET    /api/toolset                  Authorized catalog and bindings
GET    /api/records/:id              Concrete authorized revision
POST   /api/query                    Authorized workspace read model
POST   /api/search                   Unified Search
POST   /api/resources/:id/revisions Revision-checked content or tag edit
POST   /api/presentation-actions     Registered report interaction
POST   /api/orchestration            Schedule prompt delivery
DELETE /api/orchestration/:id        Cancel pending delivery
```

The route schemas refer to their owners: controls/orchestration to [run-lifecycle](run-lifecycle.md), configuration/policy editing to [app-configuration](views/app-configuration.md), catalog to [tool-execution](tool-execution.md), search to [global-search](views/global-search.md), report actions to [presentation-harness](presentation-harness.md). History takes session identity, optional native cursor and positive bounded page size, retaining tree relationships. Record reads require a concrete `revision` query parameter and use [storage](storage.md) reference resolution. Their response is `{id, revision, kind, encoding, body}`, where encoding is `utf8` or `base64`; neither metadata nor content is returned before authorization. An absent record reader returns an explicit unavailable capability, while an inaccessible and a missing record share the same unavailable-resource response. Native locators and credential values are not response fields.

`/api/query` accepts `{queryId, kind, selection, cursor?, pageSize}`. Kinds are `runs`, `invocations`, `probes`, `probe_activity`, `memory`, `memory_links`, `memory_history`, `memory_subscriptions` and `storage`. Each kind validates a closed schema owned by its domain module; arbitrary SQL, paths and executable predicates are rejected. Responses contain `{queryId, snapshotRevision, items, nextCursor?, completeness}` with completeness `complete` or `partial`. Cursors bind principal, policy revision, host, kind and canonical selection. Unknown kinds return `unsupported_query`; unavailable persistent data returns an explicit error, not an empty collection.

Resource edits use `{requestId, expectedRevision, operation, payload}` against a logical authorized resource ID. Operations are `replace_text` for editable text and `set_probe_tags` for Probe metadata. Their payload validation and transactional commit follow [workspace-editor](views/workspace-editor.md), [memory](memory.md) and [probe-retrieval](probe-retrieval.md). A logical resource maps to exactly one content owner. Provider credentials, host-private paths, policy grants and arbitrary filesystem operations are not content edits. Successful mutation records actor and resulting revision.

Mutation IDs are scoped to authenticated principal and host. A repeated ID with the same canonical payload returns the original result; a changed payload returns conflict. A control response is accepted only after durable recording. Asynchronous work returns 202 and a request ID; committed synchronous edits return their new revision. Request lookup returns pending, completed or failed outcome, with safe error and resulting references. No caller treats a network timeout as permission to invent a new request identity.

JSON failures contain `code`, safe `message` and optional `requestId`. Status 400 means invalid input, 401 unauthenticated, 404 unavailable or inaccessible resource, 409 revision/request conflict, 413 configured payload limit exceeded, 429 bounded capacity exhausted and 503 unavailable host capability. Errors do not reveal protected resource existence. Mutations require session validation, configured Origin and current resource authority before effects. Query counts, facets and fragments are filtered before pagination or projection.

## Observation frames

`/api/observe` checks Origin at upgrade and accepts only authentication until the session is valid. Authentication must finish within the configured heartbeat interval. Every reconnect authenticates again. Revocation closes related sockets; malformed or oversized frames are rejected without property access on unchecked JSON.

```typescript
interface RunSnapshot {
  executions: { id: string; role: "main" | "child" | "fork";
    parentId?: string; generation: string; state: ExecutionState;
    revision: number; stopReason?: string; activeEntryRefs: string[] }[];
  checkpoints: { id: string; executionId: string;
    resumable: boolean; positionRef: string }[];
  presentationRefs: string[];
}
interface WorkspaceEvent {
  kind: "execution" | "checkpoint" | "native_entry" | "invocation"
    | "presentation" | "usage";
  executionId: string;
  revision: number;
  recordRef: string;
}
type ClientFrame =
  | { type: "authenticate"; token: string }
  | { type: "attach"; requestId: string; runId: string; cursor?: string }
  | { type: "detach"; runId: string }
  | { type: "select"; runId: string; executionId: string;
      presentationInterest: boolean };
type ConnectionState = "connecting" | "live" | "reconnecting" | "offline";
type ServerFrame =
  | { type: "authenticated"; principalId: string }
  | { type: "snapshot"; runId: string; cursor: string; state: RunSnapshot }
  | { type: "event"; runId: string; cursor: string; event: WorkspaceEvent }
  | { type: "delta"; executionId: string; streamId: string; text: string }
  | { type: "caught_up"; runId: string; cursor: string }
  | { type: "reset_required"; runId: string }
  | { type: "connection"; state: ConnectionState }
  | { type: "error"; requestId?: string; code: string; message: string };
```

`connection` is contributed by the client transport, not sent by the host. Recording it lets a frame recording replay both durable projection and connection presentation. `RunSnapshot` is execution data, distinct from the local layout snapshot in [app-workspace](app-workspace.md).

Attach checks run access, atomically captures the database high-water mark and installs a live buffer. Without a cursor it sends an authorized snapshot; with a valid cursor it replays subsequent authorized events to that mark, drains buffered newer events in order, then emits `caught_up`. Cursor binding and retention follow [storage](storage.md). Missing, expired or authorization-mismatched cursor history yields `reset_required`; the client drops that durable projection and reattaches without a cursor, not by declaring the connection offline. Authorization changes invalidate affected read models and cached protected content.

Native history observation reconciles the owning SessionManager after public event dispatch; a `message_end` notification is not assumed to contain an already-appended leaf. The recorder publishes each confirmed native entry as an immutable `session_entry` record and atomically indexes its native identity with a deduplicated `native_entry` event. Entry identity and native position are retained rather than assigning the newest leaf to every queued message. Recording is coalesced per owning session, errors remain explicit, and a flush confirms only the work accepted before that flush.

Deltas are ephemeral, never advance cursor/confirmed revision, and are replaced by native history after reconnect rather than concatenated with stale partial output. Queue overflow disconnects the viewer for durable catch-up instead of pausing the agent. Heartbeat failure closes the socket; timing and queue/frame ceilings come from configuration. Each selected page has an interest reference, so closing one page cannot detach other viewers of the same run.

A client that suspends loses its connection. On wake it reauthenticates, reattaches and catches up from its cursor; catch-up does not re-present content already shown, and a state change that happened while disconnected is not reported as having just occurred. The interface shows the difference between the last confirmed position and the current actual state rather than presenting the stale snapshot as current.

## Failure and recovery checks

Checks cover port collision and actual-origin discovery, token replay, wrong Origin, host substitution, protocol-major mismatch, missing capability, revocation and reconnect during a pending command. A delayed provider response is held by an explicit test latch rather than sleeps, leaving real Pi, HTTP, observation and storage in the path. A transport outage must leave exactly one durable action and permit catch-up without duplicating token fragments or claiming that execution stopped.
