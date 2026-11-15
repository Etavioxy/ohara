/**
 * The limits an observation connection is held to.
 *
 * Each value bounds a resource a viewer can consume while the agent keeps
 * running: an unidentified socket, one oversized frame, and the events waiting
 * for an attachment that has not finished. They are configuration rather than
 * constants of the protocol, so the host states the value it serves instead of
 * leaving each deployment to infer one.
 *
 * `defaultConnectionLimits` is the starting point a host serves when its
 * configuration names no override. A deployment may raise or lower any of them;
 * what it may not do is omit them, because an unlimited value is a decision the
 * host would then be making silently.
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

/** The environment variable each limit is configured by. */
const OVERRIDES: Readonly<Record<keyof ConnectionLimits, string>> = {
  heartbeatMs: "OHARA_OBSERVATION_HEARTBEAT_MS",
  maxFrameBytes: "OHARA_OBSERVATION_MAX_FRAME_BYTES",
  maxBacklogBytes: "OHARA_OBSERVATION_MAX_BACKLOG_BYTES",
};

/**
 * The limits a deployment configured, falling back to the defaults.
 *
 * A configured value replaces its default; an absent one leaves the default in
 * place. A value that is not a positive integer is rejected rather than
 * ignored, because silently serving the default would make a typo look like a
 * limit the deployment chose.
 */
export function connectionLimitsFrom(environment: Record<string, string | undefined>): ConnectionLimits {
  const limits = { ...defaultConnectionLimits };
  for (const [name, variable] of Object.entries(OVERRIDES) as [keyof ConnectionLimits, string][]) {
    const configured = environment[variable];
    if (configured === undefined) continue;
    const value = Number(configured);
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`${variable} must be a positive integer, not ${JSON.stringify(configured)}`);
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
