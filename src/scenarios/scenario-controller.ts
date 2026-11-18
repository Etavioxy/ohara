import { ScenarioError } from "./scenario-error.js";

export interface AgentScenario {
  id: string;
  seed: string;
  epoch: string;
  timeZone: string;
  actors: { key: string; role: "main" | "child" | "fork"; sourceKey?: string; scopeFixture: string }[];
  initialDataRef: string;
  steps: ScriptedStep[];
  covers: string[];
}

export type ScriptedStep =
  | { kind: "say"; actor: string; text: string; chunkKey?: string }
  | { kind: "call"; actor: string; tool: string; callKey: string; parameters: unknown }
  | { kind: "await_input"; actor: string; gate: string }
  | { kind: "await_result"; actor: string; callKey: string }
  | { kind: "release"; gate: string }
  | { kind: "advance_time"; to: string }
  | { kind: "fail"; actor: string; code: string; retryable: boolean }
  | { kind: "settle"; actor: string; outcome: "completed" | "limited" | "cancelled" };

/**
 * One recorded step.
 *
 * `docs/testing/agent-scenario-generator.md`: "Each run yields a trace of actor/call
 * identity mapping, logical time, source action, resulting domain references, request
 * IDs, emitted facts and failed expectations." Those are the fields below; a subset
 * would let a replay differ in a substantive fact and still compare equal.
 */
export interface ScenarioTraceEntry {
  position: number;
  logicalTime: string;
  kind: ScriptedStep["kind"];
  actor?: string;
  /**
   * The call identity this step names, and the actor that owns it.
   *
   * A `call` registers a slot under `callKey`; an `await_result` consumes it. Recording
   * both halves is what makes the mapping readable after the fact.
   */
  callKey?: string;
  /** The step as it was written, so a reader sees the source action, not only its kind. */
  sourceAction?: ScriptedStep;
  /** Domain references the step produced, when the effect reports any. */
  domainReferences?: string[];
  /** The request identity a call or result carried, when it names one. */
  requestId?: string;
  /** Facts the step emitted, as the effect described them. */
  emittedFacts?: string[];
  /** An expectation the step could not establish, when it reports one. */
  failedExpectation?: string;
  status: "applied" | "blocked" | "unsupported" | "failed";
  code?: string;
}

/**
 * What one step's effect came to.
 *
 * `docs/testing/agent-scenario-generator.md` §Developer surface and trace requires a
 * trace of "resulting domain references, request IDs, emitted facts"; those are facts
 * only the effect knows, so the effect reports them beside its status rather than
 * having the controller invent them.
 */
export type ScenarioEffectResult =
  | {
      status: "applied";
      /** The request identity this step carried, when it issued one. */
      requestId?: string;
      /** Domain references the step produced, when it produced records. */
      domainReferences?: string[];
      /** Facts the step emitted, as short readable strings. */
      emittedFacts?: string[];
    }
  | { status: "unsupported"; code: string };

interface CallSlot {
  actor: string;
  result?: ScenarioEffectResult | { status: "failed"; code: string };
}

export interface ScenarioEffects {
  apply(step: ScriptedStep, context: { logicalTime: string; seed: string }): Promise<ScenarioEffectResult>;
  reset(): Promise<void>;
}

interface Progress {
  position: number;
  blockedOn?: string;
}

/** Runs bounded agent decisions; wall-clock time is never part of progression. */
export class ScenarioPlayer {
  readonly #program: AgentScenario;
  readonly #effects: ScenarioEffects;
  readonly #maxSteps: number;
  readonly #released = new Set<string>();
  readonly #calls = new Map<string, CallSlot>();
  #entries: ScenarioTraceEntry[] = [];
  #position = 0;
  #logicalTime: string;
  #blockedOn: string | undefined;
  #busy = false;
  #halted = false;

