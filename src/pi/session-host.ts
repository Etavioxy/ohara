/**
 * Owns Agent sessions for the host.
 *
 * Each execution generation owns a separate session, session manager, native
 * session file, resolved model and tool scope. Independent sessions do not
 * require independent operating-system processes; session independence is not
 * filesystem, network or credential isolation.
 *
 * A viewer subscription is released on detach; only host shutdown disposes a
 * session.
 */

import { normalizeSessionEvent, type NormalizedSessionEvent, type UpstreamSessionEvent } from "./session-events.js";

export interface SessionLaunch {
  executionId: string;
  generation: string;
  cwd: string;
  agentDir: string;
  modelProfileRef: string;
  scopeRef: string;
  configurationRef: string;
  sourceSessionPath?: string;
}

/** The subset of `AgentSession` the host depends on. */
export interface ControllableSession {
  readonly sessionId: string;
  readonly sessionFile: string | undefined;
  subscribe(listener: (event: UpstreamSessionEvent) => void): () => void;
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

    this.#live.set(launch.executionId, { launch, session, unsubscribeUpstream, listeners });

    return {
      executionId: launch.executionId,
      generation: launch.generation,
      sessionId: session.sessionId,
      sessionFile: session.sessionFile,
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

  /** Host lifecycle cleanup: cancels and disposes every live session. */
  async shutdown(): Promise<void> {
    const live = [...this.#live.values()];
    this.#live.clear();
    for (const entry of live) {
      entry.unsubscribeUpstream();
      entry.listeners.clear();
      entry.session.dispose();
    }
  }
}
