/**
 * The one place the renderer makes an HTTP request.
 *
 * `docs/desktop-app.md` §Workspace origin gives the document and the data different origins, so a request addressed
 * by a path resolves against the scheme that serves documents and answers no API. §Credentials on ordinary requests
 * adds the second consequence: the shell attaches the bearer only to requests bound for the host, so a request that
 * never leaves the workspace origin is also one it cannot authenticate.
 *
 * Six call sites in the entry point had drifted into that shape beside a correct address helper, and nothing
 * objected. The lesson taken from it is not to detect the drift faster but to remove the opportunity: a call site
 * here hands over a path and an init, and this module is where a URL exists at all. There is nothing left for a
 * caller to address, so there is no address for a caller to get wrong.
 *
 * Correctness lives in `hostUrlOf` — `tests/unit/web/host-address.test.ts` establishes that it returns an absolute
 * URL against the host or throws. What this module adds is that the result is what `fetch` is given, which its own
 * test exercises by replacing `fetch` at the global and reading the URL it was called with.
 */

import type { HostTargetInput } from "../../desktop/src/host-target.js";
import { hostUrlOf } from "./host-address.js";

/**
 * `path` on the host `input` names, sent with `init`.
 *
 * `input` is a value rather than something read here, so the two facts only the page has stay at the page and this
 * module stays replaceable in a test without a DOM.
 */
export function hostRequest(input: HostTargetInput, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(hostUrlOf(path, input), init);
}
