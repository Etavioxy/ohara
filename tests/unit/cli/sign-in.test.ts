import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { eventText, signInWith } from "../../../src/cli/sign-in.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-sign-in-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docs/onboarding.md` §Credential: "**Browser sign-in** runs the provider's own flow through
 * `Models.login` … the command does not construct an authorization URL, because a URL assembled from a guess
 * is a URL that leads nowhere."
 *
 * The rule has a measured cost when it is broken: the command kept a two-entry table of sign-in pages and
 * fell back to `https://<provider>.example/oauth/authorize`, which sent five of the nine OAuth-capable
 * providers to a hostname that does not exist. So the checks below are about where the URL comes from, not
 * about whether one is shown.
 */
describe("signing in through the provider's own flow", () => {
  it("shows the address the flow names, not one this repository composed", async () => {
    const dataRoot = await root();
    const shown: string[] = [];
    const asked: string[] = [];

    const outcome = await signInWith("anthropic", {
      dataRoot,
      environment: {},
      driver: {
        prompt: async (prompt) => {
          asked.push(prompt.message);
          // The flow's first question is which login method; the browser one is the first option. Answering
          // it is how this check reaches the `auth_url` event without a browser.
          return prompt.type === "select" ? prompt.options[0]!.id : "";
        },
        notify: (event) => {
          const text = eventText(event);
          if (text !== undefined) shown.push(text);
        },
      },
    });

    // The flow asked a question, so the driver's prompt is reached rather than bypassed.
    expect(asked.length).toBeGreaterThan(0);
    const url = shown.join("\n");
    expect(url).toContain("https://claude.ai/oauth/authorize");
    // The failure this replaced: a hostname built from the provider id.
    expect(url).not.toContain(".example/");
    // The attempt ends without a completion because nothing was typed at the manual-code prompt; that is
    // the flow's report, and it is reported rather than swallowed.
    expect(outcome.ok).toBe(false);
  });

  it("refuses a provider with no sign-in page, naming the provider rather than the missing method", async () => {
    const dataRoot = await root();

    const outcome = await signInWith("amazon-bedrock", {
      dataRoot,
      environment: {},
      driver: { prompt: async () => "", notify: () => undefined },
    });

    expect(outcome).toMatchObject({ ok: false, code: "provider_has_no_sign_in" });
    // The sentence is about the provider, because the reader was offered a choice it does not have.
    expect(outcome.ok === false ? outcome.message : "").toContain("API key");
  });

  it("refuses a provider the catalog does not carry", async () => {
    const dataRoot = await root();

    const outcome = await signInWith("in-house", {
      dataRoot,
      environment: {},
      driver: { prompt: async () => "", notify: () => undefined },
    });

    expect(outcome).toMatchObject({ ok: false, code: "provider_not_catalogued" });
  });

  it("writes nothing when the flow does not complete", async () => {
    const dataRoot = await root();

    await signInWith("anthropic", {
      dataRoot,
      environment: {},
      driver: {
        prompt: async (prompt) => (prompt.type === "select" ? prompt.options[0]!.id : ""),
        notify: () => undefined,
      },
    });

    // A half-finished sign-in must not leave a file the configuration could name: the flow persists only
    // once it has a credential.
    await expect(readFile(join(dataRoot, "secrets", "anthropic.secret"), "utf8")).rejects.toThrow();
  });
});

/**
 * What the person is told. A URL on its own line, because a wrapped one does not open; a device code with
 * the page to enter it, for the flow that is confirmed elsewhere.
 */
describe("the words one event becomes", () => {
  it("puts the address on its own line", () => {
    const text = eventText({ type: "auth_url", url: "https://example.test/authorize" });
    expect(text).toBe("Open this page to sign in:\n  https://example.test/authorize");
  });

  it("keeps the flow's own instruction above the address", () => {
    const text = eventText({
      type: "auth_url",
      url: "https://example.test/authorize",
      instructions: "Sign in with the account you already use",
    });
    expect(text).toBe("Sign in with the account you already use\n  https://example.test/authorize");
  });

  it("names the page and the code for a flow confirmed elsewhere", () => {
    const text = eventText({
      type: "device_code",
      userCode: "ABCD-1234",
      verificationUri: "https://example.test/device",
    });
    expect(text).toBe("Open https://example.test/device and enter the code ABCD-1234");
  });

  it("says nothing for a heartbeat", () => {
    // A progress message is the flow waiting on something the person cannot hurry; printing it fills the
    // terminal with lines that repeat the one before them.
    expect(eventText({ type: "progress", message: "Waiting for authorisation" })).toBeUndefined();
  });
});
