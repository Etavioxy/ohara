import { expect, it } from "vitest";
import { reportVerifyOnly } from "../../../src/cli/onboarding-session.js";
import { createStyle } from "../../../src/cli/terminal-style.js";

/** A terminal the report writes into, so the assertions read what a person would see. */
function terminal(): { output: { write(chunk: string): void }; written(): string } {
  let written = "";
  return {
    output: { write(chunk: string) { written += chunk; } },
    written: () => written,
  };
}

it("prints the outcome as text when stdout is a terminal", () => {
  const fake = terminal();
  reportVerifyOnly({
    terminal: fake as never,
    style: createStyle({ colour: false }),
    report: { profileId: "deepseek", model: "deepseek-flash", outcome: "succeeded", latencyMs: 989 },
    dataRoot: "/tmp/ohara-fixture",
    provider: "deepseek",
  });

  const drawn = fake.written();
  expect(drawn).toContain("Connected");
  expect(drawn).toContain("deepseek / deepseek-flash");
  // `docs/run-lifecycle.md` §Output mode: a terminal reader gets text, so no object appears here.
  expect(drawn).not.toContain('"outcome"');
  expect(drawn).not.toContain("{");
});

it("names the provider's own error and what to run next", () => {
  const fake = terminal();
  reportVerifyOnly({
    terminal: fake as never,
    style: createStyle({ colour: false }),
    report: {
      profileId: "deepseek",
      model: "deepseek-flash",
      outcome: "failed",
      latencyMs: 1200,
      error: { code: "verification_failed", message: "401: invalid api key" },
      nextCommand: "ohara onboard --verify-only",
    },
    dataRoot: "/tmp/ohara-fixture",
    provider: "deepseek",
  });

  const drawn = fake.written();
  expect(drawn).toContain("Not connected");
  expect(drawn).toContain("401: invalid api key");
  expect(drawn).toContain("ohara onboard --verify-only");
  expect(drawn).not.toContain('"outcome"');
});
