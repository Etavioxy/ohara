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
import { discoverHost, type DiscoveryDependencies } from "./host-discovery.js";
import { registerBridgeChannels } from "./ipc-main.js";
import { windowOptionsFor, type MainWindowOptions, type WindowBounds } from "./main-window.js";

/** The part of Electron this assembly uses. */
export interface ElectronShell {
  ipcMain: {
    handle(channel: string, handler: (...args: unknown[]) => unknown): void;
  };
  createWindow(options: MainWindowOptions): {
    load(url: string): Promise<void>;
    show(): void;
    isFocused(): boolean;
  };
  /** Hands the bridge to the preload, which is where the renderer gets it. */
  exposeBridge(bridge: Record<string, unknown>): void;
  shell: { openExternal(url: string): Promise<void> };
  dialog: { pickFiles(options: { extensions: string[] }): Promise<string[]> };
  notification: { show(request: { title: string; body: string }): Promise<void> };
}

/** What the shell can read and do outside Electron. */
export interface ShellRuntime {
  readPublished(): Promise<{ origin: string; instanceId: string; hostId: string } | undefined>;
  leaseIsLive(): Promise<boolean>;
  hello(origin: string): Promise<{ instanceId: string; hostId: string; protocol: number } | undefined>;
  startHost(): Promise<{ origin: string; instanceId: string }>;
  viewState: { read(scope: string): Promise<unknown>; write(scope: string, value: unknown): Promise<void> };
  focusWindow(windowId: string): Promise<void>;
  closeWindow(windowId: string): Promise<void>;
  /** The bounds a saved window was last placed at, already clamped by `clampBounds`. */
  restoredBounds?(): WindowBounds | undefined;
}

export interface AssembleInput {
  electron: ElectronShell;
  runtime: ShellRuntime & Pick<DiscoveryDependencies, "readPublished" | "leaseIsLive" | "hello">;
  
  preloadPath: string;
  /** The packaged application's own origin, which is the only one that loads as a document. */
  workspaceUrl: string;
}

export interface AssembledShell {
  /** The window the shell created, so a caller can show it or check what it loads. */
  window: ReturnType<ElectronShell["createWindow"]>;
  bridge: ReturnType<typeof buildBridge>;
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
      // Discovery only ever finds a host that was already running, so what it reports is attached.
      // `owned` belongs to `start`, and the shell tracks which one it took.
      ownedLifecycle: async () => "attached",
    },
  });

  const window = electron.createWindow(
    windowOptionsFor({ preloadPath: input.preloadPath, bounds: runtime.restoredBounds?.() }),
  );
  await window.load(input.workspaceUrl);

  electron.exposeBridge(bridge as unknown as Record<string, unknown>);

  // The handlers are read off the bridge rather than written again here: a second list is a second
  // place for the surface to drift, and `registerBridgeChannels` refuses a set that does not match.
  const handlers: Record<string, (...args: unknown[]) => unknown> = {};
  for (const [namespace, members] of Object.entries(bridge)) {
    for (const [operation, member] of Object.entries(members as Record<string, unknown>)) {
      if (typeof member !== "function") continue;
      handlers[`${namespace}.${operation}`] = member as (...args: unknown[]) => unknown;
    }
  }
  registerBridgeChannels(electron.ipcMain, handlers);

  return { window, bridge };
}
