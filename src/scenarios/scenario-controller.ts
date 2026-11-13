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

export interface ScenarioTraceEntry {
  position: number;
  logicalTime: string;
  kind: ScriptedStep["kind"];
  actor?: string;
  status: "applied" | "blocked" | "unsupported" | "failed";
  code?: string;
}

export interface ScenarioEffects {
  apply(step: ScriptedStep, context: { logicalTime: string; seed: string }): Promise<
    { status: "applied" } | { status: "unsupported"; code: string }
  >;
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
  #entries: ScenarioTraceEntry[] = [];
  #position = 0;
  #logicalTime: string;
  #blockedOn: string | undefined;

  constructor(program: AgentScenario, options: { effects: ScenarioEffects; maxSteps: number }) {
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
      pendingCalls: [] as string[],
    };
  }

  trace(): readonly ScenarioTraceEntry[] {
    return this.#entries.map((entry) => ({ ...entry }));
  }

  release(gate: string): void {
    this.#released.add(gate);
  }

  async step(): Promise<Progress> {
    const step = this.#program.steps[this.#position];
    if (step === undefined) return this.#progress();
    if (step.kind === "await_input" && !this.#released.has(step.gate)) {
      if (this.#blockedOn !== step.gate) this.#record(step, "blocked");
      this.#blockedOn = step.gate;
      return this.#progress();
    }
    if (step.kind === "advance_time") {
      this.#logicalTime = step.to;
    } else if (step.kind === "release") {
      this.release(step.gate);
    } else if (step.kind !== "await_input") {
      const result = await this.#effects.apply(step, { logicalTime: this.#logicalTime, seed: this.#program.seed });
      if (result.status === "unsupported") {
        this.#record(step, "unsupported", result.code);
        this.#blockedOn = `unsupported:${result.code}`;
        return this.#progress();
      }
    }
    this.#record(step, "applied");
    this.#position += 1;
    this.#blockedOn = undefined;
    return this.#progress();
  }

  async runUntil(gate: string): Promise<Progress> {
    for (let count = 0; count < this.#maxSteps; count += 1) {
      const progress = await this.step();
      if (progress.blockedOn !== undefined || progress.position === this.#program.steps.length) return progress;
    }
    throw new Error(`scenario_step_limit:${gate}`);
  }

  async reset(): Promise<void> {
    await this.#effects.reset();
    this.#position = 0;
    this.#logicalTime = this.#program.epoch;
    this.#blockedOn = undefined;
    this.#entries = [];
    this.#released.clear();
  }

  #progress(): Progress {
    return { position: this.#position, ...(this.#blockedOn === undefined ? {} : { blockedOn: this.#blockedOn }) };
  }

  #record(step: ScriptedStep, status: ScenarioTraceEntry["status"], code?: string): void {
    this.#entries.push({
      position: this.#position,
      logicalTime: this.#logicalTime,
      kind: step.kind,
      ...("actor" in step ? { actor: step.actor } : {}),
      status,
      ...(code === undefined ? {} : { code }),
    });
  }
}
