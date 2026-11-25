/**
 * The workspace's own origin, and the handler that serves it.
 *
 * `docs/desktop-app.md` §Workspace origin: the shell loads the workspace from a fixed application
 * origin rather than from the host origin, because `localStorage` and IndexedDB are scoped to the
 * origin and a host port that advances would silently move every draft with it. The scheme is
 * registered `standard` and `secure` before any window exists — web storage is unavailable to the
 * render layer under a non-standard scheme in Electron, and registering after a window exists is
 * equally ineffective.
 *
 * `docs/build-and-distribution.md` §Desktop bundle fixes where the assets are:
 * `Resources/ohara/app/dist/`, the same directory the host serves from. The failure that level
 * prevents is silent: a flattened layout starts the host normally, and the window opens on a handler
 * that resolves no document.
 */

import { readFile, realpath } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

/**
 * The marker in the shell's HTML that the host origin replaces.
 *
 * A meta tag rather than a script: the value is read from the DOM by the page, so serving it needs no
 * inline script and no CSP exemption — the one thing a document server for a sandboxed renderer should
 * not add.
 */
export const HOST_ORIGIN_PLACEHOLDER = "<!--ohara-host-origin-->";

/** The value as an HTML attribute, so a quote in it cannot end the tag early. */
function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** The scheme. One word, because the origin is what a document is scoped to. */
export const WORKSPACE_SCHEME = "app";

/** The host inside the scheme. Fixed, so the origin never moves. */
export const WORKSPACE_HOST = "ohara";

/** The origin the workspace documents are scoped to. */
export const WORKSPACE_ORIGIN = `${WORKSPACE_SCHEME}://${WORKSPACE_HOST}`;

/**
 * The content types the workspace is built from.
 *
 * A table rather than an extension guess: a `text/plain` module script is refused by the browser, and
 * the failure presents as a broken build rather than as a missing entry here. `text/javascript` is
 * the type the HTML standard specifies for a module; `application/javascript` is the legacy spelling
 * some servers still send and browsers still accept, but a new server has no reason to choose it.
 */
export const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

/** The content type for a served path, or bytes when the table does not name the extension. */
export function contentTypeOf(path: string): string {
  return MIME_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}

/**
 * The absolute file a request names, under `assetsDirectory`.
 *
 * The URL parser resolves a literal `..` before this sees it, so the escape that matters is the
 * percent-encoded one: `assets%2f..%2f..%2fsecret` keeps its separators encoded through the parser and
 * decodes into a traversing path here. Resolving against the directory and requiring the result to stay
 * inside it is the check — a prefix test on the decoded string would pass `..` sequences that normalize
 * away and refuse ones that do not.
 *
 * The bare origin and a trailing separator are the index: a navigation names a document, not a
 * directory listing.
 */
export function assetPathOf(assetsDirectory: string, url: string): string {
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(url).pathname);
  } catch {
    // A malformed escape is a request for nothing, and decoding it as-is could produce a separator the
    // caller never sent.
    throw new Error(`${url} is not a path this origin serves: its encoding is not valid`);
  }
  const relative = pathname.replace(/^\/+/, "");
  const target = resolve(assetsDirectory, relative === "" ? "index.html" : relative);
  if (target !== assetsDirectory && !target.startsWith(`${assetsDirectory}${sep}`)) {
    throw new Error(`${url} escapes the workspace asset directory`);
  }
  return target;
}

/**
 * Reads the file a request names, refusing one that resolves out of the directory.
 *
 * Lexical containment and "the bytes are inside the directory" are two different claims, and
 * `assetPathOf` only makes the first. A symlink inside the served directory makes the second false while
 * the path looks contained, so the check is on the resolved target: `realpath` both sides and compare
 * again. The bundle is signed, so planting a link in it is not a remote attack — but this handler is a
 * file reader whose path a page chooses, and "resolved" is the claim worth making.
 *
 * Comparison happens on the real paths, not the requested one: comparing a real target against a
 * lexical directory would refuse every legitimately-linked bundle and admit nothing.
 */
export async function resolvedAssetPathOf(
  assetsDirectory: string,
  url: string,
  options: { realpath?(path: string): Promise<string> } = {},
): Promise<string> {
  const target = assetPathOf(assetsDirectory, url);
  const resolveReal = options.realpath ?? realpath;
  let resolvedDirectory: string;
  let resolvedTarget: string;
  try {
    [resolvedDirectory, resolvedTarget] = await Promise.all([resolveReal(assetsDirectory), resolveReal(target)]);
  } catch {
    // Nothing to resolve is nothing to serve. It is not an escape: a missing file answers 404 through the
    // same path as one whose link is broken, and reporting either as a refusal would say the request named
    // something the origin will not serve.
    throw new MissingAsset(target);
  }
  if (resolvedTarget !== resolvedDirectory && !resolvedTarget.startsWith(`${resolvedDirectory}${sep}`)) {
    throw new Error(`${url} escapes the workspace asset directory`);
  }
  return resolvedTarget;
}

/**
 * The bytes of the file a request names.
 *
 * One function for the check and the read, so the two cannot disagree about which file was checked —
 * `readWithin` is what the tests call, and the handler calls the same resolution before reading.
 */
export async function readWithin(
  assetsDirectory: string,
  url: string,
  options: { realpath?(path: string): Promise<string> } = {},
): Promise<string> {
  return readFile(await resolvedAssetPathOf(assetsDirectory, url, options), "utf8");
}

