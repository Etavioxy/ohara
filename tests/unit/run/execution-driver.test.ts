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
  readonly followUps: string[] = [];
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
  async followUp(text: string): Promise<void> {
    this.followUps.push(text);
  }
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
    const started = await control.submit({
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
    const started = await control.submit({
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
    const started = await control.submit({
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
    await control.submit({ requestId: "r2", actor: { principalId: "user-1" }, action: { kind: "stop", executionId } });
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
    const started = await control.submit({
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
    await control.submit({ requestId: "r2", actor: { principalId: "user-1" }, action: { kind: "stop", executionId } });

    await expect(driver.stop(executionId)).resolves.toBeUndefined();
    expect(session.aborted).toBe(true);
    expect(control.stateOf(executionId)).toBe("stopped");
  });

  it("records the checkpoint a stop could not capture", async () => {
    // `docs/storage.md` §Diagnostic records: `source: "host"` covers the host's own runtime —
    // "errors, failed reads, rejected writes and unexpected states". A capture that fails
    // during a stop is one of those, and nothing the caller sees reports it: the stop
    // succeeds, the execution settles, and the only evidence is the checkpoint that is not
    // there. The comment beside that catch said "Recorded, not thrown" while nothing recorded
    // it, which is how the omission survived.
    const session = new FakeSession();
    const control = new ControlService({ readInput: () => "input" });
    const started = await control.submit({
      requestId: "r1",
      actor: { principalId: "user-1" },
      action: { kind: "start", aboutMeRef: "ohara://input/about-me", whitherRef: "ohara://input/whither" },
    });
    const executionId = started.executionId!;
    const failures: { code: string; operation: string; executionId: string }[] = [];
    const driver = new ExecutionDriver({
      host: new SessionHost({ async open() { return session; } }),
      control: () => control,
      captureCheckpoint: async () => { throw new Error("the session has no entry to resume from"); },
      recordFailure: ({ code, operation, executionId }) => failures.push({ code, operation, executionId }),
    });
    await driver.start({ ...launch, executionId }, "do the thing");
    await control.submit({ requestId: "r2", actor: { principalId: "user-1" }, action: { kind: "stop", executionId } });

    await driver.stop(executionId);

    expect(failures).toEqual([
      { code: "checkpoint_capture_failed", operation: "checkpoint.capture", executionId },
    ]);
  });

  it("stops and settles even when the diagnostic recorder itself fails", async () => {
    // The recording is a diagnostic, not a step of the stop. A recorder that threw — a full
    // disk, a closed store — would otherwise leave `stop` before `abort()` and `settleStop`,
    // so the session the caller asked to cancel would keep running and the execution would
    // stay `stopping` forever. That is the failure the surrounding catch exists to prevent,
    // arriving through the code that reports it: `docs/run-lifecycle.md` §Stopping has a stop
    // "request cancellation of active owned calls and Pi work", and a diagnostic that can
    // prevent cancellation breaks that.
    const session = new FakeSession();
    const control = new ControlService({ readInput: () => "input" });
    const started = await control.submit({
      requestId: "r1",
      actor: { principalId: "user-1" },
      action: { kind: "start", aboutMeRef: "ohara://input/about-me", whitherRef: "ohara://input/whither" },
    });
    const executionId = started.executionId!;
    const driver = new ExecutionDriver({
      host: new SessionHost({ async open() { return session; } }),
      control: () => control,
      captureCheckpoint: async () => { throw new Error("nothing to resume from"); },
      recordFailure: () => {
        throw new Error("the diagnostic store is unavailable");
      },
    });
    await driver.start({ ...launch, executionId }, "do the thing");
    await control.submit({ requestId: "r2", actor: { principalId: "user-1" }, action: { kind: "stop", executionId } });

    await expect(driver.stop(executionId)).resolves.toBeUndefined();

    expect(session.aborted, "a failed recorder left the session running").toBe(true);
    expect(control.stateOf(executionId)).toBe("stopped");
  });

  it("settles the turn before the execution's own state moves", async () => {
    // `docs/rlm-runtime.md` §Goal Harness: "`assess` stages the agent's goal
    // judgment for settlement at the end of the turn." The end of the turn is the
    // settled event, and the assessment has to be settled before the state
    // transition so a continuation is decided against the turn that just ended.
    const session = new FakeSession();
    const control = new ControlService({ readInput: () => "input" });
    const started = await control.submit({
      requestId: "r1",
      actor: { principalId: "user-1" },
      action: { kind: "start", aboutMeRef: "ohara://input/about-me", whitherRef: "ohara://input/whither" },
    });
    const executionId = started.executionId!;
    const observed: string[] = [];
    const driver = new ExecutionDriver({
      host: new SessionHost({ async open() { return session; } }),
      control: () => control,
      onTurnSettled: (settledExecutionId) => {
        observed.push(`settled:${settledExecutionId}:${control.stateOf(settledExecutionId)}`);
        return undefined;
      },
    });

    await driver.start({ ...launch, executionId }, "do the thing");
    session.emit({ type: "agent_settled", aborted: false });

    // Still `running` when the hook runs: the hook is the boundary, not a
    // notification after the fact.
    expect(observed).toEqual([`settled:${executionId}:running`]);
    expect(control.stateOf(executionId)).toBe("completed");
  });

  it("does not settle a turn on an event that is not terminal", async () => {
    const session = new FakeSession();
    const control = new ControlService({ readInput: () => "input" });
    const started = await control.submit({
      requestId: "r1",
      actor: { principalId: "user-1" },
      action: { kind: "start", aboutMeRef: "ohara://input/about-me", whitherRef: "ohara://input/whither" },
    });
    const executionId = started.executionId!;
    const observed: string[] = [];
    const driver = new ExecutionDriver({
      host: new SessionHost({ async open() { return session; } }),
      control: () => control,
      onTurnSettled: (settledExecutionId) => {
        observed.push(settledExecutionId);
        return undefined;
      },
    });

    await driver.start({ ...launch, executionId }, "do the thing");
    // `agent_end` is not terminal: Pi may still retry or continue, so a turn that
    // has not settled must not settle its assessment.
    session.emit({ type: "agent_end", messages: [], willRetry: false });

    expect(observed).toEqual([]);
  });

  it("detaches a superseded session without settling the execution as stopped", async () => {
    // Resume needs the old generation out of the way without the execution being moved to
    // `stopped`: `docs/run-lifecycle.md` §Checkpoints has resume stop that generation and
    // create a new one, and a `stop` here would `settleStop` the execution — advancing the
    // revision the resume is about to move to `running`. What has to become true
    // synchronously is that the old session takes no further work.
    const session = new FakeSession();
    const control = new ControlService({ readInput: () => "input" });
    const started = await control.submit({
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
    const revisionBefore = control.revisionOf(executionId);

    driver.abandon(executionId);

    // Out of the driver's hands at once, and still `running`: the resume owns that state.
    expect(driver.isRunning(executionId)).toBe(false);
    expect(control.stateOf(executionId)).toBe("running");
    expect(control.revisionOf(executionId)).toBe(revisionBefore);
    // And a delivery can no longer reach it.
    expect(await driver.deliver(executionId, "more")).toBe(false);
    // Aborting is asynchronous, but it was requested.
    await Promise.resolve();
    expect(session.aborted).toBe(true);
  });

  it("refuses to abandon quietly when the abort fails", async () => {
    // `docs/run-lifecycle.md:160`: "failures must not partially activate a generation." An
    // abort that threw means the superseded writer was not brought to rest, and
    // `docs/pi-integration.md` §Session ownership only lets one live writer own the native
    // file the branch is cut from — so the rejection has to reach the resume rather than be
    // logged and forgiven.
    const session = new FakeSession();
    session.abort = async () => {
      throw new Error("the provider connection would not close");
    };
    const control = new ControlService({ readInput: () => "input" });
    const started = await control.submit({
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

    await expect(driver.abandon(executionId)).rejects.toThrow(/would not close/);
    // Still out of the driver's hands: the refusal is about the writer not being confirmed
    // idle, not about the session becoming reachable again.
    expect(driver.isRunning(executionId)).toBe(false);
  });


  it("detaches nothing when the execution has no live session", async () => {
    // A resume whose source generation already ended: the detach is not an error, because
    // there is nothing left to take work away from.
    const driver = new ExecutionDriver({
      host: new SessionHost({ async open() { return new FakeSession(); } }),
      control: () => new ControlService({ readInput: () => "input" }),
    });

    expect(() => driver.abandon("nothing-here")).not.toThrow();
  });

  it("delivers the continuation a settled turn asks for instead of settling", async () => {
    // `docs/rlm-runtime.md` §Goal Harness: "For an unfulfilled goal, automatic
    // continuation consumes a persisted goal round before delivering the next
    // prompt." Settling here would end an execution whose goal is still
    // unfulfilled, and the round it spent would buy nothing.
    const session = new FakeSession();
    const control = new ControlService({ readInput: () => "input" });
    const started = await control.submit({
      requestId: "r1",
      actor: { principalId: "user-1" },
      action: { kind: "start", aboutMeRef: "ohara://input/about-me", whitherRef: "ohara://input/whither" },
    });
    const executionId = started.executionId!;
    const driver = new ExecutionDriver({
      host: new SessionHost({ async open() { return session; } }),
      control: () => control,
      onTurnSettled: () => "read the second source",
    });

    await driver.start({ ...launch, executionId }, "do the thing");
    session.emit({ type: "agent_settled", aborted: false });
    await Promise.resolve();

    expect(session.followUps).toEqual(["read the second source"]);
    expect(control.stateOf(executionId)).toBe("running");
    expect(driver.isRunning(executionId)).toBe(true);
  });

  it("settles when no continuation is pending", async () => {
    const session = new FakeSession();
    const control = new ControlService({ readInput: () => "input" });
    const started = await control.submit({
      requestId: "r1",
      actor: { principalId: "user-1" },
      action: { kind: "start", aboutMeRef: "ohara://input/about-me", whitherRef: "ohara://input/whither" },
    });
    const executionId = started.executionId!;
    const driver = new ExecutionDriver({
      host: new SessionHost({ async open() { return session; } }),
      control: () => control,
      onTurnSettled: () => undefined,
    });

    await driver.start({ ...launch, executionId }, "do the thing");
    session.emit({ type: "agent_settled", aborted: false });

    expect(session.followUps).toEqual([]);
    expect(control.stateOf(executionId)).toBe("completed");
  });

  it("reports the continuation delivered only after the follow-up is accepted", async () => {
    // The deliveries claimed at the settled boundary are consumed when the
    // injection is accepted: a follow-up that fails must leave them waiting,
    // not lose rows that were marked consumed before anything was injected.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const session = new FakeSession();
    session.followUp = async () => {
      await gate;
    };
    const control = new ControlService({ readInput: () => "input" });
    const started = await control.submit({
      requestId: "r1",
      actor: { principalId: "user-1" },
      action: { kind: "start", aboutMeRef: "ohara://input/about-me", whitherRef: "ohara://input/whither" },
    });
    const executionId = started.executionId!;
    const delivered: string[] = [];
    const driver = new ExecutionDriver({
      host: new SessionHost({ async open() { return session; } }),
      control: () => control,
      onTurnSettled: () => "read the second source",
      onContinuationDelivered: (continuedExecutionId) => {
        delivered.push(continuedExecutionId);
      },
    });

    await driver.start({ ...launch, executionId }, "do the thing");
    session.emit({ type: "agent_settled", aborted: false });
    await Promise.resolve();
    await Promise.resolve();

    // The follow-up has not been accepted yet, so the delivery is not consumed.
    expect(delivered).toEqual([]);

    release();
    await Promise.resolve();
    await Promise.resolve();

    expect(delivered).toEqual([executionId]);
  });

  it("does not schedule a round for a turn that settles during a stop", async () => {
    // `docs/run-lifecycle.md` §Stopping: "Results arriving during stop are
    // retained but do not schedule another round." The stop owns the settlement;
    // the goal harness's continuation is not followed.
    const session = new FakeSession();
    const control = new ControlService({ readInput: () => "input" });
    const started = await control.submit({
      requestId: "r1",
      actor: { principalId: "user-1" },
      action: { kind: "start", aboutMeRef: "ohara://input/about-me", whitherRef: "ohara://input/whither" },
    });
    const executionId = started.executionId!;
    const driver = new ExecutionDriver({
      host: new SessionHost({ async open() { return session; } }),
      control: () => control,
      onTurnSettled: () => "read the second source",
    });

    await driver.start({ ...launch, executionId }, "do the thing");
    // The stop is accepted through the control first: `stopping` is what the
    // driver's own stop settles, and it is the state a later settled turn must
    // not schedule a round from.
    await control.submit({ requestId: "r2", actor: { principalId: "user-1" }, action: { kind: "stop", executionId } });
    await driver.stop(executionId);
    session.emit({ type: "agent_settled", aborted: false });
    await Promise.resolve();
    await Promise.resolve();

    expect(session.followUps).toEqual([]);
    expect(control.stateOf(executionId)).toBe("stopped");
  });

  it("does not report the continuation delivered when the follow-up fails", async () => {
    const session = new FakeSession();
    session.followUp = async () => {
      throw new Error("the session is gone");
    };
    const control = new ControlService({ readInput: () => "input" });
    const started = await control.submit({
      requestId: "r1",
      actor: { principalId: "user-1" },
      action: { kind: "start", aboutMeRef: "ohara://input/about-me", whitherRef: "ohara://input/whither" },
    });
    const executionId = started.executionId!;
    const delivered: string[] = [];
    const driver = new ExecutionDriver({
      host: new SessionHost({ async open() { return session; } }),
      control: () => control,
      onTurnSettled: () => "read the second source",
      onContinuationDelivered: (continuedExecutionId) => {
        delivered.push(continuedExecutionId);
      },
    });

    await driver.start({ ...launch, executionId }, "do the thing");
    session.emit({ type: "agent_settled", aborted: false });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(delivered).toEqual([]);
    // A continuation that could not be delivered leaves the goal unfulfilled,
    // and completion is what a fulfilled goal gets: the execution fails instead.
    expect(control.stateOf(executionId)).toBe("failed");
  });
});
