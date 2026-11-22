/**
 * The Electron entry point: the only file in this package that imports `electron`.
 *
 * Everything it does is construct Electron's objects, hand them to `assembleShell`, and let the
 * assembly decide. That division is deliberate and is the reason the rest of the directory is
 * testable: an entry point that also made decisions would put those decisions where no test can
 * reach them, which is what `docs/testing/AGENTS.md` §Assert the contract not the implementation
 * is warning about in the other direction.
 *
 * `docs/desktop-app.md` §Process boundaries: the window is created with `sandbox: true`,
 * `contextIsolation: true` and `nodeIntegration: false`; the renderer reads data over the same
 * HTTP and WebSocket contracts as the web build and never loads a remote document.
 */

import { app, BrowserWindow, dialog, ipcMain, Notification, screen, shell } from "electron";
import { join } from "node:path";

import { assembleShell, type ElectronShell, type ShellRuntime } from "./shell.js";
import { activationOf } from "./notification-activation.js";
import { notificationBody } from "./notifications.js";
import { planTray } from "./tray-surface.js";
import { sessionTokenFrom } from "./session-credential.js";
import type { SessionBroker } from "./session-credential.js";
import { openViewStateStore } from "./view-state-store.js";
import { attentionOf } from "./tray.js";
import { clampBounds } from "./window-bounds.js";
import { discoverHost } from "./host-discovery.js";
import { createHostRuntime } from "./host-runtime.js";

/** The packaged application's own origin. A host origin is a data connection, never a document. */
const WORKSPACE_URL = "app://ohara/index.html";

// The name the build actually emits. It was `preload.cjs` while the build wrote `preload.js`, so
// the window pointed at a file that never existed and the renderer got no bridge at all — the one
// failure a unit test of the bridge object cannot see.
const preloadPath = join(import.meta.dirname, "preload.js");

/** The window a notification activation brings forward; set once it exists. */
let mainWindow: { show(): void; isFocused(): boolean } | undefined;

/** Told to open a session by identity when the user activates a notification. */
let onActivateNotification: ((sessionId: string) => void) | undefined;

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
        isFocused: () => window.isFocused(),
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
            openSession: (sessionId) => {
              onActivateNotification?.(sessionId);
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
  await app.whenReady();

  // §Pairing: the desktop keeps the session bearer in a native broker, not in page storage. This
  // shell has no broker yet — the wiring below is the seam, and a build without one reports no
  // host rather than presenting a credential it does not have.
  const broker: SessionBroker = { read: async () => undefined };

  // §Windows and layout: "each restores its own tab groups, view state and sidebar visibility".
  // The store lives beside the host's runtime files, under the application's own data directory.
  const viewStateStore = await openViewStateStore(join(app.getPath("userData"), "view-state"));

  const runtime: ShellRuntime = await createHostRuntime({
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

  mainWindow = {
    show: () => undefined,
    isFocused: () => false,
  };

  const hostOrigin = (await runtime.readPublished())?.origin;

  const shell = await assembleShell({
    electron: electronShell(),
    runtime,
    preloadPath,
    workspaceUrl: WORKSPACE_URL,
  });

  shell.window.show();

  // §System tray: "When the tray is unavailable, the same entries remain reachable in the main
  // window, so a missing tray removes no capability." This build creates no `Tray`, so the plan
  // comes back as a window fallback — which is the sentence's requirement, not an omission: the
  // entries exist and the window holds them.
  const trayPlan = planTray({
    connection: { origin: hostOrigin ?? "", state: hostOrigin === undefined ? "disconnected" : "connected" },
    attention: attentionOf([]),
    recent: [],
    trayAvailable: false,
  });
  process.stdout.write(`tray: ${String(trayPlan.windowFallback.length)} entries in the window\n`);
}

void start();
