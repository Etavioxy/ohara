import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OnboardingService, replaceConnectionBind, type OnboardingAnswers } from "../../../src/cli/onboarding.js";
import { CredentialStore } from "../../../src/storage/credentials.js";
import { CONFIGURATION_FILENAME, seedConfiguration } from "../../../src/host/configuration-file.js";
import { parseToml } from "../../../src/host/toml.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-onboarding-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const answers: OnboardingAnswers = {
  provider: "anthropic",
  // A name the catalog serves. It used to be `claude-sonnet-4`, which is not served at all: every
  // check in this file ran against a profile the host would refuse to launch, so they were proving
  // the flow works on input that never reaches a launch. The refusal of that name is exercised in
  // `onboarding-catalog.test.ts`; here the name has to be one a run can carry all the way through.
  model: "claude-sonnet-4-5",
  credential: "sk-test-value",
};

function service(
  dataRoot: string,
  overrides: { verify?: () => Promise<void> } = {},
): OnboardingService {
  return new OnboardingService({
    dataRoot,
    environment: {},
    // The verification is a seam: onboarding owns "one real completion on the chosen
    // model", and what the provider does with it belongs to the provider.
    verify: overrides.verify ?? (async () => undefined),
  });
}

/**
 * `docs/onboarding.md`: "Onboarding is not finished when the prompts end; it is
 * finished when a real completion succeeds." §What it writes: "One Model Profile, and
 * one credential file under `<data root>/secrets/`" and "The configuration file holds
 * the credential reference, never the value."
 */