  constructor(program: AgentScenario, options: { effects: ScenarioEffects; maxSteps: number }) {
    if (!Number.isSafeInteger(options.maxSteps) || options.maxSteps <= 0) throw new ScenarioError("scenario_invalid_step_limit");
    const actors = new Set<string>();
    for (const actor of program.actors) {
      if (actors.has(actor.key)) throw new ScenarioError("scenario_duplicate_actor");
      if ((actor.role !== "main" || actor.sourceKey !== undefined) &&
          (actor.sourceKey === undefined || !actors.has(actor.sourceKey))) throw new ScenarioError("scenario_unknown_source");
      actors.add(actor.key);
    }
    const calls = new Map<string, string>();
    for (const step of program.steps) {
      if ("actor" in step && !actors.has(step.actor)) throw new ScenarioError("scenario_unknown_actor");
      if (step.kind === "call") {
        if (calls.has(step.callKey)) throw new ScenarioError("scenario_duplicate_call");
        calls.set(step.callKey, step.actor);
      }
      if (step.kind === "await_result" && calls.get(step.callKey) !== step.actor) throw new ScenarioError("scenario_unowned_call");
    }
    let instant = Date.parse(program.epoch);
    if (!Number.isFinite(instant)) throw new ScenarioError("scenario_invalid_time");
    for (const step of program.steps) {
      if (step.kind !== "advance_time") continue;
      const next = Date.parse(step.to);
      if (!Number.isFinite(next)) throw new ScenarioError("scenario_invalid_time");
      if (next < instant) throw new ScenarioError("scenario_time_reversal");
      instant = next;
    }
    this.#program = structuredClone(program);
    this.#effects = options.effects;
    this.#maxSteps = options.maxSteps;
    this.#logicalTime = program.epoch;
  }

  inspect() {
    return {
      scenarioId: this.#program.id,
      seed: this.#program.seed,
      ...this.#progress(),
      logicalTime: this.#logicalTime,
      pendingCalls: [...this.#calls.keys()],
    };
  }

  trace(): readonly ScenarioTraceEntry[] {
    return this.#entries.map((entry) => ({ ...entry }));
  }

  /**
   * Whether the program has passed the step a claim names.
   *
   * A claim about a step the program has not reached is unevaluated, not false:
   * the same facts are missing whether the design is broken or the program is
   * simply early. A gate counts as reached once it has been released, because
   * that is what the claim's action asks a reader to do.
   */
  reached(action: { kind: "step"; position: number } | { kind: "gate"; gate: string; command: string }): boolean {
    if (action.kind === "step") return this.#position > action.position;
    return this.#released.has(action.gate);
  }

  release(gate: string): void {
    this.#requireGate(gate);
    this.#released.add(gate);
  }

  step(): Promise<Progress> {
    return this.#control(() => this.#advance());
  }

  async #advance(): Promise<Progress> {
    if (this.#halted) return this.#progress();
    const step = this.#program.steps[this.#position];
    if (step === undefined) return this.#progress();
    if (step.kind === "await_input" && !this.#released.has(step.gate)) {
      if (this.#blockedOn !== step.gate) this.#record(step, "blocked");
      this.#blockedOn = step.gate;
      return this.#progress();
    }
    if (step.kind === "call") {
      const slot: CallSlot = { actor: step.actor };
      this.#calls.set(step.callKey, slot);
      const context = { logicalTime: this.#logicalTime, seed: this.#program.seed };
      try {
        void this.#effects.apply(step, context).then(
          (result) => { slot.result = result; },
          () => { slot.result = { status: "failed", code: "scenario_effect_failed" }; },
        );
      } catch {
        slot.result = { status: "failed", code: "scenario_effect_failed" };
      }
    } else if (step.kind === "await_result") {
      const slot = this.#calls.get(step.callKey);
      if (slot === undefined || slot.actor !== step.actor) throw new ScenarioError("scenario_unowned_call");
      const result = slot.result;
      if (result === undefined) {
        const blockedOn = `result:${step.callKey}`;
        if (this.#blockedOn !== blockedOn) this.#record(step, "blocked");
        this.#blockedOn = blockedOn;
        return this.#progress();
      }
      if (result.status !== "applied") {
        this.#record(step, result.status, { code: result.code });
        this.#blockedOn = `${result.status}:${result.code}`;
        this.#halted = true;
        return this.#progress();
      }
      this.#calls.delete(step.callKey);
    } else if (step.kind === "advance_time") {
      this.#logicalTime = step.to;
    } else if (step.kind === "release") {
      this.release(step.gate);
    } else if (step.kind !== "await_input") {
      let result: ScenarioEffectResult;
      try {
        result = await this.#effects.apply(step, { logicalTime: this.#logicalTime, seed: this.#program.seed });
      } catch {
        this.#record(step, "failed", { code: "scenario_effect_failed" });
        this.#blockedOn = "failed:scenario_effect_failed";
        this.#halted = true;
        return this.#progress();
      }
      if (result.status === "unsupported") {
        this.#record(step, "unsupported", { code: result.code });
        this.#blockedOn = `unsupported:${result.code}`;
        this.#halted = true;
        return this.#progress();
      }
      // The effect's own facts travel with its status: the trace is where a later
      // reader finds the request it issued and the references it produced.
      this.#record(step, "applied", {
        ...(result.requestId === undefined ? {} : { requestId: result.requestId }),
        ...(result.domainReferences === undefined ? {} : { domainReferences: result.domainReferences }),
        ...(result.emittedFacts === undefined ? {} : { emittedFacts: result.emittedFacts }),
      });
      this.#position += 1;
      this.#blockedOn = undefined;
      return this.#progress();
    }
    this.#record(step, "applied");
    this.#position += 1;
    this.#blockedOn = undefined;
    return this.#progress();
  }

  async runUntil(gate: string): Promise<Progress> {
    this.#requireGate(gate);
    for (let count = 0; count < this.#maxSteps; count += 1) {
      const progress = await this.step();
      if (progress.blockedOn !== undefined || progress.position === this.#program.steps.length) return progress;
    }
    throw new ScenarioError(`scenario_step_limit:${gate}`);
  }

  reset(): Promise<void> {
    return this.#control(async () => {
      await this.#effects.reset();
      this.#position = 0;
      this.#logicalTime = this.#program.epoch;
      this.#blockedOn = undefined;
      this.#entries = [];
      this.#halted = false;
      this.#released.clear();
      this.#calls.clear();
    });
  }

