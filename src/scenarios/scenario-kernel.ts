import { ScenarioError } from "./scenario-error.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { isUtf8 } from "node:buffer";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { ExecutionStore } from "../storage/execution-store.js";
import { ContentObjectStore } from "../storage/content-objects.js";
import { RecordService } from "../storage/records.js";
import { PolicyStore } from "../storage/policies.js";
import { formatReference } from "../storage/reference.js";
import { ControlService, TERMINAL_STATES } from "../run/control.js";
import { executionPolicyRef, rootRunOf } from "../host/execution-policy.js";
import { ExecutionDriver } from "../run/execution-driver.js";
import { SessionHost, type SessionLaunch } from "../pi/session-host.js";
import { ApplicationToolRegistry } from "../pi/application-tools.js";
import { rlmTool } from "../pi/rlm-tool.js";
import type { NormalizedSessionEvent } from "../pi/session-events.js";
import { buildRlmRuntime } from "../rlm/services.js";
import { RlmError, type InvocationRecord, type RlmRuntime, type InvocationRequest } from "../rlm/runtime.js";
import { NativeHistoryRecorder } from "../host/native-history-recorder.js";
import { RunObservationReader } from "../host/run-observation-reader.js";
import type { AuthorizedRecordBody } from "../host/server.js";
import { ScenarioPlayer, type ScenarioEffectResult, type ScriptedStep } from "./scenario-controller.js";
import { ScriptedSessionPort } from "./scripted-session-port.js";
import { listScenarioPacks, loadScenarioPack, type ScenarioPack } from "./feature-packs.js";
import { evaluateClaim } from "./claim-evaluation.js";

const profileRef = "fixture://profile/scripted";
const readOnlyScope = "fixture://scope/read-only";
const readWriteScope = "fixture://scope/read-write";

/** Names the action a claim waits on, so an unevaluated verdict says what it needs. */
function describeAction(action: { kind: "step"; position: number } | { kind: "gate"; gate: string; command: string }): string {
  return action.kind === "step" ? `step ${String(action.position)}` : `gate ${action.gate}`;
}


/** Development composition: the session decision source is replaced, not RLM or storage. */
export class ScenarioKernel {
  readonly store: ExecutionStore;
  readonly control: ControlService;
  readonly #root: string;
  readonly #pack: ScenarioPack;
  readonly #records: RecordService;
  readonly #policies: PolicyStore;
  readonly #policyOwners = new Map<string, string>();
  readonly #executionIds = new Map<string, string>();
  readonly #actorsByExecution = new Map<string, string>();
  readonly #managers = new Map<string, SessionManager>();
  readonly #recorders = new Map<string, NativeHistoryRecorder>();
  readonly #launchJobs = new Map<string, Promise<unknown>>();
  readonly #toolJobs = new Map<string, { promise: Promise<ScenarioEffectResult>; ready: boolean }>();
  readonly #activeTools = new Map<string, Set<string>>();
  readonly #domainReferences = new Set<string>();
  readonly #sessions: SessionHost;
  readonly #driver: ExecutionDriver;
  readonly #port: ScriptedSessionPort;
  readonly #runtime: RlmRuntime;
  readonly #player: ScenarioPlayer;
  readonly #reader: RunObservationReader;
  #journal: Promise<void> = Promise.resolve();
  #journalFailed = false;
  #closed = false;
  #operation: Promise<{ position: number; blockedOn?: string }> | undefined;

