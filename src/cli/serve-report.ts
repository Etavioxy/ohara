/**
 * The address `serve` reports when it issued a pairing token.
 *
 * `docs/run-lifecycle.md` §Run Executable defines `ServeReport` and says what `workspaceUrl` is
 * for: "a browser or a command-line user opens the workspace without assembling a pairing
 * itself." The shape is [host-connection-protocol §Pairing and session lifetime]'s — a local
 * workspace link carries the token in `/#pair=token`, and the client removes the fragment
 * immediately — so the token is never a query parameter, a cookie or anything a server or a
 * Referer would see.
 */

/**
 * The openable address for this run, or `undefined` when no token was issued.
 *
 * Undefined rather than an address without a token: a workspace URL with no pairing value would
 * open a shell that then has to guess how to authenticate, and an endpoint that already existed
 * is described by `alreadyRunning` instead of by an address that cannot work.
 */
export function workspaceUrlOf(origin: string, pairingToken: string | undefined): string | undefined {
  if (pairingToken === undefined) return undefined;
  // The fragment is appended to the published origin as-is; a token is base64url, so it needs no
  // escaping, and escaping would produce a URL the client's own parser has to undo.
  return `${origin}/#pair=${pairingToken}`;
}
