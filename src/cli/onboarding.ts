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
import { selectedProfileOf } from "./configured-profile.js";
import { nearestCataloguedModel, nearestCataloguedProvider } from "../pi/model-catalog.js";
import { modelResolutionOf, providerRegistrationOf } from "../pi/provider-configuration.js";

/** The steps in the order the documented flow asks them. */
export const ONBOARDING_STEPS = ["data-root", "provider", "credential", "model", "inputs", "verify"] as const;

export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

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
 */
export interface OnboardingVerification {
  profileId: string;
  model: string;
  outcome: "succeeded" | "failed";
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
        updatedAt: parsed.updatedAt ?? this.#now(),
      };
    } catch {
      return { completedStepIds: [], updatedAt: this.#now() };
    }
  }

  /**
   * The first step that has not completed.
   *
   * `undefined` when every step is done, which is not the same as "all six ran": a
   * run that completed through verification is finished, and asking it to resume
   * would re-send the completion.
   */
  resumeStep(): OnboardingStep | undefined {
    const done = new Set([...this.progress().completedStepIds, ...(this.progress().skippedStepIds ?? [])]);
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
   * The profile the configuration already names, or `undefined` when it names none.
   *
   * `docs/onboarding.md` §Failure and recovery: "Existing profile | Shows the current value and asks before
   * replacing". The session needs the current value to show it, and it asks this rather than reading the
   * document itself: a second reader would eventually disagree with the writer about which fields make a
   * profile, and the disagreement would land on the one question a re-running user is most afraid of.
   */
  /**
   * The profile the document selects, or `undefined` when it selects none.
   *
   * `docs/onboarding.md` §Failure and recovery: "Existing profile | Shows the current value and asks before
   * replacing". The session needs the current value to show it, and it asks this rather than reading the
   * document itself: a second reader would eventually disagree with the writer about which fields make a
   * profile, and the disagreement would land on the one question a re-running user is most afraid of.
   *
   * The selected profile rather than a reserved section: §What it writes names the section after the
   * provider, so a rule that looked under `default` would find nothing this run wrote and report every
   * completed onboarding as unconfigured.
   */
  currentProfile(): ProfileSection | undefined {
    const document = this.#configuration.read();
    if (document.unreadable !== undefined) return undefined;
    const selection = selectedProfileOf(document.value);
    return selection.kind === "selected"
      ? { profileId: selection.id, provider: selection.profile.provider, model: selection.profile.model, credentialRef: selection.profile.credentialRef }
      : undefined;
  }

  #lastReport: OnboardingVerification | undefined;

  async complete(answers: OnboardingAnswers): Promise<OnboardingVerification> {
    // §Resumability: "An interrupted run resumes at the first incomplete step and shows
    // what is already configured." So the run starts from what is already recorded: a
    // fresh list here would make every resume restart and the progress record a lie
    // about work that was already done.
    const stepIds = [...this.progress().completedStepIds];
    const skippedIds = [...(this.progress().skippedStepIds ?? [])];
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

    // 2. The provider. §Failure and recovery: a provider this host does not know is a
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

    // 3. The credential. Written to the store, referenced from the configuration.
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

    // 4. The model, written into the one configuration document.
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
    const profileId = this.#profileIdFor(answers);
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
    return this.#verifyAndReport({ profileId: profileId, provider: answers.provider, model: answers.model, credential: stored });
  }

  /**
   * Re-runs only the verification step.
   *
   * §Failure and recovery: "`--verify-only` retries". The answers come from the
   * configuration that is already written, so nothing is asked again.
   */
  async verifyOnly(): Promise<OnboardingVerification> {
    const document = this.#configuration.read();
    // A document this host cannot read has no profile in it, and `profile_missing` would send the user
    // to run an onboarding that writes over the file it could not read. The two failures are different
    // facts and the message says which.
    if (document.unreadable !== undefined) {
      return this.#failed(
        "configuration_invalid",
        `The configuration document cannot be read: ${document.unreadable}`,
      );
    }
    const profile = selectedProfileOf(document.value);
    if (profile.kind !== "selected") {
      // §Configuration file: selecting nothing is legal, so the honest sentence names what is missing
      // rather than calling the document broken. A broken selection is the gate's failure and never
      // reaches here, but saying "nothing is selected" for it too would hide the id that disagrees.
      return this.#failed(
        "profile_missing",
        profile.kind === "broken"
          ? `selected_profile names ${profile.id}, which the document does not declare.`
          : "No profile is selected; run onboarding first.",
      );
    }
    const credential = this.#credentials.resolve(profile.profile.credentialRef, this.#options.environment);
    if (credential === undefined) {
      return this.#failed("credential_unavailable", "The credential for the configured profile is unavailable.");
    }
    return this.#verifyAndReport({
      profileId: profile.id,
      provider: profile.profile.provider,
      model: profile.profile.model,
      credential,
    });
  }

  async #verifyAndReport(profile: { profileId: string; provider: string; model: string; credential: string }): Promise<OnboardingVerification> {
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
        nextCommand: "ohara onboard --verify-only",
      };
      this.#writeProgress({ completedStepIds: [...this.progress().completedStepIds.filter((id) => id !== "verify")], updatedAt: this.#now() });
      return this.#lastReport;
    }
    // §Observable checks: the selection is written once the verification succeeds, never before, so a
    // failed run leaves the profile written and unselected rather than handing the next launch a
    // configuration this run already knows does not work.
    this.#selectProfile(profile.profileId);
    const completed = this.progress().completedStepIds;
    this.#writeProgress({ completedStepIds: [...new Set([...completed, "verify"])], updatedAt: this.#now() });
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

  #failed(code: string, message: string): OnboardingVerification {
    this.#lastReport = {
      profileId: "",
      model: "",
      outcome: "failed",
      error: { code, message },
      latencyMs: 0,
      nextCommand: "ohara onboard",
    };
    return this.#lastReport;
  }

  /**
   * The section id this run writes.
   *
   * §What it writes: "the provider's id when the document has no other profile, and a name the user
   * confirms otherwise, because two providers configured side by side cannot both be `anthropic`". The
   * answer wins over the derivation because it is the one the user confirmed; a run that supplies none
   * gets the provider's id, which is right whenever no other profile holds it.
   */
  #profileIdFor(answers: OnboardingAnswers): string {
    if (answers.profileId !== undefined && answers.profileId.length > 0) return answers.profileId;
    const document = this.#configuration.read();
    const declared = document.unreadable === undefined ? declaredProfileIdsOf(document.value) : [];
    // Every other profile is one the document already holds, so a provider id already in that list would
    // collide with it. Suffixing rather than failing keeps a second run on the same provider advancing:
    // the user reconfigures that provider, and the contradictory id was never theirs.
    if (!declared.includes(answers.provider)) return answers.provider;
    let counter = 2;
    while (declared.includes(`${answers.provider}-${counter}`)) counter += 1;
    return `${answers.provider}-${counter}`;
  }

  /**
   * Records the id this run wrote as the document's selection.
   *
   * §Observable checks: "Onboarding also sets the document's `selected_profile` to the id it wrote,
   * because the run it just verified is the one a launch that names no profile should use. It does so
   * once the verification succeeds: a profile that failed verification stays written and unselected, so
   * a later launch does not inherit a configuration this run already knows does not work."
   */
  #selectProfile(profileId: string): { ok: boolean; unreadable?: string } {
    const current = this.#configuration.read();
    if (current.unreadable !== undefined) return { ok: false, unreadable: current.unreadable };
    const result = this.#configuration.save(current.revision, replaceSelection(current.text, profileId));
    return { ok: result.ok };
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
 * The section ids a document declares, in document order.
 *
 * The id a run derives has to avoid these: §What it writes makes the provider's id the answer only
 * "when the document has no other profile", so colliding would overwrite a section the user wrote.
 */
