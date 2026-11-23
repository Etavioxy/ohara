# Run Observation Attachment

> - **Document scope** — Defines how a client attaches to one run, what it receives, and how selection differs from attachment; endpoint discovery, authentication, HTTP operations and the frame encoding belong to [host-connection-protocol](host-connection-protocol.md), and the client's projection and rendering to [run-workspace](views/run-workspace.md).
> - **One identity** — A connection names one run. The snapshot, every event, every cursor and `caught_up` carry that same value, so no frame has to be resolved against a second identity.
> - **Attachment is not selection** — Attaching subscribes to a run; selecting focuses one execution inside it. Selection never changes the subscription, and no view operation detaches another view.
> - **A record belongs to the run that produced it** — Delivery answers one question, which run a frame belongs to. Which reader is a presentation's recipient is decided before generation and at publication, never by the transport while sending, because a reconnecting client states its selection only after the attachment lands.
> - **Facts are durable, connections are not** — The store holds the run; the connection holds the session. Nothing about a reader is written down, so a reader that reconnects restates what it reads instead of resuming it.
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

A `select` frame is answered only when it is refused: a malformed frame, a run other than the attached one, or an execution outside that run yields `error` with `malformed_frame` or `forbidden`, carrying the `requestId` the frame named so the client can tell which request was refused. An accepted selection produces no frame, because it changes what the reader is looking at and nothing the subscription delivers.

`presentationInterest` records whether this reader is currently observing its selection. A connection holds one selection and the interest qualifies it, so naming a different execution is what ends interest in the previous one; a selection does not outlive a move to another run. The host clears both on `detach` and when the socket closes, and a client that reattaches restates its selection with the subscription.

Ending interest is not the same as clearing the selection. A reader that stops observing keeps the selection it holds and states it again with `presentationInterest: false`; naming no execution at all is not a frame this protocol has, and silence would leave the host addressing presentations to a reader that stopped reading. That withdrawn statement is itself a statement: it survives further snapshots and reattachments — a reattach is not the reader choosing to observe again — and only a new selection, or a replaced dataset, supersedes it.

The pair is held per connection and is not merged across connections: what one reader states never answers for another. Restating it on every subscription is therefore the normal case rather than a repair, and [presentation-harness](presentation-harness.md) takes that granularity as given when it resolves a recipient.

Both facts are recorded for the recipient question and take no part in delivery. A published presentation is a record the run produced, so it reaches that run's readers the way every other record does — including through cursor replay — and the snapshot's `presentationRefs` agrees with what the stream delivers. Which connection is an observing recipient for an execution is [presentation-harness](presentation-harness.md)'s question, asked before generation and again at publication; a reader that withdrew its interest is offered no further presentation without losing its subscription.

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

`checkpoints` carries the owning execution so a resume or fork control is gated on a checkpoint belonging to the execution the connection holds, which is the same one a control submits against — the selection qualifies the interest, it does not replace the selection. `resumable` reports whether the checkpoint can be resumed now, which is not the same as whether its record is readable: a reference can stop resolving after capture, and the checkpoint service owns that answer.

`presentationRefs` names the published presentations the run produced, so a client can open one without a second query.

## What the cursor binds

A cursor binds `(principal, run, authorizationRevision)`. It does not bind an execution, because the subscription is the run: a client that selects a different execution, or attaches to a different execution of the same run, keeps one cursor.

Attach captures the database high-water mark atomically and installs a live buffer before reading the snapshot, so an event published during attach cannot arrive ahead of the snapshot it belongs after. Without a cursor the host sends the snapshot; with a valid cursor it replays subsequent authorized events to that mark, drains buffered newer events in order, then emits `caught_up`.

Missing, expired or authorization-mismatched cursor history yields `reset_required`. The client drops that durable projection and reattaches without a cursor; it does not declare the connection offline, because the connection is fine and the projection is not.

## What an event carries

Every event frame carries the run identity the connection attached to, not the run the event was published under. The two are the same value by construction, and stating it once means a client never has to reconcile them: the projection keys on the snapshot's identity and drops a frame that names another.

An event whose object has no published reference is not broadcast. It stays durable and is replayed to a client that attaches later; announcing it would tell the client to read a record that does not exist.

Deltas are ephemeral: they never advance the cursor or the confirmed revision, and they are replaced by native history after reconnect rather than concatenated with stale partial output.

