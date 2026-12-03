# Run Lifecycle

> - **Document scope** — Defines execution control, the Run Executable surface, orchestration and continuation; child invocation mechanics belong to [rlm-runtime](rlm-runtime.md).
> - **Durable control** — Accepted control actions have durable identities before they change execution.
> - **Explicit continuation** — A recoverable position describes recorded work, not an external-environment snapshot.

Terminology follows [concepts.md §Agent Run, §Checkpoint and §Fork](../concepts.md). A Run Executable CLI request reaches the headless host described in [pi-integration](pi-integration.md); starting a CLI client does not create a competing host.

## Control Interface

```typescript
type ExecutionState = "ready" | "running" | "waiting" | "stopping"
  | "stopped" | "completed" | "failed" | "interrupted";
type ExecutionAction =
  | { kind: "start"; aboutMeRef: string; whitherRef: string; prompt?: string;
      profileId?: string }
  | { kind: "wake"; executionId: string; prompt: string }
  | { kind: "stop"; executionId: string }
  | { kind: "resume"; executionId: string; checkpointId: string }
  | { kind: "fork"; executionId: string; checkpointId: string; question: string;
      direction?: "retain_task" | "release_task" };
```

Every action also has `requestId` and authenticated actor. Targeted actions require an expected execution revision; `start` allocates a new main execution identity. The same state/control contract applies to child and Fork executions without calling them Agent Runs. Child `stop` cancels its invocation; child resume/fork is accepted only through a caller-owned continuation action so it cannot detach or duplicate a pending return. A repeated request ID with the same payload returns the recorded outcome; reuse with a different payload fails. Control revisions advance on accepted controls and lifecycle transitions, not on token deltas or ordinary progress events. Stale revisions fail without changing execution. Acceptance and eventual completion are separate outcomes.

Run Executable and the workspace submit the same control actions to the host mode of Run Executable. The application entry can operate headlessly for user-managed cron; it does not launch or wrap the Pi CLI. Starting the application discovers an authenticated existing host before creating another. Host activation detaches execution lifetime from the launching terminal and publishes a ready endpoint only after initialization; host shutdown is distinct from stopping one execution.

## Run Executable

