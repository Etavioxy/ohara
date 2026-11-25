/**
 * The host settings the configuration document owns.
 *
 * `docs/views/app-configuration.md` §Configuration file makes one TOML document the
 * authority for host settings: "The panel edits it; the host reads it. There is no
 * second representation that could disagree with the file." A host that only honoured
 * its flags would serve on a port the user edited and could not tell why nothing
 * changed.
 */

import { ConfigurationFileService } from "../host/configuration-service.js";

/** `docs/host-connection-protocol.md:11`: "default `4511`". */
export const DEFAULT_PORT = 4511;

/**
 * The port the document names, or `undefined` when it names none.
 *
 * A value outside the valid TCP range is refused rather than clamped:
 * `docs/views/app-configuration.md` §Configuration file — "A value outside its declared
 * range is rejected rather than clamped, because a clamped value would be saved as if the
 * user had chosen it." `undefined` therefore means "the document names no port", and a
 * value that is present but unusable throws instead of falling back to the default: a host
 * that served `4511` while the file said `70000` would be the silent substitution the same
 * paragraph rules out.
 */
export function configuredPort(dataRoot: string): number | undefined {
  const connection = new ConfigurationFileService(dataRoot).read().value["connection"];
  if (typeof connection !== "object" || connection === null) return undefined;
  const port = (connection as Record<string, unknown>)["port"];
  if (port === undefined) return undefined;
  if (typeof port !== "number" || !Number.isInteger(port) || port <= 0 || port >= 65_536) {
    throw new Error(`[connection] port must be a port number, not ${JSON.stringify(port)}`);
  }
  return port;
}

/**
 * The rclone remote the configuration names, or `undefined`.
 *
 * `docs/storage.md`: "Remote export invokes rclone against a user-configured crypt
 * remote". The remote is configuration rather than a flag, so it is read from the one
 * document like every other host setting.
 */
export function configuredRcloneRemote(dataRoot: string): string | undefined {
  const backup = new ConfigurationFileService(dataRoot).read().value["backup"];
  if (typeof backup !== "object" || backup === null) return undefined;
  const remote = (backup as Record<string, unknown>)["rclone_remote"];
  return typeof remote === "string" && remote.length > 0 ? remote : undefined;
}

/**
 * The observation limits the `[connection]` section names.
 *
 * The section carries `heartbeat_ms` and `reconnect_delay_ms` in the file this host
 * writes. `reconnect_delay_ms` belongs to the client transport, which reads its own copy;
 * `heartbeat_ms` bounds the host's liveness window and its unauthenticated socket, so it
 * is read here. The two frame ceilings have no key in the document yet, so they stay at
 * their defaults rather than being invented as new keys the panel could not edit.
 */
export function configuredConnectionSettings(dataRoot: string): { heartbeatMs?: number } {
  const connection = new ConfigurationFileService(dataRoot).read().value["connection"];
  if (typeof connection !== "object" || connection === null) return {};
  const heartbeat = (connection as Record<string, unknown>)["heartbeat_ms"];
  if (heartbeat === undefined) return {};
  if (typeof heartbeat !== "number" || !Number.isSafeInteger(heartbeat) || heartbeat <= 0) {
    throw new Error(`[connection] heartbeat_ms must be a positive integer, not ${JSON.stringify(heartbeat)}`);
  }
  return { heartbeatMs: heartbeat };
}

/**
 * The recursion ceilings the document names.
 *
 * `docs/views/app-configuration.md` §Configuration file prints `[limits]` with
 * `max_depth = 4` and `max_invocations = 32`. The host used to serve `3` and `20` from a
 * literal while writing that file on first run, so the user's own copy stated a ceiling
 * the host did not honour — and the document is the authority: "a silently dropped setting
 * is a setting the user believes they changed."
 *
 * A value that is not a positive integer is refused rather than replaced by the default,
 * for the same reason: substituting one would save the user's number and serve another.
 */
export function configuredRecursionLimits(dataRoot: string): {
  maxDepth: number;
  maxInvocations: number;
  maxRunnableChildren: number;
} {
  const defaults = { maxDepth: 4, maxInvocations: 32, maxRunnableChildren: 4 };
  const limits = new ConfigurationFileService(dataRoot).read().value["limits"];
  if (typeof limits !== "object" || limits === null) return defaults;
  const read = (key: string, fallback: number): number => {
    const value = (limits as Record<string, unknown>)[key];
    if (value === undefined) return fallback;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`[limits] ${key} must be a positive integer, not ${JSON.stringify(value)}`);
    }
    return value;
  };
  return {
    maxDepth: read("max_depth", defaults.maxDepth),
    maxInvocations: read("max_invocations", defaults.maxInvocations),
    maxRunnableChildren: read("max_runnable_children", defaults.maxRunnableChildren),
  };
}

/**
 * The Goal Harness round ceiling from the deployment configuration.
 *
 * `docs/rlm-runtime.md`: "The ceiling is configured separately from recursive
 * limits." It is read from the same `[limits]` table the recursive limits come
 * from, under its own key, so the number the printed file states is the one the
 * harness honours.
 */
export function configuredGoalRoundCeiling(dataRoot: string): number {
  const limits = new ConfigurationFileService(dataRoot).read().value["limits"];
  const fallback = 12;
  if (typeof limits !== "object" || limits === null) return fallback;
  const value = (limits as Record<string, unknown>)["goal_round_ceiling"];
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`[limits] goal_round_ceiling must be a positive integer, not ${JSON.stringify(value)}`);
  }
  return value;
}

