/**
 * The one `openView` the bridge accepts, which is the web build's own intent.
 *
 * `docs/desktop-app.md` §Preload capabilities: "`ViewIntent` and `OpenPlacement` are the types
 * owned by [app-workspace](app-workspace.md); the bridge does not define a second view model, and
 * `openView` accepts the same intent the web build dispatches."
 *
 * This exists to be a *pass-through with a check*, not an adapter. An adapter is how a second view
 * model starts: the bridge translates the web intent into its own shape, the web build later gains
 * a tab kind the bridge's shape cannot carry, and the divergence is found when a workspace window
 * will not show what the web build shows.
 *
 * The check is the part that earns the function: the IPC boundary is untyped at runtime, so an
 * intent has to be looked at before it reaches the window manager.
 */

/** The `open` arm of `app-workspace.md`'s `ViewIntent`, by value. */
export interface OpenViewIntent {
  kind: "open";
  view: { kind: string; recordRef?: string } & Record<string, unknown>;
  /** `OpenPlacement`, carried with the intent rather than as a bridge-only option. */
  placement?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * Returns `intent` unchanged if it is an `open`, and throws otherwise.
 *
 * Only `open` is accepted. The bridge's operation is named for it, and the other arms are layout
 * operations the renderer owns: a `close` arriving through the native side would be the shell
 * applying a layout change it does not own.
 *
 * The keys are returned as given — no defaults, no dropped fields — because "the bridge does not
 * define a second view model" is exactly the rule that adding one field here would break.
 */
export function acceptOpenView(intent: unknown): OpenViewIntent {
  if (intent === null || typeof intent !== "object") {
    throw new Error("openView: intent must be an object");
  }
  const candidate = intent as Record<string, unknown>;
  if (candidate["kind"] !== "open") {
    throw new Error(`openView: expected an open intent, received ${String(candidate["kind"])}`);
  }
  const view = candidate["view"];
  if (view === null || typeof view !== "object") {
    throw new Error("openView: an open intent needs a view");
  }
  const kind = (view as Record<string, unknown>)["kind"];
  if (typeof kind !== "string" || kind.length === 0) {
    // A view descriptor is identified by its kind: one without it is a tab the window can
    // neither render nor look up.
    throw new Error("openView: the view must name its kind");
  }
  return candidate as OpenViewIntent;
}