export function declaredProfileIdsOf(value: Record<string, unknown>): string[] {
  const profiles = value["profiles"];
  if (typeof profiles !== "object" || profiles === null) return [];
  return Object.keys(profiles as Record<string, unknown>);
}

/**
 * Rewrites `selected_profile` in the document, or inserts it when the document names none.
 *
 * A document-level key, so it belongs before the first table: TOML reads a bare key after a `[section]`
 * header as that section's, and `selected_profile` written there would be a value nothing reads. The
 * field goes immediately above the first header, which is where it stays readable as a statement about
 * the whole document rather than one section of it.
 */
export function replaceSelection(text: string, profileId: string): string {
  const line = `selected_profile = "${profileId}"`;
  const lines = text.split("\n");
  // The whole key, not its beginning: a prefix match rewrites `selected_profile_note` and any other
  // key sharing the first characters, and this command would destroy a value it never wrote.
  const key = /^(?:selected_profile)$/;
  const existing = lines.findIndex((candidate) => {
    const assignment = /^([A-Za-z0-9_.-]+)\s*=/.exec(candidate.trim());
    return assignment !== null && key.test(assignment[1]!);
  });
  if (existing !== -1) {
    return [...lines.slice(0, existing), line, ...lines.slice(existing + 1)].join("\n");
  }
  const firstHeader = lines.findIndex((candidate) => /^\s*\[/.test(candidate));
  if (firstHeader === -1) return `${text.replace(/\n*$/, "\n")}${line}\n`;
  return [...lines.slice(0, firstHeader), line, ...lines.slice(firstHeader)].join("\n");
}

/**
 * Records which bind the run chose, in the `[connection]` section.
 *
 * `docs/onboarding.md` §Modes makes the bind the one thing `local` adds to
 * `quickstart`, so it is the one connection value a mode decides. Everything else in
 * the section is the default the file already holds.
 */
export function replaceConnectionBind(text: string, bind: "loopback" | "configurable"): string {
  const line = `bind = "${bind}"`;
  const lines = text.split("\n");
  const start = lines.findIndex((candidate) => candidate.trim() === "[connection]");
  if (start === -1) return `${text.replace(/\n*$/, "\n")}\n[connection]\n${line}\n`;
  let end = start + 1;
  while (end < lines.length && !/^\s*\[/.test(lines[end]!)) end += 1;
  // The run of lines between two headers ends with the blank line that separates them, and that blank
  // belongs to the document rather than to the section above it: appending after it puts the new key on
  // the next table's doorstep, where the file reads as though the table were part of this section.
  let content = end;
  while (content > start + 1 && lines[content - 1]!.trim() === "") content -= 1;
  const section = lines.slice(start + 1, content);
  const existing = section.findIndex((candidate) => candidate.trim().startsWith("bind"));
  const next = existing === -1
    ? [...section, line]
    : [...section.slice(0, existing), line, ...section.slice(existing + 1)];
  return [...lines.slice(0, start + 1), ...next, ...lines.slice(content)].join("\n");
}

/**
 * One `[profiles.<id>]` section: the id it is filed under and the three values it holds.
 *
 * A type rather than four loose parameters because they are one thing wherever they travel: the writer
 * composes them into a section, the reader returns them, and the verifier takes the two it can use. An
 * id passed beside them in one place and bundled in another is how a writer and a reader end up
 * addressing different sections.
 */
export interface ProfileSection {
  profileId: string;
  provider: string;
  model: string;
  credentialRef: string;
}

/**
 * Rewrites `[profiles.<id>]` in place, leaving everything else byte-for-byte.
 *
 * Written as a line edit rather than a re-serialisation because the same document
 * carries the user's comments and key order, and "the editor does not reformat the
 * file on save".
 *
 * The id is a parameter rather than a constant: §What it writes makes the section the provider's id,
 * or a name the user confirmed, so a fixed name here would write a section the reader does not select.
 */
export function replaceProfileSection(text: string, profile: ProfileSection): string {
  const header = `[profiles.${profile.profileId}]`;
  const replacement = [
    header,
    `provider = "${profile.provider}"`,
    `model = "${profile.model}"`,
    `credential_ref = "${profile.credentialRef}"`,
  ];
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === header);
  if (start === -1) {
    // No section yet: append one, with a blank line so the document stays readable.
    return `${text.replace(/\n*$/, "\n")}\n${replacement.join("\n")}\n`;
  }
  let end = start + 1;
  while (end < lines.length && !/^\s*\[/.test(lines[end]!)) end += 1;
  return [...lines.slice(0, start), ...replacement, ...lines.slice(end)].join("\n");
}
