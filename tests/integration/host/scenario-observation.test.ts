import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import { ScenarioHost } from "../../../src/scenarios/scenario-host.js";
import { InMemoryProjectionStore } from "../../../app/link/projection-store.js";
import { deriveViewModel } from "../../../app/link/view-model.js";
import type { ServerFrame } from "../../../app/link/observation-socket.js";

/**
 * Collects frames in arrival order and lets a caller drain what has arrived.
 *
 * A `once` listener drops a frame that arrives before the next call, which makes
 * a multi-frame sequence flaky; the queue keeps arrival order instead. The
 * non-blocking drain is what lets the test read the frames a completed command
 * already produced without waiting for a duration.
 */
function frameQueue(ws: WebSocket): { next(): Promise<ServerFrame>; drain(): ServerFrame[] } {
  const queue: ServerFrame[] = [];
  const waiting: ((frame: ServerFrame) => void)[] = [];
  ws.on("message", (raw) => {
    const frame = JSON.parse(String(raw)) as ServerFrame;
    const resolve = waiting.shift();
    if (resolve === undefined) queue.push(frame);
    else resolve(frame);
  });
  return {
    next() {
      const frame = queue.shift();
      if (frame !== undefined) return Promise.resolve(frame);
      return new Promise<ServerFrame>((resolve) => waiting.push(resolve));
    },
    drain() {
      return queue.splice(0);
    },
  };
}

async function enroll(host: ScenarioHost): Promise<{ token: string; headers: Record<string, string> }> {
  const enrollment = new URL(host.workspaceUrl());
  const pairingToken = new URLSearchParams(enrollment.hash.slice(1)).get("pair");
  const paired = await fetch(`${host.origin}/auth/exchange`, {
    method: "POST",
    headers: { origin: host.origin, "content-type": "application/json" },
    body: JSON.stringify({ token: pairingToken }),
  });
  const session = (await paired.json()) as { token: string };
  return {
    token: session.token,
    headers: { authorization: `Bearer ${session.token}`, origin: host.origin, "content-type": "application/json" },
  };
}

describe("scripted scenario over the real transport and projection", () => {
  it("turns recorded scripted decisions into session rows through the ordinary socket", async () => {
    const host = await ScenarioHost.open({ packId: "recursive-work", seed: "fixed", port: 0 });
    try {
      const { token, headers } = await enroll(host);
      const url = new URL("/api/observe", host.origin);
      url.protocol = "ws:";
      const ws = new WebSocket(url, { origin: host.origin });
      const frames = frameQueue(ws);
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });

      const store = new InMemoryProjectionStore();
      ws.send(JSON.stringify({ type: "authenticate", token }));
      expect((await frames.next()).type).toBe("authenticated");

      ws.send(JSON.stringify({ type: "attach", requestId: "attach-1", runId: host.kernel.runId }));
      const snapshot = await frames.next();
      expect(snapshot.type).toBe("snapshot");
      store.apply(snapshot);
      // Attach ends with `caught_up`; the events this test cares about are
      // produced by the command below, not by attaching.
      expect((await frames.next()).type).toBe("caught_up");

      // The scenario advances through its own development surface; the socket is
      // the only path by which the resulting facts reach the projection.
      const advanced = await fetch(`${host.origin}/api/development/scenario`, {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "run_until", gate: "inspect-waiting" }),
      });
      expect(advanced.status).toBe(200);

      // The command publishes synchronously, so every frame it produced is
      // already queued; draining reads them without waiting for a duration.
      const produced = frames.drain();
      expect(produced.length).toBeGreaterThan(0);
      for (const frame of produced) store.apply(frame);

      const view = deriveViewModel(store.state());
      expect(view.executions.length).toBeGreaterThan(1);
      expect(view.executions.some((execution) => execution.role === "child")).toBe(true);
      expect(view.session.length).toBeGreaterThan(0);
      expect(view.session.every((turn) => turn.entryRef.startsWith("ohara://session_entry/"))).toBe(true);

      ws.close();
    } finally {
      await host.close();
    }
  }, 15_000);
});
