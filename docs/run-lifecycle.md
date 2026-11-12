# Run Lifecycle

> - **Document scope** — Defines execution control, orchestration and continuation; child invocation mechanics belong to [rlm-runtime](rlm-runtime.md).
> - **Durable control** — Accepted control actions have durable identities before they change execution.
> - **Explicit continuation** — A recoverable position describes recorded work, not an external-environment snapshot.

Terminology follows [concepts.md §Agent Run, §Checkpoint and §Fork](../concepts.md). A Run Executable CLI request reaches the headless owner described in [pi-integration](pi-integration.md); starting a CLI client does not create a competing owner.

## Control Interface

```typescript
type ExecutionState = "ready" | "running" | "waiting" | "stopping"
  | "stopped" | "completed" | "failed" | "interrupted";
type ExecutionAction =
  | { kind: "start"; aboutMeRef: string; whitherRef: string; prompt?: string }
  | { kind: "wake"; executionId: string; prompt: string }
  | { kind: "stop"; executionId: string }
  | { kind: "resume"; executionId: string; checkpointId: string }
  | { kind: "fork"; executionId: string; checkpointId: string; question: string };
```

Every action also has `requestId` and authenticated actor. Targeted actions require an expected execution revision; `start` allocates a new main execution identity. The same state/control contract applies to child and Fork executions without calling them Agent Runs. Child `stop` cancels its invocation; child resume/fork is accepted only through a caller-owned continuation action so it cannot detach or duplicate a pending return. A repeated request ID with the same payload returns the recorded outcome; reuse with a different payload fails. Control revisions advance on accepted controls and lifecycle transitions, not on token deltas or ordinary progress events. Stale revisions fail without changing execution. Acceptance and eventual completion are separate outcomes.

The CLI maps `ohara run start`, `wake`, `stop`, `resume` and `fork` to these actions; targeted commands take `--execution`, resume/fork take `--checkpoint`, and start takes `--about-me` and `--whither` references plus optional `--prompt`. `ohara service start|stop|status` controls the owner separately from an execution. Service start detaches the owner from the invoking terminal with closed client-owned standard streams, then waits for the authenticated health endpoint before returning. Service stop performs the owner shutdown contract below. Cron invokes `run start` or `run wake`, not a second unmanaged Pi process.

## States and activation

```text
ready ──start──→ running ──await input──→ waiting
                  ↑                       │
                  └────────wake───────────┘
running / waiting ──stop──→ stopping ──settle──→ stopped
running ──goal fulfilled──→ completed
running ──failure──→ failed
running / stopping ──owner lost──→ interrupted
stopped / completed / failed / interrupted ──resume──→ running
```

`start` resolves readable About Me and Whither and captures configuration references before submitting work. Missing or unauthorized input prevents activation. `wake` on a running execution queues a follow-up at the next delivery boundary; on a waiting execution it activates work. A stopped execution requires explicit resume, not an implicit wake. Terminal executions reject wake.

