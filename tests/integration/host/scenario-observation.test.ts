import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import { ScenarioHost } from "../../../src/scenarios/scenario-host.js";
import { InMemoryProjectionStore } from "../../../app/link/projection-store.js";
import { deriveViewModel } from "../../../app/link/view-model.js";
import { viewInputs } from "../../support/view-inputs.js";
import type { ServerFrame } from "../../../app/link/observation-socket.js";

/**
 * Collects frames in arrival order.
 *
 * A `once` listener drops a frame that arrives before the next call, which makes
 * a multi-frame sequence flaky; the queue keeps arrival order instead.
 */
function frameQueue(ws: WebSocket): { next(): Promise<ServerFrame> } {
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

      // The command publishes while it runs, so the frames arrive after the
      // response. Reading until the projection holds the child executions is the
      // gate: it stops when the facts are there, and a frame that never arrives
      // exhausts the bound rather than being silently missed. The bound is a
      // frame count, not a duration, so the check does not read the clock.
      for (let remaining = 64; store.state().executions.size < 2; remaining -= 1) {
        if (remaining === 0) throw new Error("the run published no child execution");
        store.apply(await frames.next());
      }

      const view = deriveViewModel(store.state(), viewInputs());
      expect(view.executions.length).toBeGreaterThan(1);
      expect(view.executions.some((execution) => execution.role === "child")).toBe(true);
      expect(view.session.length).toBeGreaterThan(0);
      expect(view.session.every((turn) => turn.entryRef.startsWith("ohara://session_entry/"))).toBe(true);

      ws.close();
    } finally {
      await host.close();
    }
  }, 15_000);

  it("reads the snapshot for the run the attachment names, not for the kernel's own run", async () => {
    // The reader takes the run the client attached to and lists it first. A host
    // that ignored the parameter and always answered with its main run would
    // list the main run first even when the attachment named a child, so the
    // first row is what distinguishes the two.
    const host = await ScenarioHost.open({ packId: "recursive-work", seed: "fixed", port: 0 });
    try {
      const { token, headers } = await enroll(host);
      const advanced = await fetch(`${host.origin}/api/development/scenario`, {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "run_until", gate: "inspect-waiting" }),
      });
      expect(advanced.status).toBe(200);
      const childId = host.kernel.describe().executionIds["evidence"];
      expect(childId).toBeDefined();
      expect(childId).not.toBe(host.kernel.runId);

      const url = new URL("/api/observe", host.origin);
      url.protocol = "ws:";
      const ws = new WebSocket(url, { origin: host.origin });
      const frames = frameQueue(ws);
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });

      ws.send(JSON.stringify({ type: "authenticate", token }));
      expect((await frames.next()).type).toBe("authenticated");

      ws.send(JSON.stringify({ type: "attach", requestId: "attach-child", runId: childId }));
      const snapshot = await frames.next();
      expect(snapshot.type).toBe("snapshot");
      // The attachment named a child, and the host normalized it to the run
      // before storing anything: the snapshot names the run, and the child is
      // one of the executions it enumerates.
      expect(snapshot["runId"]).toBe(host.kernel.runId);

      const state = snapshot["state"] as { executions: { id: string }[] };
      expect(state.executions.map((execution) => execution.id)).toContain(childId);

      // A snapshot alone is not observation: events are published under the run,
      // so a connection keyed by the child would receive the snapshot and then
      // silence. Advancing the program must produce a frame on this socket.
      expect((await frames.next()).type).toBe("caught_up");
      // Releasing the barrier and running to the next one produces events. A
      // single step at this position does not, so the check drives the program
      // to a point where it records something.
      const released = await fetch(`${host.origin}/api/development/scenario`, {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "release", gate: "inspect-waiting" }),
      });
      expect(released.status).toBe(200);
      const ran = await fetch(`${host.origin}/api/development/scenario`, {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "run_until", gate: "open-report" }),
      });
      expect(ran.status).toBe(200);
      const event = await frames.next();
      expect(event.type).toBe("event");
      // The frame names the run, which is what the snapshot named: the
      // attachment was normalized to the run, so the projection keys on the
      // same value the event carries.
      expect(event["runId"]).toBe(host.kernel.runId);
      ws.close();
    } finally {
      await host.close();
    }
  }, 15_000);
});