  private constructor(root: string, store: ExecutionStore, pack: ScenarioPack) {
    this.#root = root;
    this.store = store;
    this.#pack = pack;
    this.#records = new RecordService(store, new ContentObjectStore(join(root, "objects")));
    this.#policies = new PolicyStore(store);
    this.control = new ControlService({ readInput: () => undefined });
    const tools = new ApplicationToolRegistry({ authority: (scope) => ({
      permits: (name) => name === "rlm" && store.readExecution(scope.executionId)?.activeGeneration === scope.generation,
    }) });
    this.#port = new ScriptedSessionPort({
      program: pack.program, tools,
      actorOf: (launch) => this.#actorsByExecution.get(launch.executionId),
      createSessionManager: (launch) => this.#createManager(launch),
    });
    this.#sessions = new SessionHost(this.#port);
    this.#driver = new ExecutionDriver({
      host: this.#sessions, control: () => this.control,
      recordEvent: (_execution, _generation, event) => this.#observe(event),
    });
    this.#runtime = buildRlmRuntime({
      limits: {
        maxDepth: Math.max(1, pack.program.actors.length),
        maxInvocations: Math.max(1, pack.program.steps.filter((step) => step.kind === "call").length),
        maxRunnableChildren: Math.max(1, pack.program.actors.filter((actor) => actor.role === "child").length),
      },
      resolveProfile: (reference) => {
        if (reference !== profileRef) throw new RlmError("scenario_unknown_profile", "The fixture profile is unavailable.");
        return { profileId: "scripted", provider: "scripted", model: "scripted", capabilities: ["tool_use"] };
      },
      callerScopeOf: (executionId) => store.readGenerations(executionId)
        .find((generation) => generation.generation === store.readExecution(executionId)?.activeGeneration)?.scopeRef,
      intersectScope: (caller, requested) => {
        if ((caller === readOnlyScope || caller === readWriteScope) && requested === readOnlyScope) return readOnlyScope;
        throw new RlmError("scope_denied", "The requested fixture scope is unavailable.");
      },
      parentChainOf: (executionId) => {
        const chain: string[] = [];
        const seen = new Set<string>();
        let execution = store.readExecution(executionId);
        while (execution?.parentId !== undefined) {
          if (seen.has(execution.id)) throw new ScenarioError("scenario_parent_cycle");
          seen.add(execution.id);
          chain.push(execution.parentId);
          execution = store.readExecution(execution.parentId);
        }
        return chain;
      },
      launchChild: (request) => this.#launchChild(request),
      recordInvocation: (record) => this.#recordInvocation(record),
      settleInvocation: async (record) => this.#settleInvocation(record),
    });
    tools.register(rlmTool({ runtime: this.#runtime, childProfileRef: () => profileRef }));
    this.#player = new ScenarioPlayer(pack.program, {
      maxSteps: pack.program.steps.length + 1,
      effects: { apply: (step, context) => this.#apply(step, context), reset: () => this.#port.reset() },
    });
    this.#reader = new RunObservationReader({
      store,
      authorizeExecution: (principal, executionId) => this.authorizeExecution(principal, executionId),
      authorizeRecord: (principal, policy) => this.#authorizeRecord(principal, policy),
      activeEntryIdsOf: (sessionId) => this.#managers.get(sessionId)?.getBranch().map((entry) => entry.id),
    });
  }

  static async open(options: { root: string; packId: string; seed: string }): Promise<ScenarioKernel> {
    const pack = loadScenarioPack(options.packId, { seed: options.seed });
    const store = await ExecutionStore.open(options.root);
    const kernel = new ScenarioKernel(options.root, store, pack);
    try {
      // The pack's initial material is published through the ordinary record
      // service before any execution starts, so a scenario reads fixture
      // records the same way it reads any other: by reference, through the
      // authorized reader. Seeding is setup, not evidence that an execution
      // performed an external action.
      await kernel.#seedInitialMaterial();
      await kernel.#launchActor("main", `Simulated fixture task: ${pack.description}`);
      await kernel.#drain();
      return kernel;
    } catch (error) {
      await kernel.close();
      throw error;
    }
  }

  /**
   * Publishes the pack's initial material.
   *
   * The reference names the dataset, and the record carries what the pack says
   * it starts from. Without this the reference would be a label nothing reads,
   * and a scenario that claims to start from recorded material would start from
   * nothing.
   */
  async #seedInitialMaterial(): Promise<void> {
    const policyRef = "fixture-policy:initial-material";
    this.#policies.publish({ id: policyRef, inheritedRefs: [], grants: [
      { principalId: "host-user", resourceId: this.#pack.program.initialDataRef, actions: ["read", "write"] },
    ] });
    this.#policyOwners.set(policyRef, this.#pack.program.initialDataRef);
    const id = this.#pack.program.initialDataRef;
    await this.#records.publish({
      id, revision: "1", kind: "material",
      content: JSON.stringify({
        packId: this.#pack.program.id,
        seed: this.#pack.program.seed,
        epoch: this.#pack.program.epoch,
        timeZone: this.#pack.program.timeZone,
        description: this.#pack.description,
      }),
      policyRef, producerId: "fixture", recordedAt: this.#pack.program.epoch,
    }, (policy) => this.#policies.authorizes(policy, "host-user", id, "write"));
    this.#domainReferences.add(formatReference({ kind: "material", id, revision: "1" }));
  }

  get runId(): string { return this.#executionIds.get("main")!; }

  /**
   * Settles every stop that has been accepted.
   *
   * An accepted stop is not a finished one: the execution stays `stopping`
   * until the work it owns has actually stopped. This aborts the session each
   * stopping execution was running and then records the settlement, so a
   * stopped execution is reported as stopped rather than as stopping forever.
   */
  async settleStops(): Promise<void> {
    for (const id of this.#executionIds.values()) {
      if (this.control.stateOf(id) !== "stopping") continue;
      // The settlement is recorded before the abort: aborting makes the driver
      // settle the run, and a driver that settles first would report the stop
      // as a failure rather than as the stop the user asked for.
      this.control.settleStop(id);
      await this.#port.abortExecution(id);
    }
    await this.#drain();
  }

  /** Whether the session a stopped execution was running has been aborted. */
  isSessionAborted(executionId: string): boolean {
    return this.#port.isAborted(executionId);
  }

  /**
   * Checks every claim against the facts this run recorded.
   *
   * A claim whose fact this build does not record comes back unsupported, so it
   * cannot pass by being skipped; one whose fact is recorded is compared.
   */
  #evaluateClaims(): { feature: string; status: string; detail?: string }[] {
    const facts = {
      executionOf: (actor: string) => {
        const id = this.#executionIds.get(actor);
        if (id === undefined) return undefined;
        const stored = this.store.readExecution(id);
        if (stored === undefined) return undefined;
        return {
          state: this.control.stateOf(id) ?? stored.state,
          ...(stored.parentId === undefined ? {} : { parentId: stored.parentId }),
        };
      },
      invocationOf: (actor: string) => {
        const id = this.#executionIds.get(actor);
        if (id === undefined) return undefined;
        const record = this.#runtime.invocations().find((candidate) => candidate.childExecutionId === id);
        if (record === undefined) return undefined;
        const caller = this.#actorsByExecution.get(record.callerExecutionId);
        // `attempts` is not recorded: a retry is a distinct invocation, and
        // nothing counts how many preceded this one. Reporting a constant would
        // make a claim about retries pass or fail for the wrong reason.
        return {
          ...(caller === undefined ? {} : { parentActor: caller }),
          ...(record.result === undefined ? {} : { outcome: record.result.outcome }),
        };
      },
      // A claim is only judgeable once the program has passed the step that
      // would establish it; before that the same missing fact means "not yet",
      // not "wrong".
      reached: (claim: { action: { kind: "step"; position: number } | { kind: "gate"; gate: string; command: string } }) =>
        this.#player.reached(claim.action),
    };
    return this.#pack.claims.map((claim) => {
      const verdict = evaluateClaim(claim, facts);
      // The detail names what answered the claim: a failing verdict says what it
      // read, an unsupported one names the contract it needs, and an unevaluated
      // one says where the program has to get before it can be judged.
      const detail = verdict.status === "fails"
        ? verdict.detail
        : verdict.status === "unsupported"
          ? verdict.needs
          : verdict.status === "unknown"
            ? `not reached: ${describeAction(claim.action)}`
            : undefined;
      return {
        feature: claim.feature,
        status: verdict.status,
        ...(detail === undefined ? {} : { detail }),
      };
    });
  }
  get authorizationRevision(): string { return this.#policies.currentRevision(); }

  /**
   * The policy store this kernel authorizes against.
   *
   * `POST /api/query` answers the workspace read model and is required to filter its rows before
   * paginating, so the host that serves it needs the grants the scenario already keeps. Handing it a
   * second store would be a second answer to the same question — and, since the scenario publishes into
   * this one, a host reading the other would list nothing.
   */
  get policies(): PolicyStore { return this.#policies; }

  describe() {
    return {
      source: "scripted-session" as const,
      ...this.#player.inspect(),
      title: this.#pack.title, description: this.#pack.description,
      runId: this.runId,
      // The barriers this program can be run to, and the packs a client may
      // load. A client needs both to offer the controls without guessing.
      gates: this.#pack.program.steps.flatMap((step) => (step.kind === "await_input" ? [step.gate] : [])),
      packs: listScenarioPacks(),
      executionIds: Object.fromEntries(this.#executionIds),
      actors: structuredClone(this.#pack.program.actors),
      steps: structuredClone(this.#pack.program.steps),
      claims: structuredClone(this.#pack.claims),
      // What this build cannot establish. A pack whose claims need a module
      // that does not exist reports them here rather than passing silently.
      unsupported: structuredClone(this.#pack.unsupported),
      // What the claims actually came to. A claim that was never evaluated is
      // not coverage, so the verdicts are reported alongside the claims.
      verdicts: this.#evaluateClaims(),
      recordRefs: [...this.#domainReferences],
      trace: this.#player.trace(),
    };
  }

  /**
   * Reads the snapshot for the run the client attached to.
   *
   * The run identity is the caller's, not this kernel's: a client that attached
   * to another execution must be answered for that execution, or refused. Always
   * answering with the main run would hand a viewer facts about a run it did not
   * attach to, and the endpoint would report the attachment as successful.
   */
  snapshot(principalId: string, runId: string) { return this.#reader.snapshot(principalId, runId); }

  events(principalId: string, runId: string, afterSequence: number, throughSequence: number) {
    return this.#reader.events(principalId, runId, afterSequence, throughSequence);
  }

  /** The run an execution belongs to; the shared rule, not a second copy. */
  rootRunOf(executionId: string): string {
    return rootRunOf(this.store, executionId);
  }

  authorizeExecution(principalId: string, executionId: string): boolean {
    return this.#policies.authorizes(this.#policyOf(executionId), principalId, executionId, "read");
  }

  async readRecord(principalId: string, id: string, revision: string): Promise<AuthorizedRecordBody | undefined> {
    const authorize = (policy: string) => this.#authorizeRecord(principalId, policy);
    const metadata = this.#records.describe(id, revision, authorize);
    if (metadata === undefined) return undefined;
    const body = await this.#records.read(id, revision, authorize);
    if (body === undefined) return undefined;
    return { id, revision, kind: metadata.kind, encoding: isUtf8(body) ? "utf8" : "base64", body: body.toString(isUtf8(body) ? "utf8" : "base64") };
  }

  step(): Promise<{ position: number; blockedOn?: string }> {
    return this.#runControl(() => this.#advance());
  }

  async #advance(): Promise<{ position: number; blockedOn?: string }> {
    if (this.#closed) throw new ScenarioError("scenario_closed");
    // A stop is accepted before it completes, but an accepted stop must stop the
    // work: continuing to step would run the whole program after the user asked
    // it to stop, and the recorded state would disagree with what happened.
    // Only the root's stop halts the program. Stopping one child cancels that
    // child's work; the rest of the run continues, which is what a caller who
    // stopped one invocation asked for.
    const rootState = this.control.stateOf(this.runId);
    if (rootState === "stopping" || rootState === "stopped") {
      throw new ScenarioError("scenario_stopped");
    }
    const progress = await this.#player.step();
    await this.#drain();
    return progress;
  }

  runUntil(gate: string): Promise<{ position: number; blockedOn?: string }> {
    return this.#runControl(() => this.#runUntil(gate));
  }

  async #runUntil(gate: string): Promise<{ position: number; blockedOn?: string }> {
    if (!this.#pack.program.steps.some((step) => step.kind === "await_input" && step.gate === gate)) {
      throw new ScenarioError("scenario_unknown_gate");
    }
    const ceiling = this.#pack.program.steps.length * 2 + 1;
    for (let count = 0; count < ceiling; count += 1) {
      const progress = await this.#advance();
      if (progress.blockedOn?.startsWith("result:") && this.#toolJobs.get(progress.blockedOn.slice(7))?.ready) continue;
      if (progress.blockedOn !== undefined || progress.position === this.#pack.program.steps.length) return progress;
    }
    throw new ScenarioError("scenario_step_limit");
  }

  release(gate: string): void {
    if (this.#closed) throw new ScenarioError("scenario_closed");
    if (this.#operation !== undefined) throw new ScenarioError("scenario_control_busy");
    this.#player.release(gate);
  }

  #runControl(operation: () => Promise<{ position: number; blockedOn?: string }>): Promise<{ position: number; blockedOn?: string }> {
    if (this.#closed) return Promise.reject(new ScenarioError("scenario_closed"));
    if (this.#operation !== undefined) return Promise.reject(new ScenarioError("scenario_control_busy"));
    const pending = Promise.resolve().then(operation);
    this.#operation = pending;
    const release = () => { if (this.#operation === pending) this.#operation = undefined; };
    void pending.then(release, release);
    return pending;
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    const operation = this.#operation;
    await Promise.allSettled([...this.#launchJobs.values()]);
    for (const id of this.#executionIds.values()) {
      if (this.#driver.isRunning(id)) await this.#driver.stop(id);
    }
    await this.#sessions.shutdown();
    await operation?.catch(() => undefined);
    await Promise.allSettled([...this.#toolJobs.values()].map((job) => job.promise));
    await this.#journal;
    await Promise.all([...this.#recorders.values()].map((recorder) => recorder.flush()));
    await this.store.close();
  }

  /**
   * The policy that governs one execution's records.
   *
   * `executionPolicyRef` rather than a name of this module's own: the host's session list authorizes
   * each row by deriving the execution's policy reference from its identity, and a scenario that
   * published under a different name would answer every read with no grant — a list that looks empty
   * rather than one that was refused.
   */
  #policyOf(executionId: string): string { return executionPolicyRef(executionId); }

  #authorizeRecord(principalId: string, policy: string): boolean {
    const owner = this.#policyOwners.get(policy);
    return owner !== undefined && this.#policies.authorizes(policy, principalId, owner, "read");
  }

  async #launchActor(actor: string, prompt: string, parentId?: string, scopeRef = readWriteScope): Promise<string> {
    const declaration = this.#pack.program.actors.find((candidate) => candidate.key === actor);
    if (declaration === undefined || this.#executionIds.has(actor)) throw new ScenarioError("scenario_actor_identity_conflict");
    const id = randomUUID();
    this.#executionIds.set(actor, id);
    this.#actorsByExecution.set(id, actor);
    const policyRef = this.#policyOf(id);
    this.#policyOwners.set(policyRef, id);
    this.#policies.publish({ id: policyRef, inheritedRefs: [], grants: [
      { principalId: "host-user", resourceId: id, actions: ["read", "write", "control"] },
    ] });
    this.store.recordExecution({
      id, rootRunId: parentId === undefined ? id : this.runId, role: declaration.role,
      ...(parentId === undefined ? {} : { parentId }), activeGeneration: "1", state: "running", revision: 1,
    }, { policyRef, recordedAt: this.#player.inspect().logicalTime });
    this.control.registerHostedExecution({ executionId: id, generation: "1", state: "running", revision: 1 });
    const job = this.#driver.start({
      executionId: id, generation: "1", cwd: this.#root, agentDir: join(this.#root, "agent"),
      modelProfileRef: profileRef, scopeRef, configurationRef: "fixture://configuration",
    }, prompt);
    this.#launchJobs.set(id, job);
    try { await job; } finally { this.#launchJobs.delete(id); }
    return id;
  }

  #createManager(launch: SessionLaunch): SessionManager {
    const manager = SessionManager.create(this.#root, join(this.#root, "sessions"));
    this.#managers.set(manager.getSessionId(), manager);
    const policyRef = this.#policyOf(launch.executionId);
    this.store.recordGeneration({
      executionId: launch.executionId, generation: launch.generation, sessionId: manager.getSessionId(),
      scopeRef: launch.scopeRef, configurationRef: launch.configurationRef, readPolicies: [policyRef], state: "running",
    });
    this.#recorders.set(launch.executionId, new NativeHistoryRecorder({
      identity: { executionId: launch.executionId, rootRunId: this.runId, generation: launch.generation, policyRef },
      manager, store: this.store, records: this.#records,
      authorizePublish: (policy) => this.#policies.authorizes(policy, "host-user", launch.executionId, "write"),
      now: () => this.#player.inspect().logicalTime,
    }));
    return manager;
  }

  #observe(event: NormalizedSessionEvent): void {
    this.#recorders.get(event.executionId)?.observe(event);
    if (event.kind !== "tool_execution_start" && event.kind !== "tool_execution_end") return;
    const active = this.#activeTools.get(event.executionId) ?? new Set<string>();
    this.#activeTools.set(event.executionId, active);
    if (event.kind === "tool_execution_start") {
      active.add(event.toolCallId);
      this.control.recordWaiting(event.executionId);
    } else {
      active.delete(event.toolCallId);
      const state = this.control.stateOf(event.executionId);
      if (active.size === 0 && state === "waiting") this.control.settleExecution(event.executionId, "running");
    }
  }

  async #apply(step: ScriptedStep, context: { logicalTime: string; seed: string }): Promise<ScenarioEffectResult> {
    // A fork actor is launched by its first step rather than at open: a fork is
    // an independently directed execution, so it starts when the program first
    // addresses it, not when the run does.
    //
    // The launch is awaited only until the session exists, which is what the
    // step needs. `#launchActor` resolves when the fork's run settles, so
    // awaiting it fully would wait for the fork to finish rather than to start.
    if ("actor" in step && !this.#executionIds.has(step.actor)) {
      const declaration = this.#pack.program.actors.find((candidate) => candidate.key === step.actor);
      if (declaration?.role === "fork") {
        const source = declaration.sourceKey === undefined ? undefined : this.#executionIds.get(declaration.sourceKey);
        const launched = this.#launchActor(step.actor, `Simulated fork: ${this.#pack.description}`, source, readWriteScope);
        void launched.catch(() => undefined);
        await this.#port.whenSession(step.actor);
      }
    }
    const promise = this.#port.apply(step, context);
    if (step.kind === "call") {
      const job = { promise, ready: false };
      this.#toolJobs.set(step.callKey, job);
      void promise.then(() => { job.ready = true; }, () => { job.ready = true; });
    }
    return promise;
  }

  async #launchChild(request: InvocationRequest): Promise<{ childExecutionId: string; probeRecordRefs: string[]; unresolved: string[] }> {
    const caller = this.#actorsByExecution.get(request.callerExecutionId);
    const calls = this.#pack.program.steps.filter((step) => step.kind === "call" && step.actor === caller && step.tool === "rlm");
    const ordinal = calls.findIndex((step) => step.kind === "call" && `rlm-${step.callKey}` === request.requestId);
    const actor = this.#pack.program.actors.filter((candidate) => candidate.role === "child" && candidate.sourceKey === caller)[ordinal];
    if (actor === undefined) throw new ScenarioError("scenario_missing_actor_binding");
    const launched = this.#launchActor(actor.key, request.task, request.callerExecutionId, request.requestedScopeRef);
    const id = this.#executionIds.get(actor.key)!;
    const invocation = this.#runtime.invocations().find((record) => record.requestId === request.requestId);
    if (invocation === undefined) throw new ScenarioError("scenario_missing_invocation");
    this.#runtime.linkChild(invocation.invocationId, id);
    await launched;
    await this.#driver.waitForSettlement(id);
    if (this.control.stateOf(id) !== "completed") throw new RlmError("scenario_child_failed", "The fixture child did not complete.");
    return { childExecutionId: id, probeRecordRefs: [], unresolved: [] };
  }

  #recordInvocation(record: InvocationRecord): void {
    this.#writeInvocationRow(record);
  }

  /**
   * Settles an invocation the runtime decided.
   *
   * The reconciliation row is written on every state, because a restart has to
   * find the invocation before it can decide what to do with it. The published
   * record is the result a restart delivers, so it is written once there is a
   * result. Publishing the pending snapshot under the same revision would
   * freeze the record at `pending`, because a revision is published once and a
   * later write to it is refused.
   */
  async #settleInvocation(record: InvocationRecord): Promise<void> {
    const snapshot = structuredClone(record);
    // The reference is what a restart reads the result back through, so the
    // settled row carries it even though the publication lands through the
    // journal: a row settled without its reference names a result nothing can
    // resolve.
    const resultRef = formatReference({ kind: "invocation", id: snapshot.invocationId, revision: "1" });
    this.#writeInvocationRow(snapshot, resultRef);
    if (snapshot.result === undefined) return;
    const recordedAt = this.#player.inspect().logicalTime;
    const policyRef = this.#policyOf(snapshot.callerExecutionId);
    await (this.#journal = this.#journal.then(async () => {
      await this.#records.publish({
        id: snapshot.invocationId, revision: "1", kind: "invocation", content: JSON.stringify(snapshot),
        policyRef, producerId: snapshot.callerExecutionId, recordedAt,
      }, (policy) => this.#policies.authorizes(policy, "host-user", snapshot.callerExecutionId, "write"));
      const reference = formatReference({ kind: "invocation", id: snapshot.invocationId, revision: "1" });
      this.store.appendEvent({
        rootRunId: this.runId, executionId: snapshot.callerExecutionId, generation: "1", kind: "invocation",
        payloadRef: reference, sourceKey: `invocation:${snapshot.invocationId}:1`, policyRef, recordedAt,
      });
      this.#domainReferences.add(reference);
    }).catch(() => { this.#journalFailed = true; }));
  }

  #writeInvocationRow(record: InvocationRecord, resultRef?: string): void {
    // The reconciliation row is written on every state, because a restart has to
    // find the invocation before it can decide what to do with it.
    this.store.recordInvocation({
      invocationId: record.invocationId,
      requestId: record.requestId,
      callerExecutionId: record.callerExecutionId,
      ...(record.childExecutionId === undefined ? {} : { childExecutionId: record.childExecutionId }),
      depth: record.depth,
      state: record.state,
      parentToolCallId: record.parentToolCallId,
      payloadHash: record.payloadHash,
      ...(resultRef === undefined ? {} : { resultRef }),
    });
    this.store.updateInvocation({
      invocationId: record.invocationId,
      state: record.state,
      ...(record.childExecutionId === undefined ? {} : { childExecutionId: record.childExecutionId }),
      ...(resultRef === undefined ? {} : { resultRef }),
    });
  }

  async #drain(): Promise<void> {
    await Promise.all([...this.#launchJobs.values()]);
    for (const [callKey, job] of this.#toolJobs) {
      const invocation = this.#runtime.invocations().find((record) => record.requestId === `rlm-${callKey}`);
      const childState = invocation?.childExecutionId === undefined ? undefined : this.control.stateOf(invocation.childExecutionId);
      if (job.ready || invocation?.result !== undefined || (childState !== undefined && TERMINAL_STATES.has(childState))) {
        await job.promise.catch(() => undefined);
      }
    }
    await this.#journal;
    if (this.#journalFailed) throw new ScenarioError("scenario_recording_failed");
    await Promise.all([...this.#recorders.values()].map((recorder) => recorder.flush()));
    for (const id of this.#executionIds.values()) {
      const stored = this.store.readExecution(id);
      const state = this.control.stateOf(id);
      if (stored === undefined || state === undefined) continue;
      const revision = this.control.revisionOf(id)!;
      // A drain that changed nothing must not announce a change: the revision is
      // the fact's identity, so an unchanged one is deduplicated by the store.
      this.store.recordExecution({
        ...stored, state, revision, activeGeneration: this.control.generationOf(id)!,
      }, { policyRef: this.#policyOf(id), recordedAt: this.#player.inspect().logicalTime });
    }
  }
}
