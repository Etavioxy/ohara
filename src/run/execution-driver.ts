/**
 * Drives one execution from a launch to a terminal state.
 *
 * The control service records what an execution is; this module is what moves it.
 * It opens a session, forwards the prompt, and settles the execution when the
 * session reports that no further automatic continuation is pending. Without it
 * an execution stays `running` forever, because nothing else advances the state.
 */

import { TERMINAL_STATES } from "./control.js";
import type { ControlService } from "./control.js";
import type { LaunchedSession, SessionHost, SessionLaunch } from "../pi/session-host.js";
import type { NormalizedSessionEvent } from "../pi/session-events.js";

export interface ExecutionDriverOptions {
  host: SessionHost;
  /**
   * The control service to settle executions through.
   *
   * A resolver rather than the service itself: the control service starts
   * executions through this driver, so the two are mutually dependent and one of
   * them has to be late-bound.
   */
  control(): ControlService;
  /** Records a durable event for the trajectory; the observation endpoint reads it. */
  recordEvent?(executionId: string, generation: string, event: NormalizedSessionEvent): void;
  /**
   * Called with the session before its first prompt.
   *
   * The order is the point: a recorder installed after the prompt has already missed the
   * entries the prompt appended, and those are exactly what a resume branches from. It
   * also runs before any event is delivered, so the first `message_end` has somewhere to
   * go.
   */
  onLaunched?(session: LaunchedSession, generation: string): void;
  /**
   * Captures a checkpoint before an execution is stopped.
   *
   * A stop is the observable task transition the checkpoint hook listens for. The
   * capture runs before the session is aborted, so the position it records is one
   * the session actually reached.
   */
  captureCheckpoint?(executionId: string, generation: string, session: LaunchedSession): Promise<void>;
  /**
   * Records a host-side failure that the run recovers from.
   *
   * `docs/storage.md` §Diagnostic records: `source: "host"` covers the host's own runtime —
   * "errors, failed reads, rejected writes and unexpected states". A failure a stop survives
   * is exactly that: nothing the caller sees reports it, and the comment beside the catch
   * said "recorded" while nothing recorded it. The entry carries identifiers and a stable
   * code, never the error's own text, because that text can quote what failed.
   */
  recordFailure?(failure: {
    code: string;
    operation: string;
    executionId: string;
    generation: string;
  }): void;
  /**
   * Called when a turn settles, before the execution's own state moves.
   *
   * The Goal Harness stages an assessment during the turn and settles it at the
   * end of one: this is that boundary. It runs before the state transition so a
   * continuation it produces is decided against the turn that just ended.
   *
   * A returned prompt is the continuation the goal asked for. It is delivered as
   * a follow-up and the execution is not settled, because the goal is not done:
   * `docs/rlm-runtime.md` §Goal Harness, "automatic continuation consumes a
   * persisted goal round before delivering the next prompt". Returning nothing
   * means no continuation is pending, and the ordinary settlement runs.
   */
  onTurnSettled?(executionId: string, generation: string): string | undefined;
  /**
   * Reports that the follow-up carrying a settled turn's continuation was
   * accepted.
   *
   * Deliveries claimed at the settled boundary are consumed here, not at the
   * claim: an injection the session never accepted leaves the messages waiting
   * instead of losing rows that were marked consumed.
   */
  onContinuationDelivered?(executionId: string): void;
}

export interface StartedExecution {
  executionId: string;
  generation: string;
  sessionId: string;
  sessionFile: string | undefined;
}

export class ExecutionDriver {
  readonly #options: ExecutionDriverOptions;
  readonly #sessions = new Map<string, LaunchedSession>();

  constructor(options: ExecutionDriverOptions) {
    this.#options = options;
  }

