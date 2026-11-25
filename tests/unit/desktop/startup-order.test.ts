import { describe, expect, it } from "vitest";
import { startupInOrder } from "../../../desktop/src/startup-order.js";

/**
 * The order the application starts in.
 *
 * `docs/desktop-app.md` §Workspace origin: the scheme "is registered as `standard` and `secure` before any window
 * is created", and registering after a window exists is "equally ineffective".
 *
 * Electron puts the two halves of that on opposite sides of `ready`, which is why there are four steps rather
 * than two: `registerSchemesAsPrivileged` "can only be used before the `ready` event ... and can be called only
 * once", while `protocol.handle` — like every other method of that module — "can only be used after". A single
 * "register the scheme" step cannot satisfy both, and the version of this module that had one crashed on launch
 * with `Session can only be received when app is ready`.
 */
describe("startup order", () => {
  it("declares the scheme before readiness and serves it after", async () => {
    const events: string[] = [];

    await startupInOrder({
      declareScheme: () => void events.push("declare"),
      whenReady: async () => {
        events.push("ready");
      },
      serveWorkspace: () => void events.push("serve"),
      start: async () => void events.push("start"),
    });

    // Both halves are position-relative: a declaration behind the await is ignored, and a handler in front of
    // it throws.
    expect(events).toEqual(["declare", "ready", "serve", "start"]);
  });

  it("does not serve or start when readiness rejects", async () => {
    // A window created in a process whose scheme was never served is an application that opens on nothing, so a
    // rejected readiness has to end startup rather than fall through to it.
    const events: string[] = [];

    await expect(
      startupInOrder({
        declareScheme: () => void events.push("declare"),
        whenReady: async () => {
          events.push("ready");
          throw new Error("readiness failed");
        },
        serveWorkspace: () => void events.push("serve"),
        start: async () => void events.push("start"),
      }),
    ).rejects.toThrow(/readiness failed/);

    expect(events).toEqual(["declare", "ready"]);
  });

  it("answers what the final step answered", async () => {
    await expect(
      startupInOrder({
        declareScheme: () => undefined,
        whenReady: async () => undefined,
        serveWorkspace: () => undefined,
        start: async () => "assembled",
      }),
    ).resolves.toBe("assembled");
  });

  it("declares the scheme only once", async () => {
    // Electron refuses a second declaration outright, so a caller that reached this twice would fail at launch
    // with an error about the scheme rather than about the step that repeated it.
    let declarations = 0;

    await startupInOrder({
      declareScheme: () => void (declarations += 1),
      whenReady: async () => undefined,
      serveWorkspace: () => undefined,
      start: async () => undefined,
    });

    expect(declarations).toBe(1);
  });
});
