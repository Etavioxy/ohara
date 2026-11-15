import { describe, expect, it } from "vitest";
import { ScenarioHost } from "../../../src/scenarios/scenario-host.js";

async function enroll(host: ScenarioHost): Promise<Record<string, string>> {
  const enrollment = new URL(host.workspaceUrl());
  const pairingToken = new URLSearchParams(enrollment.hash.slice(1)).get("pair");
  const paired = await fetch(`${host.origin}/auth/exchange`, {
    method: "POST",
    headers: { origin: host.origin, "content-type": "application/json" },
    body: JSON.stringify({ token: pairingToken }),
  });
  const session = (await paired.json()) as { token: string };
  return { authorization: `Bearer ${session.token}`, origin: host.origin, "content-type": "application/json" };
}

async function command(host: ScenarioHost, headers: Record<string, string>, body: unknown): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${host.origin}/api/development/scenario`, {
    method: "POST", headers, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

describe("the surface after the dataset is replaced", () => {
  it("serves the replacement, not the closed previous kernel", async () => {
    // The host's options are closures. If they capture the kernel that existed
    // when the host opened, every request after a load reads a closed kernel:
    // the surface answers, but with the dataset it was told to replace.
    const host = await ScenarioHost.open({ packId: "recursive-work", seed: "fixed", port: 0 });
    try {
      const headers = await enroll(host);
      await command(host, headers, { kind: "step" });

      const loaded = await command(host, headers, { kind: "load", packId: "daily-and-fork", seed: "other" });
      expect(loaded.status).toBe(200);

      const state = await fetch(`${host.origin}/api/development/scenario`, { headers });
      expect(await state.json()).toMatchObject({ scenarioId: "daily-and-fork", seed: "other", position: 0 });
    } finally {
      await host.close();
    }
  }, 15_000);

  it("keeps stepping the replacement after a reset", async () => {
    const host = await ScenarioHost.open({ packId: "recursive-work", seed: "fixed", port: 0 });
    try {
      const headers = await enroll(host);
      await command(host, headers, { kind: "step" });
      await command(host, headers, { kind: "reset" });

      const stepped = await command(host, headers, { kind: "step" });

      expect(stepped.status).toBe(200);
      expect(stepped.body).toMatchObject({ scenarioId: "recursive-work", position: 1 });
    } finally {
      await host.close();
    }
  }, 15_000);

  it("publishes the replacement's events over the socket", async () => {
    // The event wiring is installed per kernel. A replacement whose events are
    // never wired leaves the socket attached to a run that no longer advances.
    const host = await ScenarioHost.open({ packId: "recursive-work", seed: "fixed", port: 0 });
    try {
      const headers = await enroll(host);
      await command(host, headers, { kind: "load", packId: "daily-and-fork", seed: "other" });

      const { WebSocket } = await import("ws");
      const url = new URL("/api/observe", host.origin);
      url.protocol = "ws:";
      const ws = new WebSocket(url, { origin: host.origin });
      // Frames are read in order from a queue, so the test waits for the frame
      // it needs rather than for a duration.
      const queue: Record<string, unknown>[] = [];
      const waiting: ((frame: Record<string, unknown>) => void)[] = [];
      ws.on("message", (raw) => {
        const frame = JSON.parse(String(raw)) as Record<string, unknown>;
        const resolve = waiting.shift();
        if (resolve === undefined) queue.push(frame);
        else resolve(frame);
      });
      const nextFrame = (): Promise<Record<string, unknown>> => {
        const frame = queue.shift();
        if (frame !== undefined) return Promise.resolve(frame);
        return new Promise((resolve) => waiting.push(resolve));
      };
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });

      const token = headers["authorization"]!.slice("Bearer ".length);
      ws.send(JSON.stringify({ type: "authenticate", token }));
      expect((await nextFrame())["type"]).toBe("authenticated");
      ws.send(JSON.stringify({ type: "attach", requestId: "a", runId: host.kernel.runId }));
      expect((await nextFrame())["type"]).toBe("snapshot");
      expect((await nextFrame())["type"]).toBe("caught_up");

      // The pack opens on a gate, so the first step records a blocked position
      // rather than an event. Releasing it and stepping twice lets the run
      // record a native entry, which is what the socket publishes.
      await command(host, headers, { kind: "release", gate: "start-daily" });
      await command(host, headers, { kind: "step" });
      await command(host, headers, { kind: "step" });

      expect((await nextFrame())["type"]).toBe("event");
      ws.close();
    } finally {
      await host.close();
    }
  }, 15_000);
});

describe("a stop submitted over the host surface settles", () => {
  it("reaches stopped through the control route, not only through a direct call", async () => {
    // The settlement exists, but a stop accepted over the HTTP surface has to
    // reach it: a capability only a test calls is not a capability the product
    // has.
    const host = await ScenarioHost.open({ packId: "recursive-work", seed: "fixed", port: 0 });
    try {
      const headers = await enroll(host);
      await command(host, headers, { kind: "run_until", gate: "inspect-waiting" });
      const runId = host.kernel.runId;
      const revision = host.kernel.control.revisionOf(runId)!;

      const accepted = await fetch(`${host.origin}/api/requests`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          requestId: "stop-over-http",
          expectedRevision: revision,
          action: { kind: "stop", executionId: runId },
        }),
      });
      expect(accepted.status).toBe(202);

      // The host settles the stop itself: a caller that had to settle it would
      // be doing the host's work, and a real client never calls it. The
      // settlement is a promise the host owns, so the test awaits it rather
      // than polling for the state to change.
      await host.settled(runId);

      expect(host.kernel.control.stateOf(runId)).toBe("stopped");
    } finally {
      await host.close();
    }
  }, 20_000);

  it("refuses to report a settlement for a stop it never accepted", async () => {
    // Awaiting nothing would resolve immediately and let a caller conclude the
    // stop had settled when nothing had run.
    const host = await ScenarioHost.open({ packId: "recursive-work", seed: "fixed", port: 0 });
    try {
      await enroll(host);
      await expect(host.settled(host.kernel.runId)).rejects.toThrow("scenario_stop_not_accepted");
    } finally {
      await host.close();
    }
  }, 15_000);

  it("does not report a completed execution as a settled stop", async () => {
    // `completed` is terminal, but it is not the settlement of a stop this host
    // accepted. Reporting it as one would answer a question the caller did not
    // ask, and a caller waiting for a stop would proceed as though one happened.
    const host = await ScenarioHost.open({ packId: "recursive-work", seed: "fixed", port: 0 });
    try {
      const headers = await enroll(host);
      const runId = host.kernel.runId;
      await command(host, headers, { kind: "run_until", gate: "inspect-waiting" });
      await command(host, headers, { kind: "release", gate: "inspect-waiting" });
      await command(host, headers, { kind: "run_until", gate: "open-report" });
      await command(host, headers, { kind: "release", gate: "open-report" });
      await command(host, headers, { kind: "step" });
      await command(host, headers, { kind: "step" });
      expect(host.kernel.control.stateOf(runId)).toBe("completed");

      await expect(host.settled(runId)).rejects.toThrow("scenario_stop_not_accepted");
    } finally {
      await host.close();
    }
  }, 20_000);
});
