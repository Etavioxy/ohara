/**
 * What quitting and stopping a host are allowed to end.
 *
 * `docs/desktop-app.md` §Host discovery and ownership gives a two-row table whose cells differ in
 * exactly one place — whether a host may be stopped — and adds: "Quitting the application and
 * stopping the host are separate actions. The quit path never stops a host implicitly, and the
 * stop-host action names the executions it will interrupt before it runs."
 *
 * The separation is the point. A quit path that stops its own host is a reasonable-seeming
 * cleanup, and it ends work the user did not ask to end: they closed a window, and the executions
 * behind it went with it. So the two decisions are two functions, and the quit path has no way to
 * express a stop at all.
 */

/** A session either decision might end. */
export interface SessionRef {
  sessionId: string;
  title: string;
}

/**
 * Who started the host, when there is one.
 *
 * `none` is a launch that found no host and started none. It is a value rather than an absent argument
 * because the quit path reads it: `offeredStop` is false for it by the same rule that makes it false for
 * `attached`, and stating it keeps that from being a borrowed word.
 */
export type Ownership = "owned" | "attached" | "none";

export interface QuitInput {
  ownership: Ownership;
  running: readonly SessionRef[];
}

export interface QuitPlan {
  /** Always false: the quit path never stops a host. */
  stopHost: false;
  /** Always empty: quitting never ends execution. */
  stopExecutions: readonly [];
  /** Whether the window may offer the separate stop action. */
  offeredStop: boolean;
  /** The executions that separate action would interrupt. */
  interrupted: readonly SessionRef[];
}

export interface StopHostInput {
  ownership: Ownership;
  running: readonly SessionRef[];
}

export interface StopHostPlan {
  proceed: true;
  /** Every execution the stop will interrupt, named before it runs. */
  interrupted: readonly SessionRef[];
}

/**
 * The quit path's plan.
 *
 * Both `stopHost` and `stopExecutions` are literals, so this function cannot be extended to stop
 * something without changing a type the tests read. The stop action is offered only for an owned
 * host: this application did not start an attached one, and another client may be using it.
 */
export function planQuit(input: QuitInput): QuitPlan {
  // `owned` is the only case where stopping is this application's to offer. `none` is not `attached` in
  // disguise: there is no host at all, so there is nothing to explain and nothing to stop.
  const offered = input.ownership === "owned";
  return {
    stopHost: false,
    stopExecutions: [],
    offeredStop: offered,
    interrupted: offered ? [...input.running] : [],
  };
}

/**
 * The separate stop-host action, which refuses a host this application does not own.
 *
 * Refusal is a throw rather than an empty plan: the caller asked to stop something, and a plan
 * that proceeded with nothing would report the stop as taken. The interruption list is complete
 * rather than truncated — a cost the user accepts has to be the whole cost.
 */
export function planStopHost(input: StopHostInput): StopHostPlan {
  if (input.ownership !== "owned") {
    throw new Error("stop-host: this host is not owned by this application");
  }
  return { proceed: true, interrupted: [...input.running] };
}