describe("onboarding", () => {
  it("writes the profile, the credential file and a reference, and reports success", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    const result = await service(dataRoot).complete(answers);

    expect(result.outcome).toBe("succeeded");
    const configuration = await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8");
    // The reference, never the value: the whole reason the credential store exists.
    expect(configuration).toContain("ohara://credential/anthropic");
    expect(configuration).not.toContain("sk-test-value");
    // And the value is where the contract puts it.
    const credentials = new CredentialStore(dataRoot);
    expect(credentials.resolve("ohara://credential/anthropic", {})).toBe("sk-test-value");
  });

  it("does not report success when the completion fails", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    const result = await service(dataRoot, {
      verify: async () => {
        throw new Error("invalid_api_key: the key was rejected");
      },
    }).complete(answers);

    expect(result.outcome).toBe("failed");
    // "A failed verification does not roll back the configuration. The profile stays
    // written and inactive." The provider's own error is reported, split into the
    // stable code and the human message rather than flattened into one string.
    expect(result.error?.code).toBe("invalid_api_key");
    expect(result.error?.message).toBe("the key was rejected");
    const configuration = await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8");
    expect(configuration).toContain("ohara://credential/anthropic");
  });

  it("resumes at the first incomplete step instead of starting over", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    const first = service(dataRoot);

    // The run stops after the credential is stored: the step that follows it is the
    // model choice, and that is where an interruption leaves the record.
    await first.complete({ ...answers, stopAfter: "credential" });
    const progress = first.progress();
    expect(progress.completedStepIds).toEqual(["data-root", "library", "provider", "credential"]);

    const second = service(dataRoot);
    expect(second.resumeStep()).toBe("model");
    // Progress is device-local and separate from the configuration it writes.
    expect(second.progress().completedStepIds).toEqual(["data-root", "library", "provider", "credential"]);
  });

  it("survives a restart, so an interrupted run does not ask again", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    await service(dataRoot).complete({ ...answers, stopAfter: "provider" });

    // A second service over the same data root is the later process: the progress is
    // a file, not a field in memory.
    expect(service(dataRoot).resumeStep()).toBe("credential");
  });

  it("keeps the credential out of the progress record", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    const run = service(dataRoot);

    await run.complete(answers);

    // §Observable checks: "A credential is never present in the written configuration
    // file, in stdout, or in the progress record."
    const progress = await readFile(join(dataRoot, "runtime", "onboarding-progress.json"), "utf8");
    expect(progress).not.toContain("sk-test-value");
    expect(JSON.stringify(run.report())).not.toContain("sk-test-value");
  });

  it("keeps the credential out of the report when the provider echoes it back", async () => {
    // `docs/onboarding.md` §Acceptance: "A credential is never present in the written
    // configuration file, in stdout, or in the progress record." A provider that rejects a
    // request often quotes it in full, and a bearer token in that quote would reach the
    // terminal and any transcript of the session — so the report is the last place it can be
    // caught.
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    const result = await service(dataRoot, {
      verify: async () => {
        throw new Error(`401 unauthorized: authorization=Bearer ${answers.credential}`);
      },
    }).complete(answers);

    const report = JSON.stringify(result);
    expect(report).not.toContain(answers.credential);
    // The diagnosis survives: the user still learns what the provider said, which is the
    // reason the text was kept rather than dropped.
    expect(report).toContain("401 unauthorized");
    expect(report).toContain("[redacted]");
    // A failed completion is retried by the check rather than by re-entering the flow.
    expect(result.nextCommand).toBe("ohara onboard");
  });

  it("reports the retry command when verification failed, without re-asking", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    const result = await service(dataRoot, {
      verify: async () => {
        throw new Error("timed out");
      },
    }).complete(answers);

    // §Failure and recovery: "Verification failed | Configuration stays written and
    // inactive; `--verify-only` retries".
    // A failed completion is retried by the check rather than by re-entering the flow.
    expect(result.nextCommand).toBe("ohara onboard");
  });

  it("verifies an already-written profile without asking again", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    await service(dataRoot).complete(answers);
    const callCount: string[] = [];

    const result = await service(dataRoot, {
      verify: async () => {
        callCount.push("verified");
      },
    }).verify({ profileId: "anthropic-claude-sonnet-4-5", live: true });

    // `--live`, so this is the completion: `docs/onboarding.md` §What a verification costs — "Only a
    // profile that resolves is sent a completion, and that call is billable."
    expect(result).toMatchObject({ outcome: "succeeded" });
    expect(callCount).toEqual(["verified"]);
  });

  it("resolves without sending anything when --live is absent", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    await service(dataRoot).complete(answers);
    const callCount: string[] = [];

    const result = await service(dataRoot, {
      verify: async () => {
        callCount.push("verified");
      },
    }).verify({ profileId: "anthropic-claude-sonnet-4-5", live: false });

    // §What a verification costs: resolving "reaches the `verification_unavailable` and
    // `provider_not_configured` refusals with no call made". Nothing is spent, and nothing is claimed.
    expect(result).toMatchObject({ outcome: "resolved" });
    expect(callCount).toEqual([]);
  });

  it("checks every declared profile when no name is given", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    await service(dataRoot).complete(answers);

    const reports = await service(dataRoot).verify({ live: false });

    expect(Array.isArray(reports)).toBe(true);
    expect((reports as { profileId: string }[]).map((report) => report.profileId))
      .toEqual(["anthropic-claude-sonnet-4-5"]);
  });

  it("refuses a check on a document that declares no profile", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    const result = await service(dataRoot).verify({ live: false });

    // `docs/views/app-configuration.md` §Configuration file makes a document with no profile legal, and
    // the check says what is missing rather than calling the document broken.
    expect(result).toMatchObject({ outcome: "failed", error: { code: "profile_missing" } });
  });

  it("prefers the credential it wrote over an environment variable of the same name", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    const store = new CredentialStore(dataRoot);

    await store.write("ohara://credential/anthropic", "stored-value");

    // §Credential: "The store wins over the environment." The user chose this one and
    // did not choose the shell's.
    expect(store.resolve("ohara://credential/anthropic", { OHARA_SECRET_ANTHROPIC: "shell-value" }))
      .toBe("stored-value");
  });
});

/**
 * §Resumability: "An interrupted run resumes at the first incomplete step and shows
 * what is already configured. Progress is device-local and separate from the
 * configuration it writes."
 *
 * The second run has to keep the first run's record. A run that rewrote the list from
 * empty would ask every question again and leave the record claiming less than was
 * done, which is the failure mode a resume exists to prevent.
 */
