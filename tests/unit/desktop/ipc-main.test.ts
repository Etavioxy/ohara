import { describe, expect, it } from "vitest";
import { IPC_OPERATIONS, registerBridgeChannels } from "../../../desktop/src/ipc-main.js";
import { BRIDGE_SURFACE } from "../../../desktop/src/bridge-surface.js";

/**
 * `docs/desktop-app.md` §Preload capabilities: "The bridge exposes exactly these named operations
 * and nothing else." §Verification: "A renderer test asserts that the bridge surface matches the
 * interface above and that no other channel is exposed."
 *
 * `assertBridgeSurface` checks the object a preload hands the renderer. This is the other half:
 * the main process registers one IPC channel per operation, and a channel registered but not in
 * the preload — or in the preload but not registered — is a surface with no check behind it. The
 * main process is where an extra channel actually reaches the operating system.
 */
describe("registerBridgeChannels", () => {
  const noop = async (): Promise<void> => undefined;
  const handlers = {
    "viewState.read": async (): Promise<unknown> => undefined,
    "viewState.write": noop,
    "window.openView": async (): Promise<string> => "window-1",
    "window.focus": noop,
    "window.close": noop,
    "external.open": noop,
    "host.discover": async (): Promise<null> => null,
    "host.start": async (): Promise<{ origin: string; instanceId: string }> => ({ origin: "o", instanceId: "i" }),
    "host.ownedLifecycle": async (): Promise<"attached"> => "attached",
    "files.pickOpen": async (): Promise<string[]> => [],
    "notifications.publish": noop,
  };

  function recorder() {
    const registered: string[] = [];
    return {
      registered,
      ipc: {
        handle: (channel: string, _handler: (...args: unknown[]) => unknown): void => void registered.push(channel),
      },
    };
  }

  it("registers one channel per operation the contract names", () => {
    const { registered, ipc } = recorder();
    registerBridgeChannels(ipc, handlers);

    expect(registered.sort()).toEqual(Object.keys(handlers).sort());
  });

  it("registers in the contract's order, not the object literal's", () => {
    // Registration order is observable in a process listing and in review: a handler list that
    // drifts from the contract's order is the first sign the two have drifted in content too.
    const { registered, ipc } = recorder();
    const shuffled = Object.fromEntries(Object.entries(handlers).reverse());
    registerBridgeChannels(ipc, shuffled as typeof handlers);

    expect(registered).toEqual([...IPC_OPERATIONS]);
  });

  it("registers no channel the contract does not name", () => {
    // Set equality against the contract, not a shape check: "every channel contains a dot" and
    // "not this one hard-coded name" both pass for a channel called `shell.exec`, which is
    // exactly the capability this is meant to exclude.
    const { registered, ipc } = recorder();
    registerBridgeChannels(ipc, handlers);

    expect(new Set(registered)).toEqual(new Set(IPC_OPERATIONS));
    expect(registered).not.toContain("shell.exec");
    expect(registered).not.toContain("files.write");
  });

  it("refuses a handler set that is missing an operation", () => {
    // A preload operation with no main-process handler is `ipcRenderer.invoke` hanging forever,
    // which reads to the user as a frozen button.
    const { ipc } = recorder();
    const { "notifications.publish": _dropped, ...incomplete } = handlers;

    expect(() => registerBridgeChannels(ipc, incomplete as typeof handlers)).toThrow(/notifications\.publish/);
  });

  it("refuses a handler set with an extra operation", () => {
    const { ipc } = recorder();

    expect(() =>
      registerBridgeChannels(ipc, { ...handlers, "files.write": noop } as unknown as typeof handlers),
    ).toThrow(/files\.write/);
  });

  it("registers nothing at all when the set is wrong", () => {
    // Half-registering leaves the process in a state where some operations work and others hang,
    // which is harder to diagnose than a process that refused to start.
    const { registered, ipc } = recorder();
    expect(() => registerBridgeChannels(ipc, { "viewState.read": handlers["viewState.read"] } as unknown as typeof handlers)).toThrow();
    expect(registered).toEqual([]);
  });

  it("agrees with the preload's surface, on both sides of the boundary", () => {
    // The two sides are separate code and separate tests, which is exactly why they are compared:
    // the preload is where reviewers look, and the channel registration is the half that actually
    // reaches the operating system. A channel without a preload operation is reachable by any
    // renderer that guesses the name; an operation without a channel is a call that never settles.
    expect([...IPC_OPERATIONS].sort()).toEqual([...BRIDGE_SURFACE].sort());
  });

  it("names every difference at once", () => {
    const { ipc } = recorder();
    let message = "";
    try {
      registerBridgeChannels(ipc, { "viewState.read": handlers["viewState.read"], "files.write": noop } as unknown as typeof handlers);
    } catch (error) {
      message = String(error);
    }

    expect(message).toContain("viewState.write");
    expect(message).toContain("files.write");
  });
});