  async #control<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#busy) throw new ScenarioError("scenario_control_busy");
    this.#busy = true;
    try {
      return await operation();
    } finally {
      this.#busy = false;
    }
  }

  #requireGate(gate: string): void {
    if (!this.#program.steps.some((step) => step.kind === "await_input" && step.gate === gate)) {
      throw new ScenarioError("scenario_unknown_gate");
    }
  }

  #progress(): Progress {
    return { position: this.#position, ...(this.#blockedOn === undefined ? {} : { blockedOn: this.#blockedOn }) };
  }

  #record(
    step: ScriptedStep,
    status: ScenarioTraceEntry["status"],
    outcome?: { code?: string; requestId?: string; domainReferences?: string[]; emittedFacts?: string[] },
  ): void {
    this.#entries.push({
      position: this.#position,
      logicalTime: this.#logicalTime,
      kind: step.kind,
      ...("actor" in step ? { actor: step.actor } : {}),
      // The call identity a step names: `call` registers it, `await_result` consumes
      // it, and a reader needs both halves to follow the mapping.
      ...("callKey" in step ? { callKey: step.callKey } : {}),
      // The source action itself, so the trace says what the program asked rather
      // than only which kind of step ran. Copied rather than referenced: a recorded
      // trace must not change when the program object is reused.
      sourceAction: { ...step },
      // Facts only the effect knows. Absent when it reported none, rather than
      // present and empty: an empty list would read as "the step emitted nothing"
      // when the truth is "this step does not report emissions".
      ...(outcome?.requestId === undefined ? {} : { requestId: outcome.requestId }),
      ...(outcome?.domainReferences === undefined ? {} : { domainReferences: outcome.domainReferences }),
      ...(outcome?.emittedFacts === undefined ? {} : { emittedFacts: outcome.emittedFacts }),
      status,
      ...(outcome?.code === undefined ? {} : { code: outcome.code }),
      ...(status === "unsupported" && outcome?.code !== undefined
        ? { failedExpectation: outcome.code }
        : {}),
    });
  }
}