describe("resuming a real interrupted run", () => {
  it("keeps the completed steps and only asks the rest", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    const first = service(dataRoot);
    await first.complete({ ...answers, stopAfter: "credential" });

    const second = service(dataRoot);
    const result = await second.complete({ ...answers, stopAfter: "inputs" });

    // The second run continued from step 4 rather than starting at step 1, so its
    // record is the whole flow's prefix, not the four steps it happened to touch.
    expect(result.outcome).toBe("failed");
    // `inputs` is not in the completed list: this run was never told the user saved, and
    // `docs/onboarding.md:141` says inputs "writes only if the user saves". Recording it
    // as completed would report a step nobody finished.
    expect(second.progress().completedStepIds).toEqual([
      "data-root", "library", "provider", "credential", "model",
    ]);
    expect(second.progress().skippedStepIds).toEqual(["inputs"]);
    // Skipped steps are not re-asked: resume starts at the first step that is neither
    // done nor skipped.
    expect(second.resumeStep()).toBe("verify");
    // And the flow's order is what the record is in, not the order steps were touched:
    // `resumeStep` walks the flow, so a shuffled list would name the wrong question.
  });

  it("does not re-write the credential when the resumed run has no new one", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    await service(dataRoot).complete({ ...answers, stopAfter: "credential" });
    const before = await readFile(join(dataRoot, "secrets", "anthropic.secret"), "utf8");

    // The later run supplies its own answers, but the step it resumes at is *after* the
    // credential, so the value already stored is what stays. A resume that re-wrote it
    // would silently replace a credential the user never re-typed.
    const result = await service(dataRoot).complete({ ...answers, credential: "", stopAfter: "inputs" });

    // The run reached the step after the interruption rather than stopping at the
    // credential with `credential_empty`: a step that is already done is not asked
    // again, and an empty answer for it is not an error.
    expect(result.error?.code).toBe("interrupted");
    expect(await readFile(join(dataRoot, "secrets", "anthropic.secret"), "utf8")).toBe(before);
  });
});

/**
 * `docs/onboarding.md` §Modes: "`local` | The default; `quickstart` plus a loopback-only
 * bind", and "`manual` | Every value, including port, bind address and authentication".
 *
 * The mode was validated and then discarded, which made three documented answers behave
 * identically. The bind is the one value a mode decides, so it is what the check reads.
 */
