/**
 * The options a workspace window is constructed with.
 *
 * `docs/desktop-app.md` §Process boundaries: "The renderer runs with `sandbox: true`,
 * `contextIsolation: true` and `nodeIntegration: false`."
 *
 * Building the options as a value rather than inside a `new BrowserWindow({...})` call is what
 * makes the boundary assertable. Inside the call it is three booleans in a block nobody reads
 * twice — and `nodeIntegration: true` is exactly the change somebody makes while fixing an
 * unrelated bug, because it is the fastest way to get a Node module into a renderer.
 *
 * `BrowserWindow` is not imported: this returns the options, and the assembly that owns Electron
 * passes them. Electron is not a dependency of this package yet, and a module that imported it
 * could not be tested at all.
 */

/** Bounds a restored window was last placed at. */
export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MainWindowInput {
  /** Absolute path to the preload script the bridge is built in. */
  preloadPath: string;
  /** Restored bounds, already clamped to an attached display. */
  bounds?: WindowBounds;
}

export interface MainWindowOptions {
  width: number;
  height: number;
  /** Present only when restoring onto a known position. */
  x?: number;
  y?: number;
  show: boolean;
  webPreferences: {
    preload: string;
    sandbox: true;
    contextIsolation: true;
    nodeIntegration: false;
  };
}

/** The size a window opens at when it has no bounds to restore. */
const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 800;

/**
 * Returns the options the shell constructs its workspace window with.
 *
 * `show: false` because the window is revealed once its content has loaded: showing it first
 * paints an empty shell, which on a dark theme is a black rectangle appearing over whatever the
 * user was doing.
 *
 * `webPreferences` carries exactly three security options plus the preload. Nothing that widens
 * the renderer is set at all — not `webSecurity: false`, not `nodeIntegrationInWorker`, not
 * `allowRunningInsecureContent` — because each of those is a local fix that undoes part of the
 * boundary, and an unset option cannot be flipped by accident.
 */
export function windowOptionsFor(input: MainWindowInput): MainWindowOptions {
  const bounds = input.bounds;
  const placement =
    bounds === undefined ? {} : { x: bounds.x, y: bounds.y };
  return {
    width: bounds?.width ?? DEFAULT_WIDTH,
    height: bounds?.height ?? DEFAULT_HEIGHT,
    ...placement,
    show: false,
    webPreferences: {
      preload: input.preloadPath,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  };
}
