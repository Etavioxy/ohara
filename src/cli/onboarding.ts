/**
 * The first-use path behind `ohara onboard`.
 *
 * `docs/onboarding.md`: "Onboarding is not finished when the prompts end; it is
 * finished when a real completion succeeds." Three rules shape this module.
 *
 * - **One store.** "Onboarding writes the same configuration the panel edits, through
 *   the same revision-checked path. It does not have a private store." So the profile
 *   is written by rewriting the one TOML document through `ConfigurationFileService`,
 *   not into a second file the panel would never see.
 * - **References, never values.** "The configuration file holds the credential
 *   reference, never the value." The value goes to `<data root>/secrets/` through
 *   `CredentialStore`, and nothing here ever prints it.
 * - **Resumable.** "An interrupted run resumes at the first incomplete step." The
 *   progress record is device-local, separate from the configuration, and holds only
 *   step identities.
 *
 * The verification itself is a seam. Onboarding owns *that* one real completion has to
 * succeed; what the provider does with it belongs to the provider, and a test that
 * replaced the whole flow to avoid a network call would not be checking that rule.
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { CredentialStore } from "../storage/credentials.js";
import { ConfigurationFileService } from "../host/configuration-service.js";
import { nearestCataloguedModel, nearestCataloguedProvider } from "../pi/model-catalog.js";
import { modelResolutionOf, providerRegistrationOf } from "../pi/provider-configuration.js";
import {
  declaredProfileIdsOf,
  isProfileId,
  profileIdFrom,
  removeProfileIn,
  renameProfileIn,
  replaceConnectionBind,
  replaceProfileSection,
  type ProfileSection,
} from "./configuration-text.js";
// The document's own line edits live in one module and are re-exported here, because onboarding is the
// surface that composes them into a flow and the callers that already reach for the writer should not have
// to learn which file it moved to. `configuration-text.ts` states why the two are separate.
export * from "./configuration-text.js";

/**
 * The steps in the order the documented flow asks them.
 *
 * `docs/onboarding.md` §Flow: "A run that only renames or removes a profile visits the library and its
 * own confirmation, then reports." Those two intents are entry points into the same writing machinery
 * rather than shorter lists, because a second list of step ids would let a resume point disagree with
 * the flow it resumes.
 */
export const ONBOARDING_STEPS = ["data-root", "library", "provider", "credential", "model", "inputs", "verify"] as const;

export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/**
 * What this run does with the profiles the document declares.
 *
 * `docs/onboarding.md` §The library: "a document holding a profile is not a document asking to be
 * overwritten". The intent is what the library step collects, and it decides which of the steps below
 * this one are asked rather than which are skipped.
 */
export type OnboardingIntent = "add" | "change" | "rename" | "remove";

/** The three fields a `change` may rewrite. The id is the fourth, and it is `rename`'s own step. */
export type ProfileField = "provider" | "model" | "credential";

/**
 * How much the run asks.
 *
 * `docs/onboarding.md` §Modes: "`quickstart` | Provider, credential and model only;
 * everything else takes its default", "`manual` | Every value, including port, bind
 * address and authentication", "`local` | The default; `quickstart` plus a loopback-only
 * bind".
 */
export type OnboardingMode = "quickstart" | "manual" | "local";

export interface OnboardingAnswers {
  provider: string;
  model: string;
  credential: string;
  /**
   * What this run does to the profiles the document declares.
   *
   * `docs/onboarding.md` §The library gives four: a run that adds walks the provider steps, one that
   * changes rewrites a field of an existing profile, and a rename or a removal writes the section's name or
   * its absence and reports. A caller that names none gets `add`, which is what a fresh data root comes
   * here to do.
   */
  intent?: OnboardingIntent;
  /** The profile a `change`, `rename` or `remove` applies to. */
  targetProfileId?: string;
  /** The id a `rename` writes in place of the target's. */
  newProfileId?: string;
  /**
   * The section id to write, when the user named one.
   *
   * `docs/onboarding.md` §What it writes: "The profile id is the one the step writes: the provider's id
   * when the document has no other profile, and a name the user confirms otherwise, because two providers
   * configured side by side cannot both be `anthropic`." A run that supplies none gets the derived name,
   * so the interactive session can pass the confirmed one and every other caller need not know the rule.
   */
  profileId?: string;
  /**
   * Set when the credential step already wrote one — the browser sign-in path.
   *
   * `docs/onboarding.md` §Credential makes browser sign-in "the provider's own flow", and that flow persists
   * the credential through the store before it resolves: a refresh token, an access token and an expiry.
   * Writing `credential` over it would replace the refresh token with whichever access token happened to be
   * current, and the session would then stop at the first expiry with nothing to renew from.
   */
  credentialAlreadyStored?: boolean;
  /** The mode this run was asked for; `local` when none was named. */
  mode?: OnboardingMode;
  /**
   * Stops the run after this step, with the step recorded as done.
   *
   * The interruption is modelled rather than simulated by throwing: "An interrupted
   * run resumes at the first incomplete step", and a run that stopped mid-step is a
   * different case from one that never reached the next.
   */
  stopAfter?: OnboardingStep;
  /**
   * Whether the user saved the input documents this run offered to open.
   *
   * `docs/onboarding.md:141`: inputs "Offers to open the editor; writes only if the user
   * saves". Nothing here can save for them, so a run that offered and was not told the
   * user saved has not finished that step — it passed it.
   */
  inputsSaved?: boolean;
}