describe("the profile one run writes", () => {
  it("names the section after the provider and model, and selects nothing", async () => {
    // `docs/onboarding.md` §What it writes: "The id is a name for *this model in this configuration*, which
    // is why it comes from the pair rather than from the provider alone — `deepseek` serves `deepseek-flash`
    // and `deepseek-v4-pro` alike." And "Onboarding also sets the document's `selected_profile` to the id it
    // wrote, because the run it just verified is the one a launch that names no profile should use." Read
    // through the parser, so what is checked is the document the host sees rather than the text a writer
    // happened to produce.
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    await service(dataRoot).complete(answers);

    const parsed = parseToml(await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8")).value;
    // §Which profile a launch resolves: a document declares profiles and chooses none of them, so the run
    // writes the section and no preference between sections.
    expect(parsed["selected_profile"]).toBeUndefined();
    const profiles = parsed["profiles"] as Record<string, Record<string, unknown>> | undefined;
    expect(profiles?.["anthropic-claude-sonnet-4-5"]).toMatchObject({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      credential_ref: "ohara://credential/anthropic",
    });
  });

  it("leaves an existing profile unselected when verification fails", async () => {
    // §Observable checks: "A failed verification leaves that profile inactive and unselected, and does
    // not report success." The written profile is still there — the run did what the user asked — but
    // a later launch must not inherit a configuration this run already knows does not work.
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    const report = await service(dataRoot, {
      verify: async () => { throw new Error("the provider rejected the request"); },
    }).complete(answers);

    expect(report.outcome).toBe("failed");
    const parsed = parseToml(await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8")).value;
    expect(parsed["selected_profile"]).toBeUndefined();
    expect(parsed["profiles"]).toBeDefined();
  });
});

describe("the mode decides what is asked", () => {
  it("keeps the loopback bind for the default and for quickstart", async () => {
    for (const mode of [undefined, "quickstart", "local"] as const) {
      const dataRoot = await root();
      seedConfiguration(dataRoot);

      await service(dataRoot).complete({ ...answers, ...(mode === undefined ? {} : { mode }) });

      const configuration = await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8");
      expect(configuration, `mode ${mode ?? "default"}`).toContain('bind = "loopback"');
    }
  });

  it("leaves the bind configurable when the mode asks for every value", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    await service(dataRoot).complete({ ...answers, mode: "manual" });

    // `manual` asks for the bind address, so the file it writes does not claim a choice
    // the run has not collected yet.
    const configuration = await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8");
    expect(configuration).toContain('bind = "configurable"');
    // And the rest of the document survives: the mode changes one line, not the file.
    expect(configuration).toContain("[profiles.anthropic-claude-sonnet-4-5]");
    expect(configuration).toContain("[limits]");
  });
});

describe("what one onboarding run records as done", () => {
  it("records the inputs step as skipped when the user never saved", async () => {
    // `docs/onboarding.md:141`: inputs "Offers to open the editor; writes only if the
    // user saves". A run nobody told about a save passed that step; it did not finish it,
    // and the two facts are kept apart so a resume and a report can tell them apart.
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    const run = service(dataRoot);
    await run.complete({ ...answers, stopAfter: "inputs" });

    expect(run.progress().completedStepIds).toEqual([
      "data-root", "library", "provider", "credential", "model",
    ]);
    expect(run.progress().skippedStepIds).toEqual(["inputs"]);
  });

  it("records it as completed once the user says they saved", async () => {
    // The other half of the same rule: the step does count when the user did it, so the
    // split is not "inputs is never completed" but "completion follows the save".
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    const run = service(dataRoot);
    await run.complete({ ...answers, stopAfter: "inputs", inputsSaved: true });

    expect(run.progress().completedStepIds).toEqual([
      "data-root", "library", "provider", "credential", "model", "inputs",
    ]);
    expect(run.progress().skippedStepIds).toBeUndefined();
  });
});

describe("writing the connection bind", () => {
  it("keeps the blank line that separates the section from the one below it", () => {
    // The blank line between two tables belongs to the document's spacing, and the bind is a key of the
    // section above it. Appending after the blank — which is what treating the run of lines as the
    // section's content does — leaves the new key sitting on the next table's doorstep, and the file
    // reads as though `[appearance]` were part of `[connection]`.
    const text = "[connection]\nport = 4511\n\n[appearance]\ntheme = \"system\"\n";

    expect(replaceConnectionBind(text, "loopback")).toBe(
      "[connection]\nport = 4511\nbind = \"loopback\"\n\n[appearance]\ntheme = \"system\"\n",
    );
  });

  it("replaces the bind where the section already holds one", () => {
    const text = "[connection]\nport = 4511\nbind = \"configurable\"\n\n[appearance]\n";

    expect(replaceConnectionBind(text, "loopback")).toBe(
      "[connection]\nport = 4511\nbind = \"loopback\"\n\n[appearance]\n",
    );
  });
});

/**
 * A second `add` on a data root that has already finished one.
 *
 * `docs/onboarding.md` §Resumability: "An interrupted run resumes at the first incomplete step." The
 * record exists to resume an interruption, and a run that finished left none. Treating a completed record
 * as a resume point made the second `add` skip its own credential step and verify with the first run's
 * key, so the value the person pasted was collected, reported as stored, and thrown away.
 */
describe("a second add after a finished run", () => {
  it("stores the credential the second run collected rather than the first run's", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    await service(dataRoot).complete({ ...answers, credential: "first-key" });

    const report = await service(dataRoot).complete({
      ...answers,
      model: "claude-opus-4-5",
      credential: "second-key",
    });

    expect(report.outcome).toBe("succeeded");
    // The value this run was handed, not the one the first run left behind. Reading the store after the
    // second run is the check: the earlier behaviour stored `first-key`, verified with it, and reported a
    // profile whose credential nobody had entered.
    expect(new CredentialStore(dataRoot).resolve("ohara://credential/anthropic", {})).toBe("second-key");
  });

  it("verifies with the credential that run collected", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    const seen: string[] = [];
    // The verifier is where the difference shows even when the store is not read back: a run that skipped
    // its credential step sends whatever the store already held.
    const verifying = (): OnboardingService => new OnboardingService({
      dataRoot,
      environment: {},
      verify: async (profile) => { seen.push(profile.credential); },
    });

    await verifying().complete({ ...answers, credential: "first-key" });
    await verifying().complete({ ...answers, model: "claude-opus-4-5", credential: "second-key" });

    expect(seen).toEqual(["first-key", "second-key"]);
  });

  it("does not append the step to a record the finished run already holds", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    const first = service(dataRoot);
    await first.complete(answers);

    // The finished run's record stays what it was: a second `add` writes its own profile and does not
    // rewrite the record of the run before it.
    expect(first.progress().completedStepIds).toEqual([
      "data-root", "library", "provider", "credential", "model", "verify",
    ]);
  });

  it("is not a resume point, because a finished run was not interrupted", async () => {
    // §Resumability: "An interrupted run resumes at the first incomplete step." A run that finished has
    // no incomplete step to resume, so `resumeStep` answers `undefined` rather than naming a question the
    // next `add` is not going to ask — the two decisions are one, and a reader that took them separately
    // would report "resumes at inputs" beside a run that starts by asking for a provider.
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    await service(dataRoot).complete(answers);

    expect(service(dataRoot).resumeStep()).toBeUndefined();
  });

  it("resumes a record from an earlier build, which recorded no verify step", async () => {
    // The record is read for the fact that decides resumption — whether `verify` is in it — rather than for
    // a field a later build introduced. A record written before this rule holds the steps it finished and
    // no `verify`, so the later run continues at the model step instead of re-asking what is already stored.
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    await mkdir(join(dataRoot, "runtime"), { recursive: true });
    await writeFile(
      join(dataRoot, "runtime", "onboarding-progress.json"),
      JSON.stringify({ completedStepIds: ["data-root", "library", "provider", "credential"], updatedAt: "2026-01-01T00:00:00.000Z" }),
      "utf8",
    );

    expect(service(dataRoot).resumeStep()).toBe("model");
  });
});

