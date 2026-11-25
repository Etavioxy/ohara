/**
 * The Electron entry point: the only file in this package that imports `electron`.
 *
 * It constructs Electron's objects, hands them to `assembleShell`, and lets the assembly decide
 * which window options and channels apply. That division is why the rest of the directory is
 * testable.
 *
 * It is **not** free of decisions, and the ones it makes are listed here because no test reaches
 * them: which credential broker exists (none), whether a tray can be created (no), which window a
 * notification activation focuses, and that `startHost` refuses. Each is a stub recorded in
 * `plans/build-agent-management-app-phases/06-electron-and-remote-host-findings.md`; a reader who
 * takes "it only constructs objects" at face value would be looking for behaviour that is not
 * there.
 *
 * `docs/desktop-app.md` §Process boundaries: the window is created with `sandbox: true`,
 * `contextIsolation: true` and `nodeIntegration: false`; the renderer reads data over the same
 * HTTP and WebSocket contracts as the web build and never loads a remote document.
 */

import { app, BrowserWindow, dialog, ipcMain, Notification, protocol, screen, session, shell } from "electron";
import { join } from "node:path";

import { assembleShell, type ElectronShell, type ShellRuntime } from "./shell.js";
import { activationOf } from "./notification-activation.js";
import { notificationBody } from "./notifications.js";
import { planTray } from "./tray-surface.js";
import type { SessionBroker } from "./session-credential.js";
import { openViewStateStore } from "./view-state-store.js";
import { attentionOf } from "./tray.js";
import { clampBounds } from "./window-bounds.js";
import { discoverHost } from "./host-discovery.js";
import { createHostRuntime } from "./host-runtime.js";
import { brokerOfPublishedHost, sessionTokenFrom } from "./session-credential.js";
import { readPublishedFrom } from "./endpoint-file.js";
import { attachPlanOf } from "./host-runtime.js";
import { attachAuthorization } from "./header-injection.js";
import { WORKSPACE_ORIGIN, declareWorkspaceScheme, serveWorkspaceAssets } from "./protocol.js";
import { startupInOrder } from "./startup-order.js";
import { keepWorkspaceAlive } from "./window-lifetime.js";
import { dataRootOf, runtimeDirectoryOf } from "./data-root.js";
import { homedir } from "node:os";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";

/** The packaged application's own origin. A host origin is a data connection, never a document. */
const WORKSPACE_URL = `${WORKSPACE_ORIGIN}/index.html`;

/**
 * The directory the bundle carries the workspace in.
 *
 * `docs/build-and-distribution.md` §Desktop bundle fixes the level: `Resources/ohara/app/dist/`, beside
 * the host binary. Electron's `process.resourcesPath` is `Contents/Resources`, so this is that joined
 * with the two names the document gives. A different level starts the host normally and opens the
 * window on a handler that resolves no document, which is why the document spells it out.
 */
function workspaceAssetsDirectory(): string {
  return join(process.resourcesPath, "ohara", "app", "dist");
}

/**
 * The host's private runtime directory, where it publishes its endpoint and credential.
 *
 * Derived from the data root rather than from Electron's `userData`: the host is a separate process that
 * resolves its own root (`$OHARA_DATA_ROOT`, `$XDG_DATA_HOME`, or the home directory), and a shell that
 * guessed a different one would read a directory nothing writes. `desktop/src/host-runtime.ts` had its own
 * answer — `$XDG_RUNTIME_DIR` or `/tmp` — so discovery and the credential looked in two places, and the
 * parent is not a place the host publishes into at all.
 */
function runtimeDirectory(): string {
  return runtimeDirectoryOf(homeDataRoot());
}

/** The data root this shell's host uses. */
function homeDataRoot(): string {
  return dataRootOf(process.env, homedir());
}

// The name the build actually emits, and its format. The preload is bundled into one CommonJS file: a sandboxed
// preload must be a single file, and it runs before the renderer's module loader exists, so the ESM the main
// process emits fails there with `Cannot use import statement outside a module` — which is how a packaged build
// found out, after every unit test of the bridge object passed.
const preloadPath = join(import.meta.dirname, "preload.cjs");

/**
 * The view-state scope the shell writes surfaces into, for the renderer to read.
 *
 * One scope for everything the shell offers that a window has to draw: the tray's fallback entries
 * now, and whatever else a missing native surface leaves for the window.
 */
const SHELL_SURFACE_SCOPE = "shell-surfaces";

/** The window a notification activation brings forward; set once it exists. */
let mainWindow: { show(): void; isFocused(): boolean } | undefined;

/** Told to open a session by identity when the user activates a notification. */
let onActivateNotification: ((sessionId: string) => void) | undefined;

/**
 * Whether this application started the host it is attached to.
 *
 * `docs/desktop-app.md` §Host discovery and ownership: an `owned` host may be stopped by an explicit
 * action, an `attached` one is another client's. It is decided once at startup, from the discovery
 * result, and the quit path reads it — stopping is a separate action either way.
 */
let ownership: "owned" | "attached" | "none" = "none";

