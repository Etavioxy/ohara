/**
 * The parts of Electron this package uses, declared rather than installed.
 *
 * `desktop/package.json` lists `electron` as a dev dependency, but it is not installed here: a
 * binary that large is a decision to make deliberately, not a side effect of typechecking. The
 * declarations below are the narrow surface `main.ts` touches, so the entry point is still
 * checked — a module that imported an undeclared `electron` would otherwise be the one file in the
 * package no compiler looks at, which is how a misplaced constructor argument survives review.
 *
 * They are not a substitute for `@types/electron` when it is installed: TypeScript prefers the
 * real declarations when the module resolves, and these are only reached when it does not.
 */

declare module "electron" {
  export interface WebPreferences {
    preload?: string;
    sandbox?: boolean;
    contextIsolation?: boolean;
    nodeIntegration?: boolean;
  }

  export interface BrowserWindowOptions {
    width?: number;
    height?: number;
    x?: number;
    y?: number;
    show?: boolean;
    webPreferences?: WebPreferences;
  }

  export class BrowserWindow {
    constructor(options?: BrowserWindowOptions);
    loadURL(url: string): Promise<void>;
    show(): void;
    hide(): void;
    isFocused(): boolean;
    /**
     * A window's events, of which the shell uses `close`.
     *
     * `close` is the one Electron lets a listener intervene in: without `preventDefault` the
     * window is destroyed, and a destroyed window cannot be shown again — which is what makes
     * `docs/desktop-app.md` §System tray's "closing the main window neither stops execution nor
     * quits the application" a decision the shell has to make rather than a default it inherits.
     */
    on(event: "close", listener: (event: { preventDefault(): void }) => void): void;
  }

  export interface IpcMain {
    handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
  }

  export interface NotificationOptions {
    title: string;
    body: string;
  }

  export interface WindowWithFocus {
    focus(): void;
    isMinimized(): boolean;
    restore(): void;
  }

  export class Notification {
    constructor(options: NotificationOptions);
    show(): void;
    on(event: "click", listener: () => void): void;
  }

  export interface OpenDialogOptions {
    properties?: string[];
    filters?: { name: string; extensions: string[] }[];
  }

  export interface OpenDialogResult {
    canceled: boolean;
    filePaths: string[];
  }

  export interface ContextBridge {
    exposeInMainWorld(apiKey: string, api: unknown): void;
  }

  export interface IpcRenderer {
    invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  }

  export const contextBridge: ContextBridge;
  export const ipcRenderer: IpcRenderer;
  export interface Display {
    id: number;
    bounds: { x: number; y: number; width: number; height: number };
    workArea: { x: number; y: number; width: number; height: number };
  }

  export interface Screen {
    getAllDisplays(): Display[];
    getPrimaryDisplay(): Display;
  }

  export const screen: Screen;
  export const app: {
    whenReady(): Promise<void>;
    getPath(name: "userData" | "temp" | "home"): string;
    /** Application events, of which the shell uses `activate`. */
    on(event: "activate", listener: () => void): void;
    quit(): void;
  };

  /**
   * The fixed-origin scheme, and the privileges that make it usable as an application origin.
   *
   * `registerSchemesAsPrivileged` has to run before `whenReady` resolves into anything that creates a
   * window; `handle` registers the responder for the scheme's requests.
   */
  /**
   * The session whose requests a filter sees.
   *
   * `onBeforeSendHeaders` is the only place a request exists before it leaves the process, which is why
   * §Credentials puts the bearer there rather than in renderer storage.
   */
  export const session: {
    defaultSession: {
      webRequest: {
        onBeforeSendHeaders(listener: (
          details: { url: string; requestHeaders: Record<string, string> },
          callback: (response: { requestHeaders: Record<string, string> }) => void,
        ) => void): void;
      };
    };
  };

  export const protocol: {
    registerSchemesAsPrivileged(schemes: {
      scheme: string;
      privileges?: { standard?: boolean; secure?: boolean; supportFetchAPI?: boolean; stream?: boolean };
    }[]): void;
    handle(scheme: string, handler: (request: { url: string }) => Promise<Response> | Response): void;
  };
  export const ipcMain: IpcMain;
  export const shell: { openExternal(url: string): Promise<void> };
  export const dialog: { showOpenDialog(options: OpenDialogOptions): Promise<OpenDialogResult> };
}
