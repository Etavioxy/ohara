import { describe, expect, it } from "vitest";
import { listScenarioPacks, loadScenarioPack, validateScenarioPack } from "../../../src/scenarios/feature-packs.js";
import { ScenarioPlayer } from "../../../src/scenarios/scenario-controller.js";

/**
 * The assertion kinds the contract defines.
 *
 * Listed here rather than derived from the type, because a type cannot be read
 * at runtime: the point of the check is that a claim names one of these, and a
 * typo in a fixture would otherwise pass as a valid check.
 */
const ASSERTION_KINDS = [
  "execution", "invocation", "probe", "memory", "workspace", "transport", "search", "timeline",
] as const;

const expectedPacks = [
  "daily-and-fork", "recursive-work", "failure-and-limits", "probe-reuse", "memory-and-editor",
  "workspace-continuity", "transport-and-access", "scale-and-mixed-text",
];

describe("designed scenario feature packs", () => {
  it("rejects a claim whose script action cannot be reached", () => {
    const pack = loadScenarioPack("daily-and-fork", { seed: "fixed" });
    pack.claims[0]!.action = { kind: "step", position: 99_999 };
    expect(() => validateScenarioPack(pack)).toThrow("scenario_unreachable_action");
  });

  it("does not let a difficult feature disappear by removing both its claim and covers entry", () => {
    const pack = loadScenarioPack("daily-and-fork", { seed: "fixed" });
    pack.claims.shift();
    pack.program.covers.shift();
    expect(() => validateScenarioPack(pack)).toThrow("scenario_missing_feature");
  });

  it("rejects a misspelled feature rather than silently accepting invented coverage", () => {
    const pack = loadScenarioPack("daily-and-fork", { seed: "fixed" });
    pack.claims[0]!.feature = "invented-feature";
    expect(() => validateScenarioPack(pack)).toThrow("scenario_unknown_feature");
  });

  it("keeps all agreed packs loadable with reachable actions and explicit observable checks", () => {
    expect(listScenarioPacks().map((pack) => pack.id)).toEqual(expectedPacks);
    for (const id of expectedPacks) {
      const pack = loadScenarioPack(id, { seed: "fixed" });
      expect(pack.program.id).toBe(id);
      expect(pack.program.seed).toBe("fixed");
      expect(pack.claims.map((claim) => claim.feature)).toEqual(pack.program.covers);
      expect(pack.claims.length).toBeGreaterThan(0);
      for (const claim of pack.claims) {
        expect(claim.contract).toMatch(/^docs\/(?:views\/)?[a-z-]+\.md#/);
        // The assertion kind must be one the contract defines, not merely a
        // non-empty string: a typo would otherwise pass as a valid check.
        expect(ASSERTION_KINDS).toContain(claim.assertion.kind);
        if (claim.action.kind === "step") {
          expect(pack.program.steps[claim.action.position]).toBeDefined();
        } else {
          expect(pack.program.steps).toContainEqual(expect.objectContaining({ kind: "await_input", gate: claim.action.gate }));
          // The command names the operator action the claim demonstrates, so it
          // must be a real command rather than any non-empty text.
          expect(claim.action.command).toMatch(/^[a-z][a-z_]*$/);
        }
      }
      expect(() => new ScenarioPlayer(pack.program, {
        maxSteps: 1_000,
        effects: { async apply() { return { status: "unsupported", code: "not_executed" }; }, async reset() {} },
      })).not.toThrow();
    }
  });
});
