/**
 * The host a page addresses, and whether the page may be the one to answer it.
 *
 * `docs/desktop-app.md` §Workspace origin: the shell loads the workspace from a fixed application
 * origin, "not from the host origin", because `localStorage` and IndexedDB are scoped to the origin and
 * a host port that advances would silently move every draft with it. §Credentials on ordinary requests
 * then makes the consequence explicit: a fixed origin "costs a cross-origin request every time".
 *
 * Two origins, two jobs. The page's own origin is where its documents come from and what its storage is
 * keyed by; the host origin is where its data is. A renderer that answered its own address — the web
 * build's behaviour, where the host serves the documents too — would send every API call to the
 * workspace scheme.
 */

export interface HostTargetInput {
  /**
   * The host origin the shell supplied, when it supplied one.
   *
   * Absent on the web build: the host serves the documents there, so the page's own origin is the
   * host's and nothing has to say so.
   */
  hostOrigin?: string;
  /** The origin the document was loaded from. */
  pageOrigin: string;
}

/**
 * The origin a page sends its API requests to, or `undefined` when there is none.
 *
 * A page under the workspace scheme with no supplied host has no host: `app://ohara` serves documents
 * and answers no API, so using it would turn "no host" into a wall of 404s that read as a broken host.
 * `"null"` is a file context, which no request can be sent to at all.
 */
export function hostTargetOf(input: HostTargetInput): string | undefined {
  const supplied = input.hostOrigin?.trim();
  if (supplied !== undefined && supplied.length > 0) return supplied;
  if (input.pageOrigin === "null" || input.pageOrigin.startsWith("app://")) return undefined;
  return input.pageOrigin;
}

/**
 * An absolute URL for `path` on `host`.
 *
 * Absolute rather than relative: a relative request resolves against the document's origin, which under
 * the desktop is the workspace scheme. The throw is the caller's signal that it reached here with no
 * host, which is a wiring fault rather than a host that is down.
 */
export function requestUrlOf(path: string, host: string | undefined): string {
  if (host === undefined) throw new Error(`no host to send ${path} to`);
  return new URL(path, host).toString();
}
