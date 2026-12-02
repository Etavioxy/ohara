import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runOnboardingSession, type SessionTerminal } from "../../../src/cli/onboarding-session.js";
import { OnboardingService } from "../../../src/cli/onboarding.js";
import { seedConfiguration } from "../../../src/host/configuration-file.js";
import { createStyle } from "../../../src/cli/terminal-style.js";
import { selectedProfileDocument } from "../../support/configuration-documents.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-session-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * A terminal the test types into, whose drawn output it collects.
 *
 * The session attaches its listener on the step it is asking about, so a test that types immediately writes
 * into nothing. `until` waits for the text the step is about to ask from rather than for a fixed delay: the
 * wait is for a fact, not for a duration.
 */
function terminal(): {
  terminal: SessionTerminal;
  written(): string;
  send(text: string): void;
  until(text: string): Promise<void>;
} {
  const listeners: ((chunk: Buffer) => void)[] = [];
  let written = "";
  const input = {
    isTTY: true,
    setRawMode(): void {},
    on(_event: "data", listener: (chunk: Buffer) => void): void {
      listeners.push(listener);
    },
    off(_event: "data", listener: (chunk: Buffer) => void): void {
      const index = listeners.indexOf(listener);
      if (index >= 0) listeners.splice(index, 1);
    },
    resume(): void {},
    pause(): void {},
  };
  return {
    terminal: {
      input,
      output: {
        write(chunk: string) {
          written += chunk;
        },
      },
    } as unknown as SessionTerminal,
    written: () => written,
    send(text: string): void {
      for (const listener of [...listeners]) listener(Buffer.from(text, "utf8"));
    },
    async until(text: string): Promise<void> {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        // The listener is what a key needs, and a frame is what the wait is for: both are checked, because a
        // step can draw its prompt before it starts reading.
        if (written.includes(text) && listeners.length > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      throw new Error(`timed out waiting for ${JSON.stringify(text)}; the terminal held: ${written.slice(-400)}`);
    },
  };
}

function session(
  dataRoot: string,
  fake: ReturnType<typeof terminal>,
  verify: () => Promise<void> = async () => undefined,
): Promise<unknown> {
  return runOnboardingSession({
    service: new OnboardingService({ dataRoot, environment: {}, verify }),
    terminal: fake.terminal,
    dataRoot,
    environment: {},
    style: createStyle({ colour: false }),
  });
}

/**
 * `docs/product-experience/cli/onboarding.md`: the provider and model steps are a list read from the catalog,
 * and `docs/onboarding.md` §Flow gives six steps with the position visible.
 *
 * These drive a fake terminal rather than calling the service, because the subject is the session: what it
 * asks, in what order, and what it prints. What it writes is `onboarding.test.ts`'s subject.
 */
/**
 * A data root that already holds a working, selected profile.
 *
 * The seed declares none — `docs/views/app-configuration.md` §Configuration file makes the fresh root
 * a document that selects nothing — so a case about the re-run question has to write the state it asks
 * about. Every value is one the catalog serves, so the case exercises the question rather than the
 * catalog.
 */
async function configured(dataRoot: string): Promise<void> {
  seedConfiguration(dataRoot);
  const path = join(dataRoot, "config.toml");
  const text = await readFile(path, "utf8");
  // Inserted above the first table the seed writes, which is where the document's own keys belong.
  await writeFile(path, text.replace("[pi]", `${selectedProfileDocument()}\n[pi]`), "utf8");
}

describe("the interactive session", () => {
  it("asks the provider as a list read from the catalog, with the position shown", async () => {
    const dataRoot = await root();
    await configured(dataRoot);
    const fake = terminal();

    const run = session(dataRoot, fake);
    // The document already selects a profile, so the run asks about replacing it before it asks
    // anything else.
    await fake.until("Replace it? [y/N]");
    fake.send("y\r");
    await fake.until("Choose a provider:");

    // §Flow: "Step N of 6" is how much is left, which is what a person returning after an interruption wants.
    expect(fake.written()).toContain("Step 2 of 6");
    // The list offers the catalog's own display name and a fact about the entry, because an id and a blank
    // line are not enough to choose between forty-three providers.
    expect(fake.written()).toContain("Anthropic");
    expect(fake.written()).toContain("models");
    // The data root is reported before anything is asked.
    expect(fake.written().indexOf(dataRoot)).toBeLessThan(fake.written().indexOf("Choose a provider"));

    fake.send("\u0003");
    await run.catch(() => undefined);
  });

  it("offers the sign-in first where the provider declares one", async () => {
    const dataRoot = await root();
    await configured(dataRoot);
    const fake = terminal();

    const run = session(dataRoot, fake);
    await fake.until("Replace it? [y/N]");
    fake.send("y\r");
    await fake.until("Choose a provider:");
    for (const character of "anthropic") fake.send(character);
    await fake.until("anthropic");
    fake.send("\r");
    await fake.until("How do you want to authenticate?");

    // Anthropic declares both, and the sign-in comes first: "a subscription holder has no key to paste".
    const drawn = fake.written();
    expect(drawn).toContain("Step 3 of 6");
    expect(drawn).toContain("Anthropic (Claude Pro/Max)");
    expect(drawn).toContain("Paste an API key");
    // The declaration's own label, not a name invented here.
    expect(drawn).not.toContain("browser");

    fake.send("\u0003");
    await run.catch(() => undefined);
  });

  it("does not ask a question with one declared answer", async () => {
    const dataRoot = await root();
    await configured(dataRoot);
    const fake = terminal();

    const run = session(dataRoot, fake);
    await fake.until("Replace it? [y/N]");
    fake.send("y\r");
    await fake.until("Choose a provider:");
    for (const character of "amazon") fake.send(character);
    await fake.until("Amazon Bedrock");
    fake.send("\r");
    await fake.until("Paste the key:");

    // amazon-bedrock declares `apiKey` alone, so there is no choice: the step states the way and reads the key.
    // A choice with one answer reads as a decision the person has to make, and is not one.
    const drawn = fake.written();
    expect(drawn).toContain("Step 3 of 6");
    expect(drawn).toContain("Paste an API key");
    expect(drawn).not.toContain("How do you want to authenticate?");

    fake.send("\u0003");
    await run.catch(() => undefined);
  });

  it("refuses to replace a working configuration until told to", async () => {
    const dataRoot = await root();
    await configured(dataRoot);
    const fake = terminal();

    // §Failure and recovery: "Existing profile | Shows the current value and asks before replacing."
    const run = session(dataRoot, fake);
    await fake.until("Replace it? [y/N]");

    expect(fake.written()).toContain("Already configured: anthropic / claude-sonnet-4-5");
    // Enter on the default answer means no: replacing a working configuration is what a re-running user is
    // most afraid of, so the safe answer is the one a bare Enter gives.
    fake.send("\r");
    const report = await run as { outcome: string };
    // Kept, and no verification was attempted: the run did not send a call the configuration did not need.
    expect(fake.written()).toContain("Kept the existing configuration");
    expect(report.outcome).toBe("failed");
    expect(fake.written()).toContain("ohara serve");
  });

  it("does not call a configuration already configured when its model no longer resolves", async () => {
    // `docs/onboarding.md` §Failure and recovery separates the two states: a profile that resolves is
    // "kept", and a name no provider serves is repaired at the model step. A configuration whose model
    // left the catalog is written but unlaunchable, so saying "Already configured" over it and then
    // recommending `ohara serve` sends the user to a command that fails, with no indication that
    // onboarding was where the wrong name stayed.
    const dataRoot = await root();
    await configured(dataRoot);
    // The model a previous run wrote, retired upstream since: still in the file, no longer served.
    const path = join(dataRoot, "config.toml");
    await writeFile(path, (await readFile(path, "utf8")).replace("claude-sonnet-4-5", "claude-sonnet-4"), "utf8");
    const fake = terminal();

    const run = session(dataRoot, fake);
    await fake.until("Resolve it?");

    expect(fake.written()).toContain("anthropic / claude-sonnet-4");
    // Named the repair rather than only the fault: the model step is where a name is chosen, and it is
    // the step `--verify-only` cannot reach.
    expect(fake.written()).toContain("no longer serves");
    expect(fake.written()).toContain("claude-sonnet-4-5");

    // Enter takes the repair, because keeping an unlaunchable profile is not the safe answer here: the
    // default is only "no" where the configuration actually works.
    fake.send("\r");
    await fake.until("Choose a provider:");
    fake.send("\u0003");
    await run.catch(() => undefined);
  });

  it("reports cancellation instead of claiming success", async () => {
    const dataRoot = await root();
    await configured(dataRoot);
    const fake = terminal();

    const run = session(dataRoot, fake);
    await fake.until("Replace it? [y/N]");
    fake.send("y\r");
    await fake.until("Choose a provider:");
    // Ctrl+C on the provider list.
    fake.send("\u0003");

    expect(await run).toMatchObject({ outcome: "failed", error: { code: "cancelled" } });
    expect(fake.written()).toContain("Stopped at Provider");
  });

  it("prints a report rather than the object a redirected run prints", async () => {
    const dataRoot = await root();
    // No seed: a data root with a profile already would take the replace question instead of the six steps.
    const fake = terminal();

    const run = session(dataRoot, fake, async () => {
      throw new Error("invalid_api_key: the provider rejected the credential");
    });
    await fake.until("Choose a provider:");
    for (const character of "anthropic") fake.send(character);
    await fake.until("anthropic");
    fake.send("\r");
    await fake.until("How do you want to authenticate?");
    // The sign-in is the first row where a provider declares one, so Enter alone would start a flow. Typing
    // the choice is also how a person would pick the second row without counting arrows.
    for (const character of "paste") fake.send(character);
    fake.send("\r");
    await fake.until("Paste the key:");
    fake.send("sk-test-value\r");
    await fake.until("Choose a model:");
    for (const character of "claude-sonnet-4-5") fake.send(character);
    fake.send("\r");

    await run;
    const drawn = fake.written();
    // §Verification: the profile stays written, and the run says which of two repairs to make.
    expect(drawn).toContain("Not connected");
    // The provider's own words, not the code: `invalid_api_key` is what a caller branches on and the message
    // is what the person reads. Printing the code here would tell them a token and not what happened.
    expect(drawn).toContain("the provider rejected the credential");
    expect(drawn).not.toContain("invalid_api_key");
    expect(drawn).toContain("Written");
    expect(drawn).toContain("ohara onboard --verify-only");
    // The object is what a redirected run prints; a person reading the terminal gets the report.
    expect(drawn).not.toContain('"outcome"');
    expect(drawn).not.toContain('"profileId"');
  });
});

/**
 * `docs/onboarding.md` §Credential: "Pasting a key reads without echo. An empty value fails the step; a value is
 * never echoed back, not even truncated."
 *
 * The session is where the person answers that question, so the check reads the bytes it wrote: a paste that
 * echoed would put the key in the transcript and in the scrollback above the answer.
 */
describe("the paste in the session", () => {
  it("writes the credential nowhere it can be read back", async () => {
    const dataRoot = await root();
    const fake = terminal();

    const run = session(dataRoot, fake);
    await fake.until("Choose a provider:");
    for (const character of "anthropic") fake.send(character);
    fake.send("\r");
    await fake.until("How do you want to authenticate?");
    // The sign-in is the first row where a provider declares one, so Enter alone would start a flow. Typing
    // the choice is also how a person would pick the second row without counting arrows.
    for (const character of "paste") fake.send(character);
    fake.send("\r");
    await fake.until("Paste the key:");
    fake.send("sk-secret-value\r");
    await fake.until("Choose a model:");
    for (const character of "claude-sonnet-4-5") fake.send(character);
    fake.send("\r");

    await run;
    expect(fake.written()).not.toContain("sk-secret-value");
    // The step reports only that it was stored.
    expect(fake.written()).toContain("Credential stored");
    // And the value is where the contract puts it.
    expect(await readFile(join(dataRoot, "secrets", "anthropic.secret"), "utf8")).toBe("sk-secret-value");
  });
});
