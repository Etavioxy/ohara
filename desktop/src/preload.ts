/**
 * The preload script: the renderer's only door, and the reason `preload-bridge.ts` exists.
 *
 * `docs/desktop-app.md` §Preload capabilities: "The bridge exposes exactly these named operations
 * and nothing else." §Process boundaries: the renderer runs with `contextIsolation: true`, so
 * nothing reaches it except what this script puts through `contextBridge`.
 *
 * This is the file `main.ts` names as `preload.cjs`. It is CommonJS because a preload script runs
 * before the renderer's module loader exists; the build copies it under that name.
 *
 * The bridge is built here, in the preload's own process, rather than passed down from the main
 * process. A main process that handed the bridge over would need a channel to do it, and a channel
 * is something any frame can ask on — the exact door §Preload capabilities closes. Building it
 * here means the renderer's surface is decided by this file and nothing else can extend it.
 */

import { contextBridge, ipcRenderer } from "electron";

import { buildPreloadBridge } from "./preload-bridge.js";

// `contextIsolation` is on, so `window.ohara` appears in the renderer's isolated world and the
// renderer cannot reach `ipcRenderer` itself.
contextBridge.exposeInMainWorld("ohara", buildPreloadBridge(ipcRenderer));
