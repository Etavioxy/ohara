import { describe, expect, it } from "vitest";
import {
  SessionHost,
  type ControllableSession,
  type SessionLaunch,
  type SessionPort,
} from "../../../src/pi/session-host.js";
import type { NormalizedSessionEvent, UpstreamSessionEvent } from "../../../src/pi/session-events.js";

const launch: SessionLaunch = {
  executionId: "execution-1",
  generation: "1",
  cwd: "/tmp/work",
  agentDir: "/tmp/agent",
  modelProfileRef: "ohara://configuration/profile-main?revision=3",
  scopeRef: "ohara://scope/main?revision=1",
  configurationRef: "ohara://configuration/runtime?revision=2",
};

class FakeSession implements ControllableSession {
  readonly sessionId = "session-1";
  readonly sessionFile = "/tmp/sessions/session-1.jsonl";
  readonly calls: string[] = [];
  disposed = false;
  private listeners = new Set<(event: UpstreamSessionEvent) => void>();

  subscribe(listener: (event: UpstreamSessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(event: UpstreamSessionEvent): void {
    for (const listener of this.listeners) listener(event);
  }
  async prompt(text: string): Promise<void> {
    this.calls.push(`prompt:${text}`);
  }
  async steer(text: string): Promise<void> {
    this.calls.push(`steer:${text}`);
  }
  async followUp(text: string): Promise<void> {
    this.calls.push(`followUp:${text}`);
  }
  async abort(): Promise<void> {
    this.calls.push("abort");
  }
  async waitForIdle(): Promise<void> {
    this.calls.push("waitForIdle");
  }
  dispose(): void {
    this.disposed = true;
  }
}

function hostWith(session: FakeSession): { host: SessionHost; port: SessionPort } {
  const port: SessionPort = {
    async open() {
      return session;
    },
  };
  return { host: new SessionHost(port), port };
}

describe("SessionHost", () => {
  it("normalizes events with execution and generation identity", async () => {
    const session = new FakeSession();
    const { host } = hostWith(session);
    const launched = await host.launch(launch);
    const seen: NormalizedSessionEvent[] = [];
    launched.subscribe((event) => seen.push(event));

    session.emit({ type: "message_end", message: { role: "assistant", content: [] } });

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ executionId: "execution-1", generation: "1", kind: "message_end" });
  });

  it("treats agent_settled as the terminal signal and agent_end as not terminal", async () => {
    const session = new FakeSession();
    const { host } = hostWith(session);
    const launched = await host.launch(launch);
    const seen: NormalizedSessionEvent[] = [];
    launched.subscribe((event) => seen.push(event));

    session.emit({ type: "agent_end", messages: [], willRetry: false });
    session.emit({ type: "agent_settled", aborted: false });

    expect(seen.map((event) => event.kind)).toEqual(["agent_end", "settled"]);
    expect(seen.filter((event) => event.kind === "settled")).toHaveLength(1);
  });

  it("does not treat agent_end with willRetry as settled", async () => {
    const session = new FakeSession();
    const { host } = hostWith(session);
    const launched = await host.launch(launch);
    const seen: NormalizedSessionEvent[] = [];
    launched.subscribe((event) => seen.push(event));

    session.emit({ type: "agent_end", messages: [], willRetry: true });

    expect(seen.some((event) => event.kind === "settled")).toBe(false);
  });

  it("releases only the viewer subscription on unsubscribe, not the session", async () => {
    const session = new FakeSession();
    const { host } = hostWith(session);
    const launched = await host.launch(launch);
    const unsubscribe = launched.subscribe(() => {});

    unsubscribe();

    expect(session.disposed).toBe(false);
    expect(host.isLive("execution-1")).toBe(true);
  });

  it("disposes the session only on host shutdown", async () => {
    const session = new FakeSession();
    const { host } = hostWith(session);
    await host.launch(launch);

    await host.shutdown();

    expect(session.disposed).toBe(true);
    expect(host.isLive("execution-1")).toBe(false);
  });

  it("gives a replacement generation fresh subscriptions", async () => {
    const first = new FakeSession();
    const second = new FakeSession();
    const sessions = [first, second];
    const port: SessionPort = {
      async open() {
        return sessions.shift()!;
      },
    };
    const host = new SessionHost(port);

    const launchedFirst = await host.launch(launch);
    const firstSeen: NormalizedSessionEvent[] = [];
    launchedFirst.subscribe((event) => firstSeen.push(event));

    const launchedSecond = await host.launch({ ...launch, generation: "2" });
    const secondSeen: NormalizedSessionEvent[] = [];
    launchedSecond.subscribe((event) => secondSeen.push(event));

    first.emit({ type: "agent_settled", aborted: false });

    expect(firstSeen).toHaveLength(1);
    expect(secondSeen).toHaveLength(0);
  });

  it("reports a launch failure instead of falling back to another session", async () => {
    const port: SessionPort = {
      async open() {
        throw new Error("profile unresolvable");
      },
    };
    const host = new SessionHost(port);

    await expect(host.launch(launch)).rejects.toThrow("profile unresolvable");
    expect(host.isLive("execution-1")).toBe(false);
  });
});
