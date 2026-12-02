# Host Connection Protocol

> - **Document scope** — Defines endpoint discovery, authentication, HTTP operations and observation frames for local and remote clients; execution payloads belong to [run-lifecycle](run-lifecycle.md), local interface state to [app-workspace](app-workspace.md).
> - **Host authority** — Remote access changes transport, not the host that owns execution and policy.
> - **Reconciled delivery** — A broken connection never proves that a submitted action failed.

Web and Electron consume one application protocol over HTTP and WebSocket, not Pi CLI/RPC. A connection profile binds an endpoint to an enrolled host identity and trust policy. A backup destination is not an execution host. Credential-bearing messages and authorization headers are excluded from logs.

## Discovery and trust

The local host binds `127.0.0.1` starting at the configured port, default `4511`. Only `EADDRINUSE` advances to the next integer port; other errors fail startup. Port-range exhaustion fails explicitly. Once ready, the host prints its actual origin and publishes an endpoint record and a machine-local credential per [storage §Runtime directory](storage.md#runtime-directory). CLI and desktop discover this address instead of assuming a port. An unavailable endpoint requires lease/liveness reconciliation before another host is started.

Loopback mode rejects non-loopback Host values to resist DNS rebinding and does not expose a public listener. Remote mode is an explicit deployment behind authenticated TLS termination or a user-configured secure tunnel to the same private host. It has an exact configured public authority and trusted client-origin allowlist; enabling it is not a wildcard CORS or unauthenticated bind option. HTTPS pages cannot connect to an insecure remote HTTP endpoint. Certificate failure, origin mismatch and host-identity change block connection rather than offering silent downgrade. The remote deployment administrator provisions trust and enrollment out of band.

The static Web application may be served by its host; Electron serves packaged assets from its own fixed application origin and connects only for data. Cross-origin clients require explicit origin enrollment.

```text
The host's own origin        Always allowed (the same-origin case of a host-served Web build)
Enrolled client origins      Configured by trustedClientOrigins, matched exactly, one by one
Anything else                Rejected
```

An enrollment is a whole origin, scheme and port included, and the comparison does no prefix matching. What was refused is as checkable as what was allowed: a refused request answers `403` with the code `forbidden_origin`, and the response carries no enrolled origin value.

CORS permits only compiled origins, methods and headers; reflected arbitrary origins, credentialed wildcard access and ambient cookies are forbidden. A preflight is answered only for these origins, and an unenrolled origin gets the result it would get without CORS support. `Origin: null` is not a trusted desktop identity. Native CLI requests without Origin use the host-only local credential published per [storage §Runtime directory](storage.md#runtime-directory), not browser-session privileges.

An observation connection runs the same decision at upgrade: the Origin of the upgrade request must fall in the same allowed set before the authentication frame exchange begins. An upgrade refused by that decision establishes no connection and returns no authentication error — it did not pass the origin check, which is not an authentication failure.

## Pairing and session lifetime

Run Executable obtains a single-use pairing token from the host. A local workspace link can carry it in `/#pair=token`; the client removes the fragment immediately, exchanges it at `POST /auth/exchange`, and never persists that fragment in navigation history. For remote enrollment the same short-lived token is delivered over the trusted channel, not an insecure query parameter. Exchange consumes it atomically and binds a session to the authenticated principal, host, permitted origin and current instance.

The executable reports the address it issued. `ServeReport.workspaceUrl` in [run-lifecycle §Run Executable](run-lifecycle.md#run-executable) is that address, carrying the token this run issued, which is what a browser or a command-line user opens directly.

The desktop does not use that address to authenticate. It is a local non-browser client and authenticates through the host-only credential published in [storage §Runtime directory](storage.md#runtime-directory), keeping the token out of the renderer entirely. The two are separate paths: a pairing token yields a browser session, and the published credential authenticates a native process.

Browser bearer tokens live in origin-scoped `sessionStorage`; the desktop holds them in the **Desktop Shell**'s session broker within the main process and applies them to requests bound for that host, not page snapshots. HTTP uses Authorization. Tokens are never loopback cookies, URL query parameters, ordinary workspace history or agent-visible resource content. Logout revokes the session and clears protected caches. Host restart requires session reauthentication; durable host identity alone is not an active session. Only protected credential references appear in configuration. Provider-secret provisioning is external host administration, not an App form, ordinary configuration response or general resource edit; the management protocol does not add a provider-key endpoint.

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

`/api/query` accepts `{queryId, kind, selection, cursor?, pageSize}`. Kinds are `runs`, `invocations`, `probes`, `probe_activity`, `memory`, `memory_links`, `memory_history`, `memory_subscriptions` and `storage`. Each kind validates a closed schema owned by its domain module; arbitrary SQL, paths and executable predicates are rejected. `runs` takes the selection defined by [run-lifecycle §Session listing](run-lifecycle.md#session-listing). Responses contain `{queryId, snapshotRevision, items, nextCursor?, completeness}` with completeness `complete` or `partial`. Cursors bind principal, policy revision, host, kind and canonical selection. Unknown kinds return `unsupported_query`; unavailable persistent data returns an explicit error, not an empty collection.

Resource edits use `{requestId, expectedRevision, operation, payload}` against a logical authorized resource ID. Operations are `replace_text` for editable text and `set_probe_tags` for Probe metadata. Their payload validation and transactional commit follow [workspace-editor](views/workspace-editor.md), [memory](memory.md) and [probe-retrieval](probe-retrieval.md). A logical resource maps to exactly one content owner. Provider credentials, host-private paths, policy grants and arbitrary filesystem operations are not content edits. Successful mutation records actor and resulting revision.

Mutation IDs are scoped to authenticated principal and host. A repeated ID with the same canonical payload returns the original result; a changed payload returns conflict. A control response is accepted only after durable recording. Asynchronous work returns 202 and a request ID; committed synchronous edits return their new revision. Request lookup returns pending, completed or failed outcome, with safe error and resulting references. No caller treats a network timeout as permission to invent a new request identity.

JSON failures contain `code`, safe `message` and optional `requestId`. Status 400 means invalid input, 401 unauthenticated, 403 origin not permitted, 404 unavailable or inaccessible resource, 409 revision/request conflict, 413 configured payload limit exceeded, 429 bounded capacity exhausted and 503 unavailable host capability. A resource the host cannot read is 404 where the caller named it, and 503 where the host itself is the one that cannot reach it: a configuration document the process may not read is the host's own inability, and the answer is that status rather than a document-shaped 200 that would present an empty document as the user's. Errors do not reveal protected resource existence. Mutations require session validation, configured Origin and current resource authority before effects. Query counts, facets and fragments are filtered before pagination or projection.

## Observation frames

`/api/observe` checks Origin at upgrade and accepts only authentication until the session is valid. Authentication must finish within the configured heartbeat interval. Every reconnect authenticates again. Revocation closes related sockets; malformed or oversized frames are rejected without property access on unchecked JSON.

A connection that is not a browser need not send an authentication frame: a bearer on the upgrade request authenticates it, and the host states the identity it resolved before any frame arrives. A presented bearer it cannot honour refuses the upgrade with `401` rather than opening a connection no frame could authenticate on. An upgrade with no bearer is admitted and waits for its frame, which is the browser's path.

```typescript
interface ExecutionFact {
  id: string; role: "main" | "child" | "fork"; parentId?: string;
  generation: string; state: ExecutionState; revision: number;
}
type WorkspaceEvent =
  | { kind: "execution"; executionId: string; revision: number;
      execution: ExecutionFact }
  | { kind: "native_entry"; executionId: string; revision: number;
      recordRef: string; position: number; parentEntryRef?: string }
  | { kind: "checkpoint" | "invocation" | "presentation" | "usage";
      executionId: string; revision: number; recordRef: string };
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
  | { type: "delta"; executionId: string; streamId: string;
      part: "text" | "reasoning"; text: string }
  | { type: "caught_up"; runId: string; cursor: string }
  | { type: "reset_required"; runId: string }
  | { type: "connection"; state: ConnectionState }
  | { type: "error"; requestId?: string; code: string; message: string };
```

`connection` is contributed by the client transport, not sent by the host. Recording it lets a frame recording replay both durable projection and connection presentation. `RunSnapshot` is execution data, distinct from the local layout snapshot in [app-workspace](app-workspace.md), and its fields belong to [run-observation-attachment](run-observation-attachment.md).

What an attachment names, what its snapshot enumerates, what its cursor binds, what an event carries, how interest and detachment work, and how refusal and recovery behave belong to [run-observation-attachment](run-observation-attachment.md). Cursor retention follows [storage](storage.md). Authorization changes invalidate affected read models and cached protected content.

`native_entry` events carry the entry's position and parent reference so the client orders rows from the event rather than from arrival order, and a replay produces the same order as the live stream.

A `delta` says which part of the message it grows, because the two parts a reader may watch arrive are not interchangeable: answer text and the model's reasoning block are separate content blocks, and a client that merged them could not say which was still growing when only one was. The part is a closed pair rather than a free string, so an unknown stream cannot be rendered as prose by accident.

Native history observation reconciles the owning SessionManager after public event dispatch; a `message_end` notification is not assumed to contain an already-appended leaf. The recorder publishes each confirmed native entry as an immutable `session_entry` record and atomically indexes its native identity with a deduplicated `native_entry` event. Entry identity and native position are retained rather than assigning the newest leaf to every queued message. Recording is coalesced per owning session, errors remain explicit, and a flush confirms only the work accepted before that flush.

## Failure and recovery checks

Checks cover port collision and actual-origin discovery, token replay, wrong Origin, host substitution, protocol-major mismatch, missing capability, revocation and reconnect during a pending command. A delayed provider response is held by an explicit test latch rather than sleeps, leaving real Pi, HTTP, observation and storage in the path. A transport outage must leave exactly one durable action and permit catch-up without duplicating token fragments or claiming that execution stopped.