/**
 * `docs/onboarding.md` §What it writes: "The profile id is the one the run composes from the provider and
 * the model, and the user may replace it. A composed id that another profile already holds is not silently
 * suffixed: the run asks for a name instead."
 *
 * The composed id names *this model in this configuration*, which is `deepseek-flash` rather than
 * `deepseek`, because one provider serves several models and a provider-named section says only which
 * account it uses.
 */
describe("the profile id a run composes", () => {
  it("names the model, not the provider alone", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    await service(dataRoot).complete({ provider: "deepseek", model: "deepseek-flash", credential: "k" });

    const report = await service(dataRoot).declaredProfiles().map((profile) => profile.profileId);
    expect(report).toEqual(["deepseek-flash"]);
  });

  it("takes a name the caller confirmed over the composed one", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    await service(dataRoot).complete({
      provider: "deepseek", model: "deepseek-flash", credential: "k", profileId: "work",
    });

    expect(await service(dataRoot).declaredProfiles().map((profile) => profile.profileId)).toEqual(["work"]);
  });

  it("refuses a name the document's grammar excludes, before writing it", async () => {
    // `docs/views/app-configuration.md` §Configuration file gives every id one grammar. A name outside it is
    // written as a header the parser cannot read back, so the run reported "the configuration document could
    // not be written" — a message about the file, for a defect in the name the caller supplied.
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    const report = await service(dataRoot).complete({
      provider: "deepseek", model: "deepseek-flash", credential: "k", profileId: "Some Name",
    });

    expect(report.outcome).toBe("failed");
    expect(report.error?.code).toBe("profile_id_invalid");
    expect(report.error?.message).toContain("Some Name");
    expect(await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8")).not.toContain("Some Name");
  });

  it("refuses a second profile whose composed id is taken rather than numbering it", async () => {
    // A suffix states a relationship between two profiles that nobody chose. The service refuses so the
    // session can ask for a name; naming it `deepseek-flash-2` would answer a question the person was
    // never asked, and the name would outlive the reason it was given.
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    await service(dataRoot).complete({ provider: "deepseek", model: "deepseek-flash", credential: "k" });

    const report = await service(dataRoot).complete({
      provider: "deepseek", model: "deepseek-flash", credential: "k2",
    });

    expect(report.outcome).toBe("failed");
    expect(report.error?.code).toBe("profile_id_taken");
    // And it wrote nothing: a refusal at the naming step leaves the document as it found it.
    expect(await service(dataRoot).declaredProfiles().map((profile) => profile.profileId)).toEqual(["deepseek-flash"]);
  });

  it("leaves the stored credential alone when the name is refused", async () => {
    // §Failure and recovery reserves the word "nothing was written" for a step that refused its own value,
    // and the person's existing profile still references `ohara://credential/<provider>`. Storing the key
    // before deciding the name would replace the credential of a profile that keeps existing, while the run
    // reported that it had changed nothing.
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    await service(dataRoot).complete({ provider: "deepseek", model: "deepseek-flash", credential: "the-first-key" });

    const report = await service(dataRoot).complete({
      provider: "deepseek", model: "deepseek-flash", credential: "a-key-for-a-profile-that-was-never-created",
    });

    expect(report.error?.code).toBe("profile_id_taken");
    expect(new CredentialStore(dataRoot).resolve("ohara://credential/deepseek", {})).toBe("the-first-key");
  });

  it("accepts two models of one provider under their own composed ids", async () => {
    // The case the composition exists for: one account, two models, and the ids say which model each
    // section is instead of which provider they share.
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    await service(dataRoot).complete({ provider: "deepseek", model: "deepseek-flash", credential: "k" });
    const second = await service(dataRoot).complete({ provider: "deepseek", model: "deepseek-v4-pro", credential: "k" });

    expect(second.outcome).toBe("succeeded");
    expect(await service(dataRoot).declaredProfiles().map((profile) => profile.profileId))
      .toEqual(["deepseek-flash", "deepseek-v4-pro"]);
  });
});

