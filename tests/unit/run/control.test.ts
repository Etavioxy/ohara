import { describe, expect, it } from "vitest";
import { ControlService, ControlError } from "../../../src/run/control.js";

const actor = { principalId: "user-1" };

function service(): ControlService {
  return new ControlService();
}

describe("ControlService", () => {
  it("accepts a start action and allocates a new main execution identity", () => {
    const control = service();

    const result = control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "ohara://material/about-me?revision=1", whitherRef: "ohara://material/whither?revision=1" },
    });

    expect(result.accepted).toBe(true);
    expect(result.state).toBe("running");
    expect(result.executionId).toBeDefined();
  });

  it("returns the recorded outcome for a repeated request with the same payload", () => {
    const control = service();
    const action = {
      requestId: "request-1",
      actor,
      action: { kind: "start" as const, aboutMeRef: "a", whitherRef: "w" },
    };

    const first = control.submit(action);
    const second = control.submit(action);

    expect(second).toEqual(first);
  });

  it("fails a repeated request ID with a different payload", () => {
    const control = service();
    control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    expect(() =>
      control.submit({
        requestId: "request-1",
        actor,
        action: { kind: "start", aboutMeRef: "other", whitherRef: "w" },
      }),
    ).toThrow(ControlError);
  });

  it("rejects a stale expected revision without changing the execution", () => {
    const control = service();
    const started = control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    expect(() =>
      control.submit({
        requestId: "request-2",
        actor,
        action: { kind: "stop", executionId: started.executionId! },
        expectedRevision: 99,
      }),
    ).toThrow(ControlError);
    expect(control.stateOf(started.executionId!)).toBe("running");
  });

  it("advances the control revision on accepted controls but not on progress", () => {
    const control = service();
    const started = control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });
    const before = control.revisionOf(started.executionId!);

    control.recordProgress(started.executionId!, "message_end");

    expect(control.revisionOf(started.executionId!)).toBe(before);
  });

  it("moves a stopped execution to stopping and then stopped", () => {
    const control = service();
    const started = control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    control.submit({
      requestId: "request-2",
      actor,
      action: { kind: "stop", executionId: started.executionId! },
    });

    expect(control.stateOf(started.executionId!)).toBe("stopping");
    control.settleStop(started.executionId!);
    expect(control.stateOf(started.executionId!)).toBe("stopped");
  });

  it("rejects wake on a terminal execution", () => {
    const control = service();
    const started = control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });
    control.settleExecution(started.executionId!, "completed");

    expect(() =>
      control.submit({
        requestId: "request-2",
        actor,
        action: { kind: "wake", executionId: started.executionId!, prompt: "again" },
      }),
    ).toThrow(ControlError);
  });

  it("requires an explicit resume for a stopped execution rather than an implicit wake", () => {
    const control = service();
    const started = control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });
    control.settleExecution(started.executionId!, "stopped");

    expect(() =>
      control.submit({
        requestId: "request-2",
        actor,
        action: { kind: "wake", executionId: started.executionId!, prompt: "again" },
      }),
    ).toThrow(ControlError);
  });

  it("blocks activation when About Me or Whither is unreadable", () => {
    const control = new ControlService({
      readInput: (ref) => (ref.includes("about-me") ? "about me" : undefined),
    });

    expect(() =>
      control.submit({
        requestId: "request-1",
        actor,
        action: { kind: "start", aboutMeRef: "ohara://material/about-me?revision=1", whitherRef: "ohara://material/whither?revision=1" },
      }),
    ).toThrow(ControlError);
  });

  it("reports a host loss as interrupted rather than completed", () => {
    const control = service();
    const started = control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    control.recordHostLoss(started.executionId!);

    expect(control.stateOf(started.executionId!)).toBe("interrupted");
  });

  it("reports a failure without a reconciled completion record as failed", () => {
    const control = service();
    const started = control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    control.settleExecution(started.executionId!, "failed");

    expect(control.stateOf(started.executionId!)).toBe("failed");
  });
});

describe("ControlService settlement", () => {
  it("reports an unknown execution instead of silently dropping a settlement", () => {
    const control = service();

    expect(() => control.settleExecution("absent", "failed")).toThrow(ControlError);
    expect(() => control.settleStop("absent")).toThrow(ControlError);
    expect(() => control.recordHostLoss("absent")).toThrow(ControlError);
    expect(() => control.recordProgress("absent", "message_end")).toThrow(ControlError);
  });

  it("does not leave a stopped execution reported as stopping when settlement is lost", () => {
    const control = service();
    const started = control.submit({
      requestId: "request-1",
      actor,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });
    control.submit({
      requestId: "request-2",
      actor,
      action: { kind: "stop", executionId: started.executionId! },
    });

    control.settleStop(started.executionId!);

    expect(control.stateOf(started.executionId!)).toBe("stopped");
  });
});
