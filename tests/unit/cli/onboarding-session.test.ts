import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runOnboardingSession, type SessionTerminal } from "../../../src/cli/onboarding-session.js";
import { OnboardingService } from "../../../src/cli/onboarding.js";
import { seedConfiguration } from "../../../src/host/configuration-file.js";
import { createStyle } from "../../../src/cli/terminal-style.js";
import { profileSectionLines } from "../../support/configuration-documents.js";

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
  await writeFile(path, text.replace("[pi]", `${profileSectionLines().join("\n")}\n[pi]`), "utf8");
}

describe("the interactive session", () => {
  it("asks the provider as a list read from the catalog, with the position shown", async () => {
    const dataRoot = await root();
    await configured(dataRoot);
    const fake = terminal();

    const run = session(dataRoot, fake);
    // §The library: the list of declared profiles comes first, and then the question about what this run
    // does. A document that already holds a profile is not one asking to be overwritten.
    await fake.until("What should this run do?");
    // A bare Enter takes the first row, which is "Add a profile": a fresh run came here to write one.
    fake.send("\r");
    await fake.until("Choose a provider:");

    // §Flow: "Step N of 6" is how much is left, which is what a person returning after an interruption wants.
    expect(fake.written()).toContain("Step 3 of 7");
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
    await fake.until("What should this run do?");
    fake.send("\r");
    await fake.until("Choose a provider:");
    for (const character of "anthropic") fake.send(character);
    await fake.until("anthropic");
    fake.send("\r");
    await fake.until("How do you want to authenticate?");

    // Anthropic declares both, and the sign-in comes first: "a subscription holder has no key to paste".
    const drawn = fake.written();
    expect(drawn).toContain("Step 4 of 7");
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
    await fake.until("What should this run do?");
    fake.send("\r");
    await fake.until("Choose a provider:");
    for (const character of "amazon") fake.send(character);
    await fake.until("Amazon Bedrock");
    fake.send("\r");
    await fake.until("Paste the key:");

    // amazon-bedrock declares `apiKey` alone, so there is no choice: the step states the way and reads the key.
    // A choice with one answer reads as a decision the person has to make, and is not one.
    const drawn = fake.written();
    expect(drawn).toContain("Step 4 of 7");
    expect(drawn).toContain("Paste an API key");
    expect(drawn).not.toContain("How do you want to authenticate?");

    fake.send("\u0003");
    await run.catch(() => undefined);
  });

  it("lists what the document holds rather than asking to replace it", async () => {
    const dataRoot = await root();
    await configured(dataRoot);
    const fake = terminal();

    // §The library: "a document holding a profile is not a document asking to be overwritten: a person
    // with three providers configured opens this command to add a fourth."
    const run = session(dataRoot, fake);
    await fake.until("What should this run do?");

    const drawn = fake.written();
    // §Flow lists seven steps and puts the library second: "1. data-root ... 2. library ... 3. provider".
    // The position is asserted here rather than against `ONBOARDING_STEPS`, because what the contract
    // promises is the order the run presents, and a constant compared to a literal proves only that the
    // literal was typed twice.
    expect(drawn).toContain("Step 2 of 7");
    expect(drawn).toContain("Profiles");
    // The row the reader decides from: the id and the pair it names. §Which profile a launch resolves makes
    // the name the launch's own input, so the list marks no row as preferred — a `selected` badge would be
    // the document-level selection this contract removed.
    expect(drawn).toContain("default");
    expect(drawn).toContain("anthropic / claude-sonnet-4-5");
    expect(drawn).not.toContain("selected");
    // The question that replaces "Replace it? [y/N]": this run says what it does to the list.
    expect(drawn).toContain("Add a profile");
    expect(drawn).not.toContain("Replace it?");

    // Down to "Finish here", which reports what is written and writes nothing.
    fake.send("\u001b[B");
    fake.send("\u001b[B");
    fake.send("\u001b[B");
    fake.send("\u001b[B");
    fake.send("\r");
    const report = await run as { outcome: string };
    // `not_verified`, because finishing here sent no call: §Verification reserves success for a
    // completion that actually succeeded.
    expect(report.outcome).toBe("not_verified");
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
    await fake.until("What should this run do?");

    // §The library: "A profile whose model the catalog no longer serves is marked not launchable rather
    // than called a broken document." The marker is what turns a launch that fails at startup into a row
    // the reader can repair before they leave.
    expect(fake.written()).toContain("anthropic / claude-sonnet-4");
    expect(fake.written()).toContain("not launchable");
    // The repair is offered, not taken: `Change a profile` is the row that reaches it, and a run that
    // rewrote the model on the reader's behalf would be the overwrite the library exists to prevent.
    expect(fake.written()).toContain("Change a profile");

    fake.send("\u0003");
    await run.catch(() => undefined);
  });

  it("reports cancellation instead of claiming success", async () => {
    const dataRoot = await root();
    await configured(dataRoot);
    const fake = terminal();

    const run = session(dataRoot, fake);
    await fake.until("What should this run do?");
    fake.send("\r");
    await fake.until("Choose a provider:");
    // Ctrl+C on the provider list.
    fake.send("\u0003");

    expect(await run).toMatchObject({ outcome: "failed", error: { code: "cancelled" } });
    expect(fake.written()).toContain("Stopped at Provider");
  });

  it("prints a report rather than the object a redirected run prints", async () => {
    const dataRoot = await root();
    // No seed: a data root with a profile already would put a row in the library rather than the
    // "no profile yet" line every fresh run starts from.
    const fake = terminal();

    const run = session(dataRoot, fake, async () => {
      throw new Error("invalid_api_key: the provider rejected the credential");
    });
    // An empty document reaches the provider step without a question about profiles: §The library — the
    // list comes first so the reader sees what exists, and nothing exists yet.
    await fake.until("What should this run do?");
    fake.send("\r");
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
    // The retry is the check, which reports the same failure without re-entering the flow.
    expect(drawn).toContain("ohara onboard");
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
    // An empty document reaches the provider step without a question about profiles: §The library — "the
    // list comes first so the reader sees what exists", and nothing exists yet.
    await fake.until("What should this run do?");
    fake.send("\r");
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

describe("changing one field", () => {
  it("says the field was written when the call it makes afterwards fails", async () => {
    const dataRoot = await root();
    await configured(dataRoot);
    const fake = terminal();

    const run = session(dataRoot, fake, async () => {
      throw new Error("invalid_api_key: the provider rejected the credential");
    });
    await fake.until("What should this run do?");
    // "Change a profile" is the second row of six when a profile exists.
    fake.send("\u001b[B");
    fake.send("\r");
    await fake.until("Which profile to change?");
    fake.send("\r");
    await fake.until("What to change in");
    // The product model's `change-fields` lists provider, model, credential, then the name, so the model is
    // the second row and a run that means the model has to move to it.
    fake.send("\u001b[B");
    fake.send("\r");
    await fake.until("Choose a model:");
    fake.send("\r");

    await run;
    // `docs/onboarding.md` §What it writes makes the write and the verification two acts: "A change of one
    // field rewrites that field and nothing else", and §Verification keeps the configuration on a failed
    // call. Reporting this as "Not written" would tell the reader their change did not take.
    expect(fake.written()).toContain("is written with the new");
    expect(fake.written()).not.toContain("Not written");
    // The field really is in the file, which is the fact the sentence reports.
    const text = await readFile(join(dataRoot, "config.toml"), "utf8");
    expect(text).toContain('model = "claude-sonnet-4-5"');
  });
});

/**
 * `docs/onboarding.md` §What it writes: "The profile id is the one the run composes from the provider and the
 * model, and the user may replace it. A composed id that another profile already holds is not silently
 * suffixed: the run asks for a name instead, because a suffix states a relationship between two profiles
 * that nobody chose."
 */
describe("naming the profile a run writes", () => {
  /** Types the provider, key and model an add run asks for, stopping where the name is decided. */
  async function answerAddUntilVerification(
    fake: ReturnType<typeof terminal>,
    dataRoot: string,
  ): Promise<void> {
    await fake.until("What should this run do?");
    fake.send("\r");
    await fake.until("Choose a provider:");
    for (const character of "anthropic") fake.send(character);
    fake.send("\r");
    await fake.until("How do you want to authenticate?");
    for (const character of "paste") fake.send(character);
    fake.send("\r");
    await fake.until("Paste the key:");
    fake.send("sk-value\r");
    await fake.until("Choose a model:");
    for (const character of "claude-sonnet-4-5") fake.send(character);
    fake.send("\r");
    void dataRoot;
  }

  it("does not ask for a name the document does not already hold", async () => {
    // A first profile has no collision, and the composed id is the answer. A question whose default is
    // right for everyone who has not been here before is a keystroke spent saying "yes" to it.
    const dataRoot = await root();
    const fake = terminal();
    const run = session(dataRoot, fake);
    await answerAddUntilVerification(fake, dataRoot);

    await run;
    expect(fake.written()).not.toContain("Name this profile:");
    expect(await readFile(join(dataRoot, "config.toml"), "utf8"))
      .toContain("[profiles.anthropic-claude-sonnet-4-5]");
  });

  /** Rewrites the seeded section to the id an `anthropic/claude-sonnet-4-5` run would compose. */
  async function seedTakenId(dataRoot: string): Promise<void> {
    const path = join(dataRoot, "config.toml");
    const seeded = await readFile(path, "utf8");
    const taken = seeded
      .replace("[profiles.default]", "[profiles.anthropic-claude-sonnet-4-5]")
      .replace('selected_profile = "default"', 'selected_profile = "anthropic-claude-sonnet-4-5"');
    // Asserted rather than assumed: a case whose fixture silently failed to create the collision would
    // ask no question, wait forever, and fail for a reason that has nothing to do with the rule it checks.
    expect(taken).toContain("[profiles.anthropic-claude-sonnet-4-5]");
    await writeFile(path, taken, "utf8");
  }

  it("asks for one when the composed id is taken, and writes the answer", async () => {
    const dataRoot = await root();
    // The document already holds the id this run would compose: `SERVED_PROFILE` is the pair the run picks.
    await configured(dataRoot);
    await seedTakenId(dataRoot);
    const fake = terminal();
    const run = session(dataRoot, fake);
    await answerAddUntilVerification(fake, dataRoot);

    await fake.until("Name this profile:");
    for (const character of "work") fake.send(character);
    fake.send("\r");

    await run;
    const text = await readFile(join(dataRoot, "config.toml"), "utf8");
    expect(text).toContain("[profiles.work]");
    // And no numbered copy: the suffix was never written, which is the whole point of asking.
    expect(text).not.toContain("anthropic-claude-sonnet-4-5-2");
  });

  it("repeats the question rather than accepting a taken or malformed name", async () => {
    const dataRoot = await root();
    await configured(dataRoot);
    await seedTakenId(dataRoot);
    const fake = terminal();
    const run = session(dataRoot, fake);
    await answerAddUntilVerification(fake, dataRoot);

    await fake.until("Name this profile:");
    // A name the document's grammar refuses, then one another section already holds, then a usable one.
    for (const character of "Not Valid") fake.send(character);
    fake.send("\r");
    await fake.until("lowercase letters");
    for (const character of "anthropic-claude-sonnet-4-5") fake.send(character);
    fake.send("\r");
    await fake.until("is already a profile id in this document.");
    for (const character of "second") fake.send(character);
    fake.send("\r");

    await run;
    expect(await readFile(join(dataRoot, "config.toml"), "utf8")).toContain("[profiles.second]");
  });
});

/**
 * `docs/product-experience/cli/onboarding.md` `rename-input`: a malformed or duplicate id is answered where
 * the value was typed — `(stay-at rename-input)` — rather than ending the run.
 */
describe("a refused new name", () => {
  it("asks again instead of ending the run", async () => {
    const dataRoot = await root();
    await configured(dataRoot);
    // A second profile, so the rename has an id to collide with that is not the target's own: typing the
    // target's id is the "keep it" answer, which is a different branch of the same prompt.
    await writeFile(
      join(dataRoot, "config.toml"),
      (await readFile(join(dataRoot, "config.toml"), "utf8"))
        .replace("[profiles.default]", '[profiles.default]\n')
        .concat('\n[profiles.other]\nprovider = "anthropic"\nmodel = "claude-opus-4-5"\ncredential_ref = "ohara://credential/anthropic"\n'),
      "utf8",
    );
    const fake = terminal();

    const run = session(dataRoot, fake);
    await fake.until("What should this run do?");
    // "Rename a profile" is the third row when profiles exist.
    fake.send("\u001b[B");
    fake.send("\u001b[B");
    fake.send("\r");
    await fake.until("Which profile to rename?");
    // The rows are in document order, so the first row is the seeded profile.
    fake.send("\r");
    await fake.until("New name");
    // A name another section holds: the document refuses it, and the prompt has to survive the refusal.
    for (const character of "other") fake.send(character);
    fake.send("\r");
    await fake.until("is already a profile id in this document.");
    for (const character of "renamed") fake.send(character);
    fake.send("\r");

    await run;
    // The run reached the write rather than stopping at Profiles, which is what makes the second answer
    // count: a refusal that ended the run would have made the reader start over from the library.
    expect(await readFile(join(dataRoot, "config.toml"), "utf8")).toContain("[profiles.renamed]");
    expect(fake.written()).toContain("Renamed default to renamed.");
  });
});