export interface OnboardingProgress {
  completedStepIds: string[];
  /**
   * Steps the run passed without the user doing them.
   *
   * `docs/onboarding.md:162` requires "a step that was skipped is recorded as skipped
   * rather than as completed". They are separate lists because they are separate facts:
   * a step counts as done only when the user did it, and a resume starts at the first
   * step that is neither done nor skipped — otherwise a step the run walked past would
   * be indistinguishable from one the user finished.
   */
  skippedStepIds?: string[];
  interruptedAt?: string;
  updatedAt: string;
}

/**
 * The verification outcome, in the shape `docs/onboarding.md` §Verification declares
 * (`OnboardingVerification`) plus the retry command the failure section requires.
 *
 * Two of the four cases are about acts that sent no call, and neither is a synonym for success.
 * `not_verified` is a run that renamed, removed or finished: it wrote the document. `resolved` is
 * `ohara verify` without `--live`: the profile was registered, its model found and its credential read,
 * and nothing was asked to run. `docs/onboarding.md`: "Reporting success without a successful completion
 * would mean the user discovers the problem on their first real run, with no indication that setup was
 * the cause." A report that called either one `succeeded` would say the configuration was proven to work
 * on evidence nobody gathered.
 */
export interface OnboardingVerification {
  profileId: string;
  model: string;
  outcome: "succeeded" | "failed" | "not_verified" | "resolved";
  error?: { code: string; message: string };
  latencyMs: number;
  /** The command that retries verification without re-entering the answers. */
  nextCommand?: string;
}

export interface OnboardingServiceOptions {
  dataRoot: string;
  /** Read for providers and models; never written. */
  environment: Record<string, string | undefined>;
  /**
   * Sends one real completion and resolves when it succeeded.
   *
   * Rejects with the provider's own error, which is reported rather than paraphrased:
   * §Failure and recovery wants "the provider's own error, not a paraphrase".
   */
  verify(profile: { provider: string; model: string; credential: string }): Promise<void>;
  now?(): string;
}

const PROGRESS_FILENAME = "onboarding-progress.json";

export class OnboardingService {
  readonly #options: OnboardingServiceOptions;
  readonly #credentials: CredentialStore;
  readonly #configuration: ConfigurationFileService;

  constructor(options: OnboardingServiceOptions) {
    this.#options = options;
    this.#credentials = new CredentialStore(options.dataRoot);
    this.#configuration = new ConfigurationFileService(options.dataRoot);
  }