`waiting` means work can continue on input or a recorded condition, not that the goal is complete. Goal classification follows [rlm-runtime §Goal Harness](rlm-runtime.md#goal-harness). A Pi process exit without a reconciled completion record becomes `interrupted` or `failed`, not `completed`.

## Stopping

Stop first disables new orchestration deliveries and child launches, then requests cancellation of active owned calls and Pi work. State remains `stopping` until termination or acknowledged settlement. Results arriving during stop are retained but do not schedule another round. Forks are independent and are not cancelled by stopping their source run.

Tools report whether an external effect completed, failed, or is unknown. An unknown effect remains attached to the interrupted action for inspection; stop does not report rollback. Retrying such an action requires reconciliation rather than automatic replay. Owner shutdown records interrupted work and releases resources; viewer disconnection is not owner shutdown.

## Run Orchestration

A delivery record contains `deliveryId`, execution generation, prompt reference, condition, and delivery state. Conditions are `initial`, `time` with an instant, or `hook` with an observable event reference. Due conditions are checked by the owner; cron only activates the owner-facing CLI.

Scheduling accepts `executionId`, expected revision, prompt, and either `{kind:"time",at}` or `{kind:"hook",eventKind}`. Hook kinds are `task_transition`, `invocation_started`, `invocation_finished` and `turn_settled`. Each schedule is one-shot; recurring delivery requires another explicit schedule. Cancellation succeeds only before submission and otherwise returns the recorded delivery state. Model-generated arbitrary predicate code is not evaluated by the owner.

The owner serializes accepted deliveries, rechecks authorization, and associates each with the native submitted input. An unresolved submission is reconciled from native history before retry. A delivery acknowledged by Pi is not reissued merely because its caller disconnected. Stop and resume invalidate pending deliveries from the superseded generation; they remain inspectable rather than being deleted.

## Checkpoints

Checkpoint Hook listens to explicit task-transition signals and recursive entry/return events. It does not infer task transitions from free text or expose a checkpoint tool to the model. A signal starts capture; publication waits for a coherent native entry boundary and application state.

```typescript
interface CheckpointState {
  checkpointId: string;
  runId: string;
  generation: string;
  sessionPositions: { executionId: string; sessionId: string;
    observedEntryId: string; resumeUserEntryId: string; snapshotRef: string }[];
  continuationRef: string;
  memoryVersionRef: string;
  configurationRef: string;
  pendingActionRefs: string[];
}
```

`continuationRef` resolves the call graph, pending child results, goal counters, inbox and orchestration positions, and a context manifest of task/finding/source references up to the observed position. `snapshotRef` resolves an immutable descriptor of the source session, complete-entry byte length and prefix hash. Append-only native bytes remain available through Storage; capture does not duplicate the whole prefix at every hook. Branch construction materializes that exact prefix when needed. `resumeUserEntryId` is an eligible preceding user-message anchor returned by Pi's `get_fork_messages`; `observedEntryId` is the actual hook position. They need not be the same entry.

A checkpoint is resumable only after references resolve, each materialized session has a valid anchor, and pending external effects have a reconciled disposition. Pi cannot resume an in-flight tool frame. The owner restarts from the safe anchor and supplies the context manifest and persisted child outcomes as ordinary input, without inventing tool-use/result pairs. A pending provider request restarts logically, not from its partial token stream.

Resume preflights authority, revision, checkpoint references and pending-effect dispositions before disturbing the active generation. It then stops that generation and creates a new one through the session-branch construction below. It retains the source generation and later history. Scope is revalidated against present authority; historical configuration is not permission to regain revoked access. Current shared Memory remains authoritative, with changes since the historical reference supplied through [memory](memory.md).

### Session-branch construction

The owner materializes the immutable native snapshot at a private session path, starts a construction-only Pi process against that copy and requests RPC `fork` at `resumeUserEntryId`. The process never opens the source execution's live file. Pi creates a new session identity/file; the owner reads its state, records the source snapshot relation and registers it as the new generation only after creation succeeds. Construction copies are not registered as live executions. Native `parentSession` references remain resolvable by retaining the referenced snapshot. A cancelled upstream fork aborts construction without activating the generation.

RPC fork returns the selected user text without automatically submitting it. The owner submits the reconstructed task context up to `observedEntryId`, selected results and pending-call descriptors. The reconstruction does not replay past external commands or mention checkpoint administration to the Agent. Interrupted child results are delivered at a new settled input boundary, not to the dead tool callback. An incomplete child is reconstructed from its own safe position or remains explicitly unresolved when no such position exists.

## Fork

Fork uses session-branch construction without stopping or changing the source execution. It creates an independently identified execution from the checkpoint positions plus the question. It has its own session, control revision and state; it records a source link but no parent-result slot. Subsequent resume of the source does not redirect the fork. Fork startup follows the compact-context behavior in [rlm-runtime §Context lifecycle](rlm-runtime.md#context-lifecycle).

Missing checkpoints, unresolved references, conflicting control revisions and unavailable required capabilities return explicit errors without partially activating a new generation.