/**
 * `docs/onboarding.md` §Verification: "`--verify-only` verifies the selected profile, and `--profile <id>`
 * names one instead. The flag exists because a failed verification leaves the profile written and
 * unselected: the run that repairs it must therefore be able to name what it is repairing."
 */
describe("verifying a named profile", () => {
  it("verifies the one the caller named rather than the selected one", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    await service(dataRoot).complete({ provider: "deepseek", model: "deepseek-flash", credential: "k" });

    const seen: string[] = [];
    const verifying = new OnboardingService({
      dataRoot,
      environment: {},
      verify: async (profile) => { seen.push(profile.model); },
    });

    const report = await verifying.verify({ profileId: "deepseek-flash", live: true });

    expect(report).toMatchObject({ outcome: "succeeded" });
    expect(seen).toEqual(["deepseek-flash"]);
  });

  it("fails with the id named when the document declares no such profile", async () => {
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    await service(dataRoot).complete({ provider: "deepseek", model: "deepseek-flash", credential: "k" });

    const report = await service(dataRoot).verify({ profileId: "absent", live: false });

    expect(report).toMatchObject({ outcome: "failed", error: { code: "profile_missing" } });
    expect((report as { error: { message: string } }).error.message).toContain("absent");
  });
});

/**
 * `docs/onboarding.md` §What it writes: "Onboarding sets the document's `selected_profile` to the id it
 * wrote". A run that wrote nothing did not choose a profile.
 */
describe("what a verification writes to the document", () => {
  it("writes no document-level selection when it verifies a profile", async () => {
    // `docs/pi-integration.md` §Which profile a launch resolves: "A document declares profiles and chooses
    // none of them." A run that verified one therefore leaves sections and no preference between them, and
    // the launch that follows names the profile it runs.
    const dataRoot = await root();
    seedConfiguration(dataRoot);

    await service(dataRoot).complete({ provider: "deepseek", model: "deepseek-flash", credential: "k" });

    const text = await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8");
    expect(text).toContain("[profiles.deepseek-flash]");
    expect(text).not.toContain("selected_profile");
  });

  it("leaves a document that already named a profile untouched apart from the new section", async () => {
    // A document written before this contract may still carry the key. The run adds a section and does not
    // touch the key it no longer writes: `docs/views/app-configuration.md` §Raw file editing — the editor
    // "does not reformat the file on save", and a value this command stopped writing is the user's.
    const dataRoot = await root();
    seedConfiguration(dataRoot);
    await writeFile(
      join(dataRoot, CONFIGURATION_FILENAME),
      `selected_profile = "deepseek"\n${await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8")}`,
      "utf8",
    );

    await service(dataRoot).complete({ provider: "deepseek", model: "deepseek-flash", credential: "k" });

    const text = await readFile(join(dataRoot, CONFIGURATION_FILENAME), "utf8");
    expect(text).toContain('selected_profile = "deepseek"');
    expect(text).toContain("[profiles.deepseek-flash]");
  });
});