/**
 * How many diagnostic entries the deployment keeps, or `undefined` for no bound.
 *
 * `docs/storage.md`: "The store is bounded… the bound is deployment configuration rather
 * than a fixed number here." The document refuses to name a number, so this reader does
 * too: a deployment that configures one gets a bound, and one that does not keeps
 * everything, which is the state the document describes rather than silently inventing a
 * limit the user never chose.
 */
export function configuredDiagnosticRetention(dataRoot: string): number | undefined {
  const diagnostics = new ConfigurationFileService(dataRoot).read().value["diagnostics"];
  if (typeof diagnostics !== "object" || diagnostics === null) return undefined;
  const entries = (diagnostics as Record<string, unknown>)["max_entries"];
  return typeof entries === "number" && Number.isSafeInteger(entries) && entries > 0 ? entries : undefined;
}

/**
 * The client origins the document enrols, or none.
 *
 * `docs/views/app-configuration.md` §Sections puts "trusted origins" in the Connection section:
 * `server.trustedClientOrigins` in the payload, `[connection] trusted_client_origins` in the file. Both
 * the list's shape and each entry's shape are checked; `enrolmentRefusalOf` says what an entry may be.
 *
 * Each entry is used as written and matched exactly: `docs/host-connection-protocol.md`
 * §Discovery and trust has an enrolment be "a whole origin, scheme and port included, and the
 * comparison does no prefix matching". Normalizing here — lower-casing, dropping a trailing slash —
 * would make a value match something the user did not write.
 *
 * A list this host cannot use throws rather than returning an empty one: an enrolment that silently
 * did nothing would leave a client refused with no way to see why.
 */
export function configuredTrustedClientOrigins(dataRoot: string): string[] {
  const value = new ConfigurationFileService(dataRoot).read().value;
  const refusal = configuredTrustedClientOriginsOf(value);
  if (refusal !== undefined) throw new Error(refusal);
  const connection = value["connection"];
  const origins = (connection as Record<string, unknown>)["trusted_client_origins"];
  return Array.isArray(origins) ? (origins as string[]) : [];
}

/**
 * Why the document's `[connection] trusted_client_origins` cannot be used, or `undefined` if it can.
 *
 * Takes the parsed document rather than a data root so the startup gate can ask the same question of the
 * document it already read: `docs/views/app-configuration.md` §Configuration file — "A value outside its
 * declared range is rejected rather than clamped" — makes this a startup failure, not a surprise at the
 * first request. One validator, two callers.
 */
export function configuredTrustedClientOriginsOf(value: { [key: string]: unknown }): string | undefined {
  const connection = value["connection"];
  if (typeof connection !== "object" || connection === null) return undefined;
  const origins = (connection as Record<string, unknown>)["trusted_client_origins"];
  if (origins === undefined) return undefined;
  if (!Array.isArray(origins) || origins.some((origin) => typeof origin !== "string")) {
    return `[connection] trusted_client_origins must be a list of origins, not ${JSON.stringify(origins)}`;
  }
  for (const origin of origins as string[]) {
    const reason = enrolmentRefusalOf(origin);
    if (reason !== undefined) {
      return `[connection] trusted_client_origins entry ${JSON.stringify(origin)} ${reason}`;
    }
  }
  return undefined;
}

/**
 * Why `value` cannot be an enrolled origin, or `undefined` if it can.
 *
 * What is checked is that the string is exactly what an `Origin` header would carry, because the
 * comparison downstream is exact and the value is used as written: a value a browser would never send can
 * never match, and accepting it leaves the client refused with nothing to see.
 *
 * The reference for the value's *shape* is the URL parser's own serialization rather than a grammar
 * written here. It decides the default port — `https://reader.example:443` serializes to
 * `https://reader.example`, so the explicit form can never match — refuses a non-numeric or out-of-range
 * port, lower-cases a special scheme's host, and drops a trailing separator. Anything the parser rewrites
 * is therefore a value an `Origin` header cannot contain.
 *
 * What this does not decide is whether the platform's browsers send that scheme at all. A non-special
 * scheme sends an `Origin` header only where it is registered as an origin-bearing scheme — `app://` for a
 * packaged application, an extension scheme, a loopback scheme a deployment registered — and no list of
 * those is knowable from here. So an enrolment of a scheme nothing on this machine sends is accepted and
 * matches nothing, which is the reader's own statement about their deployment rather than a fault this
 * check can find. An unsupported scheme is not a malformed value.
 *
 * `null` is refused by name: `docs/host-connection-protocol.md` §Discovery and trust says "`Origin: null`
 * is not a trusted desktop identity", so a document that lists it asked for something the host will never
 * do.
 */
function enrolmentRefusalOf(value: string): string | undefined {
  if (value === "null") return "is the null origin, which is not a trusted identity";
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return "is not an origin";
  }
  // A `file:`, `data:` or `blob:` document reports `Origin: null`, which this host refuses, so enrolling
  // one names an origin that never arrives.
  if (["file:", "data:", "blob:"].includes(parsed.protocol)) {
    return "is a scheme whose documents report the null origin, which is not trusted";
  }
  if (parsed.username !== "" || parsed.password !== "") return "carries credentials";
  if (parsed.search !== "" || parsed.hash !== "") return "carries a query or fragment";
  const authority = parsed.host;
  if (authority === "") return "names no host";
  // The parser's own answer for the same input. If it differs from what the reader wrote, the reader wrote
  // something a browser cannot send: a default port, an upper-case host, an out-of-range port, a path, or a
  // trailing separator.
  const serialized = `${parsed.protocol}//${authority}`;
  if (value !== serialized) {
    return `is not the form a browser sends, which is ${JSON.stringify(serialized)}`;
  }
  return undefined;
}
