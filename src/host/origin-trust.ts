/**
 * Which origins this host admits.
 *
 * `docs/host-connection-protocol.md` §Discovery and trust states the set: the host's own
 * origin is always allowed, an enrolled client origin is matched exactly, and anything else
 * is rejected. The same decision runs for HTTP requests and for observation upgrades, so it
 * lives here rather than in either one — a browser that loads the workspace and then has its
 * live connection refused reads as a host that broke rather than one that declined to trust
 * it.
 *
 * Enrolment is configuration, not a flag: `docs/views/app-configuration.md` §Host payload
 * carries `trustedClientOrigins` beside the port, and `[connection]` is where a user writes it.
 * A value that cannot be an origin is refused when the document is read — `enrolmentRefusalOf` in
 * `src/cli/host-settings.ts` — so what arrives here is a set of origins, and this decides
 * membership rather than shape.
 */

export interface OriginTrustOptions {
  /** The origin the host actually bound. */
  ownOrigin: string;
  /** Enrolled client origins, matched exactly. */
  trustedClientOrigins?: readonly string[];
}

export interface OriginTrust {
  /** Whether requests carrying this Origin are admitted. */
  admits(origin: string | undefined): boolean;
  /** The CORS headers a preflight for this origin receives, or none. */
  preflightHeadersFor(origin: string | undefined): Record<string, string>;
  /** The CORS headers an ordinary reply to this origin carries, or none. */
  responseHeadersFor(origin: string | undefined): Record<string, string>;
}

/**
 * The methods and headers a preflight may name.
 *
 * Closed rather than reflected: `docs/host-connection-protocol.md` §Discovery and trust
 * forbids "reflected arbitrary origins, credentialed wildcard access and ambient cookies",
 * and a reflected header list would let a client widen what the host accepts by asking. The
 * list is what the client actually sends — a JSON body and a bearer token — plus HEAD, which
 * the host answers as GET.
 */
const ALLOWED_METHODS = "GET, HEAD, POST, PUT, PATCH, DELETE";
const ALLOWED_HEADERS = "authorization, content-type, if-none-match";

export function originTrustOf(options: OriginTrustOptions): OriginTrust {
  const enrolled = new Set(options.trustedClientOrigins ?? []);
  // `Origin: null` is what a sandboxed frame and a `file://` document send, and
  // `docs/host-connection-protocol.md` §Discovery and trust names it: "`Origin: null` is not
  // a trusted desktop identity." A configuration that lists it is not honoured, because
  // honouring it would make every sandboxed document the same client as the desktop.
  enrolled.delete("null");

  const admits = (origin: string | undefined): boolean => {
    if (origin === undefined || origin === "null") return false;
    return origin === options.ownOrigin || enrolled.has(origin);
  };

  const allowOrigin = (origin: string | undefined): Record<string, string> => {
    if (origin === undefined || origin === "null" || !enrolled.has(origin)) return {};
    // Only an enrolled origin needs a CORS header. The host's own origin is same-origin for a
    // browser it served, so naming it here would be a header no client needs.
    return { "access-control-allow-origin": origin, vary: "origin" };
  };

  return {
    admits,
    preflightHeadersFor(origin) {
      const allowed = allowOrigin(origin);
      if (allowed["access-control-allow-origin"] === undefined) return {};
      return {
        ...allowed,
        "access-control-allow-methods": ALLOWED_METHODS,
        "access-control-allow-headers": ALLOWED_HEADERS,
        // No `access-control-allow-credentials`: the session token travels in the
        // Authorization header, and a credentialed wildcard is what the document forbids.
        "access-control-max-age": "600",
      };
    },
    responseHeadersFor: allowOrigin,
  };
}