/** A request for a file that is not there, which the handler answers as 404 rather than as a refusal. */
export class MissingAsset extends Error {
  constructor(readonly path: string) {
    super(`no asset at ${path}`);
  }
}

/** The part of Electron's `protocol` this module uses. */
export interface ProtocolSurface {
  registerSchemesAsPrivileged(schemes: {
    scheme: string;
    privileges?: { standard?: boolean; secure?: boolean; supportFetchAPI?: boolean; stream?: boolean };
  }[]): void;
  handle(scheme: string, handler: (request: { url: string }) => Promise<Response> | Response): void;
}

export interface WorkspaceProtocolInput {
  protocol: ProtocolSurface;
  /** The packaged directory the bundle carries the workspace in. */
  assetsDirectory: string;
  /** Reads a file, so a test can answer without a bundle on disk. */
  readFile?(path: string): Promise<Uint8Array>;
  /**
   * Resolves a real path, so a test can answer without a bundle on disk.
   *
   * Paired with `readFile`: a harness that stubs the read and not this would be checked against whatever
   * happens to exist at the stubbed path, which is a different bundle from the one the test describes.
   */
  realpath?(path: string): Promise<string>;
  /**
   * The host this window should address, read when a document is served.
   *
   * A function rather than a value: the scheme is registered before any window exists, and discovery
   * cannot run before `whenReady`, so the host is not known at registration time. Serving reads it.
   *
   * `docs/desktop-app.md` §Workspace origin and §Credentials on ordinary requests put the host origin
   * outside the page: the document is served by this scheme, so its own origin is never the host's. The
   * page has to be told, and it is told once, with the document — a bridge call would be asynchronous
   * and would not have answered before the first render, which is when the first request goes out.
   */
  hostOriginOf?(): string | undefined;
}

/**
 * Declares the scheme, with the privileges web storage needs.
 *
 * `docs/desktop-app.md` §Workspace origin: the scheme is registered "before any window is created", and Electron
 * is stricter than that — `registerSchemesAsPrivileged` "can only be used before the `ready` event ... and can be
 * called only once". So this half runs before readiness and the handler below runs after it; one function cannot
 * do both, which is what `desktop/src/startup-order.ts` exists to hold.
 *
 * Synchronous on purpose: a promise would let a caller `await` the declaration after creating the window, which
 * satisfies "it is registered" and not "before any window exists".
 */
export function declareWorkspaceScheme(protocol: ProtocolSurface): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: WORKSPACE_SCHEME,
      privileges: {
        // `standard`: without it the render layer gets no web storage at all, and the workspace's
        // drafts, appearance and layout would have nowhere to go.
        standard: true,
        // `secure`: the origin has to be trustworthy for storage and for a cross-origin `fetch` to the
        // host, which every call is.
        secure: true,
        // `supportFetchAPI`: the page fetches the host origin rather than loading documents from it.
        supportFetchAPI: true,
        // `stream`: a response body that is not buffered first, so a large asset is not read twice.
        stream: true,
      },
    },
  ]);
}

/**
 * Attaches the handler that serves the workspace from the bundle.
 *
 * After readiness, unlike the declaration: every method of Electron's `protocol` module other than
 * `registerSchemesAsPrivileged` "can only be used after the `ready` event", and calling this one earlier throws
 * `Session can only be received when app is ready` — which is how a packaged build found out.
 */
export function serveWorkspaceAssets(input: WorkspaceProtocolInput): void {
  const read = input.readFile ?? ((path: string) => readFile(path));
  input.protocol.handle(WORKSPACE_SCHEME, async (request) => {
    let target: string;
    try {
      // The path a request names, resolved and then checked again on the real target: a symlink inside
      // the directory is the difference between "the path is inside" and "the bytes are inside".
      target = await resolvedAssetPathOf(input.assetsDirectory, request.url, input.realpath === undefined ? {} : { realpath: input.realpath });
    } catch (error) {
      if (error instanceof MissingAsset) {
        return new Response(error.message, { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
      }
      // A refusal is a 400 rather than a 404: the request named something this origin will not serve,
      // and answering "not found" would say the file might exist under a path that does.
      return new Response((error as Error).message, { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    try {
      const body = await read(target);
      const headers: Record<string, string> = { "content-type": contentTypeOf(target) };
      // The host origin reaches the page before its first script, because the page cannot ask for it:
      // `window.location.origin` is this scheme, and a bridge call would answer after the request it
      // was needed for. It is injected into the shell's HTML and nowhere else — an `app://` document is
      // the only one that reads it.
      const hostOrigin = input.hostOriginOf?.();
      if (hostOrigin !== undefined && hostOrigin !== "" && target.endsWith(".html")) {
        const text = Buffer.from(body).toString("utf8").replaceAll(
          HOST_ORIGIN_PLACEHOLDER,
          escapeAttribute(hostOrigin),
        );
        return new Response(text, { headers });
      }
      // `Buffer` rather than the bare bytes: `Response` accepts a `BodyInit`, and a `Uint8Array` is
      // only one of those on a newer lib. The file is already in memory, so nothing is copied twice.
      return new Response(Buffer.from(body), { headers });
    } catch {
      // A document server has nothing to say about a missing asset beyond that it is missing. The
      // window shows a blank page, which is the failure the bundle layout is supposed to prevent —
      // and `check-coverage` is where that layout is asserted rather than discovered here.
      return new Response(`no asset at ${target}`, { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
  });
}