function focusMainWindow(): void {
  // A window that stays behind because the session was gone is a click that reads as broken, so
  // focusing is unconditional and only the open is allowed to fail.
  mainWindow?.show();
}

function reportActivationRefused(sessionId: string): void {
  // No secondary surface to report through yet: the window is focused and the session it named no
  // longer exists, which the window itself shows by not opening anything. Recorded rather than
  // swallowed so a caller that wires a surface can report it.
  process.stderr.write(`notification activation: session ${sessionId} could not be opened\n`);
}

/**
 * Electron's objects, shaped as the assembly expects them.
 *
 * `createWindow` is the one place a `BrowserWindow` is constructed, and it is called with whatever
 * options the assembly built — it does not add a preference of its own. An entry point that
 * amended the options would be the bypass the assembly exists to prevent.
 */
function electronShell(): ElectronShell {
  return {
    ipcMain: {
      // The event is dropped rather than forwarded: a handler that received it could inspect the
      // sender, which is a way to authorize by frame identity instead of by the channel's own
      // contract.
      handle: (channel, handler) =>
        ipcMain.handle(channel, (_event: unknown, ...args: unknown[]) => handler(...args)),
    },
    createWindow: (options) => {
      const window = new BrowserWindow(options);
      return {
        load: async (url) => window.loadURL(url),
        show: () => window.show(),
        hide: () => window.hide(),
        isFocused: () => window.isFocused(),
        // Forwarded as the window's own signature rather than re-shaped: `window-lifetime.ts` owns
        // the decision about a close, and a wrapper that dropped `preventDefault` would leave the
        // caller able to hide a window Electron then destroyed anyway.
        on: (event, listener) => window.on(event, listener),
      };
    },
    shell: { openExternal: (url) => shell.openExternal(url) },
    dialog: {
      pickFiles: async ({ extensions }) => {
        const picked = await dialog.showOpenDialog({
          properties: ["openFile", "multiSelections"],
          filters: [{ name: "Files", extensions }],
        });
        return picked.canceled ? [] : picked.filePaths;
      },
    },
    notification: {
      show: async (request) => {
        // The body is built here from the vocabulary, not taken from the caller. §Notifications:
        // a notification is "visible on a lock screen and in a notification centre, so it is
        // treated as public", and its body carries "the session name and the outcome, never the
        // content of a message, a report or a draft". A renderer that supplied its own body could
        // put a draft there, and the renderer is the untrusted side of this boundary.
        const shown = new Notification({
          title: request.title,
          body: notificationBody(request.kind, request.title),
        });
        // §Notifications: "Activating a notification focuses the window and opens the session it
        // names." The handler is not registered here as a listener on the shell object — it is
        // attached per notification, because the session it names is per notification.
        shown.on("click", () => {
          const activation = activationOf(request, {
            // The session is opened by identity, through the host that owns it. Resolving
            // against a list is what would make an archived session silently unopenable.
            //
            // `false` when nothing is wired to open it. The earlier form answered `true`
            // unconditionally, so a shell with no open route reported that it had opened the
            // session — the one thing `activationOf`'s `openSession` contract asks a caller not to
            // do, and the reason its own test could pass while the assembly did nothing.
            openSession: (sessionId) => {
              if (onActivateNotification === undefined) return false;
              onActivateNotification(sessionId);
              return true;
            },
          });
          focusMainWindow();
          if (activation.refused) reportActivationRefused(request.sessionId);
        });
        shown.show();
      },
    },
  };
}

/**
 * Starts the application.
 *
 * The restored bounds come from Electron's `screen` and go through `clampBounds` before the
 * window is created, so a window saved on a display that is no longer attached opens where it can
 * be grabbed rather than outside every screen.
 */
