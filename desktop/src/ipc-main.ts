/**
 * The main-process side of the bridge: one IPC channel per operation the contract names.
 *
 * `docs/desktop-app.md` §Preload capabilities and §Verification. `assertBridgeSurface` checks the
 * object a preload hands the renderer; this is the channel behind each of those names. The two
 * have to agree, and they fail in different directions:
 *
 * - a channel registered with no preload operation is reachable by any renderer that guesses the
 *   name, and it is the half nobody reviews, because the preload is where the attention goes;
 * - an operation with no registered channel is an `ipcRenderer.invoke` that never settles, which
 *   reads to the user as a button that does nothing.
 *
 * Registration is all-or-nothing. A process that registered half of the set works for some
 * operations and hangs for others, which is harder to diagnose than one that refused to start.
 */

/**
 * The operations that have a channel, transcribed from `docs/desktop-app.md` §Preload
 * capabilities.
 *
 * Kept equal to `bridge-surface.ts`'s `BRIDGE_SURFACE` by test rather than by construction: the
 * two sides of an IPC boundary are separate code, and the point is that they are checked to
 * agree.
 */
export const IPC_OPERATIONS: readonly string[] = [
  "viewState.read",
  "viewState.write",
  "window.openView",
  "window.focus",
  "window.close",
  "external.open",
  "host.discover",
  "host.start",
  "host.ownedLifecycle",
  "files.pickOpen",
  "notifications.publish",
];

/** The part of Electron's `ipcMain` this needs. */
export interface IpcMain {
  handle(channel: string, handler: (...args: unknown[]) => unknown): void;
}

/** One handler per operation name. */
export type BridgeHandlers = Readonly<Record<string, (...args: unknown[]) => unknown>>;

/**
 * Registers every handler, or throws without registering any.
 *
 * The differences are collected and named together: `docs/testing/AGENTS.md` §Failure is a result,
 * and a review that fixes one operation then discovers a second has spent a round for nothing.
 */
export function registerBridgeChannels(ipc: IpcMain, handlers: BridgeHandlers): void {
  const expected = new Set(IPC_OPERATIONS);
  const actual = new Set(Object.keys(handlers));

  const extra = [...actual].filter((operation) => !expected.has(operation));
  const missing = IPC_OPERATIONS.filter((operation) => !actual.has(operation));

  if (extra.length === 0 && missing.length === 0) {
    // Every operation in contract order, so the registration order is whatever the contract says
    // rather than whatever the object literal happened to produce.
    for (const operation of IPC_OPERATIONS) ipc.handle(operation, handlers[operation]!);
    return;
  }

  const parts: string[] = [];
  if (extra.length > 0) parts.push(`registers ${extra.join(", ")} which the contract does not name`);
  if (missing.length > 0) parts.push(`is missing ${missing.join(", ")}`);
  throw new Error(`the main process ${parts.join("; ")}`);
}
