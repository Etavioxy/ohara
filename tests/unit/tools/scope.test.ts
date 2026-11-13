import { describe, expect, it } from "vitest";
import { resolveScope, ScopeError } from "../../../src/tools/scope.js";

const caller = {
  id: "scope-main",
  principalId: "user-1",
  toolNames: ["read", "bash", "alias"],
  commandPaths: ["finance/tax/*", "work/design/client-a/pdfcpu"],
  resources: [
    { id: "memory:notes", actions: ["read" as const, "write" as const] },
    { id: "probe:visa", actions: ["read" as const] },
  ],
  mayInvoke: true,
  messageRecipientIds: ["agent-2"],
  presentationRecipientIds: [],
};

describe("resolveScope", () => {
  it("narrows tool names to the caller's set", () => {
    const effective = resolveScope(caller, { toolNames: ["read"] });

    expect(effective.toolNames).toEqual(["read"]);
  });

  it("rejects a child asking for a tool the caller does not have", () => {
    expect(() => resolveScope(caller, { toolNames: ["write"] })).toThrow(ScopeError);
  });

  it("narrows command paths to the caller's grants", () => {
    const effective = resolveScope(caller, { commandPaths: ["finance/tax/e-tax"] });

    expect(effective.commandPaths).toEqual(["finance/tax/e-tax"]);
  });

  it("rejects a command path outside the caller's grants", () => {
    expect(() => resolveScope(caller, { commandPaths: ["work/design/client-a/inkscape"] })).toThrow(ScopeError);
  });

  it("narrows resource actions but never widens them", () => {
    const effective = resolveScope(caller, {
      resources: [{ id: "memory:notes", actions: ["read"] }],
    });

    expect(effective.resources).toEqual([{ id: "memory:notes", actions: ["read"] }]);
    expect(() =>
      resolveScope(caller, { resources: [{ id: "probe:visa", actions: ["write"] }] }),
    ).toThrow(ScopeError);
  });

  it("rejects a resource the caller cannot reach at all", () => {
    expect(() => resolveScope(caller, { resources: [{ id: "memory:secret", actions: ["read"] }] })).toThrow(ScopeError);
  });

  it("does not let a child grant itself invocation", () => {
    expect(() => resolveScope({ ...caller, mayInvoke: false }, { mayInvoke: true })).toThrow(ScopeError);
  });

  it("narrows message recipients", () => {
    const effective = resolveScope(caller, { messageRecipientIds: ["agent-2"] });

    expect(effective.messageRecipientIds).toEqual(["agent-2"]);
    expect(() => resolveScope(caller, { messageRecipientIds: ["agent-3"] })).toThrow(ScopeError);
  });

  it("keeps the caller's scope when the child requests nothing", () => {
    const effective = resolveScope(caller, {});

    expect(effective.toolNames).toEqual(caller.toolNames);
    expect(effective.commandPaths).toEqual(caller.commandPaths);
  });
});
