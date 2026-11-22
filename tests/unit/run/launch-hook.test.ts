import { describe, expect, it } from "vitest";
import { ExecutionDriver } from "../../../src/run/execution-driver.js";
import { ControlService } from "../../../src/run/control.js";
import { SessionHost, type ControllableSession, type SessionLaunch } from "../../../src/pi/session-host.js";
import { SessionManager } from "@earendil-works/pi-coding-agent";

const launch: SessionLaunch = {
  executionId: "execution-1", generation: "1", cwd: "/tmp/work", agentDir: "/tmp/agent",
  modelProfileRef: "ohara://configuration/profile-main?revision=1",
  scopeRef: "ohara://scope/main?revision=1",
  configurationRef: "ohara://configuration/runtime?revision=1",
};

class FakeSession implements ControllableSession {
  readonly sessionId = "session-1";
  readonly sessionFile = "/tmp/sessions/session-1.jsonl";
  readonly sessionManager = SessionManager.inMemory();
  prompted = false;
  getAllTools() { return []; }
  subscribe() { return () => undefined; }
  async prompt() { this.prompted = true; }
  async steer() {}
  async followUp() {}
  async abort() {}
  async waitForIdle() {}
  dispose() {}
}

/**
 * The hook exists so an index can be built from the entries a session has *before* the
 * first prompt. Installed after the prompt it would miss them, and the entries are what a
 * resume branches from — so the order is the contract, not an implementation detail.
 */
describe("the launch hook", () => {
  it("runs before the first prompt, with the session the driver will drive", async () => {
    const session = new FakeSession();
    const control = new ControlService({ readInput: () => "input" });
    const started = await control.submit({
      requestId: "r1", actor: { principalId: "user-1" },
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });
    const executionId = started.executionId!;
    const seen: { promptedAtTheTime: boolean; sessionId: string; generation: string }[] = [];
    const driver = new ExecutionDriver({
      host: new SessionHost({ async open() { return session; } }),
      control: () => control,
      onLaunched: (launched, generation) => {
        seen.push({ promptedAtTheTime: session.prompted, sessionId: launched.sessionId, generation });
      },
    });

    await driver.start({ ...launch, executionId }, "do the thing");

    expect(seen).toEqual([{ promptedAtTheTime: false, sessionId: "session-1", generation: "1" }]);
  });
});
