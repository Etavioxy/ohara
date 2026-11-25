/**
 * What closing the last window does, which is not quitting.
 *
 * `docs/desktop-app.md` §System tray: "Closing the main window neither stops execution nor quits
 * the application. Quitting is an explicit action and does not implicitly stop the host." Both
 * sentences are about a distinction Electron does not make for you: closing the last window
 * quits by default, so a shell that wants the window and the application to be separate lifetimes
 * has to say so.
 *
 * It said nothing. The packaged build closed the whole application when the window closed, and
 * the host — which is what makes the rule visible — kept running on its own. The scenario found
 * it the way a user would: close the window, then look for the application.
 *
 * Hiding rather than destroying the window is part of the same rule. A destroyed window cannot be
 * shown again, and rebuilding one re-registers every IPC channel: `ipcMain.handle` throws on a
 * channel that already has a handler, so a second window would fail to start the bridge rather
 * than display a workspace.
 *
 * Kept out of `main.ts` because that file cannot be run at all — it imports Electron, registers a
 * scheme and starts a host. Everything here is a callback this module receives.
 */

/** The part of a workspace window this rule touches. */
export interface WorkspaceWindow {
  on(event: "close", listener: (event: { preventDefault(): void }) => void): void;
  hide(): void;
  show(): void;
}

/** The part of the application it touches. */
export interface WorkspaceApplication {
  on(event: "activate", listener: () => void): void;
  on(event: "before-quit", listener: () => void): void;
}

export interface WindowLifetimeInput {
  app: WorkspaceApplication;
  window: WorkspaceWindow;
}

/**
 * Makes the window's lifetime and the application's lifetime independent.
 *
 * The `close` handler prevents the default and hides: the window is kept, so `activate` can show
 * it again. Quitting is still reachable — it is the menu's action and the `quit` entry, both of
 * which arrive as an explicit request and neither of which passes through here.
 *
 * The `before-quit` flag is what keeps that true. A quit closes the windows on its way out, so a
 * `close` handler that hid unconditionally would cancel every quit as well: the window would come
 * back and the application would never end. The distinction is "is this close a quit in progress",
 * and it is the only reason this module watches two surfaces instead of one.
 *
 * There is deliberately no `quit` callback among the inputs. One was here, "exposed so a check can
 * observe that nothing asked to quit", and nothing ever called it: the menu and the tray entry are
 * the quit paths, and a seam whose only caller is a check that asserts it stays uncalled is one that
 * reports a rule as held and proves nothing about where quitting actually happens. Whether an
 * explicit quit is reachable at all is a question about the shell's surfaces, and
 * `desktop/src/shell-actions.ts` answers it.
 */
export function keepWorkspaceAlive(input: WindowLifetimeInput): void {
  let quitting = false;
  input.app.on("before-quit", () => {
    quitting = true;
  });

  input.window.on("close", (event) => {
    // A close that is part of a quit is the quit's own step, and cancelling it would leave the
    // application unable to exit at all.
    if (quitting) return;
    event.preventDefault();
    input.window.hide();
  });

  // §System tray: "When the tray is unavailable, the same entries remain reachable in the main
  // window." An application with no visible window and no surface that shows it again has removed
  // every entry, which is why activation shows the window it already has rather than nothing.
  input.app.on("activate", () => input.window.show());
}
