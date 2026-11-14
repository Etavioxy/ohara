import { describe, expect, it } from "vitest";
import { ScenarioHost } from "../../../src/scenarios/scenario-host.js";

describe("factory-owned isolated scenario host", () => {
  it("enrolls a browser through ordinary pairing and drives actual recursive facts through the development surface", async () => {
    const host = await ScenarioHost.open({ packId: "recursive-work", seed: "fixed", port: 0 });
    try {
      // The enrollment URL remains inside the test, never a logged bearer value.
      const enrollment = new URL(host.workspaceUrl());
      const pairingToken = new URLSearchParams(enrollment.hash.slice(1)).get("pair");
      const paired = await fetch(`${host.origin}/auth/exchange`, {
        method: "POST", headers: { origin: host.origin, "content-type": "application/json" },
        body: JSON.stringify({ token: pairingToken }),
      });
      expect(paired.status).toBe(200);
      const session = await paired.json() as { token: string };
      const headers = { authorization: `Bearer ${session.token}`, origin: host.origin, "content-type": "application/json" };
      const response = await fetch(`${host.origin}/api/development/scenario`, {
        method: "POST", headers, body: JSON.stringify({ kind: "run_until", gate: "inspect-waiting" }),
      });
      expect(response.status).toBe(200);
      const state = await response.json() as { source: string; executionIds: Record<string, string>; position: number; epoch: string };
      expect(state.source).toBe("scripted-session");
      expect(state.position).toBe(5);
      expect(Object.keys(state.executionIds).sort()).toEqual(["alternatives", "evidence", "main", "verification"]);
      expect(JSON.stringify(state)).not.toMatch(/sessionLocator|dataRoot|nativePath/);
    } finally {
      await host.close();
    }
  }, 5_000);
});
