/**
 * The development-surface client.
 *
 * An isolated scenario host exposes a local controller so a designed sequence can
 * be stepped, held at a barrier and reset without a model provider. This module
 * is the application's only reader of that surface: it validates what the host
 * answered and reports an absent surface as absent rather than as a failure.
 *
 * The controller is a development capability, not application chrome. A host
 * that does not expose it answers 404, and the application then shows no
 * developer controls at all.
 *
 * The command shape is declared here rather than imported from the host. The
 * application reaches the host over HTTP, so the wire format is a contract the
 * two sides agree on, not a module the application depends on: importing the
 * host's declaration would make the app package compile against host source and
 * invert the dependency the layout fixes.
 */

/** One closed command the development surface accepts. */
export type ScenarioDevelopmentCommand =
  | { kind: "step" }
  | { kind: "run_until"; gate: string }
  | { kind: "release"; gate: string }
  | { kind: "reset" }
  | { kind: "load"; packId: string; seed: string };

export interface ScenarioPackSummary {
  id: string;
  title: string;
  description: string;
}

/** What the host says about the scenario it is serving. */
export interface DevelopmentState {
  /** Always the scripted source; the indicator depends on it being explicit. */
  source: "scripted-session";
  scenarioId: string;
  seed: string;
  position: number;
  /** The barriers this program can be run to. */
  gates: string[];
  /**
   * What the program is waiting on, when it is not simply at a barrier.
   *
   * An unsupported step halts the program; without this the halt is
   * indistinguishable from a click that did nothing.
   */
  blockedOn?: string;
  /**
   * The claims this build cannot establish, with the contract each needs.
   *
   * A feature that is not implemented is a visible gap, not a silent pass.
   */
  unsupported: { feature: string; needs: string }[];
  /** What each claim came to, so a claim that was never checked is visible. */
  verdicts: { feature: string; status: string; detail?: string }[];
  /**
   * The run this dataset serves.
   *
   * A reset or load replaces the dataset and gives it a new run identity, so a
   * client that kept the old one would attach to a run that no longer exists.
   */
  runId: string;
  packs: ScenarioPackSummary[];
  /**
   * The scenario's logical time.
   *
   * `docs/testing/agent-scenario-generator.md` §Developer surface and trace has a
   * golden screenshot pin logical time. A picture can only be pinned to it if the
   * document knows it, so the state the host already reports is carried here and the
   * shell publishes it rather than leaving a capture to record its absence.
   */
  logicalTime?: string;
}

export interface DevelopmentTransport {
  request(path: string, init: { method: string; body?: string }): Promise<{ status: number; body: unknown }>;
}

const PATH = "/api/development/scenario";

export class DevelopmentClient {
  readonly #transport: DevelopmentTransport;

  constructor(transport: DevelopmentTransport) {
    this.#transport = transport;
  }

  /**
   * Reads the current scenario state.
   *
   * Returns undefined when the host exposes no surface or answers something this
   * client cannot vouch for. A state that does not name its simulated source is
   * rejected: showing developer controls over data of unknown origin would let
   * the application present simulated work as real.
   */
  async describe(): Promise<DevelopmentState | undefined> {
    const response = await this.#transport.request(PATH, { method: "GET" });
    if (response.status === 404) return undefined;
    if (response.status !== 200) return undefined;
    return parseState(response.body);
  }

  /** Runs one closed command and returns the state it produced. */
  async execute(command: ScenarioDevelopmentCommand): Promise<DevelopmentState> {
    const response = await this.#transport.request(PATH, { method: "POST", body: JSON.stringify(command) });
    if (response.status !== 200) {
      const code = typeof response.body === "object" && response.body !== null && "code" in response.body
        ? String((response.body as { code: unknown }).code)
        : "scenario_control_failed";
      throw new Error(code);
    }
    const parsed = parseState(response.body);
    if (parsed === undefined) throw new Error("scenario_state_malformed");
    return parsed;
  }
}

function parseState(value: unknown): DevelopmentState | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const body = value as Record<string, unknown>;
  if (body["source"] !== "scripted-session") return undefined;
  const scenarioId = body["scenarioId"];
  const seed = body["seed"];
  const position = body["position"];
  // The run identity is required, not defaulted: a state without one would
  // leave the socket attached to a run the host no longer serves, and the
  // client would show a stale dataset as if it were the current one.
  const runId = body["runId"];
  if (typeof scenarioId !== "string" || scenarioId.length === 0) return undefined;
  if (typeof seed !== "string" || seed.length === 0) return undefined;
  if (typeof position !== "number" || !Number.isSafeInteger(position) || position < 0) return undefined;
  if (typeof runId !== "string" || runId.length === 0) return undefined;
  const gates = Array.isArray(body["gates"]) ? body["gates"].filter((gate): gate is string => typeof gate === "string") : [];
  const packs = Array.isArray(body["packs"]) ? body["packs"].flatMap(parsePack) : [];
  const blockedOn = typeof body["blockedOn"] === "string" ? body["blockedOn"] : undefined;
  // Rejected rather than defaulted when present but not a date: a marker standing in
  // for an instant would pin a screenshot to something that is not the scenario's
  // time, which is the absence this field exists to remove.
  const logicalTime = body["logicalTime"];
  if (logicalTime !== undefined && (typeof logicalTime !== "string" || Number.isNaN(Date.parse(logicalTime)))) {
    return undefined;
  }
  return {
    source: "scripted-session", scenarioId, seed, position, runId, gates, packs,
    ...(blockedOn === undefined ? {} : { blockedOn }),
    ...(logicalTime === undefined ? {} : { logicalTime }),
    unsupported: parseUnsupported(body["unsupported"]),
    verdicts: parseVerdicts(body["verdicts"]),
  };
}

/** Reads the claims a host reports it cannot establish. */
function parseUnsupported(value: unknown): { feature: string; needs: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const record = entry as Record<string, unknown>;
    const feature = record["feature"];
    const needs = record["needs"];
    if (typeof feature !== "string" || typeof needs !== "string") return [];
    return [{ feature, needs }];
  });
}

/** Reads what each claim came to. */
function parseVerdicts(value: unknown): { feature: string; status: string; detail?: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const record = entry as Record<string, unknown>;
    const feature = record["feature"];
    const status = record["status"];
    if (typeof feature !== "string" || typeof status !== "string") return [];
    const detail = record["detail"];
    return [{ feature, status, ...(typeof detail === "string" ? { detail } : {}) }];
  });
}

function parsePack(value: unknown): ScenarioPackSummary[] {
  if (typeof value !== "object" || value === null) return [];
  const pack = value as Record<string, unknown>;
  const id = pack["id"];
  const title = pack["title"];
  const description = pack["description"];
  if (typeof id !== "string" || typeof title !== "string" || typeof description !== "string") return [];
  return [{ id, title, description }];
}
