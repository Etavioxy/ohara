/**
 * The preload's surface, written down once so it can be compared rather than described.
 *
 * `docs/desktop-app.md` §Preload capabilities: "The bridge exposes exactly these named operations
 * and nothing else." §Verification: "A renderer test asserts that the bridge surface matches the
 * interface above and that no other channel is exposed."
 *
 * A preload is the one place in the application where an extra export is an extra capability, and
 * it is almost always added in good faith — a status bar needs a metric, an error report needs a
 * log path, a dialog needs a directory. Each of those is the moment the narrow bridge stops being
 * narrow. The list below is transcribed from the contract; `assertBridgeSurface` compares a real
 * preload against it and names every difference at once, because a review that fixes one added
 * method and then discovers a second has spent a round for nothing.
 */

/**
 * Every operation the contract names, as `namespace.operation`.
 *
 * Transcribed from `docs/desktop-app.md` §Preload capabilities. Changing this list is changing
 * the contract, not adjusting a test: the document is the source and this constant follows it.
 */
export const BRIDGE_SURFACE: readonly string[] = [
  "viewState.read",
  "viewState.write",
  "window.openView",
  "window.focus",
  "window.close",
  "external.open",
  "host.discover",
  "host.start",
  "host.ownedLifecycle",
  "files.pickOpen",
  "notifications.publish",
];

/** Reads the dotted paths a preload object actually exposes. */
function exposedOperations(preload: Record<string, unknown>): string[] {
  const exposed: string[] = [];
  for (const [namespace, members] of Object.entries(preload)) {
    if (members === null || typeof members !== "object") {
      // A namespace that is not an object is itself a surface: a bare function at the top level
      // would be an operation with no name in the contract.
      exposed.push(namespace);
      continue;
    }
    for (const operation of Object.keys(members)) exposed.push(`${namespace}.${operation}`);
  }
  return exposed;
}

/**
 * Throws unless `preload` exposes exactly the contract's operations.
 *
 * Both directions are failures. An extra operation is a capability the contract does not grant;
 * a missing one is a capability the window offers and the shell cannot perform, which surfaces as
 * a button that does nothing rather than as a type error.
 *
 * The message names every difference, not the first: `docs/testing/AGENTS.md` §Failure is a
 * result, and a failure that reveals one of two problems costs the round it is discovered in.
 */
export function assertBridgeSurface(preload: Record<string, unknown>): void {
  const exposed = exposedOperations(preload);
  const allowed = new Set(BRIDGE_SURFACE);
  const actual = new Set(exposed);

  const extra = exposed.filter((operation) => !allowed.has(operation));
  const missing = BRIDGE_SURFACE.filter((operation) => !actual.has(operation));

  if (extra.length === 0 && missing.length === 0) return;

  const parts: string[] = [];
  if (extra.length > 0) {
    parts.push(`exposes ${extra.join(", ")} which the contract does not grant`);
  }
  if (missing.length > 0) {
    parts.push(`is missing ${missing.join(", ")}`);
  }
  throw new Error(`the preload bridge ${parts.join("; ")}`);
}
