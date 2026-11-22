/**
 * What an update is allowed to do while it replaces application code.
 *
 * `docs/desktop-app.md` §Updates: "An update replaces application code. It does not restart the
 * host in the background, does not stop running executions, and does not roll back user data. A
 * host restart required by an update is presented as an explicit action with the executions it
 * will interrupt."
 *
 * The plan is a value rather than a sequence of calls for one reason: the prohibitions are the
 * part that erodes. Restarting the host so new code takes effect is the natural implementation of
 * an update, and it is correct until someone is running something — which is always. Writing the
 * answer down as three booleans that a test can read keeps the prohibitions visible at the place
 * the update is decided, rather than in a comment above code that no longer obeys it.
 */

/** A session an update might interrupt. */
export interface RunningSession {
  sessionId: string;
  title: string;
}

export interface UpdateInput {
  running: readonly RunningSession[];
  /** Whether the new code needs the host restarted to take effect. */
  restartRequired?: boolean;
}

export interface UpdatePlan {
  /** Always false: an update never restarts the host itself. */
  restartHost: false;
  /** Always empty: an update never stops execution. */
  stopExecutions: readonly [];
  /** Always false: user data is never rolled back. */
  rollBackData: false;
  /** Whether the window should offer a restart as an action the user takes. */
  offeredRestart: boolean;
  /** The executions a restart would interrupt, named so the question is concrete. */
  interrupted: readonly RunningSession[];
}

/**
 * The update's plan: what it does, and what it deliberately leaves to the user.
 *
 * `offeredRestart` is an offer and never an action. When the update needs a restart it is named
 * with the executions that would be interrupted, because a user asked to accept an unnamed cost
 * cannot weigh it; when nothing is required there is no offer and nothing to name.
 */
export function planUpdate(input: UpdateInput): UpdatePlan {
  const offered = input.restartRequired === true;
  return {
    restartHost: false,
    stopExecutions: [],
    rollBackData: false,
    offeredRestart: offered,
    interrupted: offered ? [...input.running] : [],
  };
}