async function start(): Promise<void> {
  // The host this window will address. Declared here because two things need it and they happen in
  // this order: the scheme's handler must exist before any window, and the answer only exists after
  // `whenReady`. The handler reads the variable when a document is served, so a value set below is the
  // one the window loads with.
  let hostOrigin: string | undefined;

  // `docs/desktop-app.md` §Workspace origin: the scheme is registered "before any window is created", and
  // registering after a window exists is equally ineffective — web storage is unavailable to the render layer
  // under a non-standard scheme, so the failure is a workspace with nowhere to keep a draft. Electron splits it
  // further: the declaration has to precede `ready` and the handler has to follow it, which is why these are two
  // steps and `startupInOrder` is what keeps them apart.
  await startupInOrder({
    declareScheme: () => declareWorkspaceScheme(protocol),
    whenReady: () => app.whenReady(),
    serveWorkspace: () =>
      serveWorkspaceAssets({
        protocol,
        assetsDirectory: workspaceAssetsDirectory(),
        hostOriginOf: () => hostOrigin,
      }),
    start: startAfterReady,
  });

  async function startAfterReady(): Promise<void> {

  // §Credentials on ordinary requests: the shell reads the host-only credential the host publishes in
  // its runtime directory, because "a native local client authenticates with it directly rather than
  // exchanging a pairing token". The broker is bound to the origin that published it and re-reads per
  // request, since the credential is regenerated by every host process.
  //
  // The origin comes from the publication, not from `hostOrigin`: the identity handshake this broker supplies
  // a bearer to is what *decides* `hostOrigin`, so keying the broker on that value would leave the handshake
  // that establishes it unauthenticated — and `/api/host` answers 401 to that.
  const broker: SessionBroker = brokerOfPublishedHost({
    readPublished: () => readPublishedFrom(runtimeDirectory()),
    readCredential: () => readFile(join(runtimeDirectory(), "credential"), "utf8").catch(() => undefined),
  });

  // §Windows and layout: "each restores its own tab groups, view state and sidebar visibility".
  // The store lives beside the host's runtime files, under the application's own data directory.
  const viewStateStore = await openViewStateStore(join(app.getPath("userData"), "view-state"));

  const runtime: ShellRuntime = await createHostRuntime({
    // The one runtime directory, handed in rather than derived twice: `desktop/src/data-root.ts` derives
    // it from the data root, and the broker reads the credential from the same place discovery reads the
    // endpoint. `docs/storage.md` §Runtime directory has a discoverer read "the endpoint record and this
    // file together".
    runtimeDirectory: runtimeDirectory(),
    // The data root and the bundled binary the `owned` path launches: §Desktop bundle puts the host at
    // `Resources/ohara/ohara`, and it must run against the root this shell's discovery reads.
    dataRoot: homeDataRoot(),
    hostBinaryPath: join(process.resourcesPath, "ohara", "ohara"),
    spawnHost: (command, args, options) => spawn(command, args, { env: options.env, stdio: "ignore" }),
    clampBounds,
    viewStateStore,
    sessionToken: async (origin) => sessionTokenFrom({ origin, broker }),
    displays: () =>
      // Electron's `screen` is only readable after `whenReady`, which is why this is a function
      // rather than a value captured at module load. It was `[]`, which made `clampBounds` return
      // the saved bounds unchanged for every window: the rule was implemented and never in force.
      screen.getAllDisplays().map((display) => ({
        id: String(display.id),
        workArea: display.workArea,
      })),
    discoverHost,
  });


  // Attaching or owning is decided once, before the window: `docs/desktop-app.md` §Host discovery and
  // ownership makes the two rows differ only in whether this application may stop the host, and that
  // answer is what the quit path reads. The published origin is what the page is told — it cannot ask,
  // because its own origin is the workspace scheme.
  const plan = await attachPlanOf({
    discover: () => discoverHost({
      readPublished: () => runtime.readPublished(),
      leaseIsLive: () => runtime.leaseIsLive(),
      hello: (origin) => runtime.hello(origin),
    }),
    start: () => runtime.startHost(),
  });
  hostOrigin = plan.origin;
  ownership = plan.ownership;

  const shell = await assembleShell({
    electron: electronShell(),
    runtime,
    preloadPath,
    workspaceUrl: WORKSPACE_URL,
    ownership,
  });

  // The window the shell returned is the one a notification activation brings forward. It was a
  // no-op placeholder created before the window existed, so a click focused nothing.
  mainWindow = shell.window;

  // §System tray: "Closing the main window neither stops execution nor quits the application."
  // Electron's default is the opposite — the last window closing ends the application — so the
  // rule holds only if something says so. Nothing did, and the packaged build quit on close.
  keepWorkspaceAlive({ app, window: shell.window, quit: () => app.quit() });

  // `docs/desktop-app.md` §Credentials on ordinary requests: "Every HTTP request and observation connection
  // between it and the host has Authorization attached by the shell." Attached here, in the main process,
  // because that is the only place a request exists before it leaves — and the renderer therefore never
  // holds the token, which is what makes an injected script unable to read one out of its storage.
  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    void attachAuthorization({
      url: details.url,
      headers: details.requestHeaders,
      sessionToken: async (origin) => sessionTokenFrom({ origin, broker }),
    }).then((headers) => {
      // Electron's header map has no `undefined` in it; omitting a key is how a header is left out.
      const requestHeaders: Record<string, string | string[]> = {};
      for (const [name, value] of Object.entries(headers)) {
        if (value !== undefined) requestHeaders[name] = value;
      }
      callback({ requestHeaders });
    });
  });

  shell.window.show();

  // §System tray: "When the tray is unavailable, the same entries remain reachable in the main
  // window, so a missing tray removes no capability." This build creates no `Tray`.
  //
  // The plan is written to the view state rather than printed: the window is a renderer, and the
  // only way it learns what the shell offers is a scope it reads. Writing it to stdout satisfied
  // nothing — the entries existed and no surface held them.
  const trayPlan = planTray({
    connection: { origin: hostOrigin ?? "", state: hostOrigin === undefined ? "disconnected" : "connected" },
    attention: attentionOf([]),
    recent: [],
    trayAvailable: false,
  });
  await viewStateStore.write(SHELL_SURFACE_SCOPE, { trayFallback: trayPlan.windowFallback });
  }
}

void start();
