/**
 * The order the application starts in.
 *
 * `docs/desktop-app.md` §Workspace origin makes the order a rule, not a preference: the workspace scheme
 * "is registered as `standard` and `secure` before any window is created", and registering after a window
 * exists is "equally ineffective" because web storage is unavailable to the render layer under a non-standard
 * scheme. Electron adds the second half — a privileged scheme has to be declared before the application is
 * ready, so the registration cannot wait for `whenReady()` to resolve.
 *
 * Two calls in a row would express that, and nothing would hold it: a later edit that moved the registration
 * after the `await` looks harmless and silently costs the workspace its storage. So the order is a function
 * whose steps are arguments, which makes "before any window" something a check can exercise rather than
 * something a reader has to notice.
 */

export interface StartupSteps<T> {
  /** Declares the privileged scheme. Called before anything is awaited. */
  registerScheme(): void;
  /** Resolves once Electron is ready; the window cannot exist before this. */
  whenReady(): Promise<void>;
  /** Everything that follows readiness, including creating the first window. */
  start(): Promise<T>;
}

/**
 * Registers the scheme, waits for readiness, then starts.
 *
 * The registration is deliberately not awaited — it returns nothing, so no caller can move it behind the
 * readiness it must precede. A failure to become ready propagates and `start` is never reached, because a
 * window must not be created in a process whose scheme was not registered.
 */
export async function startupInOrder<T>(steps: StartupSteps<T>): Promise<T> {
  steps.registerScheme();
  await steps.whenReady();
  return await steps.start();
}
