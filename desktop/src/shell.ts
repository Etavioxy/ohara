/**
 * The assembly: where the desktop rules acquire a caller.
 *
 * `docs/desktop-app.md` §Process boundaries, §Preload capabilities, §Host discovery and ownership.
 *
 * Electron is not a dependency of this package. The shell receives an object shaped like the
 * parts of Electron it uses, which means the wiring can be exercised by a test rather than
 * asserted by reading it — and that the wiring is where the rules are *reached* or quietly
 * bypassed. Every rule module in this directory exists to be called from here; a builder that
 * constructs a window with its own literal, or answers discovery from the runtime directory
 * itself, leaves every unit test green and the rule unenforced.
 *
 * What this file cannot establish is that a packaged Electron process behaves the same way. That
 * needs the packaged shell, and it is not claimed.
 */

import { buildBridge } from "./bridge.js";
import { discoverHost, type DiscoveryDependencies, type HostHello } from "./host-discovery.js";
import { registerBridgeChannels } from "./ipc-main.js";
import type { PublishedEndpoint } from "./endpoint-file.js";
import { windowOptionsFor, type MainWindowOptions, type WindowBounds } from "./main-window.js";
import type { NotificationRequest } from "./notifications.js";
import { capabilitiesFor, trustedOriginFor } from "./remote-isolation.js";

/** The part of Electron this assembly uses. */
export interface ElectronShell {
  ipcMain: {
    handle(channel: string, handler: (...args: unknown[]) => unknown): void;
  };
  createWindow(options: MainWindowOptions): {
    load(url: string): Promise<void>;
    show(): void;
    /**
     * Hides the window instead of destroying it.
     *
     * `docs/desktop-app.md` §System tray makes closing the window and quitting the application two
     * different things, and a destroyed window cannot be shown again — so the assembly's window has
     * to be able to disappear without ceasing to exist.
     */
    hide(): void;
    isFocused(): boolean;
    /** The window's own events; `close` is the one the lifetime rule intervenes in. */
    on(event: "close", listener: (event: { preventDefault(): void }) => void): void;
  };
  shell: { openExternal(url: string): Promise<void> };
  dialog: { pickFiles(options: { extensions: string[] }): Promise<string[]> };
  notification: { show(request: NotificationRequest): Promise<void> };
}

/** What the shell can read and do outside Electron. */
export interface ShellRuntime {
  readPublished(): Promise<PublishedEndpoint | undefined>;
  leaseIsLive(): Promise<boolean>;
  hello(origin: string): Promise<HostHello | undefined>;

  startHost(): Promise<{ origin: string; instanceId: string }>;

  /**
   * Ends the host this shell started, answering whether it ended one.
   *
   * §Host discovery and ownership: the stop action belongs to the application that started the host, so
   * the only case that answers `true` is the `owned` one. `false` is not a failure — it is a shell with
   * nothing of its own to stop, and a caller that reported it as a stop would be inventing one.
   */
  stopHost(): Promise<boolean>;
  viewState: { read(scope: string): Promise<unknown>; write(scope: string, value: unknown): Promise<void> };
  focusWindow(windowId: string): Promise<void>;
  closeWindow(windowId: string): Promise<void>;
  /** The bounds a saved window was last placed at, already clamped by `clampBounds`. */
  restoredBounds?(): WindowBounds | undefined;
}

export interface AssembleInput {
  electron: ElectronShell;
  runtime: ShellRuntime & Pick<DiscoveryDependencies, "readPublished" | "leaseIsLive" | "hello">;
  /**
   * The origin a page is actually served from, when it is not the shell's own.
   *
   * A remote host is a data connection, never a document (§Remote hosts), so anything other than
   * the workspace origin gets no native capabilities. Passing it explicitly makes the question
   * — which origin is this page under — impossible to skip.
   */
  pageOrigin?: string;
  
  preloadPath: string;
  /** The packaged application's own origin, which is the only one that loads as a document. */
  workspaceUrl: string;
  /**
   * Whether this application started the host it is attached to.
   *
   * `docs/desktop-app.md` §Host discovery and ownership: only an `owned` host may be stopped by this
   * application, and the quit path stops nothing either way. The answer is decided once, before the
   * window, and read here rather than re-derived — a second derivation is a second answer.
   */
  ownership?: "owned" | "attached" | "none";
}