The executable is `ohara`. Each subcommand prints one JSON object on stdout, with one exception: a run that is talking to a person rather than to a caller prints text instead. [Output mode](#output-mode) states which is which.

```text
ohara onboard [--non-interactive --accept-risk] [--mode <mode>]
ohara verify  [--profile <id>] [--all] [--live]
ohara start   --about-me <ref> --whither <ref> [--prompt <text>] [--profile <id>]
ohara wake    <executionId> --prompt <text> [--expected-revision <n>]
ohara stop    <executionId> [--expected-revision <n>]
ohara resume  <executionId> --checkpoint <checkpointId> [--expected-revision <n>]
ohara fork    <executionId> --checkpoint <checkpointId> --question <text> [--direction retain_task|release_task]
ohara status  <executionId>
ohara serve   [--port <n>]
ohara tool    <catalog-path> [args...]
ohara backup  --to <directory>
ohara restore --from <bundle> --to <directory>
ohara archive <reference>
ohara probe   <term> [term...]
ohara memory  <read|change|links> [args...]
ohara scenario --pack <id> --seed <value> [--port <n>]
```

`backup`, `restore`, `archive`, `probe` and `memory` are the archive and knowledge reads documented in [storage](storage.md); `scenario` starts an isolated development host, serves the scripted decision source the pack names and prints its published endpoint — it is the credential-free exploratory lane [agent-scenario-generator](testing/agent-scenario-generator.md) owns, not a control action.

`restore` verifies a bundle's hashes into a new private root and refuses an active destination. It is on this list because the capability is reachable: a restore that exists in the service and not in the executable is a capability nobody can use.

`probe` takes search terms and prints one page of results; `memory` takes one of three verbs and prints that verb's result. Neither takes a catalog path: they read what the host has already published, and a path argument would suggest they operate on a file the caller names.

`start`, `wake`, `stop`, `resume` and `fork` submit the corresponding action and print `{ "requestId": string, "accepted": boolean, "state": ExecutionState }`. `status` prints the current execution row without submitting an action. `serve` starts the host in the foreground and prints one line of JSON once ready:

```typescript
interface ServeReport {
  origin: string;        // The actually bound origin, not the configured port
  port: number;
  instanceId: string;
  workspaceUrl?: string; // An openable workspace address carrying a single-use pairing token
  alreadyRunning?: boolean; // An endpoint already existed, so no host was started
}
```

`workspaceUrl` carries a [pairing token](host-connection-protocol.md#pairing-and-session-lifetime), so a browser or a command-line user opens the workspace without assembling a pairing itself. It appears only when this run issued a token; an endpoint that already existed relays no token of its own, so the field is absent. `origin` matches the actual port, and when the configured port is taken and the host advanced, the advanced value is the one reported.

`tool` resolves a catalog path and executes the managed CLI; [tool-execution §Invocation entry](tool-execution.md#invocation-entry) owns its resolution and authority rules, and `_` is the same subcommand without the prefix.

`onboard` does not submit a control action: it writes configuration and verifies it. Its prompts, modes, resumability and verification step belong to [onboarding](onboarding.md).

`verify` asks whether a profile the document already holds will work. It is not a control action and writes no run: it reads the document, resolves one profile, and reports what resolving it found. [onboarding §Verification](onboarding.md#verification) owns what a profile verification checks and what its costs are; this section owns only why it is its own subcommand rather than a flag on `onboard`.

A verification is an action with its own object, so it is a subcommand. As a mode of `onboard` it could not do the thing it is for: an onboarding run is a sequence that converges on one profile it wrote, while the question a person asks when something is wrong is which of their profiles is broken. `verify` answers that question for any profile in the document, and for all of them at once. It also lets the answer be read without re-entering the flow that produced the configuration, which is the state a silent failure leaves a person in.

Exit codes are `0` for an accepted request or a successful read, `2` for malformed arguments, `3` for an unavailable host, `4` for a revision conflict and `5` for a rejected action. A rejected action still prints its JSON body, so a caller distinguishes rejection from transport failure by exit code rather than by parsing prose.

### Output mode

Which of the two each run prints is decided by where stdout goes, not by a flag, because the stream is where the reader is.

| stdout | Prints |
| --- | --- |
| a terminal | Text: what happened, and what to run next |
| not a terminal | One JSON object, and nothing else |

`onboard` is the subcommand this matters for: it is the one that can wait on a person, so it is the one whose output has a reader who is not parsing. `serve` prints its one JSON line either way, because a host's endpoint is a fact a person reads and a script parses without wanting it reformatted.

A run whose stdout is redirected is a machine run even when its stdin is a terminal, so a piped `onboard` emits the object and the prompts it still needs go to the terminal's stderr. Two readers, two streams.

The executable reads the host endpoint and its local credential from the private runtime directory in [storage](storage.md). It never assumes port `4511` and never creates a second host while a live lease exists. `--expected-revision` is optional; when omitted, the host applies the action to the current revision and reports the revision it used.

## States and activation

```text
ready ──start──→ running ──await input──→ waiting
                  ↑                       │
                  └────────wake───────────┘
running / waiting ──stop──→ stopping ──settle──→ stopped
running ──goal fulfilled──→ completed
running ──failure──→ failed
running / stopping ──host lost──→ interrupted
stopped / completed / failed / interrupted ──resume──→ running
```

`start` resolves readable About Me and Whither and captures configuration references before submitting work. Missing or unauthorized input prevents activation. `wake` on a running execution queues a follow-up at the next delivery boundary; on a waiting execution it activates work. A stopped execution requires explicit resume, not an implicit wake. Terminal executions reject wake.

`start` is the one action that selects a profile, and `profileId` is how it says which. A start that names one uses it; a start that names none uses the document's selection, so a caller submitting on behalf of a reader who did not choose a model does not have to invent one. A named profile the document does not declare, or no selection and no name, is a rejected action rather than a start on a substitute: the seam that resolves profiles refuses before a session exists, so no AgentSession is created for a rejection. A child invocation inherits the profile its caller's generation was launched with unless the invocation names its own, and [rlm-runtime](rlm-runtime.md) carries that rule.

### Input resolution

An input is read from the data root under a fixed filename and returned with its HTML comments removed.

```typescript
interface InputFiles {
  aboutMe: string;
  whither: string;
}
```

The reference segment and the filename differ on purpose: a caller types `ohara://input/about-me`, and the file it reaches is `AboutMe.md`. The segment is an identifier; the filename is a document a person opens.

HTML comments are guidance for the person editing the file, so they are stripped before the body reaches a prompt. A placeholder that was never edited therefore resolves to an empty body rather than to a set of instructions the user did not write. The removal is not a Markdown parse: an input is prose, and a comment is delimited by `<!--` and `-->` wherever it appears.

A missing input and an unreadable input are the same result: the caller refuses activation rather than starting a run with no context. A reference that does not name one of the two inputs is not readable either, so this path cannot read an arbitrary file.

A data root with no inputs gets a placeholder for each, written once and never overwritten. The placeholder's content belongs to [user-guide §Input placeholders](user-guide.md#input-placeholders).

The host writes the placeholders on first run, in the same act that creates the data root and writes the initial configuration. A user who skips onboarding therefore still has a file to open. [app-configuration §Configuration file](views/app-configuration.md#configuration-file) owns that first-run act, and the same section states what a fresh document does and does not contain.

`waiting` means work can continue on input or a recorded condition, not that the goal is complete. Goal classification follows [rlm-runtime §Goal Harness](rlm-runtime.md#goal-harness). A host/session failure without a reconciled completion record becomes `interrupted` or `failed`, not `completed`. Before driving a host-created child or a reconciled retained execution, the host internally registers its authoritative identity, opaque generation, state and revision with the control service. Registration does not prompt, resume or create a task; an existing identity cannot be overwritten through registration. This is not an HTTP control action or an agent tool.

## Stopping

Stop first disables new orchestration deliveries and child launches, then requests cancellation of active owned calls and Pi work. State remains `stopping` until termination or acknowledged settlement. Results arriving during stop are retained but do not schedule another round. Forks are independent and are not cancelled by stopping their source run.

Tools report whether an external effect completed, failed, or is unknown. An unknown effect remains attached to the interrupted action for inspection; stop does not report rollback. Retrying such an action requires reconciliation rather than automatic replay. Host shutdown records interrupted work and releases resources; viewer disconnection is not host shutdown.

## Run Orchestration

A delivery record contains `deliveryId`, execution generation, prompt reference, condition, and delivery state. Conditions are `initial`, `time` with an instant, or `hook` with an observable event reference. Due conditions are checked by the host; cron only activates the host-facing CLI.

Scheduling accepts `executionId`, expected revision, prompt, and either `{kind:"time",at}` or `{kind:"hook",eventKind}`. Hook kinds are `task_transition`, `invocation_started`, `invocation_finished` and `turn_settled`. Each schedule is one-shot; recurring delivery requires another explicit schedule. Cancellation succeeds only before submission and otherwise returns the recorded delivery state. Model-generated arbitrary predicate code is not evaluated by the host.

The host serializes accepted deliveries, rechecks authorization, and associates each with the native submitted input. An unresolved submission is reconciled from native history before retry. A delivery acknowledged by Pi is not reissued merely because its caller disconnected. Stop and resume invalidate pending deliveries from the superseded generation; they remain inspectable rather than being deleted.

A delivery whose due instant passed while the host was suspended is recorded as missed, retaining its original due instant. Missed deliveries are not replayed in a batch on wake; a user may explicitly issue the activation again. The record distinguishes a missed delivery from one that was never scheduled and from one that was delivered.

## Session naming and archive

A Run or Fork can carry a display name. The name is a user-assigned label, not an execution identity: renaming changes no execution ID, creates no execution and invalidates no record reference. An unnamed session is displayed by its start time and first task summary.

Archiving moves a session out of the default list while retaining every record, keeping it searchable and explicitly restorable. Archiving is not deletion, not record compaction and not a stop request; archiving a running session does not change its state. Archive and unarchive are reversible local operations that write no host record.

### Session listing

A session list is a page of sessions a reader may see, not a report of what the host is doing. The selection is closed:

```typescript
interface SessionSelection {
  hostIds: string[];
  startedAfter?: string;
  startedBefore?: string;
  roles?: ("main" | "child" | "fork")[];
  direction?: "retain_task" | "release_task";
}
```

Each listed row carries `executionId`, `startedAt`, `firstTaskSummary`, `role`, `parentId` and `direction`, so a reader can order rows, nest forks and chats under their source Run, and tell a released Fork from a task-keeping one without a second request. `startedAt` is the execution's accepted time as [storage §Database relations](storage.md#database-relations) records it, so a retried request reproduces the same value; a row whose acceptance predates that stamping carries no start time and reads as unknown rather than as the moment something later wrote it. Archive membership is device state and is not part of this listing; the client removes archived rows it already knows about. Rows are ordered by `startedAt` descending, with execution identity breaking ties, and the cursor continues that order without repeating or skipping a row. A selection the host cannot serve returns an explicit error rather than an empty page.

### Fork direction on the record

The direction a Fork was started with is recorded on its execution row, not only in the request that created it: `retain_task` and `release_task` produce executions that read back differently. A row without a recorded direction was created before directions were recorded and reads as unknown; it is neither a Chat nor a task-keeping Fork. The application decides what counts as a conversation from this recorded direction and the initial-checkpoint origin, so the distinction survives a restart and needs no Chat role.

## Checkpoints

Before delivering the task's initial input, the host records an `initial` checkpoint with an immutable `initialContextRef` for resolved user/background/resource references. It has no in-flight calls and may have no native session positions; the host never invents a native leaf for an empty session. It is a root Fork source, not a resumable tool frame, and ordinary resume rejects it as `initial_not_resumable`. Task transitions produce `continuation` checkpoints under the rules below. Both remain application-managed and invisible to the model.

Checkpoint Hook listens to explicit task-transition signals and recursive entry/return events. It does not infer task transitions from free text or expose a checkpoint tool to the model. A signal starts capture; publication waits for a coherent native entry boundary and application state.

```typescript
interface CheckpointState {
  kind: "initial" | "continuation";
  initialContextRef?: string;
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

A checkpoint is resumable only after references resolve, each materialized session has a valid anchor, and pending external effects have a reconciled disposition. Pi cannot resume an in-flight tool frame. The host restarts from the safe anchor and supplies the context manifest and persisted child outcomes as ordinary input, without inventing tool-use/result pairs. A pending provider request restarts logically, not from its partial token stream.

Resume preflights authority, revision, checkpoint references and pending-effect dispositions before disturbing the active generation. It then stops that generation and creates a new one through the session-branch construction below. It retains the source generation and later history. Scope is revalidated against present authority; historical configuration is not permission to regain revoked access. Current shared Memory remains authoritative, with changes since the historical reference supplied through [memory](memory.md).

### Session-branch construction

The host resolves the retained native snapshot and uses its SessionManager's `createBranchedSession(resumeEntryId)` to create a new native session file and identity. This operation does not move the source live session's leaf or dispose it. The host opens the resulting file with a separate SessionManager, creates an AgentSession with the resolved scope/profile/resources, and installs its observation before activation. The referenced native parent file remains resolvable. Failed construction does not publish an active generation.

If the safe leaf precedes the observed hook, the host supplies task context up to `observedEntryId`, selected results and pending-call descriptors as ordinary input. It does not replay past external commands, inject an orphaned tool result or describe checkpoint administration to the Agent. Interrupted child results arrive at a new settled input boundary, not through a callback lost with the old host. An incomplete child is reconstructed from its own safe position or remains explicitly unresolved when no such position exists.

## Fork

Fork creates an independently identified execution without stopping or changing its source. A continuation checkpoint uses the session-branch construction above; an initial checkpoint constructs a fresh Pi session from its validated context manifest, not `createBranchedSession` with a fabricated empty leaf. Each Fork has its own session, control revision and state, a source link and no parent-result slot. Source resume cannot redirect it. Compact startup follows [rlm-runtime](rlm-runtime.md).

`direction` defaults to `retain_task`; explicit `release_task` is allowed only at an initial checkpoint. Release retains authorized background, source provenance and shared Memory, but omits the source assignment as an active instruction, source Goal Harness continuation and pending orchestration deliveries. It intersects current authority with source authority, keeps normal recursive/resource limits and copies no pending result slots or external effects. The App may present this Fork as conversation; no Chat execution role, persistence type or parallel runtime is created.

A released Fork settles an answered user turn to `waiting`, ready for the next explicit wake; it does not complete or continue a source goal. Stop/resume still follow ordinary explicit lifecycle rules. Starting a task from the conversation is a separate explicit start action using approved background references, not a silent conversion or merge. The CLI can pass `--direction retain_task|release_task`; `--checkpoint initial` resolves the source Run's recorded initial checkpoint before action submission.

Missing checkpoints, unresolved references, conflicting control revisions and unavailable required capabilities return explicit errors without partially activating a new generation.
