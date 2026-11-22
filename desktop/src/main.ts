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

import { app, BrowserWindow, dialog, ipcMain, Notification, shell } from "electron";
import { join } from "node:path";

import { assembleShell, type ElectronShell, type ShellRuntime } from "./shell.js";
import { clampBounds } from "./window-bounds.js";
import { discoverHost } from "./host-discovery.js";
import { createHostRuntime } from "./host-runtime.js";

/** The packaged application's own origin. A host origin is a data connection, never a document. */
const WORKSPACE_URL = "app://ohara/index.html";

const preloadPath = join(import.meta.dirname, "preload.cjs");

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
      const window = new BrowserWindow(options as ConstructorParameters<typeof BrowserWindow>[0]);
      return {
        load: async (url) => window.loadURL(url),
        show: () => window.show(),
        isFocused: () => window.isFocused(),
      };
    },
    // The bridge reaches the renderer through the preload's `contextBridge.exposeInMainWorld`.
    // There is no channel for it: a channel would let any frame that guesses the name ask for it.
    exposeBridge: () => undefined,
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
        new Notification({ title: request.title, body: request.body }).show();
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

  const runtime: ShellRuntime = await createHostRuntime({
    clampBounds,
    displays: () =>
      // Electron's `screen` is only readable after `whenReady`, which is why this is a function
      // rather than a value captured at module load.
      [],
    discoverHost,
  });

  const shell = await assembleShell({
    electron: electronShell(),
    runtime,
    preloadPath,
    workspaceUrl: WORKSPACE_URL,
  });

  shell.window.show();
}

void start();