export interface AssembledShell {
  /** The window the shell created, so a caller can show it or check what it loads. */
  window: ReturnType<ElectronShell["createWindow"]>;
  bridge: ReturnType<typeof buildBridge>;
  /** What the page under `pageOrigin` may reach: `full` only for the workspace origin. */
  capabilities: "full" | "none";
}

/**
 * Wires the shell: one window, one bridge, one IPC channel per operation.
 *
 * Every rule goes through its module rather than being restated here. `windowOptionsFor` builds
 * the window's options, so the three security flags cannot be replaced by a literal; `discoverHost`
 * answers `host.discover`, so the identity check is on the path rather than beside it; and
 * `registerBridgeChannels` refuses a handler set that does not match the contract, which makes a
 * missing operation a startup failure rather than a call that never settles.
 *
 * The window loads `workspaceUrl` — the packaged application's own origin. A remote host is a data
 * connection (§Remote hosts), never a document, so nothing here accepts a host origin as a URL.
 */
export async function assembleShell(input: AssembleInput): Promise<AssembledShell> {
  const { electron, runtime } = input;

  // §Remote hosts: "does not grant a remote origin desktop capabilities". The decision is made
  // before the bridge is built, and before any handler is registered, so a page under a remote
  // origin has nothing to reach even if it guesses a channel name.
  const pageOrigin = input.pageOrigin ?? input.workspaceUrl;
  const trusted = trustedOriginFor({ shellOrigin: input.workspaceUrl, declaredByPage: input.pageOrigin });
  const capabilities =
    trusted === undefined ? "none" : capabilitiesFor({ pageOrigin, localOrigin: trusted });

  const bridge = buildBridge({
    shell: electron.shell,
    pickOpen: (options) => electron.dialog.pickFiles(options),
    publishNotification: (request) => electron.notification.show(request),
    windows: {
      // A window opened for a view is created, then the view's intent is dispatched by the
      // renderer that owns the layout; the shell only provides the container.
      openView: async () => {
        const opened = electron.createWindow(windowOptionsFor({ preloadPath: input.preloadPath }));
        await opened.load(input.workspaceUrl);
        opened.show();
        return input.workspaceUrl;
      },
      focus: (windowId) => runtime.focusWindow(windowId),
      close: (windowId) => runtime.closeWindow(windowId),
    },
    viewState: runtime.viewState,
    host: {
      // A found host is reported without its `ownership`: the bridge's shape names the origin and
      // instance, and the ownership word is a shell-side decision that `host.discover` does not
      // expose.
      discover: async () => {
        const found = await discoverHost({
          readPublished: () => runtime.readPublished(),
          leaseIsLive: () => runtime.leaseIsLive(),
          hello: (origin) => runtime.hello(origin),
        });
        return found === undefined ? null : { origin: found.origin, instanceId: found.instanceId };
      },
      start: async () => {
        const started = await runtime.startHost();
        return { origin: started.origin, instanceId: started.instanceId };
      },
      // The ownership decided at startup, including `none` for a launch that found no host and started none:
      // `docs/desktop-app.md` §Host discovery and ownership keeps the three apart, because the window reads
      // the answer as a fact about a host. Borrowing `attached` for it said another client's host was
      // running; borrowing `owned` offered to stop one that does not exist.
      ownedLifecycle: async () => input.ownership ?? "none",
    },
  });

  const window = electron.createWindow(
    windowOptionsFor({ preloadPath: input.preloadPath, bounds: runtime.restoredBounds?.() }),
  );
  await window.load(input.workspaceUrl);

  // The handlers are read off the bridge rather than written again here: a second list is a second
  // place for the surface to drift, and `registerBridgeChannels` refuses a set that does not match.
  const handlers: Record<string, (...args: unknown[]) => unknown> = {};
  for (const [namespace, members] of Object.entries(bridge)) {
    for (const [operation, member] of Object.entries(members as Record<string, unknown>)) {
      if (typeof member !== "function") continue;
      handlers[`${namespace}.${operation}`] = member as (...args: unknown[]) => unknown;
    }
  }
  // A page with no capabilities gets no channels registered against it. Registering them anyway
  // and relying on the preload not to call them would be the check this line replaces.
  if (capabilities === "full") registerBridgeChannels(electron.ipcMain, handlers);

  return { window, bridge, capabilities };
}