A delta's `streamId` names which part of the message is growing, and the two parts a reader may watch arrive are kept apart because they are not interchangeable: answer text and the model's reasoning block resume from different points and a client that merged them would be unable to say which was cut short. A stream that stops without its message arriving leaves nothing in the durable half — the message is what persists, and the partial text was never a record.

## Interest and detachment

The host is durable in its facts and session-bound in its connections. Run, execution and event facts live in the store and outlive every attachment; a connection, its subscription, its buffer and its reading position live in memory and end with the socket. Nothing about a reader is written to the store, which is why a reconnect is answered by replay from a cursor rather than by resuming a record: the durable half is what the cursor names, and the session half is what the client restates.

A connection is shared by every view reading the same run. Each selected page holds an interest reference, so closing one view removes only its interest and never detaches another view of the same run, and never stops the execution.

The connection names one run, so views on different runs cannot each hold an attachment. The runs with readers form a stack whose top is the run the connection holds: a view that starts reading another run moves the attachment there and leaves the run it came from in the stack, so closing that view returns the connection to the run its siblings still read. Detaching instead would close a subscription nobody asked to close.

Which run a view reads is read off the operation the workspace records, not off the intent that caused it. Opening a view, retargeting one, restoring a closed one and closing one all change a view's run through the same rule, so an operation that moves a view to another run cannot change the attachment by omission.

`detach` ends the subscription it names, and it is not a stop: closing a view, moving it, or closing the application sends no control action, and the host keeps executing. A detach that names a run the connection is not observing changes nothing: one connection holds one subscription, and a view closing another run must not end the subscription its sibling is reading.

## Refusal and recovery

| Condition | What the host sends | What the client does |
| --- | --- | --- |
| Principal may not observe the named identity | `error` with `forbidden` | Shows the run as unavailable; does not retry |
| Snapshot cannot be read | `error` with `observation_unavailable` | Shows the run as unavailable; does not fall back |
| Cursor history missing or mismatched | `reset_required` | Drops the durable projection, reattaches without a cursor |
| Socket lost | nothing | Reconnects, reauthenticates, reattaches with its cursor |

A refusal of one request answers that request. The attachment is untouched, so the client reports the refusal against the request it named and keeps the run it is observing. Only the two attachment refusals above make the run unavailable.

A client that suspends loses its connection. On wake it reauthenticates, reattaches and catches up from its cursor; catch-up does not re-present content already shown, and a state change that happened while disconnected is not reported as having just occurred. The interface shows the difference between the last confirmed position and the current actual state rather than presenting the stale snapshot as current.

A connection is bounded by three configured limits, none of which may be omitted. The liveness window bounds two different things, which is why it appears twice:

| Limit | What it bounds | What the host does past it |
| --- | --- | --- |
| `heartbeatMs` | The liveness window | Pings each window; closes a socket that has not answered the previous ping |
| `heartbeatMs` | An unauthenticated socket | Closes it on the same window |
| `maxFrameBytes` | One client frame | Rejects the frame and ends the connection it arrived on |
| `maxBacklogBytes` | Unsent bytes and events waiting for an unfinished attach | Closes the viewer for durable catch-up |

A limit the deployment did not configure takes its default; a configured value that is not a positive integer is refused rather than replaced by the default, because serving the default would make a typo look like a limit the deployment chose.

## Verification

Checks cover an attachment refused for a run the principal may not observe, an attachment whose snapshot cannot be read, a cursor refused because its authorization revision changed, a cursor replayed into authorized events that do not replace the projection, and an event delivered to a connection attached to a child of the run.

They cover what a run delivers: a presentation published while a reader is away reaching it on cursor replay, the same presentation reaching every reader of the run rather than only the one observing its execution, a detach naming a run the connection does not observe leaving the subscription intact, and a subscription ended by the detach that names it.

They cover selection and interest as facts the recipient question reads: a selection refused outside the attached run without changing the subscription, and a selection restated whenever the socket states a subscription, whether it reauthenticated, reattached or was told to reset.

They cover the connection's bounds: an unauthenticated socket closed on the liveness window, a link that stops answering the heartbeat closed without stopping the execution, a frame above the ceiling rejected, and a buffer released with its byte count so a later attachment is not charged for events it never held.

They cover the client's reading of those answers: a refusal of the attachment reported as the run being unavailable, a refusal of one request reported against that request without disturbing the projection, and a presentation published after the attachment reaching the display.
