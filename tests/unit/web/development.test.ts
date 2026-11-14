import { describe, expect, it } from "vitest";
import { DevelopmentClient, type DevelopmentTransport } from "../../../app/link/development.js";
import type { ScenarioDevelopmentCommand } from "../../../src/scenarios/development-protocol.js";

function state(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    source: "scripted-session",
    scenarioId: "recursive-work",
    seed: "fixed",
    position: 5,
    gates: ["inspect-waiting", "open-report"],
    packs: [{ id: "recursive-work", title: "Investigate", description: "Parallel questions." }],
    ...overrides,
  };
}

function transport(responses: { status: number; body: unknown }[]): DevelopmentTransport & { sent: { path: string; method: string; body?: string }[] } {
  const sent: { path: string; method: string; body?: string }[] = [];
  const queue = [...responses];
  return {
    sent,
    async request(path, init) {
      sent.push({ path, method: init.method, ...(init.body === undefined ? {} : { body: init.body }) });
      const next = queue.shift();
      if (next === undefined) throw new Error("no queued response");
      return next;
    },
  };
}

describe("development surface client", () => {
  it("reads the scenario state a host exposes", async () => {
    const client = new DevelopmentClient(transport([{ status: 200, body: state() }]));

    const read = await client.describe();

    expect(read).toEqual({
      source: "scripted-session",
      scenarioId: "recursive-work",
      seed: "fixed",
      position: 5,
      gates: ["inspect-waiting", "open-report"],
      packs: [{ id: "recursive-work", title: "Investigate", description: "Parallel questions." }],
    });
  });

  it("reports no surface when the host does not expose one", async () => {
    // A production host answers 404; that is an absent capability, not a
    // failure, and the application must not show developer controls for it.
    const client = new DevelopmentClient(transport([{ status: 404, body: { code: "scenario_controller_unavailable" } }]));

    expect(await client.describe()).toBeUndefined();
  });

  it("rejects a state whose source is not the scripted one", async () => {
    // The indicator exists to say the data is simulated. A host that answers
    // without saying so would let the application claim a real source.
    const client = new DevelopmentClient(transport([{ status: 200, body: state({ source: "live" }) }]));

    expect(await client.describe()).toBeUndefined();
  });

  it("rejects a state missing the identity a user needs to read", async () => {
    const client = new DevelopmentClient(transport([{ status: 200, body: state({ seed: undefined }) }]));

    expect(await client.describe()).toBeUndefined();
  });

  it("sends a closed command and returns the state it produced", async () => {
    const wire = transport([{ status: 200, body: state({ position: 6 }) }]);
    const client = new DevelopmentClient(wire);

    const next = await client.execute({ kind: "run_until", gate: "inspect-waiting" });

    expect(next.position).toBe(6);
    expect(wire.sent).toEqual([{
      path: "/api/development/scenario",
      method: "POST",
      body: JSON.stringify({ kind: "run_until", gate: "inspect-waiting" }),
    }]);
  });

  it("surfaces a rejected command as an error rather than a silent no-op", async () => {
    const client = new DevelopmentClient(transport([{ status: 422, body: { code: "scenario_unknown_gate" } }]));

    await expect(client.execute({ kind: "release", gate: "absent" })).rejects.toThrow("scenario_unknown_gate");
  });

  it("surfaces a busy controller as an error rather than retrying", async () => {
    // Retrying would interleave two positions; the caller decides what to do.
    const client = new DevelopmentClient(transport([{ status: 409, body: { code: "scenario_control_busy" } }]));

    await expect(client.execute({ kind: "step" })).rejects.toThrow("scenario_control_busy");
  });

  it("carries every command the protocol defines", async () => {
    const commands: ScenarioDevelopmentCommand[] = [
      { kind: "step" },
      { kind: "run_until", gate: "g" },
      { kind: "release", gate: "g" },
      { kind: "reset" },
      { kind: "load", packId: "p", seed: "s" },
    ];
    const wire = transport(commands.map(() => ({ status: 200, body: state() })));
    const client = new DevelopmentClient(wire);

    for (const command of commands) await client.execute(command);

    expect(wire.sent.map((entry) => JSON.parse(entry.body!) as ScenarioDevelopmentCommand)).toEqual(commands);
  });
});
