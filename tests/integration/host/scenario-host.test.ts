import { describe, expect, it } from "vitest";
import { ScenarioHost } from "../../../src/scenarios/scenario-host.js";

/**
 * An authenticated session against a fresh scenario host.
 *
 * The enrollment URL carries the pairing token in its fragment, so the token is read there and
 * exchanged like a browser does; nothing here mints a bearer the product would not.
 *
 * The host is closed on the setup path too. Everything after `open` is setup — the exchange can fail,
 * and a host nobody holds afterwards is a listening socket the rest of this file cannot close, which is
 * `docs/testing/AGENTS.md` §Fixtures own their resources. The caller's `finally` covers only what runs
 * after this returns.
 */
async function enrolled() {
  const host = await ScenarioHost.open({ packId: "recursive-work", seed: "fixed", port: 0 });
  try {
    const enrollment = new URL(host.workspaceUrl());
    const pairingToken = new URLSearchParams(enrollment.hash.slice(1)).get("pair");
    const paired = await fetch(`${host.origin}/auth/exchange`, {
      method: "POST", headers: { origin: host.origin, "content-type": "application/json" },
      body: JSON.stringify({ token: pairingToken }),
    });
    const session = await paired.json() as { token: string };
    const get = (path: string) => fetch(`${host.origin}${path}`, {
      headers: { authorization: `Bearer ${session.token}`, origin: host.origin },
    });
    return { host, get };
  } catch (error) {
    await host.close();
    throw error;
  }
}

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

/**
 * The endpoints an ordinary host serves, which a scenario host must therefore not omit.
 *
 * `docs/testing/agent-scenario-generator.md` §Developer surface: "An isolated scenario host
 * exposes the normal application endpoints and a local development controller." Configuration
 * and the two inputs are among them, and `docs/views/app-configuration.md` §Configuration file
 * makes the file and the placeholders one first-run act — so a scenario host serving neither
 * leaves the application reading a data root with nothing in it. The visible consequence is the
 * New Run dialog, which resolves no model profile and refuses every start: a fact about the
 * harness, reported as if it were a fact about the scenario.
 */
describe("the scenario host's own endpoints", () => {
  it("serves the configuration document it seeded, at the revision the hello reports", async () => {
    const { host, get } = await enrolled();
    try {
      const response = await get("/api/configuration");
      expect(response.status).toBe(200);
      const view = await response.json() as { revision: string; text: string; parseErrors: unknown[] };
      expect(view.parseErrors).toEqual([]);
      // The document the seeded data root carries: the defaults the panel opens on rather than one this
      // check invented. A scenario host declares and selects a profile, because a scripted run needs one
      // to launch and the compiled seed no longer supplies it — `docs/views/app-configuration.md`
      // §Configuration file makes the provider a fact about the instance. The assertion is on the
      // selection rather than on the section name, so a fixture cannot agree with a writer that named
      // a section nothing resolves.
      expect(view.text).toContain("[connection]");
      expect(view.text).toContain("selected_profile");
      expect(view.text).toContain("[profiles.");
      expect(view.revision).toMatch(/^sha256-[0-9a-f]{32}$/);

      const hello = await (await get("/api/host")).json() as { configurationRevision: string };
      expect(hello.configurationRevision).toBe(view.revision);
    } finally {
      await host.close();
    }
  }, 15_000);
});