  /** The progress record, or an empty one on a data root that has none. */
  progress(): OnboardingProgress {
    try {
      const text = readFileSync(this.#progressPath(), "utf8");
      const parsed = JSON.parse(text) as OnboardingProgress;
      return {
        completedStepIds: parsed.completedStepIds ?? [],
        ...(parsed.skippedStepIds === undefined ? {} : { skippedStepIds: parsed.skippedStepIds }),
        // Carried, not dropped: whether a run was interrupted is the difference between a record that
        // resumes and one that only reports. A reader that lost the field made every finished run look
        // resumable, which is how a second `add` came to skip its own credential step.
        ...(parsed.interruptedAt === undefined ? {} : { interruptedAt: parsed.interruptedAt }),
        updatedAt: parsed.updatedAt ?? this.#now(),
      };
    } catch {
      return { completedStepIds: [], updatedAt: this.#now() };
    }
  }

  /**
   * The first step that has not completed, for a record that describes an unfinished run.
   *
   * `undefined` when every step is done, which is not the same as "all six ran": a run that completed
   * through verification is finished, and asking it to resume would re-send the completion.
   *
   * `undefined` also for a record whose `verify` step is recorded: §Resumability makes the record resumable
   * because a run stopped partway, and a finished run left nothing to resume. Asking this question and
   * `complete`'s decision to resume are the same decision, so both read it the same way — a `resumeStep`
   * that still reported "resume at model" for a record `complete` ignores would name a question the run
   * does not ask.
   */
  resumeStep(): OnboardingStep | undefined {
    const progress = this.progress();
    if (progress.completedStepIds.includes("verify")) return undefined;
    const done = new Set([...progress.completedStepIds, ...(progress.skippedStepIds ?? [])]);
    return ONBOARDING_STEPS.find((step) => !done.has(step));
  }

  /** What the run reports. Never contains the credential. */
  report(): OnboardingVerification {
    const verification = this.#lastReport;
    if (verification === undefined) {
      // No profile id: a run that has not happened has written no section, so naming one would report a
      // profile this run never made.
      return { profileId: "", model: "", outcome: "failed", latencyMs: 0, error: { code: "not_run", message: "Onboarding has not run." } };
    }
    return verification;
  }

  /**
   * Every profile the document declares, in document order.
   *
   * §The library: "Step 2 lists every profile the document declares and says of each whether it can
   * launch." Derived from the document the host would read, so the list and a launch's own resolution
   * read one file.
   */
  declaredProfiles(): ProfileSection[] {
    const document = this.#configuration.read();
    if (document.unreadable !== undefined) return [];
    const profiles = document.value["profiles"];
    if (typeof profiles !== "object" || profiles === null) return [];
    return declaredProfileIdsOf(document.value).flatMap((id) => {
      const section = profileOfRecord((profiles as Record<string, unknown>)[id], id);
      return section === undefined ? [] : [section];
    });
  }

  /**
   * Whether a profile's model resolves through the catalog.
   *
   * §The library: "A profile whose model the catalog no longer serves is marked not launchable rather than
   * called a broken document." Asked through the same resolution a launch makes, so the marker and the
   * launch cannot disagree about whether this profile would run.
   */
  async launchable(profile: ProfileSection): Promise<boolean> {
    const registration = providerRegistrationOf(profile.provider, this.#options.environment);
    if (!registration.ok) return false;
    return (await modelResolutionOf(registration, profile.model)) === "resolved";
  }

  /**
   * Renames a profile, moving the selection with it when it named that id.
   *
   * §What it writes: "Renaming the selected profile writes the new id into `selected_profile`". Both writes
   * are one save, so the document is never left naming a section it does not hold.
   */
  async renameProfile(from: string, to: string): Promise<{ ok: boolean; error?: string }> {
    if (!isProfileId(to)) return { ok: false, error: `"${to}" is not a profile id: lowercase letters, digits and dashes, not beginning or ending with a dash.` };
    if (to !== from && declaredProfileIdsOf(this.#configuration.read().value).includes(to)) {
      return { ok: false, error: `${to} is already a profile id in this document.` };
    }
    return this.#edit((text) => renameProfileIn(text, from, to));
  }

  /**
   * Removes a profile, clearing the selection when it named that id.
   *
   * §What it writes: "removing it clears `selected_profile`, because a selection naming a section that no
   * longer exists is the contradiction app-configuration §Configuration file reserves a startup failure
   * for." The section's credential file is left where it is: §The library says a removal deletes no run, no
   * record, no probe and no credential file.
   */
  async removeProfile(profileId: string): Promise<{ ok: boolean; error?: string }> {
    return this.#edit((text) => removeProfileIn(text, profileId));
  }

  /** Applies one text edit through the configuration service's revision-checked save. */
  async #edit(edit: (text: string) => string): Promise<{ ok: boolean; error?: string }> {
    const current = this.#configuration.read();
    // A file that cannot be read is never written over: §Configuration file — "a file that fails to parse
    // is reported rather than replaced with defaults". Editing it would be the replacement, and the user
    // would lose the writing this command could not read.
    if (current.unreadable !== undefined) return { ok: false, error: `The configuration document cannot be read: ${current.unreadable}` };
    const before = current.text;
    const after = edit(before);
    if (after === before) return { ok: true };
    const result = this.#configuration.save(current.revision, after);
    return result.ok ? { ok: true } : { ok: false, error: "The configuration document could not be saved." };
  }

  #lastReport: OnboardingVerification | undefined;

  async complete(answers: OnboardingAnswers): Promise<OnboardingVerification> {
    // §Resumability: "An interrupted run resumes at the first incomplete step and shows
    // what is already configured." A run that finished left no incomplete step, so its record is not a
    // resume point for the next run.
    //
    // Reading the record unconditionally made the second `add` on a finished data root skip its own
    // credential step — the id was already in the list — so the key the person pasted was collected,
    // reported as stored, and discarded, and the verification that followed used the first run's key.
    // The person was told their credential was written while the file still held someone else's.
    //
    // "Finished" is read from the record rather than from a new flag: `#verifyAndReport` records `verify`
    // when a completion succeeds and removes it when one fails, so its presence is exactly the difference
    // between a run that finished and one that stopped. A condition only the tests could satisfy would
    // have disabled resumption in production, where no caller sets `stopAfter`.
    const resuming = !this.progress().completedStepIds.includes("verify");
    const stepIds = resuming ? [...this.progress().completedStepIds] : [];
    const skippedIds = resuming ? [...(this.progress().skippedStepIds ?? [])] : [];
    // `docs/onboarding.md:162`: "a step that was skipped is recorded as skipped rather
    // than as completed". The two lists stay apart because they are different facts — a
    // resume finishes at the first step that is neither, and a panel that showed them as
    // one would report work the user never did.
    const record = (step: OnboardingStep, outcome: "completed" | "skipped" = "completed"): void => {
      const target = outcome === "completed" ? stepIds : skippedIds;
      if (!target.includes(step)) target.push(step);
      // The order is the flow's, not the order steps happened to be recorded in,
      // because `resumeStep` walks the flow and a shuffled list would name the wrong
      // next question.
      const ordered = ONBOARDING_STEPS.filter((candidate) => stepIds.includes(candidate));
      const orderedSkipped = ONBOARDING_STEPS.filter((candidate) => skippedIds.includes(candidate));
      this.#writeProgress({
        completedStepIds: ordered,
        ...(orderedSkipped.length === 0 ? {} : { skippedStepIds: orderedSkipped }),
        updatedAt: this.#now(),
      });
    };

    // 1. The data root: reported, not written. It already exists — the run is writing
    // into it — and creating it here would be the first-run act, which is the host's.
    record("data-root");
    if (answers.stopAfter === "data-root") return this.#interrupted("data-root");

    // 2. The library. §The library: the run says what it will do to the document before it asks anything
    // about a provider. A run whose intent is a rename or a removal writes and reports from here rather
    // than walking the provider steps, because those two intents collect no value a provider owns.
    record("library");
    if (answers.stopAfter === "library") return this.#interrupted("library");
    if (answers.intent === "rename" || answers.intent === "remove") {
      return this.#completeProfileEdit(answers);
    }

    // 3. The provider. §Failure and recovery: a provider this host does not know is a
    // failure at this step, not a profile that fails later.
    //
    // The mode decides how much is asked, and `manual` is the only one that asks for
    // the bind address: `quickstart` and `local` take its default, which is why the
    // value is written from the mode rather than from a question the mode skips.
    if (answers.provider.trim().length === 0) {
      return this.#failed("provider_missing", "A provider is required.");
    }
    // §Ones the catalog does not serve: "Step 2 refuses a provider id the catalog does not contain...
    // before any credential is read, so a mistyped provider never leaves a credential file behind."
    //
    // The question is the one a launch asks — could this provider be registered — rather than "does
    // Pi's catalog list it": a host-side declaration is the supported way to reach a provider the
    // catalog does not carry, and refusing one here would make that escape hatch unreachable through
    // the very command that configures it.
    const registration = providerRegistrationOf(answers.provider, this.#options.environment);
    if (!registration.ok) {
      const nearest = nearestCataloguedProvider(answers.provider);
      return this.#failed(
        "provider_not_catalogued",
        nearest === undefined
          ? `The host does not know the provider ${answers.provider}.`
          : `The host does not know the provider ${answers.provider}; did you mean ${nearest}?`,
      );
    }
    record("provider");
    if (answers.stopAfter === "provider") return this.#interrupted("provider");

    // 3. The name this run writes, decided before anything is written.
    //
    // §Failure and recovery separates a step's refusal from a failed verification by what it may claim:
    // a refusal "left the configuration as it found it". A collision found after the credential was stored
    // would break that claim twice over — the run reports that nothing was written while the store holds a
    // key it replaced, and the profile that still references `ohara://credential/<provider>` now resolves to
    // a value the person entered for a profile that was never created.
    const naming = this.#profileIdFor(answers);
    if (!naming.ok) {
      return this.#failed(
        "profile_id_taken",
        `${naming.taken} is already a profile id in this document; this run needs a name of its own.`,
      );
    }
    const profileId = naming.profileId;
    // `docs/views/app-configuration.md` §Configuration file states the grammar every id obeys, and a name
    // that broke it would be written as a header the parser cannot read back — reported as "the document
    // could not be written", which sends the caller looking at the file rather than at the name it supplied.
    // `renameProfile` already refuses on the same rule; this is the other door into the same document.
    if (!isProfileId(profileId)) {
      return this.#failed(
        "profile_id_invalid",
        `${profileId} is not a profile id: lowercase letters, digits and dashes, not beginning or ending with a dash.`,
      );
    }

