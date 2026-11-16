/**
 * Reads the extension fetch policy from the configuration document.
 *
 * `docs/pi-extensions.md` §Fetch policy: "The policy is configured explicitly in the
 * configuration file, not inherited from an environment variable the host happens to
 * have." And: "A source whose host is not in `allowedHosts` is refused before any
 * request is made."
 *
 * The default is the empty allowlist rather than "everything". A host that treated an
 * unset policy as permission would reach any host until someone remembered to write
 * the section, which is the failure the policy exists to prevent.
 */

import { ConfigurationFileService } from "../host/configuration-service.js";
import type { ExtensionFetchPolicy } from "../pi/extensions.js";

export function readFetchPolicy(dataRoot: string): ExtensionFetchPolicy {
  const document = new ConfigurationFileService(dataRoot).read().value;
  const extensions = document["extensions"];
  const fetch = typeof extensions === "object" && extensions !== null
    ? (extensions as Record<string, unknown>)["fetch"]
    : undefined;
  if (typeof fetch !== "object" || fetch === null) {
    // No section: nothing is allowed. A user who wants an extension configures the
    // host, and the refusal names the host so they can tell what to add.
    return { allowedHosts: [], timeoutMs: 60_000 };
  }
  const record = fetch as Record<string, unknown>;
  const allowedHosts = Array.isArray(record["allowed_hosts"])
    ? record["allowed_hosts"].filter((host): host is string => typeof host === "string")
    : [];
  const proxyUrl = record["proxy_url"];
  const timeoutMs = record["timeout_ms"];
  return {
    ...(typeof proxyUrl === "string" && proxyUrl.length > 0 ? { proxyUrl } : {}),
    allowedHosts,
    // An unset timeout takes the documented default; a value outside the range a
    // socket accepts is not `INFINITE`, it is a number the host refuses to use.
    timeoutMs: typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 60_000,
  };
}
