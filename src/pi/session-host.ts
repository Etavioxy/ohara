/**
 * Owns Agent sessions for the host.
 *
 * Each execution generation owns a separate session, session manager, native
 * session file, resolved model and tool scope. Independent sessions do not
 * require independent operating-system processes; session independence is not
 * filesystem, network or credential isolation.
 *
 * A viewer subscription is released on detach. A session is disposed when the
 * host shuts down, and when a replacement generation supersedes it: the old
 * session's listeners would otherwise keep receiving events for an execution
 * that moved on.
 */

import type { AgentSessionEvent, SessionManager } from "@earendil-works/pi-coding-agent";
import { normalizeSessionEvent, type NormalizedSessionEvent } from "./session-events.js";

export interface SessionLaunch {
  executionId: string;
  generation: string;
  cwd: string;
  agentDir: string;
  modelProfileRef: string;
  scopeRef: string;
  configurationRef: string;
  /** A retained session identity to continue from; the host resolves its file. */
  sourceSessionId?: string;
}

/** The subset of `AgentSession` the host depends on. */
export interface ControllableSession {
  readonly sessionId: string;
  readonly sessionFile: string | undefined;
  /**
   * The native history, which `SessionManager` owns.
   *
   * The host reads entries and appends through this manager rather than keeping
   * a parallel message array: assigning message arrays is not persistence.
   */
  readonly sessionManager: SessionManager;
  /** The tools this session can call, including the application's own. */
  getAllTools(): { name: string }[];
  subscribe(listener: (event: AgentSessionEvent) => void): () => void;
  prompt(text: string): Promise<void>;
  steer(text: string): Promise<void>;
  followUp(text: string): Promise<void>;
  abort(): Promise<void>;
  waitForIdle(): Promise<void>;
  dispose(): void;
}

/** Opens a session for a launch. Implementations resolve profile and resources. */
export interface SessionPort {
  open(launch: SessionLaunch): Promise<ControllableSession>;
}

export interface LaunchedSession {
  readonly executionId: string;
  readonly generation: string;
  readonly sessionId: string;
  readonly sessionFile: string | undefined;
  /** The native history, which a checkpoint position is read from. */
  readonly sessionManager: SessionManager;
  subscribe(listener: (event: NormalizedSessionEvent) => void): () => void;
  prompt(text: string): Promise<void>;
  steer(text: string): Promise<void>;
  followUp(text: string): Promise<void>;
  abort(): Promise<void>;
  waitForIdle(): Promise<void>;
}

interface LiveSession {
  launch: SessionLaunch;
  session: ControllableSession;
  unsubscribeUpstream: () => void;
  listeners: Set<(event: NormalizedSessionEvent) => void>;
}

export class SessionHost {
  readonly #port: SessionPort;
  readonly #live = new Map<string, LiveSession>();

  constructor(port: SessionPort) {
    this.#port = port;
  }

  isLive(executionId: string): boolean {
    return this.#live.has(executionId);
  }

  sessionFileOf(executionId: string): string | undefined {
    return this.#live.get(executionId)?.session.sessionFile;
  }

  /**
   * The native manager a live session's identity belongs to.
   *
   * Exposed for the prefix verifier, which has to check the file the session is
   * actually writing: a checkpoint that verified some other file would pass while the
   * one being resumed was truncated.
   */
  liveSessionManager(sessionId: string): SessionManager | undefined {
    for (const live of this.#live.values()) {
      if (live.session.sessionId === sessionId) return live.session.sessionManager;
    }
    return undefined;
  }

  /**
   * Opens a session for `launch` and installs its event normalization.
   *
   * A launch failure is reported to the caller; the host does not fall back to
   * another session or provider.
   */
  async launch(launch: SessionLaunch): Promise<LaunchedSession> {
    const session = await this.#port.open(launch);
    const listeners = new Set<(event: NormalizedSessionEvent) => void>();
    const identity = { executionId: launch.executionId, generation: launch.generation };
    const unsubscribeUpstream = session.subscribe((event) => {
      const normalized = normalizeSessionEvent(identity, event);
      for (const listener of listeners) listener(normalized);
    });

    // A replacement generation must not leave the previous session subscribed:
    // its listeners would keep receiving events for an execution that moved on.
    const previous = this.#live.get(launch.executionId);
    if (previous !== undefined) {
      previous.unsubscribeUpstream();
      previous.listeners.clear();
      previous.session.dispose();
    }

    this.#live.set(launch.executionId, { launch, session, unsubscribeUpstream, listeners });

    return {
      executionId: launch.executionId,
      generation: launch.generation,
      sessionId: session.sessionId,
      sessionFile: session.sessionFile,
      sessionManager: session.sessionManager,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      prompt: (text) => session.prompt(text),
      steer: (text) => session.steer(text),
      followUp: (text) => session.followUp(text),
      abort: () => session.abort(),
      waitForIdle: () => session.waitForIdle(),
    };
  }

  /**
   * Host lifecycle cleanup: cancels in-flight work, then disposes every live
   * session. A viewer detach never reaches this path.
   */
  async shutdown(): Promise<void> {
    const live = [...this.#live.values()];
    this.#live.clear();
    for (const entry of live) {
      entry.unsubscribeUpstream();
      entry.listeners.clear();
      await entry.session.abort().catch(() => undefined);
      entry.session.dispose();
    }
  }
}
