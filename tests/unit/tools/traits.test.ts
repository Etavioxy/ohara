import { describe, expect, it } from "vitest";
import { checkTraits, traitScopeOf, TraitError } from "../../../src/tools/traits.js";

const readOnly = { effects: ["read" as const], resourceClasses: ["filesystem"] };
const stateChanging = { effects: ["write" as const], resourceClasses: ["filesystem"] };

describe("checkTraits", () => {
  it("admits a read-only node in a read-only scope", () => {
    expect(() =>
      checkTraits({ traits: readOnly, scope: { admitsStateChanging: false, resourceClasses: ["filesystem"] } }),
    ).not.toThrow();
  });

  it("rejects a state-changing node in a read-only scope before invocation", () => {
    expect(() =>
      checkTraits({ traits: stateChanging, scope: { admitsStateChanging: false, resourceClasses: ["filesystem"] } }),
    ).toThrow(TraitError);
  });

  it("does not admit every command path merely because state-changing commands are allowed", () => {
    expect(() =>
      checkTraits({
        traits: { effects: ["write"], resourceClasses: ["credential"] },
        scope: { admitsStateChanging: true, resourceClasses: ["filesystem"] },
      }),
    ).toThrow(/resource class/);
  });

  it("treats an unrecognized resource class as granting nothing", () => {
    expect(() =>
      checkTraits({
        traits: { effects: ["read"], resourceClasses: ["quantum"] },
        scope: { admitsStateChanging: false, resourceClasses: ["filesystem"] },
      }),
    ).toThrow(TraitError);
  });

  it("rejects a node whose traits cannot be resolved rather than defaulting to read-only", () => {
    expect(() =>
      checkTraits({ traits: { effects: [], resourceClasses: [] }, scope: { admitsStateChanging: true, resourceClasses: [] } }),
    ).toThrow(/unavailable/);
  });

  it("does not treat a declared read effect as proof of read-only behaviour", () => {
    // The declaration narrows the scope; it never widens it.
    expect(() =>
      checkTraits({
        traits: { effects: ["read"], resourceClasses: ["filesystem"] },
        scope: { admitsStateChanging: false, resourceClasses: [] },
      }),
    ).toThrow(TraitError);
  });
});

describe("traitScopeOf", () => {
  it("admits state-changing commands only when the scope grants write", () => {
    const readOnly = traitScopeOf({ resources: [{ id: "filesystem", actions: ["read"] }] });
    const writable = traitScopeOf({ resources: [{ id: "filesystem", actions: ["read", "write"] }] });

    expect(readOnly.admitsStateChanging).toBe(false);
    expect(writable.admitsStateChanging).toBe(true);
  });

  it("carries the resource classes the scope grants", () => {
    const scope = traitScopeOf({
      resources: [
        { id: "filesystem", actions: ["read"] },
        { id: "network", actions: ["read"] },
      ],
    });

    expect(scope.resourceClasses).toEqual(["filesystem", "network"]);
  });

  it("produces a scope checkTraits accepts", () => {
    const scope = traitScopeOf({ resources: [{ id: "filesystem", actions: ["read"] }] });

    expect(() => checkTraits({ traits: readOnly, scope })).not.toThrow();
    expect(() => checkTraits({ traits: stateChanging, scope })).toThrow(TraitError);
  });
});
