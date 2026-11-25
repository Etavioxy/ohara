import { describe, expect, it } from "vitest";
import { startupInOrder } from "../../../desktop/src/startup-order.js";

/**
 * The order the application starts in.
 *
 * `docs/desktop-app.md` §Workspace origin: the scheme "is registered as `standard` and `secure` before any
 * window is created", and registering after a window exists is "equally ineffective". Electron adds that the
 * declaration must precede readiness. Both halves are about the sequence, so the sequence is what is checked:
 * the steps are arguments, and a check can make each one prove it ran at the point the rule requires.
 */
describe("startup order", () => {
  it("registers the scheme before waiting for readiness", async () => {
    const events: string[] = [];

    await startupInOrder({
      registerScheme: () => void events.push("scheme"),
      whenReady: async () => {
        events.push("ready");
      },
      start: async () => void events.push("start"),
    });

    // The registration must not be behind the await: Electron ignores a declaration that arrives after the
    // application is ready, and the workspace then has no storage at all.
    expect(events).toEqual(["scheme", "ready", "start"]);
  });

  it("does not start when readiness rejects", async () => {
    // The failure branch of the same order: readiness that never completes is a process that cannot start at
    // all, so the check here is the one that is observable — a rejected readiness ends startup and the final
    // step never runs. A window created in a process whose scheme was not registered is what that prevents.
    const events: string[] = [];

    await expect(
      startupInOrder({
        registerScheme: () => void events.push("scheme"),
        whenReady: async () => {
          events.push("ready");
          throw new Error("readiness failed");
        },
        start: async () => void events.push("start"),
      }),
    ).rejects.toThrow(/readiness failed/);

    expect(events).toEqual(["scheme", "ready"]);
  });

  it("answers what the final step answered", async () => {
    // The entry point's result is whatever the window-filling step produced; the order is not allowed to change
    // the answer on its way out.
    await expect(
      startupInOrder({
        registerScheme: () => undefined,
        whenReady: async () => undefined,
        start: async () => "assembled",
      }),
    ).resolves.toBe("assembled");
  });

  it("registers the scheme only once", async () => {
    // Registering twice is not a harmless repeat: Electron's declaration is per application, and a second call
    // would read as an attempt to change it later.
    let registrations = 0;

    await startupInOrder({
      registerScheme: () => void (registrations += 1),
      whenReady: async () => undefined,
      start: async () => undefined,
    });

    expect(registrations).toBe(1);
  });
});
