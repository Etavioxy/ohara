/**
 * Attaching the host's bearer to a request the renderer made.
 *
 * `docs/desktop-app.md` §Credentials on ordinary requests: "The renderer holds no credential and reads no
 * token from its own storage. Every HTTP request and observation connection between it and the host has
 * Authorization attached by the shell: the shell takes the bearer from the session broker for the target
 * origin, and attaches nothing when the broker has none for that origin."
 *
 * This is that decision as a value, so it can be read and tested without an Electron session: the shell
 * hands it to `webRequest.onBeforeSendHeaders`, which is the only place a request exists before it leaves
 * the process.
 *
 * Two properties are the whole point. The renderer never holds the token, so an injected script cannot
 * read it out of `sessionStorage`; and what the shell attaches wins over anything the page set, so the
 * page cannot choose which credential is presented.
 */

/** The headers a request carries, as Electron reports them. */
export type RequestHeaders = Record<string, string | string[] | undefined>;

export interface AttachAuthorizationInput {
  /** The request's URL. */
  url: string;
  /** The headers it already has. */
  headers: RequestHeaders;
  /** The broker's answer for an origin: the bearer, or `undefined` when it holds none for it. */
  sessionToken(origin: string): Promise<string | undefined>;
}

/**
 * The headers the request should be sent with.
 *
 * A request for anything but a host origin is returned untouched, including the workspace's own document
 * requests: a bearer presented to `app://ohara` would be a credential given to a scheme that serves files
 * out of the bundle. Same-origin-ness is not the test — the host is never the page's origin under the
 * desktop, which is the cost `docs/desktop-app.md` §Workspace origin accepts.
 *
 * A page that sets its own `authorization` header has it removed rather than shadowed: two values of one
 * header is a request the host refuses, and keeping the page's would let the page choose the credential.
 */
export async function attachAuthorization(input: AttachAuthorizationInput): Promise<RequestHeaders> {
  let origin: string;
  try {
    origin = hostOriginOfUrl(input.url);
  } catch {
    // A filter sees every request the session makes, and a malformed one is not the host. Throwing here
    // would fail a request for a reason this decision knows nothing about.
    return withoutCaseVariants(input.headers);
  }

  const headers = withoutCaseVariants(input.headers);
  const token = await input.sessionToken(origin).catch(() => undefined);
  if (token === undefined || token === "") return headers;
  return { ...headers, authorization: `Bearer ${token}` };
}

/**
 * The host origin a request URL belongs to, with `ws` mapped to `http`.
 *
 * A WebSocket URL's origin is its own scheme: `new URL("ws://127.0.0.1:4511/x").origin` is
 * `ws://127.0.0.1:4511`, while the broker is bound to the `http://127.0.0.1:4511` that published the
 * credential. Comparing the raw values matches nothing, so the upgrade carried no bearer and the live
 * connection sat in `connecting` until the host's authentication window closed it — with no error for the
 * window to show.
 *
 * `ws` and `http` are the same host and port, and so are `wss` and `https`; the upgrade request itself is
 * an HTTP request, which is why the host's origin check sees it as one. Nothing else is rewritten: a
 * `file:` or `data:` URL keeps its own origin and therefore gets no bearer.
 */
function hostOriginOfUrl(url: string): string {
  const parsed = new URL(url);
  const origin = parsed.origin;
  if (parsed.protocol === "ws:") return origin.replace(/^ws:/, "http:");
  if (parsed.protocol === "wss:") return origin.replace(/^wss:/, "https:");
  return origin;
}

/**
 * The headers with `Authorization` and its case variants removed.
 *
 * Header names are case-insensitive on the wire, so a page's `Authorization` and the shell's
 * `authorization` are one header with two values — which a server reads as a broken request rather than
 * as two credentials to choose between.
 */
function withoutCaseVariants(headers: RequestHeaders): RequestHeaders {
  const cleaned: RequestHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === "authorization") continue;
    cleaned[name] = value;
  }
  return cleaned;
}
