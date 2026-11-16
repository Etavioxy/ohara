import { describe, expect, it } from "vitest";
import { ControlService } from "../../../src/run/control.js";
import { ExecutionDriver } from "../../../src/run/execution-driver.js";
import { SessionHost, type ControllableSession, type SessionLaunch } from "../../../src/pi/session-host.js";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { NormalizedSessionEvent } from "../../../src/pi/session-events.js";

const launch: SessionLaunch = {
  executionId: "execution-1",
  generation: "1",
  cwd: "/tmp/work",
  agentDir: "/tmp/agent",
  modelProfileRef: "ohara://configuration/profile-main?revision=1",
  scopeRef: "ohara://scope/main?revision=1",
  configurationRef: "ohara://configuration/runtime?revision=1",
};

class FakeSession implements ControllableSession {
  readonly sessionId = "session-1";
  readonly sessionFile = "/tmp/sessions/session-1.jsonl";
  readonly sessionManager = SessionManager.inMemory();
  aborted = false;
  private listeners = new Set<(event: AgentSessionEvent) => void>();

  getAllTools(): { name: string }[] {
    return [];
  }
  subscribe(listener: (event: AgentSessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(event: AgentSessionEvent): void {
    for (const listener of this.listeners) listener(event);
  }
  async prompt(): Promise<void> {}
  async steer(): Promise<void> {}
  async followUp(): Promise<void> {}
  async abort(): Promise<void> {
    this.aborted = true;
  }
  async waitForIdle(): Promise<void> {}
  dispose(): void {}
}

describe("ExecutionDriver", () => {
  it("settles an execution as completed when the session reports it settled", async () => {
    const session = new FakeSession();
    const control = new ControlService({ readInput: () => "input" });
    const started = control.submit({
      requestId: "r1",
      actor: { principalId: "user-1" },
      action: { kind: "start", aboutMeRef: "ohara://input/about-me", whitherRef: "ohara://input/whither" },
    });
    const executionId = started.executionId!;
    const driver = new ExecutionDriver({
      host: new SessionHost({ async open() { return session; } }),
      control: () => control,
    });

    await driver.start({ ...launch, executionId }, "do the thing");
    expect(control.stateOf(executionId)).toBe("running");

    // `agent_end` is not terminal: Pi may still retry or continue.
    session.emit({ type: "agent_end", messages: [], willRetry: false });
    expect(control.stateOf(executionId)).toBe("running");

    session.emit({ type: "agent_settled", aborted: false });
    expect(control.stateOf(executionId)).toBe("completed");
  });

  it("settles an aborted session as failed rather than completed", async () => {
    const session = new FakeSession();
    const control = new ControlService({ readInput: () => "input" });
    const started = control.submit({
      requestId: "r1",
      actor: { principalId: "user-1" },
      action: { kind: "start", aboutMeRef: "ohara://input/about-me", whitherRef: "ohara://input/whither" },
    });
    const executionId = started.executionId!;
    const driver = new ExecutionDriver({
      host: new SessionHost({ async open() { return session; } }),
      control: () => control,
    });

    await driver.start({ ...launch, executionId }, "do the thing");
    session.emit({ type: "agent_settled", aborted: true });

    expect(control.stateOf(executionId)).toBe("failed");
  });

  it("cancels the session and settles the stop", async () => {
    const session = new FakeSession();
    const control = new ControlService({ readInput: () => "input" });
    const started = control.submit({
      requestId: "r1",
      actor: { principalId: "user-1" },
      action: { kind: "start", aboutMeRef: "ohara://input/about-me", whitherRef: "ohara://input/whither" },
    });
    const executionId = started.executionId!;
    const driver = new ExecutionDriver({
      host: new SessionHost({ async open() { return session; } }),
      control: () => control,
    });

    await driver.start({ ...launch, executionId }, "do the thing");
    control.submit({ requestId: "r2", actor: { principalId: "user-1" }, action: { kind: "stop", executionId } });
    await driver.stop(executionId);

    expect(session.aborted).toBe(true);
    expect(control.stateOf(executionId)).toBe("stopped");
  });

  it("still cancels and settles when the checkpoint cannot be captured", async () => {
    // `docs/run-lifecycle.md` §Stopping: "State remains `stopping` until
    // termination or acknowledged settlement." A capture that throws — a session
    // with no entry to resume from is the ordinary case for a run that never got
    // a model turn — must not be the reason an accepted stop never settles: the
    // reader asked for the work to stop, and the checkpoint is a record of where
    // it got to, not a precondition for stopping.
    const session = new FakeSession();
    const control = new ControlService({ readInput: () => "input" });
    const started = control.submit({
      requestId: "r1",
      actor: { principalId: "user-1" },
      action: { kind: "start", aboutMeRef: "ohara://input/about-me", whitherRef: "ohara://input/whither" },
    });
    const executionId = started.executionId!;
    const driver = new ExecutionDriver({
      host: new SessionHost({ async open() { return session; } }),
      control: () => control,
      captureCheckpoint: async () => { throw new Error("the session has no entry to resume from"); },
    });

    await driver.start({ ...launch, executionId }, "do the thing");
    control.submit({ requestId: "r2", actor: { principalId: "user-1" }, action: { kind: "stop", executionId } });

    await expect(driver.stop(executionId)).resolves.toBeUndefined();
    expect(session.aborted).toBe(true);
    expect(control.stateOf(executionId)).toBe("stopped");
  });
});
