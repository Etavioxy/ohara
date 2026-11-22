/**
 * The preload's half of the bridge: the object a renderer actually receives.
 *
 * `docs/desktop-app.md` §Preload capabilities: "The bridge exposes exactly these named operations
 * and nothing else." §Verification: "A renderer test asserts that the bridge surface matches the
 * interface above and that no other channel is exposed."
 *
 * `bridge-surface.ts` checks the shape and `ipc-main.ts` registers the other side; this is the
 * object in between, and it is built from a **table** rather than written as an object literal.
 * The difference matters: an object literal is where a merge adds a method and nobody notices,
 * while a table's length is something a test can compare against the contract.
 *
 * `ipcRenderer` is an argument for the same reason the rest of this directory takes its
 * dependencies as arguments — the module imports nothing from Electron, so the table can be
 * exercised without one.
 */

import type { DesktopBridge } from "./bridge.js";
import type { NotificationRequest } from "./notifications.js";

/** The part of Electron's `ipcRenderer` a preload may use. */
export interface IpcRenderer {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
}

/**
 * One row per operation: the namespace, the operation, and how to build the channel's arguments.
 *
 * The argument builders are written out rather than spread from `...args`, so each operation's
 * wire shape is visible here. A spread would forward whatever the renderer passed, which for
 * `external.open` means a second argument nobody validates.
 */
const ROWS = [
  { namespace: "viewState", operation: "read", args: (scope: string) => [scope] },
  { namespace: "viewState", operation: "write", args: (scope: string, value: unknown) => [scope, value] },
  { namespace: "window", operation: "openView", args: (intent: unknown) => [intent] },
  { namespace: "window", operation: "focus", args: (windowId: string) => [windowId] },
  { namespace: "window", operation: "close", args: (windowId: string) => [windowId] },
  { namespace: "external", operation: "open", args: (url: string) => [url] },
  { namespace: "host", operation: "discover", args: () => [] },
  { namespace: "host", operation: "start", args: () => [] },
  { namespace: "host", operation: "ownedLifecycle", args: () => [] },
  { namespace: "files", operation: "pickOpen", args: (options: { extensions: string[] }) => [options] },
  { namespace: "notifications", operation: "publish", args: (input: NotificationRequest) => [input] },
] as const;

/**
 * Builds the bridge object a renderer receives.
 *
 * Every operation is `ipcRenderer.invoke` on the channel named after it, with the arguments its
 * row builds. Nothing else is exposed — no `send`, no raw `invoke`, no reference to
 * `ipcRenderer` itself. Any of those would be the narrow bridge undone in one method, because a
 * renderer holding one of them can reach any channel the main process ever registers.
 *
 * A rejection from the main process is passed through rather than caught: a refused
 * `external.open` has to reach the renderer as a failure, or the renderer reports an action as
 * done that the shell declined to perform.
 */
export function buildPreloadBridge(ipcRenderer: IpcRenderer): DesktopBridge {
  const bridge: Record<string, Record<string, (...args: never[]) => Promise<unknown>>> = {};
  for (const row of ROWS) {
    const channel = `${row.namespace}.${row.operation}`;
    const namespace = (bridge[row.namespace] ??= {});
    namespace[row.operation] = ((...args: unknown[]) =>
      ipcRenderer.invoke(channel, ...(row.args as (...values: unknown[]) => unknown[])(...args))) as never;
  }
  return bridge as unknown as DesktopBridge;
}