    // The model is the other value that can be refused, and it is refused here for the same reason: a name
    // no provider serves is known before the credential is stored, so neither refusal leaves a secret behind.
    if (answers.model.trim().length === 0) {
      return this.#failed("model_missing", "A model is required.");
    }
    // §Ones the catalog does not serve: a name the runtime does not resolve "never advances:
    // written into configuration it fails at host startup, where nobody is watching for it."
    //
    // Asked the way a launch asks — the runtime registers the provider and resolves the name — rather
    // than by comparing against a list, because a declared model entry can pass an id comparison and
    // still fail the lookup the session makes.
    if ((await modelResolutionOf(registration, answers.model)) !== "resolved") {
      const nearest = nearestCataloguedModel(answers.provider, answers.model);
      return this.#failed(
        "model_not_served",
        nearest === undefined
          ? `${answers.provider} does not serve ${answers.model}.`
          : `${answers.provider} does not serve ${answers.model}; did you mean ${nearest}?`,
      );
    }

    // 4. The credential. Written to the store, referenced from the configuration.
    //
    // A step that is already recorded is not asked again, which is what makes a resume
    // a resume: the later run may have no credential to offer, and refusing it for that
    // would make the run stop at a question it already answered.
    const credentialRef = `ohara://credential/${answers.provider}`;
    if (!stepIds.includes("credential")) {
      if (answers.credentialAlreadyStored === true) {
        // §Credential: browser sign-in is "the provider's own flow", and that flow wrote the credential
        // already — a refresh token, an access token and an expiry. Re-writing the access token over it would
        // drop the refresh token, and the session would stop at the first expiry with nothing to renew from.
        // What is checked instead is that a credential is there: a flow that reported success and left
        // nothing on disk is a failure at this step, not a profile to write.
        if (this.#credentials.resolve(credentialRef, this.#options.environment) === undefined) {
          return this.#failed("credential_unavailable", "The sign-in finished without storing a credential.");
        }
      } else {
        if (answers.credential.length === 0) {
          // "An empty value fails the step; a value is never echoed back."
          return this.#failed("credential_empty", "The credential was empty.");
        }
        await this.#credentials.write(credentialRef, answers.credential);
      }
      record("credential");
      if (answers.stopAfter === "credential") return this.#interrupted("credential");
    }

    // 5. The profile, written into the one configuration document.
    const saved = this.#writeProfile({
      profileId,
      provider: answers.provider,
      model: answers.model,
      credentialRef,
      // `local` is `quickstart` plus a loopback-only bind, so the two modes differ here
      // and nowhere else. A `manual` run asks, and this seam does not have the answer
      // until it does, so it keeps the loopback bind it can justify.
      bind: answers.mode === "manual" ? "configurable" : "loopback",
    });
    if (!saved.ok) {
      return this.#failed(
        "configuration_invalid",
        saved.unreadable === undefined
          ? "The configuration document could not be written."
          : `The configuration document cannot be read, so it was not replaced: ${saved.unreadable}`,
      );
    }
    record("model");
    if (answers.stopAfter === "model") return this.#interrupted("model");

    // 5. Inputs: offered, not written. "Offers to open the editor; writes only if the
    // user saves", and an agent cannot save for them.
    // A run that offered the editor and was not told the user saved has passed this
    // step, not finished it: `docs/onboarding.md:141` says inputs "writes only if the
    // user saves", and nothing here can save for them.
    record("inputs", answers.inputsSaved === true ? "completed" : "skipped");
    if (answers.stopAfter === "inputs") return this.#interrupted("inputs");

    // 6. Verification, which is what makes onboarding finished. It uses the credential
    // the store holds rather than the one this run was handed: a resumed run was not
    // given one, and the value a user chose earlier is the one the profile names.
    const stored = this.#credentials.resolve(credentialRef, this.#options.environment);
    if (stored === undefined) {
      return this.#failed("credential_unavailable", "The credential for the configured profile is unavailable.");
    }
    // This is the completion that finishes the install: `docs/onboarding.md` §Verification — "Onboarding
    // is not finished when the prompts end; it is finished when a real completion succeeds."
    return this.#verifyAndReport(
      { profileId: profileId, provider: answers.provider, model: answers.model, credential: stored },
      true,
    );
  }

  /**
   * Checks whether a declared profile works, and reports what resolving it found.
   *
   * `docs/onboarding.md` §What a verification costs gives the two halves: resolving a profile reaches the
   * registration and catalog refusals with no call made, and only a resolved profile is sent the billable
   * completion that `live` asks for. §Verification adds that the check "does not write the profile, does
   * not store a credential, and does not record progress" — the install finished or it did not, and who
   * looked afterwards is not a fact about it.
   *
   * `profileId` names one profile; its absence checks every profile the document declares.
   */
  async verify(
    options: { profileId?: string; live: boolean },
  ): Promise<OnboardingVerification | OnboardingVerification[]> {
    const document = this.#configuration.read();
    // A document this host cannot read has no profile in it, and `profile_missing` would send the user to
    // an onboarding that writes over the file it could not read.
    if (document.unreadable !== undefined) {
      return this.#failed(
        "configuration_invalid",
        `The configuration document cannot be read: ${document.unreadable}`,
      );
    }

    if (options.profileId !== undefined && options.profileId.length > 0) {
      return options.live ? this.verifyNamed(options.profileId) : this.#resolveNamed(options.profileId);
    }

    const declared = this.declaredProfiles();
    if (declared.length === 0) {
      return this.#failed(
        "profile_missing",
        "The document declares no profile. Run `ohara onboard` to write the first.",
      );
    }
    const reports: OnboardingVerification[] = [];
    for (const profile of declared) {
      const report = options.live
        ? await this.verifyNamed(profile.profileId)
        : this.#resolveNamed(profile.profileId);
      // The array is one answer per profile, so a failure in one is a row rather than the end of the
      // walk: §Failure and recovery separates "which profiles are broken" from "this run failed".
      reports.push(await report);
    }
    return reports;
  }

  /**
   * Carries out a rename or a removal, which are the two intents that collect no provider value.
   *
   * §Flow: "A run that only renames or removes a profile visits the library and its own confirmation, then
   * reports: those two intents write a section's name or its presence, and neither asks a provider
   * question." Reporting a verification outcome here would claim a call this run never made, so the report
   * says what was written and offers the command that starts the host.
   */
  async #completeProfileEdit(answers: OnboardingAnswers): Promise<OnboardingVerification> {
    const intent = answers.intent;
    const targetId = answers.targetProfileId ?? "";
    if (targetId.length === 0) {
      return this.#failed("profile_missing", `A run that ${intent === "rename" ? "renames" : "removes"} a profile has to name one.`);
    }
    const edit = intent === "rename"
      ? await this.renameProfile(targetId, answers.newProfileId ?? "")
      : await this.removeProfile(targetId);
    if (!edit.ok) return this.#failed("configuration_invalid", edit.error ?? "The edit was refused.");
    // The id the run left in the document: the new one for a rename, and none for a removal.
    const written = intent === "rename"
      ? this.declaredProfiles().find((profile) => profile.profileId === (answers.newProfileId ?? ""))
      : undefined;
    // `not_verified`: this run wrote a section's name or its absence and sent no call, so it may not report
    // the success a completion defines.
    this.#lastReport = {
      profileId: written?.profileId ?? (intent === "rename" ? targetId : ""),
      model: written?.model ?? "",
      outcome: "not_verified",
      latencyMs: 0,
      nextCommand: "ohara serve",
    };
    return this.#lastReport;
  }

  /**
   * Resolves one named profile and sends it the completion.
   *
   * `docs/onboarding.md` §What a verification costs: "Only a profile that resolves is sent a completion,
   * and that call is billable." The name is the caller's input rather than a document preference, which is
   * what lets a check reach a profile other than the one an install last wrote.
   */
  async verifyNamed(profileId: string): Promise<OnboardingVerification> {
    const document = this.#configuration.read();
    if (document.unreadable !== undefined) {
      return this.#failed("configuration_invalid", `The configuration document cannot be read: ${document.unreadable}`);
    }
    const profile = this.declaredProfiles().find((candidate) => candidate.profileId === profileId);
    if (profile === undefined) {
      return this.#failed("profile_missing", `The document declares no profile named ${profileId}.`);
    }
    const credential = this.#credentials.resolve(profile.credentialRef, this.#options.environment);
    if (credential === undefined) {
      return this.#failed("credential_unavailable", "The credential for the configured profile is unavailable.");
    }
    // A check, not a step: `ohara verify` reports whether this profile works and records nothing.
    return this.#verifyAndReport(
      { profileId, provider: profile.provider, model: profile.model, credential },
      false,
    );
  }

  /**
   * Resolves one named profile without sending anything.
   *
   * `docs/onboarding.md` §What a verification costs: resolving "reaches the `verification_unavailable` and
   * `provider_not_configured` refusals with no call made", so this half is free and is what a bare
   * `ohara verify` runs. A profile that resolves is reported as such rather than as a success: no model
   * spoke, and §Verification reserves success for a completion that succeeded.
   */
  async #resolveNamed(profileId: string): Promise<OnboardingVerification> {
    const document = this.#configuration.read();
    if (document.unreadable !== undefined) {
      return this.#failed("configuration_invalid", `The configuration document cannot be read: ${document.unreadable}`);
    }
    const profile = this.declaredProfiles().find((candidate) => candidate.profileId === profileId);
    if (profile === undefined) {
      return this.#failed("profile_missing", `The document declares no profile named ${profileId}.`);
    }
    const credential = this.#credentials.resolve(profile.credentialRef, this.#options.environment);
    if (credential === undefined) {
      return this.#failed(
        "credential_unavailable",
        `The credential ${profile.credentialRef} for ${profileId} is unavailable.`,
        { profileId, model: profile.model },
      );
    }
    // Resolution is the whole check: registering the provider, finding the model on what it serves, and
    // reading the credential are the three facts that decide whether a completion could be sent at all.
    // The model is asked of the same resolution a launch makes, so a name no provider serves is reported
    // here rather than only when `--live` reaches the network.
    const resolution = providerRegistrationOf(profile.provider, this.#options.environment);
    if (!resolution.ok) {
      return this.#failed(
        "provider_not_configured",
        `${profile.provider} is not configured on this host.`,
        { profileId, model: profile.model },
      );
    }
    if ((await modelResolutionOf(resolution, profile.model)) !== "resolved") {
      return this.#failed(
        "verification_unavailable",
        `${profile.model} is not served by ${profile.provider}, so no completion could be sent.`,
        { profileId, model: profile.model },
      );
    }
    return {
      profileId,
      model: profile.model,
      outcome: "resolved",
      latencyMs: 0,
      nextCommand: `ohara verify --profile ${profileId} --live`,
    };
  }

  /**
   * Rewrites one profile's values, optionally storing the credential they name.
   *
   * A `change` writes through this rather than through `complete`, because `complete` walks the whole flow
   * and would re-ask the values the reader did not choose to change. The section keeps its id and its
   * position; only the values it holds are replaced.
   *
   * The credential is written before the document, so a run that fails to store it leaves the reference
   * pointing at the value it already named rather than at one nothing wrote.
   */
  async replaceProfileValues(profile: ProfileSection & { credential?: string }): Promise<{ ok: boolean; error?: string }> {
    // The value is stored before the document is written, so a run that fails to store it leaves the
    // section pointing at the reference it already held rather than at one nothing is behind.
    if (profile.credential !== undefined && profile.credential.length > 0) {
      await this.#credentials.write(profile.credentialRef, profile.credential);
    }
    return this.#edit((text) => replaceProfileSection(text, {
      profileId: profile.profileId,
      provider: profile.provider,
      model: profile.model,
      credentialRef: profile.credentialRef,
    }));
  }

  /**
   * Sends the one completion and reports what it found.
   *
   * `select` is whether this run *wrote* the profile it is verifying. §What it writes: "Onboarding sets the
   * document's `selected_profile` to the id it wrote, because the run it just verified is the one a launch
   * that names no profile should use." A run that wrote nothing — `--verify-only`, `--profile <id>` — did not
   * choose a profile, and moving the selection would make a check into a change of which profile the host
   * launches: the reader asked whether B works, not for B to become the default.
   */
  async #verifyAndReport(
    profile: { profileId: string; provider: string; model: string; credential: string },
    /**
     * Whether this completion decides whether onboarding finished.
     *
     * `docs/onboarding.md` §What a verification costs: "It does not write the profile, does not store a
     * credential, and does not record progress." A run of `ohara verify` asks whether a profile works; it
     * is an event in the life of a configuration rather than a fact about the install, so it may not move
     * the record `resumeStep` reads.
     */
    recordsProgress: boolean,
  ): Promise<OnboardingVerification> {
    const startedAt = Date.now();
    try {
      await this.#options.verify(profile);
    } catch (error) {
      // The provider's own error, with the credential removed.
      //
      // Verbatim is right for the diagnosis — a paraphrase sends the user looking in the
      // wrong place — but `docs/onboarding.md` §Acceptance: "A credential is never present in
      // the written configuration file, in stdout, or in the progress record." A provider that
      // echoes the request it rejected (a header, a body, a bearer token) would put the
      // credential in a report this method returns and the CLI prints. Both requirements hold
      // at once only if the text survives and the secret does not.
      const message = redactCredential(error instanceof Error ? error.message : String(error), profile.credential);
      const [code, ...rest] = message.split(":");
      this.#lastReport = {
        profileId: profile.profileId,
        model: profile.model,
        outcome: "failed",
        error: { code: (code ?? "verification_failed").trim(), message: (rest.join(":") || message).trim() },
        latencyMs: Date.now() - startedAt,
        // A profile that did not resolve is not a repair this command knows: the model step is, and only
        // an onboarding run reaches it.
        nextCommand: "ohara onboard",
      };
      if (recordsProgress) {
        this.#writeProgress({ completedStepIds: [...this.progress().completedStepIds.filter((id) => id !== "verify")], updatedAt: this.#now() });
      }
      return this.#lastReport;
    }
    if (recordsProgress) {
      const completed = this.progress().completedStepIds;
      this.#writeProgress({ completedStepIds: [...new Set([...completed, "verify"])], updatedAt: this.#now() });
    }
    this.#lastReport = {
      profileId: profile.profileId,
      model: profile.model,
      outcome: "succeeded",
      latencyMs: Date.now() - startedAt,
    };
    return this.#lastReport;
  }

  #interrupted(step: OnboardingStep): OnboardingVerification {
    const progress = this.progress();
    this.#writeProgress({ ...progress, interruptedAt: step, updatedAt: this.#now() });
    this.#lastReport = {
      profileId: "",
      model: "",
      outcome: "failed",
      error: { code: "interrupted", message: `Onboarding stopped after ${step}.` },
      latencyMs: 0,
      nextCommand: "ohara onboard",
    };
    return this.#lastReport;
  }

  /**
   * A refusal, with the profile it is about when there is one.
   *
   * An onboarding run that refuses a value has written nothing, so it has no profile to name. A check of a
   * named profile does: "which one is broken" is the question `ohara verify` was added to answer, and a
   * report that dropped the id would answer it with a message about a model the reader has to match back
   * to a section by eye.
   */
  #failed(code: string, message: string, subject?: { profileId: string; model: string }): OnboardingVerification {
    this.#lastReport = {
      profileId: subject?.profileId ?? "",
      model: subject?.model ?? "",
      outcome: "failed",
      error: { code, message },
      latencyMs: 0,
      nextCommand: "ohara onboard",
    };
    return this.#lastReport;
  }

  /**
   * The section id this run writes, or a refusal when the composed one is taken.
   *
   * §What it writes: "The profile id is the one the run composes from the provider and the model, and the
   * user may replace it. A composed id that another profile already holds is not silently suffixed: the run
   * asks for a name instead, because a suffix states a relationship between two profiles that nobody
   * chose."
   *
   * The answer wins over the derivation because it is the one the user confirmed. A run that supplies none
   * gets the composed id — `deepseek-flash`, not `deepseek`, because one provider serves several models and
   * a provider-named section says only which account it uses.
   */
  #profileIdFor(answers: OnboardingAnswers): { ok: true; profileId: string } | { ok: false; taken: string } {
    const document = this.#configuration.read();
    const declared = document.unreadable === undefined ? declaredProfileIdsOf(document.value) : [];
    const profileId = answers.profileId !== undefined && answers.profileId.length > 0
      ? answers.profileId
      : profileIdFrom(answers.provider, answers.model);
    // Numbering one instead would write a name the person was never asked about, and the number would
    // outlive the reason it was given — a `-2` left behind says two things are alike when only their
    // provider is.
    return declared.includes(profileId) ? { ok: false, taken: profileId } : { ok: true, profileId };
  }

  #writeProfile(
    profile: ProfileSection & { bind: "loopback" | "configurable" },
  ): { ok: boolean; unreadable?: string; profileId?: string } {
    const current = this.#configuration.read();
    // `docs/views/app-configuration.md` §Configuration file: "An existing file is never overwritten, and
    // a file that fails to parse is reported rather than replaced with defaults." A file that cannot be
    // read is the same failure with one more cause: writing over it would replace it with the seed plus
    // one section, which is the replacement the sentence forbids. Onboarding reports it and writes
    // nothing.
    if (current.unreadable !== undefined) return { ok: false, unreadable: current.unreadable };
    // The document is edited rather than regenerated, so a user's own keys, comments
    // and ordering survive an onboarding run. The contract is explicit that the panel
    // and onboarding edit the same document.
    const text = replaceConnectionBind(replaceProfileSection(current.text, profile), profile.bind);
    const result = this.#configuration.save(current.revision, text);
    return { ok: result.ok, profileId: profile.profileId };
  }

  #progressPath(): string {
    return join(this.#options.dataRoot, "runtime", PROGRESS_FILENAME);
  }

  #writeProgress(progress: OnboardingProgress): void {
    mkdirSync(join(this.#options.dataRoot, "runtime"), { recursive: true });
    // `0600`: device-local bookkeeping, and an ordinary read only needs to know that
    // onboarding is unfinished.
    writeFileSync(this.#progressPath(), `${JSON.stringify(progress, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  }

  #now(): string {
    return this.#options.now?.() ?? new Date().toISOString();
  }
}

/**
 * The text with the credential replaced.
 *
 * `docs/onboarding.md` §Acceptance: "A credential is never present in the written
 * configuration file, in stdout, or in the progress record." Provider errors are the one
 * place an outside system can hand the credential back: a request that was rejected is often
 * quoted in full, and a bearer token in that quote would reach the terminal, a scrollback
 * buffer and any transcript of the session.
 *
 * A replacement rather than a refusal: the rest of the message is what tells the user which
 * endpoint rejected them and why, and dropping all of it to protect one substring would trade
 * one bad outcome for another.
 */
export function redactCredential(text: string, credential: string): string {
  // An empty credential would match everywhere and replace the whole message with the
  // marker, which is worse than showing it.
  if (credential.length === 0) return text;
  return text.split(credential).join("[redacted]");
}

/**
 * One `[profiles.<id>]` section as a record, or `undefined` when the section is not a profile.
 *
 * Requires the three values together: a section missing one is not a profile, and reading it as one
 * would present a launch target the host refuses at the reference rather than at the row that named it.
 */
function profileOfRecord(section: unknown, profileId: string): ProfileSection | undefined {
  if (typeof section !== "object" || section === null) return undefined;
  const record = section as Record<string, unknown>;
  const provider = record["provider"];
  const model = record["model"];
  const credentialRef = record["credential_ref"];
  if (typeof provider !== "string" || typeof model !== "string" || typeof credentialRef !== "string") return undefined;
  return { profileId, provider, model, credentialRef };
}
