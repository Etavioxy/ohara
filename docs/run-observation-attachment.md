# Run Observation Attachment

> - **Document scope** — Defines how a client attaches to one run, what it receives, and how selection differs from attachment; endpoint discovery, authentication, HTTP operations and the frame encoding belong to [host-connection-protocol](host-connection-protocol.md), and the client's projection and rendering to [run-workspace](views/run-workspace.md).
> - **One identity** — A connection names one run. The snapshot, every event, every cursor and `caught_up` carry that same value, so no frame has to be resolved against a second identity.
> - **Attachment is not selection** — Attaching subscribes to a run; selecting focuses one execution inside it. Selection never changes the subscription, and no view operation detaches another view.
> - **Refusal is explicit** — A host that cannot answer with authorized facts refuses the attachment. It never falls back to a wider snapshot.

Terminology follows [concepts.md §Agent Run](../concepts.md). A **run** is the unit of observation: an **Agent Run** and the recursive child executions it starts. A **Fork** is a separate run with its own identity, not a member of its source's run.

## What a connection names

```text
Client                                    Host
  │                                        │
  ├─ authenticate {token} ────────────────►│
  │◄──────────────── authenticated ────────┤
  │                                        │
  ├─ attach {runId, cursor?} ─────────────►│  ① authorize(principal, runId)
  │                                        │  ② high-water = store.highWater()
  │                                        │  ③ install live buffer
  │                                        │  ④ snapshot = readSnapshot(principal, runId)
  │◄──── snapshot {runId, cursor, state} ──┤
  │◄──── event* (buffered) ────────────────┤
  │◄──── caught_up {runId, cursor} ────────┤
  │                                        │
  ├─ select {runId, executionId, …} ──────►│  view focus only
  │                                        │
  ├─ detach {runId} ──────────────────────►│
```

`attach` may name any execution in a run. The host normalizes it to the run before storing anything, so the connection holds one identity and every frame it sends carries that value. A client that names a child is therefore attached to the run that contains it, and the child arrives through the snapshot and through `execution` events rather than through a second attachment.

`select` names a run and an execution inside it. It changes which execution the client is reading; it does not change what the connection is subscribed to, does not re-send a snapshot, and does not advance or reset the cursor.

## What the snapshot contains

```typescript
interface RunSnapshot {
  executions: (ExecutionFact & { activeEntryRefs: string[] })[];
  checkpoints: { id: string; executionId: string;
    resumable: boolean; positionRef: string }[];
  presentationRefs: string[];
}
```

The snapshot enumerates every execution in the run at attach time: the main execution, its recursive children, and their children. It is the only enumeration. After it, the set grows through `execution` events, each carrying the whole fact for one execution — role, parent, generation, state, revision — so a client that has never seen that identity can add it and one that has seen it can replace it. Re-sending the snapshot to announce a child would reset the client's confirmed position and re-deliver every entry it already holds.

`checkpoints` carries the owning execution so a resume or fork control is gated on a checkpoint belonging to the selected execution. `resumable` reports whether the checkpoint can be resumed now, which is not the same as whether its record is readable: a reference can stop resolving after capture, and the checkpoint service owns that answer.

`presentationRefs` names the published presentations the run produced, so a client can open one without a second query.

## What the cursor binds

A cursor binds `(principal, run, authorizationRevision)`. It does not bind an execution, because the subscription is the run: a client that selects a different execution, or attaches to a different execution of the same run, keeps one cursor.

Attach captures the database high-water mark atomically and installs a live buffer before reading the snapshot, so an event published during attach cannot arrive ahead of the snapshot it belongs after. Without a cursor the host sends the snapshot; with a valid cursor it replays subsequent authorized events to that mark, drains buffered newer events in order, then emits `caught_up`.

Missing, expired or authorization-mismatched cursor history yields `reset_required`. The client drops that durable projection and reattaches without a cursor; it does not declare the connection offline, because the connection is fine and the projection is not.

## What an event carries

Every event frame carries the run identity the connection attached to, not the run the event was published under. The two are the same value by construction, and stating it once means a client never has to reconcile them: the projection keys on the snapshot's identity and drops a frame that names another.

An event whose object has no published reference is not broadcast. It stays durable and is replayed to a client that attaches later; announcing it would tell the client to read a record that does not exist.

Deltas are ephemeral: they never advance the cursor or the confirmed revision, and they are replaced by native history after reconnect rather than concatenated with stale partial output.

## Interest and detachment

A connection is shared by every view reading the same run. Each selected page holds an interest reference, so closing one view removes only its interest and never detaches another view of the same run, and never stops the execution.

`detach` ends the subscription. It is not a stop: closing a view, moving it, or closing the application sends no control action, and the host keeps executing.

## Refusal and recovery

| Condition | What the host sends | What the client does |
| --- | --- | --- |
| Principal may not observe the named identity | `error` with `forbidden` | Shows the run as unavailable; does not retry |
| Snapshot cannot be read | `error` with `observation_unavailable` | Shows the run as unavailable; does not fall back |
| Cursor history missing or mismatched | `reset_required` | Drops the durable projection, reattaches without a cursor |
| Socket lost | nothing | Reconnects, reauthenticates, reattaches with its cursor |

A client that suspends loses its connection. On wake it reauthenticates, reattaches and catches up from its cursor; catch-up does not re-present content already shown, and a state change that happened while disconnected is not reported as having just occurred. The interface shows the difference between the last confirmed position and the current actual state rather than presenting the stale snapshot as current.

Queue overflow disconnects the viewer for durable catch-up instead of pausing the agent. Heartbeat failure closes the socket; timing and queue and frame ceilings come from configuration.

## Verification

Checks cover an attachment refused for a run the principal may not observe, an attachment whose snapshot cannot be read, a cursor bound to a run and refused after an authorization change, an event delivered to a connection attached to a child of the run, and a frame whose identity matches the snapshot it follows. A recorded frame sequence replays to the same projection as the live session.
