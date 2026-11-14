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

describe("replacing the scenario dataset", () => {
  it("resets to the same pack without colliding on the host lease", async () => {
    // The replacement kernel opens the same data root, so the previous one must
    // release the lease first. Opening the next before closing the previous
    // makes every reset fail with "host lease is held".
    const host = await ScenarioHost.open({ packId: "recursive-work", seed: "fixed", port: 0 });
    try {
      const headers = await enroll(host);
      await command(host, headers, { kind: "step" });

      const reset = await command(host, headers, { kind: "reset" });

      expect(reset.status).toBe(200);
      expect(reset.body).toMatchObject({ source: "scripted-session", scenarioId: "recursive-work", position: 0 });
    } finally {
      await host.close();
    }
  }, 15_000);

  it("loads another pack and reports the pack it now serves", async () => {
    const host = await ScenarioHost.open({ packId: "recursive-work", seed: "fixed", port: 0 });
    try {
      const headers = await enroll(host);

      const loaded = await command(host, headers, { kind: "load", packId: "daily-and-fork", seed: "other" });

      expect(loaded.status).toBe(200);
      expect(loaded.body).toMatchObject({ scenarioId: "daily-and-fork", seed: "other", position: 0 });
    } finally {
      await host.close();
    }
  }, 15_000);

  it("keeps serving the previous dataset when the requested pack does not exist", async () => {
    // A failed load must not leave the host with no kernel at all.
    const host = await ScenarioHost.open({ packId: "recursive-work", seed: "fixed", port: 0 });
    try {
      const headers = await enroll(host);

      const failed = await command(host, headers, { kind: "load", packId: "absent-pack", seed: "x" });

      expect(failed.status).toBe(400);
      expect(failed.body).toMatchObject({ code: "scenario_unknown_pack" });
      const state = await fetch(`${host.origin}/api/development/scenario`, { headers });
      expect(await state.json()).toMatchObject({ scenarioId: "recursive-work" });
    } finally {
      await host.close();
    }
  }, 15_000);
});
