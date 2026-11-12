# Run Lifecycle

> - **Document scope** — Defines execution control, the Run Executable surface, orchestration and continuation; child invocation mechanics belong to [rlm-runtime](rlm-runtime.md).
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

Run Executable and the workspace submit the same control actions to the owner. The application entry can operate headlessly for user-managed cron; it does not launch or wrap the Pi CLI. Starting the application discovers an authenticated existing owner before creating another. Owner activation detaches execution lifetime from the launching terminal and publishes a ready endpoint only after initialization; owner shutdown is distinct from stopping one execution.

## Run Executable

The executable is `ohara`. Each control subcommand maps to one control action and prints a single JSON object on stdout.

```text
ohara start   --about-me <ref> --whither <ref> [--prompt <text>]
ohara wake    <executionId> --prompt <text> [--expected-revision <n>]
ohara stop    <executionId> [--expected-revision <n>]
ohara resume  <executionId> --checkpoint <checkpointId> [--expected-revision <n>]
ohara fork    <executionId> --checkpoint <checkpointId> --question <text>
ohara status  <executionId>
ohara serve   [--port <n>]
ohara tool    <catalog-path> [args...]
```

`start`, `wake`, `stop`, `resume` and `fork` submit the corresponding action and print `{ "requestId": string, "accepted": boolean, "state": ExecutionState }`. `status` prints the current execution row without submitting an action. `serve` starts the owner in the foreground and prints its actual origin once ready. `tool` resolves a catalog path and executes the managed CLI; [tool-execution §Invocation entry](tool-execution.md#invocation-entry) owns its resolution and authority rules, and `_` is the same subcommand without the prefix.

Exit codes are `0` for an accepted request or a successful read, `2` for malformed arguments, `3` for an unavailable owner, `4` for a revision conflict and `5` for a rejected action. A rejected action still prints its JSON body, so a caller distinguishes rejection from transport failure by exit code rather than by parsing prose.

The executable reads the owner endpoint and its local credential from the private runtime directory in [storage](storage.md). It never assumes port `4511` and never creates a second owner while a live lease exists. `--expected-revision` is optional; when omitted, the owner applies the action to the current revision and reports the revision it used.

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

`waiting` means work can continue on input or a recorded condition, not that the goal is complete. Goal classification follows [rlm-runtime §Goal Harness](rlm-runtime.md#goal-harness). An owner/session failure without a reconciled completion record becomes `interrupted` or `failed`, not `completed`.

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
    observedEntryId: string; resumeEntryId: string; snapshotRef: string }[];
  continuationRef: string;
  memoryVersionRef: string;
  configurationRef: string;
  pendingActionRefs: string[];
}
```

`continuationRef` resolves the call graph, pending child results, goal counters, inbox and orchestration positions, and a context manifest of task/finding/source references up to the observed position. `snapshotRef` resolves an immutable descriptor of the source session, complete-entry byte length and prefix hash. Append-only native bytes remain available through Storage; capture does not duplicate the whole prefix at every hook. Branch construction materializes that exact prefix when needed. `observedEntryId` is the actual hook position; `resumeEntryId` is that entry or a preceding native entry with coherent tool-use/result history. SDK branching can address native entries directly; it is not restricted to user messages. An entry with a tool call still awaiting a result is not a resumable model-context leaf.

A checkpoint is resumable only after references resolve, each materialized session has a valid anchor, and pending external effects have a reconciled disposition. Pi cannot resume an in-flight tool frame. The owner restarts from the safe anchor and supplies the context manifest and persisted child outcomes as ordinary input, without inventing tool-use/result pairs. A pending provider request restarts logically, not from its partial token stream.

Resume preflights authority, revision, checkpoint references and pending-effect dispositions before disturbing the active generation. It then stops that generation and creates a new one through the session-branch construction below. It retains the source generation and later history. Scope is revalidated against present authority; historical configuration is not permission to regain revoked access. Current shared Memory remains authoritative, with changes since the historical reference supplied through [memory](memory.md).

### Session-branch construction

The owner resolves the retained native snapshot and uses its SessionManager's `createBranchedSession(resumeEntryId)` to create a new native session file and identity. This operation does not move the source live session's leaf or dispose it. The owner opens the resulting file with a separate SessionManager, creates an AgentSession with the resolved scope/profile/resources, and installs its observation before activation. The referenced native parent file remains resolvable. Failed construction does not publish an active generation.

If the safe leaf precedes the observed hook, the owner supplies task context up to `observedEntryId`, selected results and pending-call descriptors as ordinary input. It does not replay past external commands, inject an orphaned tool result or describe checkpoint administration to the Agent. Interrupted child results arrive at a new settled input boundary, not through a callback lost with the old owner. An incomplete child is reconstructed from its own safe position or remains explicitly unresolved when no such position exists.

## Fork

Fork uses session-branch construction without stopping or changing the source execution. It creates an independently identified execution from the checkpoint positions plus the question. It has its own session, control revision and state; it records a source link but no parent-result slot. Subsequent resume of the source does not redirect the fork. Fork startup follows the compact-context behavior in [rlm-runtime §Context lifecycle](rlm-runtime.md#context-lifecycle).

Missing checkpoints, unresolved references, conflicting control revisions and unavailable required capabilities return explicit errors without partially activating a new generation.
