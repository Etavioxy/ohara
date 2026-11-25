/**
 * The order the application starts in.
 *
 * `docs/desktop-app.md` §Workspace origin makes the order a rule, not a preference: the workspace scheme is
 * registered as `standard` and `secure` before any window is created, and registering after a window exists is
 * "equally ineffective" because web storage is unavailable to the render layer under a non-standard scheme.
 *
 * Electron splits that into two steps on opposite sides of readiness, and this module exists because the split is
 * easy to get wrong in a way nothing complains about: `protocol.registerSchemesAsPrivileged` "can only be used
 * before the `ready` event ... and can be called only once", while `protocol.handle` — like the module's other
 * methods — "can only be used after" it. Calling both from one "register the scheme" step therefore cannot work:
 * the declaration is fine and the handler throws, which presents as an application that starts and then rejects a
 * promise before any window appears.
 */

export interface StartupSteps<T> {
  /** Declares the privileged scheme. Must run before anything is awaited; Electron refuses it after `ready`. */
  declareScheme(): void;
  /** Resolves once Electron is ready. Nothing may be served before this. */
  whenReady(): Promise<void>;
  /** Attaches the scheme's handler. Must run after readiness, for the same reason the declaration must precede it. */
  serveWorkspace(): void;
  /** Everything that follows, including creating the first window. */
  start(): Promise<T>;
}

/**
 * Declares the scheme, waits for readiness, serves the workspace, then starts.
 *
 * None of the three first steps is awaited, and that is the point: each is a positional requirement on the same
 * resource, so a promise in any of those places would let a caller defer it past the step whose position it has
 * to hold. A failure to become ready propagates, and neither serving nor starting runs — an application whose
 * scheme was declared but never served opens on a blank window, which is the failure the order exists to prevent.
 */
export async function startupInOrder<T>(steps: StartupSteps<T>): Promise<T> {
  steps.declareScheme();
  await steps.whenReady();
  steps.serveWorkspace();
  return await steps.start();
}