  /**
   * Launches a session for an execution and starts forwarding its events.
   *
   * The execution is settled on `settled`, which is the only event that reports
   * no further automatic continuation. `agent_end` is not terminal: Pi may still
   * retry or continue after it.
   */
  async start(launch: SessionLaunch, prompt: string): Promise<StartedExecution> {
    const session = await this.#options.host.launch(launch);
    this.#sessions.set(launch.executionId, session);
    // Before the subscription and before the prompt: the recorder has to be in place for
    // the first append, not after it.
    this.#options.onLaunched?.(session, launch.generation);

    session.subscribe((event) => {
      this.#options.recordEvent?.(launch.executionId, launch.generation, event);
      if (event.kind === "settled") {
        // `docs/run-lifecycle.md` §Stopping: "Results arriving during stop are
        // retained but do not schedule another round." A turn that settles while
        // the execution is stopping — or already settled by the stop — settles
        // here; the goal harness's continuation is not followed, because the
        // stop owns what happens next. Only a live execution schedules a round.
        const state = this.#options.control().stateOf(launch.executionId);
        if (state !== "running" && state !== "waiting") {
          this.#settle(launch, event);
          return;
        }
        // The Goal Harness settles the assessment it staged during the turn here,
        // because a settled turn is what decides whether another round follows.
        const continuation = this.#options.onTurnSettled?.(launch.executionId, launch.generation);
        if (continuation !== undefined) {
          // The goal asked for another round, so this turn is not the execution's
          // last one. Delivering the continuation as a follow-up keeps the
          // session alive; settling here would end an execution whose goal is
          // still unfulfilled.
          void session.followUp(continuation).then(() => {
            // The injection is accepted, so the deliveries claimed at the
            // boundary are consumed now rather than at the claim.
            this.#options.onContinuationDelivered?.(launch.executionId);
          }).catch(() => {
            // A follow-up that cannot be delivered leaves the continuation
            // undelivered: the goal is unfulfilled, and completion is what a
            // fulfilled goal gets (`docs/run-lifecycle.md` §Lifecycle). The
            // execution fails with the delivery loss visible instead.
            this.#options.control().settleExecution(launch.executionId, "failed");
            this.#sessions.delete(launch.executionId);
          });
          return;
        }
        this.#settle(launch, event);
      }
    });

    await session.prompt(prompt);

    return {
      executionId: launch.executionId,
      generation: launch.generation,
      sessionId: session.sessionId,
      sessionFile: session.sessionFile,
    };
  }

