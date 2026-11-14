import { describe, expect, it } from "vitest";
import { parseScenarioDevelopmentCommand } from "../../../src/scenarios/development-protocol.js";

describe("local scenario control command boundary", () => {
  it.each([
    { kind: "step" }, { kind: "reset" }, { kind: "run_until", gate: "inspect-waiting" },
    { kind: "release", gate: "inspect-waiting" }, { kind: "load", packId: "recursive-work", seed: "fixed" },
  ])("accepts the closed command shape $kind", (command) => {
    expect(parseScenarioDevelopmentCommand(command)).toEqual(command);
  });

  it.each([
    null, [], {}, { kind: "evaluate", code: "arbitrary-code" }, { kind: "reset", root: "/private/data" },
    { kind: "step", actor: "someone-else" }, { kind: "release", gate: "" }, { kind: "run_until", gate: 2 },
    { kind: "load", packId: "recursive-work", seed: "" },
    { kind: "load", packId: "recursive-work", seed: "fixed", providerKey: "not-accepted" },
  ])("rejects malformed commands and escape-hatch properties %#", (command) => {
    expect(parseScenarioDevelopmentCommand(command)).toBeUndefined();
  });
});
