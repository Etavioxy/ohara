export type ScenarioDevelopmentCommand =
  | { kind: "step" }
  | { kind: "run_until"; gate: string }
  | { kind: "release"; gate: string }
  | { kind: "reset" }
  | { kind: "load"; packId: string; seed: string };

export interface ScenarioDevelopmentSurface {
  describe(): unknown;
  execute(command: ScenarioDevelopmentCommand): Promise<unknown>;
}

export function parseScenarioDevelopmentCommand(value: unknown): ScenarioDevelopmentCommand | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const body = value as Record<string, unknown>;
  const keys = Object.keys(body);
  if (!Object.hasOwn(body, "kind")) return undefined;
  const kind = body["kind"];
  if ((kind === "step" || kind === "reset") && keys.length === 1) return { kind };
  if ((kind === "run_until" || kind === "release") && keys.length === 2 && keys.includes("gate") && nonempty(body["gate"])) {
    return { kind, gate: body["gate"] };
  }
  if (kind === "load" && keys.length === 3 && keys.includes("packId") && keys.includes("seed") && nonempty(body["packId"]) && nonempty(body["seed"])) {
    return { kind, packId: body["packId"], seed: body["seed"] };
  }
  return undefined;
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
