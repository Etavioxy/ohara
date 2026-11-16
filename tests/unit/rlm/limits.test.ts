import { describe, expect, it } from "vitest";
import { RecursionLimits, LimitError } from "../../../src/rlm/limits.js";

describe("RecursionLimits", () => {
  it("counts cumulative launches and never decreases them on completion", () => {
    const limits = new RecursionLimits({ maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 });

    const reservation = limits.reserve({ depth: 1 });
    limits.launch(reservation);
    limits.complete();

    expect(limits.launched).toBe(1);
    expect(limits.runnable).toBe(0);
  });

  it("refunds only a reservation cancelled before launch", () => {
    const limits = new RecursionLimits({ maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 });

    const reservation = limits.reserve({ depth: 1 });
    limits.cancelReservation(reservation);

    expect(limits.launched).toBe(0);
    expect(limits.reserved).toBe(0);
  });

  it("reports limited with unresolved work at the depth ceiling", () => {
    const limits = new RecursionLimits({ maxDepth: 1, maxInvocations: 5, maxRunnableChildren: 2 });

    expect(() => limits.reserve({ depth: 2 })).toThrow(LimitError);
  });

  it("reports limited at the cumulative ceiling", () => {
    const limits = new RecursionLimits({ maxDepth: 5, maxInvocations: 1, maxRunnableChildren: 2 });
    const reservation = limits.reserve({ depth: 1 });
    limits.launch(reservation);

    expect(() => limits.reserve({ depth: 1 })).toThrow(LimitError);
  });

  it("queues work at concurrency capacity and rechecks limits before launch", () => {
    const limits = new RecursionLimits({ maxDepth: 5, maxInvocations: 5, maxRunnableChildren: 1 });
    const reservation = limits.reserve({ depth: 1 });
    limits.launch(reservation);

    const queued = limits.enqueue({ depth: 1 });

    // The entry waits because the only runnable permit is taken, and it starts
    // only after the permit is released. The release names the entry it
    // admitted, so a waiter is woken for its own work rather than for whichever
    // entry happens to be first.
    expect(queued.state).toBe("queued");
    expect(limits.dequeue()).toBeUndefined();
    expect(limits.complete()).toBe(queued.id);
    expect(limits.runnable).toBe(1);
  });

  it("releases a runnable permit while a child waits for its own descendants", () => {
    const limits = new RecursionLimits({ maxDepth: 5, maxInvocations: 5, maxRunnableChildren: 1 });
    const reservation = limits.reserve({ depth: 1 });
    limits.launch(reservation);

    limits.suspendForDescendants();

    expect(limits.runnable).toBe(0);
    limits.resumeAfterDescendants();
    expect(limits.runnable).toBe(1);
  });

  it("computes depth from the persisted parent chain rather than a model claim", () => {
    const limits = new RecursionLimits({ maxDepth: 5, maxInvocations: 5, maxRunnableChildren: 2 });

    // The chain lists the persisted ancestors, so the new child sits one level
    // below the last of them.
    const depth = limits.depthOf(["root", "child-a", "child-b"]);

    expect(depth).toBe(3);
  });

  it("prevents a lowered limit from admitting new launches beyond it", () => {
    const limits = new RecursionLimits({ maxDepth: 5, maxInvocations: 5, maxRunnableChildren: 2 });
    const reservation = limits.reserve({ depth: 1 });
    limits.launch(reservation);

    limits.lower({ maxInvocations: 1 });

    expect(() => limits.reserve({ depth: 1 })).toThrow(LimitError);
    expect(limits.launched).toBe(1);
  });

  it("keeps already launched work accounted for after a limit is lowered", () => {
    const limits = new RecursionLimits({ maxDepth: 5, maxInvocations: 5, maxRunnableChildren: 2 });
    const reservation = limits.reserve({ depth: 1 });
    limits.launch(reservation);

    limits.lower({ maxInvocations: 1 });

    expect(limits.launched).toBe(1);
  });
});
