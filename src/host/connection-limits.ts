/**
 * The limits an observation connection is held to.
 *
 * Each value bounds a resource a viewer can consume while the agent keeps
 * running: an unidentified socket, one oversized frame, and the events waiting
 * for an attachment that has not finished. They are configuration rather than
 * constants of the protocol, so the host states the value it serves instead of
 * leaving each deployment to infer one.
 *
 * `docs/views/app-configuration.md` §Configuration file makes one TOML document the
 * authority for host settings — "There is no second representation that could disagree
 * with the file" — so the values arrive as already-read configuration. This module used
 * to read `OHARA_OBSERVATION_*` from the environment itself: three names no document
 * records, in a host that wrote `[connection] heartbeat_ms` on first run and then ignored
 * it. Reading them here was that second representation.
 */

export interface ConnectionLimits {
  /**
   * The liveness window, in milliseconds.
   *
   * The host sends a ping each window and closes a connection that has not
   * answered the previous one. The same window bounds an unidentified socket:
   * authentication is the first proof a connection gives that it is alive, so an
   * unauthenticated socket may not outlive the interval a live one is held to.
   */
  heartbeatMs: number;
  /** The largest frame accepted from a client, in bytes. */
  maxFrameBytes: number;
  /**
   * How many unsent bytes may pile up for one viewer.
   *
   * A viewer that stops reading cannot slow the agent down. Past this ceiling
   * the socket is closed, and the viewer catches up from its cursor instead of
   * holding the run behind a queue it will never drain.
   */
  maxBacklogBytes: number;
}

/**
 * The limits a host serves when its configuration names none.
 *
 * These are defaults, not thresholds derived from the protocol: the heartbeat
 * window matches the interval the client already uses to prove the link, the
 * frame ceiling accommodates a snapshot-sized control payload, and the backlog
 * ceiling holds a burst of entry events a reader has not consumed yet. A
 * deployment may change any of them.
 */
export const defaultConnectionLimits: ConnectionLimits = {
  heartbeatMs: 15_000,
  maxFrameBytes: 1_048_576,
  maxBacklogBytes: 8_388_608,
};

/**
 * The limits a deployment configured, falling back to the defaults.
 *
 * A configured value replaces its default; an absent one leaves the default in
 * place. A value that is not a positive integer is rejected rather than
 * ignored, because silently serving the default would make a typo look like a
 * limit the deployment chose.
 */
export function connectionLimitsFrom(configured: Partial<ConnectionLimits> = {}): ConnectionLimits {
  const limits = { ...defaultConnectionLimits };
  for (const name of ["heartbeatMs", "maxFrameBytes", "maxBacklogBytes"] as const) {
    const value = configured[name];
    if (value === undefined) continue;
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`${name} must be a positive integer, not ${JSON.stringify(value)}`);
    }
    limits[name] = value;
  }
  return limits;
}

/**
 * Reports whether a viewer has fallen too far behind to be sent to.
 *
 * The decision is stated once and tested on its own: the transport exposes the
 * byte count, and the rule for acting on it belongs to the configured ceiling
 * rather than to a comparison repeated at each call site.
 */
export function exceedsBacklogLimit(bufferedBytes: number, limits: ConnectionLimits): boolean {
  return bufferedBytes > limits.maxBacklogBytes;
}