  /**
   * Settles an execution whose turn ended with no continuation pending.
   *
   * An abort settles the run, but what it settles to depends on why it was
   * aborted: a stop the user asked for is `stopped`, not `failed`.
   *
   * The state to compare against is `stopping`, not `stopped`: at the moment an
   * abort settles, an accepted stop is still `stopping` — `stopped` is what
   * `settleStop` produces afterwards, and that function returns early when the
   * state is no longer `stopping`. Comparing against `stopped` therefore let this
   * branch mark a user-requested stop as `failed`, and the later settlement then
   * had nothing left to do. `docs/run-lifecycle.md` §Lifecycle: `running /
   * waiting ──stop──→ stopping ──settle──→ stopped`.
   */
  #settle(launch: SessionLaunch, event: { aborted: boolean }): void {
    const control = this.#options.control();
    const state = control.stateOf(launch.executionId);
    this.#sessions.delete(launch.executionId);
    if (state === "stopping") {
      // The caller asked for this. `settleStop` owns the transition so the revision
      // advances once, in one place.
      control.settleStop(launch.executionId);
      return;
    }
    // An execution that is already terminal has been settled by whichever site got
    // there first — the driver's own `stop`, or a host that settled the stop before
    // aborting the session. Overwriting it would turn a stop the user asked for into a
    // failure, which is exactly the bug this branch used to have in a different form.
    if (state === undefined || TERMINAL_STATES.has(state)) return;
    control.settleExecution(launch.executionId, event.aborted ? "failed" : "completed");
  }

  /**
   * Stops an execution: captures a checkpoint, cancels its work, then settles the
   * stop.
   *
   * The capture runs before the abort, so the position it records is one the
   * session actually reached rather than one it was interrupted at.
   *
   * A capture that fails does not abort the stop. `docs/run-lifecycle.md`
   * §Stopping: "State remains `stopping` until termination or acknowledged
   * settlement." A session with no entry to resume from is the ordinary case for a
   * run that never reached a model turn, and a checkpoint is a record of where the
   * work got to rather than a precondition for stopping it — letting the throw
   * escape would leave the execution `stopping` forever while the work it was told
   * to cancel keeps running.
   */
  async stop(executionId: string): Promise<void> {
    const session = this.#sessions.get(executionId);
    if (session === undefined) {
      // Nothing is running, so the stop is already settled.
      this.#options.control().settleStop(executionId);
      return;
    }
    try {
      await this.#options.captureCheckpoint?.(executionId, session.generation, session);
    } catch (error) {
      // Recorded, not thrown: the stop proceeds and the missed checkpoint is the thing that
      // did not happen, not the cancellation. The recording is what this comment always
      // claimed and the code never did — a swallowed failure is the case `docs/storage.md`
      // §Diagnostic records exists for, and without it the only evidence a checkpoint was
      // missed is the absence of one.
      //
      // Best effort, and guarded: recording is a diagnostic, not a step of the stop. A
      // recorder that threw — a full disk, a closed store — would otherwise leave this
      // function before `session.abort()` and `settleStop`, so the session the caller asked
      // to cancel would keep running and the execution would stay `stopping` forever. That
      // is the failure this whole catch exists to prevent, arriving through the code that
      // reports it.
      try {
        this.#options.recordFailure?.({
          code: "checkpoint_capture_failed",
          operation: "checkpoint.capture",
          executionId,
          generation: session.generation,
        });
      } catch {
        // Nothing to report it to: the recorder is where host-side failures go.
      }
    }
    await session.abort();
    this.#sessions.delete(executionId);
    this.#options.control().settleStop(executionId);
  }

  /**
   * Stops a session that a resume is about to supersede.
   *
   * Not `stop`: that captures a checkpoint and calls `settleStop`, moving the execution to
   * `stopped` and advancing the revision the resume is about to set to `running`. What a
   * resume needs is narrower and has to be *awaited* — `docs/run-lifecycle.md` §Checkpoints
   * has resume stop that generation before it creates a new one, and `:160` adds that
   * "failures must not partially activate a generation". `docs/pi-integration.md` §Session
   * ownership supplies the reason the wait is not a formality: "Only one live session
   * writer may own a native session file", and branch construction reads that file.
   *
   * The session leaves the driver map before the abort settles, so no `deliver` can reach it
   * from the moment this is called; the await is what puts the writer to rest. `abort()`
   * "abort[s] current operation and wait for agent to become idle" in the SDK, so awaiting
   * it is the estimate the SDK itself offers.
   */
  async abandon(executionId: string): Promise<void> {
    const session = this.#sessions.get(executionId);
    if (session === undefined) return;
    this.#sessions.delete(executionId);
    try {
      await session.abort();
    } catch (error) {
      // The session is detached but its writer was never confirmed idle. That is not the
      // same fact as "the generation stopped", and `docs/run-lifecycle.md` §Execution states
      // keeps an unconfirmed stop inspectable rather than settled: "a stop that cannot be
      // acknowledged leaves the execution `stopping`". Reporting it as stopped would name a
      // termination nobody observed, so the error carries exactly that much and no more.
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
        effect: { supersededGenerationStopped: false, supersededGenerationDetached: true },
      });
    }
  }


  /** Reports whether an execution has a live session. */
  isRunning(executionId: string): boolean {
    return this.#sessions.has(executionId);
  }

  /**
   * Delivers a prompt to a running session, or reports that there is none.
   *
   * `docs/run-lifecycle.md` §Lifecycle: "`wake` on a running execution queues a follow-up
   * at the next delivery boundary; on a waiting execution it activates work." A `wake`
   * that only moved the state dropped the prompt it carried, so the caller was told the
   * work was resumed and nothing was ever delivered.
   *
   * `false` means there is no live session to deliver to: the execution is between
   * generations, and the prompt belongs to whoever starts the next one rather than to a
   * queue this driver does not have.
   */
  async deliver(executionId: string, prompt: string): Promise<boolean> {
    const session = this.#sessions.get(executionId);
    if (session === undefined) return false;
    // `followUp` rather than `prompt`: the session is mid-turn, and a follow-up is the SDK's
    // own way to hand it work at the next boundary without interrupting the current one.
    await session.followUp(prompt);
    return true;
  }

  /**
   * Waits for an execution to settle.
   *
   * A recursive caller needs the child's result before it can return its own, so
   * it waits on the settlement rather than polling the control state. The wait
   * resolves when the session reports `settled`, which is the only event that
   * reports no further automatic continuation.
   */
  waitForSettlement(executionId: string, timeoutMs = 300_000): Promise<void> {
    const session = this.#sessions.get(executionId);
    if (session === undefined) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        unsubscribe();
        reject(new Error(`the execution did not settle within ${timeoutMs}ms: ${executionId}`));
      }, timeoutMs);
      const unsubscribe = session.subscribe((event) => {
        if (event.kind !== "settled") return;
        clearTimeout(timer);
        unsubscribe();
        resolve();
      });
    });
  }
}
