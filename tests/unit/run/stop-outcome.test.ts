import { describe, expect, it } from "vitest";
import { ControlService } from "../../../src/run/control.js";
import { ExecutionDriver } from "../../../src/run/execution-driver.js";
import { SessionHost, type ControllableSession, type SessionLaunch } from "../../../src/pi/session-host.js";
import { SessionManager, type AgentSessionEvent } from "@earendil-works/pi-coding-agent";

class FakeSession implements ControllableSession {
  readonly sessionId = "s1"; readonly sessionFile = "/tmp/s1.jsonl";
  readonly sessionManager = SessionManager.inMemory();
  listeners: ((e: unknown) => void)[] = [];
  getAllTools() { return []; }
  subscribe(fn: (event: AgentSessionEvent) => void): () => void {
    this.listeners.push(fn as (event: unknown) => void);
    return () => undefined;
  }
  async prompt() {}
  async steer() {}
  async followUp() {}
  // The upstream shape, not the normalized one: `SessionHost` normalizes what the port
  // emits, so a fake that emitted `{kind: "settled"}` would be normalized to `transient`
  // and would never reach the settle branch at all.
  async abort() { this.listeners.forEach((l) => l({ type: "agent_settled", aborted: true })); }
  async waitForIdle() {}
  dispose() {}
}

const launch: SessionLaunch = {
  executionId: "e1", generation: "1", cwd: "/tmp/w", agentDir: "/tmp/a",
  modelProfileRef: "ohara://configuration/p?revision=1",
  scopeRef: "ohara://scope/main?revision=1",
  configurationRef: "ohara://configuration/runtime?revision=1",
};

describe("stop outcome", () => {
  it("ends stopped when the user stopped it", async () => {
    const session = new FakeSession();
    const control = new ControlService({ readInput: () => "i" });
    const started = await control.submit({ requestId: "r1", actor: { principalId: "u" }, action: { kind: "start", aboutMeRef: "a", whitherRef: "w" } });
    const id = started.executionId!;
    const driver = new ExecutionDriver({ host: new SessionHost({ async open() { return session; } }), control: () => control, recordEvent: (i, g, e) => console.log("EV", (e as {kind:string}).kind, control.stateOf(i)) });
    await driver.start({ ...launch, executionId: id }, "go");
    await control.submit({ requestId: "r2", actor: { principalId: "u" }, action: { kind: "stop", executionId: id } });
    expect(control.stateOf(id)).toBe("stopping");
    await driver.stop(id);
    expect(control.stateOf(id)).toBe("stopped");
  });
});

/**
 * The order inside `stop` matters: `cancelOwnedWork` may settle the stop synchronously —
 * which is exactly what happens when nothing is running, because the driver's own
 * `settleStop` has no session to await — and `settleStop` returns early unless the state is
 * already `stopping`. Moving the cancellation before the transition left an execution that
 * was stopped while idle reported as `stopping` forever.
 */
describe("a stop with nothing running", () => {
  it("settles through the cancellation rather than staying at stopping", async () => {
    // The cancellation is the driver's own path: nothing to abort, so it settles at once.
    const control = new ControlService({
      readInput: () => "i",
      cancelOwnedWork: (executionId) => control.settleStop(executionId),
    });
    const started = await control.submit({
      requestId: "r1",
      actor: { principalId: "u" },
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });
    const id = started.executionId!;

    await control.submit({ requestId: "r2", actor: { principalId: "u" }, action: { kind: "stop", executionId: id } });

    // Not `stopping`: a settlement that arrived during the cancellation has already
    // been accepted, so the state after the action is terminal.
    expect(control.stateOf(id)).toBe("stopped");
  });
});
