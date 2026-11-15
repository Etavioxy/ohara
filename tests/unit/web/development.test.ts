import { describe, expect, it } from "vitest";
import {
  DevelopmentClient,
  type DevelopmentTransport,
  type ScenarioDevelopmentCommand as ClientCommand,
} from "../../../app/link/development.js";
import {
  parseScenarioDevelopmentCommand,
  type ScenarioDevelopmentCommand as HostCommand,
} from "../../../src/scenarios/development-protocol.js";

/**
 * The two sides declare the wire format independently, so a test is the only
 * place that can see both. These assertions are what keep the declarations from
 * drifting apart: the application must not import the host's module, and the
 * host must accept exactly what the application sends.
 */
function assertSameCommand(client: ClientCommand, host: HostCommand): void {
  expect(client).toEqual(host);
}

function state(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    source: "scripted-session",
    scenarioId: "recursive-work",
    seed: "fixed",
    position: 5,
    runId: "execution-1",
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
      unsupported: [],
      verdicts: [],
      runId: "execution-1",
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

  it("rejects a state that does not name the run it serves", async () => {
    // Without a run identity the client cannot tell that a reset replaced the
    // dataset, so it would keep the socket on a run the host no longer serves
    // and present the stale dataset as the current one.
    const client = new DevelopmentClient(transport([{ status: 200, body: state({ runId: undefined }) }]));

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
    const commands: ClientCommand[] = [
      { kind: "step" },
      { kind: "run_until", gate: "g" },
      { kind: "release", gate: "g" },
      { kind: "reset" },
      { kind: "load", packId: "p", seed: "s" },
    ];
    const wire = transport(commands.map(() => ({ status: 200, body: state() })));
    const client = new DevelopmentClient(wire);

    for (const command of commands) await client.execute(command);

    expect(wire.sent.map((entry) => JSON.parse(entry.body!) as ClientCommand)).toEqual(commands);
  });
});

describe("the two declarations of the wire format agree", () => {
  it("accepts every command the application sends", () => {
    // The application declares the command shape itself rather than importing
    // the host's module, so nothing but a test can see both declarations. If
    // they drift, the host rejects a command the application believes it sent.
    const sent: ClientCommand[] = [
      { kind: "step" },
      { kind: "run_until", gate: "inspect-waiting" },
      { kind: "release", gate: "inspect-waiting" },
      { kind: "reset" },
      { kind: "load", packId: "recursive-work", seed: "fixed" },
    ];

    for (const command of sent) {
      const parsed = parseScenarioDevelopmentCommand(JSON.parse(JSON.stringify(command)));
      expect(parsed, `the host rejects ${command.kind}`).toBeDefined();
      assertSameCommand(command, parsed as HostCommand);
    }
  });

  it("rejects a command the application does not send", () => {
    // The host's parser is stricter than the application's type: a payload the
    // application would never build must not be accepted as if it had.
    expect(parseScenarioDevelopmentCommand({ kind: "step", extra: true })).toBeUndefined();
    expect(parseScenarioDevelopmentCommand({ kind: "load", packId: "p" })).toBeUndefined();
  });
});
