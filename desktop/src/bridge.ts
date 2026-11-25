/**
 * The bridge object a preload exposes, assembled from the modules that own each rule.
 *
 * `docs/desktop-app.md` §Preload capabilities: "The bridge exposes exactly these named operations
 * and nothing else."
 *
 * Before this existed, the rules had no caller. `assertBridgeSurface` compared a hand-written
 * literal, which proves the contract's *shape* exists and nothing about what the shell actually
 * exposes; `openExternal` performed the scheme check and nothing routed to it. An assembly is
 * where a rule stops being a function beside the code and becomes the code — or stops being
 * anything, because the assembly called `shell.openExternal` itself.
 *
 * So every operation here routes to the module that owns its rule, and none of them reimplements
 * one. `external.open` goes through `openExternal`; `window.openView` through `acceptOpenView`.
 * The dependency object is what the shell supplies, and it is narrow enough that an assembly
 * which bypassed a rule would have to stop compiling.
 */

import { acceptOpenView, type OpenViewIntent } from "./open-view.js";
import { openExternal as openWithCheck, type ExternalShell } from "./external-open.js";
import type { NotificationRequest } from "./notifications.js";

/** What the shell can do, supplied by the assembly that owns Electron. */
export interface BridgeDependencies {
  /** The Electron shell, for external opening. */
  shell: ExternalShell;
  pickOpen(options: { extensions: string[] }): Promise<string[]>;
  publishNotification(input: NotificationRequest): Promise<void>;
  windows: {
    openView(intent: OpenViewIntent): Promise<string>;
    focus(windowId: string): Promise<void>;
    close(windowId: string): Promise<void>;
  };
  viewState: {
    read(scope: string): Promise<unknown>;
    write(scope: string, value: unknown): Promise<void>;
  };
  host: {
    discover(): Promise<{ origin: string; instanceId: string } | null>;
    start(): Promise<{ origin: string; instanceId: string }>;
    ownedLifecycle(): Promise<"owned" | "attached" | "none">;
  };
}

/**
 * The interface `docs/desktop-app.md` §Preload capabilities transcribes.
 *
 * Written here as the return type so the shape is checked by the compiler as well as by
 * `assertBridgeSurface` at runtime: the constant catches an operation the assembly adds, and the
 * type catches one it forgets.
 */
export interface DesktopBridge {
  viewState: {
    read(scope: string): Promise<unknown>;
    write(scope: string, value: unknown): Promise<void>;
  };
  window: {
    openView(intent: OpenViewIntent): Promise<string>;
    focus(windowId: string): Promise<void>;
    close(windowId: string): Promise<void>;
  };
  external: { open(url: string): Promise<void> };
  host: {
    discover(): Promise<{ origin: string; instanceId: string } | null>;
    start(): Promise<{ origin: string; instanceId: string }>;
    ownedLifecycle(): Promise<"owned" | "attached" | "none">;
  };
  files: { pickOpen(options: { extensions: string[] }): Promise<string[]> };
  notifications: { publish(input: NotificationRequest): Promise<void> };
}

/**
 * Builds the bridge from the shell's capabilities.
 *
 * Two operations do more than forward, and both because the rule belongs at the boundary rather
 * than in the renderer: `external.open` runs the scheme check, and `window.openView` refuses an
 * intent that is not an `open`. The rest are pass-throughs — deliberately, since re-shaping their
 * arguments here is how a second view model starts.
 */
export function buildBridge(dependencies: BridgeDependencies): DesktopBridge {
  return {
    viewState: {
      read: (scope) => dependencies.viewState.read(scope),
      write: (scope, value) => dependencies.viewState.write(scope, value),
    },
    window: {
      // Checked, then forwarded unchanged: the intent is `app-workspace.md`'s, and the window
      // manager dispatches it the same way the web build does.
      openView: async (intent) => dependencies.windows.openView(acceptOpenView(intent)),
      focus: (windowId) => dependencies.windows.focus(windowId),
      close: (windowId) => dependencies.windows.close(windowId),
    },
    external: {
      // The one operation whose rule is not a shape check but a refusal: a `file:` URL handed to
      // the operating system restores the filesystem access the renderer's sandbox removes.
      open: (url) => openWithCheck(dependencies.shell, url),
    },
    host: {
      discover: () => dependencies.host.discover(),
      start: () => dependencies.host.start(),
      ownedLifecycle: () => dependencies.host.ownedLifecycle(),
    },
    files: { pickOpen: (options) => dependencies.pickOpen(options) },
    notifications: { publish: (input) => dependencies.publishNotification(input) },
  };
}
