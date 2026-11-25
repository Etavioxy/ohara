/**
 * The address a page sends its requests to, as a URL.
 *
 * `docs/desktop-app.md` §Workspace origin puts the document on a fixed application origin and the data on the
 * host's, so the two are different origins and every API call is cross-origin. A path left relative resolves
 * against the document's origin — under the shell that is the workspace scheme, which serves documents and
 * answers no API — and the shell's bearer is attached only to requests bound for the host, so such a request is
 * also one it cannot authenticate.
 *
 * This is the composition of the two decisions that already have owners: `hostTargetOf` says which origin, and
 * `requestUrlOf` builds the absolute URL or throws. It lives in its own module so the composition can be
 * exercised without an entry point that creates a DOM and a projection store — the entry point then has one
 * place to call and nothing to decide.
 */

import { hostTargetOf, requestUrlOf, type HostTargetInput } from "../../desktop/src/host-target.js";

/**
 * `path` on the host `input` names, absolutely.
 *
 * Throws when there is no host rather than returning the path: a caller that reached here without one has a
 * wiring fault, and a relative URL would report it as a 404 from a scheme that never had the route.
 */
export function hostUrlOf(path: string, input: HostTargetInput): string {
  return requestUrlOf(path, hostTargetOf(input));
}
