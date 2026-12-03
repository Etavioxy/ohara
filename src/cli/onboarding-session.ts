/**
 * The interactive `ohara onboard` session.
 *
 * `docs/onboarding.md` §Flow gives six steps, and §Why a command rather than a document gives the reason
 * they are asked one at a time: a person who has just installed O'Hara cannot write a correct profile. Three
 * rules shape this module.
 *
 * - **Steps 2 and 4 present a choice read from the catalog.** "Steps 2 and 4 present a choice rather than a
 *   blank prompt, and both read their candidates from the catalog instead of from a list written into this
 *   document." A provider list of forty-three and a model list of up to four hundred are not answerable from
 *   a bare prompt, and a list copied into this command would keep offering a provider Pi dropped.
 * - **Step 3 offers the ways the provider declares.** `docs/onboarding.md` §Credential: "The choices come
 *   from the provider's own `auth` declaration in the catalog, not from a table this command keeps." An
 *   OAuth provider gets the sign-in first, because a subscription holder has no key to paste; a provider
 *   that declares only a key gets the paste alone, because a sign-in it never issued is a page that does not
 *   exist.
 * - **The interactive run prints text, and only a redirected run prints the object.** [run-lifecycle
 *   §Output mode] owns the rule: stdout decides, a flag does not. Doing it any other way means the person at
 *   the terminal reads a JSON document, which is the output of a command for a program.
 *
 * The session owns the printing and the asking. It does not own the writing: `OnboardingService` decides
 * what a run records, what it refuses, and what it writes, so a check of the writing path does not have to
 * drive a terminal, and a change to the printing cannot change what lands on disk.
 */

import type { AuthEvent, AuthPrompt } from "@earendil-works/pi-ai";
import { cataloguedModels, cataloguedProvider, cataloguedProviderEntries, nearestCataloguedModel, servesModel } from "../pi/model-catalog.js";
import { ONBOARDING_STEPS, type OnboardingService, type OnboardingStep, type OnboardingVerification, type ProfileSection } from "./onboarding.js";
import { isProfileId, profileIdFrom } from "./configuration-text.js";
import { readHiddenLine, HiddenInputCancelled } from "./hidden-input.js";
import { ChoiceCancelled, readChoice, type ChoiceCandidate } from "./choice.js";
import { createStyle, type TerminalStyle } from "./terminal-style.js";
import { eventText, signInWith } from "./sign-in.js";
import { INPUT_FILENAMES } from "../host/inputs.js";

/** The terminal this session reads and writes. Two streams, so a check supplies two objects. */
export interface SessionTerminal {
  input: {
    isTTY: boolean;
    setRawMode?(mode: boolean): void;
    on(event: "data", listener: (chunk: Buffer) => void): void;
    off(event: "data", listener: (chunk: Buffer) => void): void;
    resume?(): void;
    pause?(): void;
  };
  output: { write(chunk: string): void };
}

export interface OnboardingSessionOptions {
  service: OnboardingService;
  terminal: SessionTerminal;
  dataRoot: string;
  environment: Record<string, string | undefined>;
  /** How the position and the states are drawn. Colour is decided by the caller from the stream. */
  style?: TerminalStyle;
  /** Where the resolved data root is, for the first step's report. */
  resolvedDataRoot?: string;
}

/** The steps in the order the flow asks them, as the position a reader needs it. */
const TOTAL_STEPS = ONBOARDING_STEPS.length;

/**
 * The position a step reports, counted from the flow rather than spelled at each call.
 *
 * A literal per site is how a flow that gained a step kept printing "Step 6 of 6" beside a seventh
 * question, which reads as a list the reader has already finished.
 */
const positionOf = (step: OnboardingStep): number => ONBOARDING_STEPS.indexOf(step) + 1;

const STEP_TITLES: Record<OnboardingStep, string> = {
  "data-root": "Data root",
  library: "Profiles",
  provider: "Provider",
  credential: "Credential",
  model: "Model",
  inputs: "Inputs",
  verify: "Verification",
};

/**
 * Runs the interactive flow and prints what it did.
 *
 * Resolves with the report the service produced either way, so the caller has one value to exit on. The
 * printing is already done by then: a caller that printed the report again would print the object to a
 * person who read the text.
 */
export async function runOnboardingSession(options: OnboardingSessionOptions): Promise<OnboardingVerification> {
  const style = options.style ?? createStyle({ colour: false });
  const write = (text: string): void => { options.terminal.output.write(`${text}\n`); };
  const dataRoot = options.resolvedDataRoot ?? options.dataRoot;

  // §Flow step 1 reports the path and confirms it. Not asked as a text field: a person who has just
  // installed O'Hara does not know where it should live, and `OHARA_DATA_ROOT` is the way to say otherwise.
  write(style.heading("O'Hara setup"));
  write(style.step(STEP_TITLES["data-root"], positionOf("data-root"), TOTAL_STEPS));
  write(`  ${style.muted(dataRoot)}`);
  write(`  ${style.muted("Set OHARA_DATA_ROOT to use a different directory.")}`);

  // §The library: "a document holding a profile is not a document asking to be overwritten: a person
  // with three providers configured opens this command to add a fourth." The list comes first so the
  // reader sees what exists, and the choice after it says what this run does to that list.
  write("");
  write(style.step(STEP_TITLES.library, positionOf("library"), TOTAL_STEPS));
  const declared = options.service.declaredProfiles();
  write("  Profiles in this document");
  if (declared.length === 0) {
    write(`  ${style.muted("No profile yet. This run writes the first one.")}`);
  } else {
    // Sequenced by the document, not by the selection: the order is what the file says, and a reader
    // comparing the list against their own file should be able to do it row by row.
    for (const profile of declared) {
      const marks = [
        (await options.service.launchable(profile)) ? undefined : "not launchable",
      ].filter((mark): mark is string => mark !== undefined);
      const detail = `${profile.provider} / ${profile.model}${marks.length === 0 ? "" : `  (${marks.join(", ")})`}`;
      write(`  ${profile.profileId.padEnd(20)}${style.muted(detail)}`);
    }
  }

  const intent = await askIntent(options, style, declared.length > 0);
  if (intent === "finish") return printed(style, write, options.service, dataRoot);
  if (intent === "rename" || intent === "remove") {
    return await editProfile(options, style, write, intent, dataRoot);
  }
  if (intent === "change") {
    return await changeProfile(options, style, write, dataRoot);
  }

  const provider = await askProvider(options, style);
  if (provider === undefined) return stopped(style, write, "Provider", options.service);

  const credential = await askCredential(options, style, provider);
  if (credential === undefined) return stopped(style, write, "Credential", options.service);

  const model = await askModel(options, style, provider);
  if (model === undefined) return stopped(style, write, "Model", options.service);

  // §What it writes: "The profile id is the one the run composes from the provider and the model, and the
  // user may replace it. A composed id that another profile already holds is not silently suffixed: the run
  // asks for a name instead, because a suffix states a relationship between two profiles that nobody chose."
  // The question is asked here rather than inside the service because the answer is the person's: a service
  // that could only refuse would leave the run with nothing to do about it.
  const profileId = await askProfileId(options, style, provider, model);
  if (profileId === undefined) return stopped(style, write, "Model", options.service);

  // §Flow step 5 offers the two files and records the step as passed rather than done: "Opening is not
  // writing, so this step records skipped". The files are seeded by the host's first run, so what is
  // offered here is their location, not a prompt for content.
  write("");
  write(style.step(STEP_TITLES.inputs, positionOf("inputs"), TOTAL_STEPS));
  write(`  ${INPUT_FILENAMES.aboutMe}  and  ${INPUT_FILENAMES.whither}`);
  write(`  ${style.muted(`Under ${dataRoot}; editable at any time.`)}`);

  write("");
  write(style.step(STEP_TITLES.verify, positionOf("verify"), TOTAL_STEPS));
  write(`  ${style.muted(`Sending one real call to ${provider} / ${model}.`)}`);

  const report = await options.service.complete({
    provider,
    model,
    profileId,
    // A sign-in wrote its own credential through the provider's flow, and the service is told that rather
    // than handed the access token back: re-writing the token would drop the refresh token beside it.
    ...(credential.kind === "signed-in"
      ? { credential: "", credentialAlreadyStored: true }
      : { credential: credential.value }),
  });

  printOutcome(style, write, report, provider, model, dataRoot);
  return report;
}

/**
 * What a run that was abandoned reports.
 *
 * Not success, and not the service's own `not_run`: a person who pressed Ctrl+C on the provider list
 * stopped a run that had started, and a report saying it never ran would be a different fact from the one
 * they performed.
 */
function stopped(
  style: TerminalStyle,
  write: (text: string) => void,
  step: string,
  service: OnboardingService,
): OnboardingVerification {
  const report = service.report();
  write("");
  write(style.warn(`Stopped at ${step}.`));
  write(`  ${style.muted("Nothing after it was written. Run the command again to continue from here.")}`);
  return {
    profileId: report.profileId,
    model: "",
    outcome: "failed",
    error: { code: "cancelled", message: `The run stopped at ${step}.` },
    latencyMs: 0,
    nextCommand: "ohara onboard",
  };
}
/**
 * The refusal codes a step reports before anything of its own is written.
 *
 * `docs/onboarding.md` §Failure and recovery separates them from a failed verification, and the difference is
 * what the report may claim: a step refusal left the configuration as it found it, so printing "the profile is
 * written" beside it would describe a file this run did not touch.
 */
const STEP_REFUSALS = new Set([
  "provider_missing",
  "provider_not_catalogued",
  "credential_empty",
  "credential_unavailable",
  "model_missing",
  "model_not_served",
  "profile_id_taken",
  "profile_id_invalid",
  "configuration_invalid",
  // A `--verify-only` with nothing selected and no name: §Verification — "fails with the selection named,
  // rather than picking a profile to test." It wrote and verified nothing, so printing "Configuration is
  // written but no call has succeeded" would describe a profile this run never looked at.
  "profile_missing",
]);

function printOutcome(
  style: TerminalStyle,
  write: (text: string) => void,
  report: OnboardingVerification,
  provider: string,
  model: string,
  dataRoot: string,
): void {
  write("");
  const refusal = report.error !== undefined && STEP_REFUSALS.has(report.error.code);
  if (refusal) {
    // A step refused its own value, so nothing was written and nothing was sent. Saying "Not connected" here
    // would blame the provider for a name this run never asked it about.
    write(style.warn("Not written"));
    write(`  ${style.fail(report.error?.message ?? "")}`);
    write("");
    write(style.heading("Next"));
    write(`  ${style.accent(report.nextCommand ?? "ohara onboard")}`);
    write(`  ${style.muted("Asks the step that was refused; what is already written is kept.")}`);
    return;
  }
  if (report.outcome === "succeeded") {
    write(style.ok("Connected"));
    write(`  ${style.muted("The profile is written and a real call succeeded.")}`);
  } else if (report.outcome === "resolved") {
    // `docs/onboarding.md` §What a verification costs: resolving alone reaches the registration and catalog
    // refusals with no call made, so it is a real answer to "could this be launched" that is not "it works".
    // Reporting it as a failure would send a person to repair a credential no provider has refused.
    write(style.ok("Resolvable"));
    write(`  ${style.muted("The provider, the model and the credential all resolve; no call was sent.")}`);
    if (report.nextCommand !== undefined) {
      write("");
      write(style.heading("Next"));
      write(`  ${style.accent(report.nextCommand)}`);
      write(`  ${style.muted("Sends the completion that proves it.")}`);
    }
    return;
  } else {
    write(style.fail("Not connected"));
    // §Verification: "A failed verification does not roll back the configuration. The profile stays written
    // and inactive." A person who read "failed" and nothing else would rewrite a configuration that is
    // already correct.
    write(`  ${style.muted("Configuration is written but no call has succeeded, so the host will not take work.")}`);
    if (report.error !== undefined) write(`  ${style.fail(report.error.message)}`);
  }
  write("");
  write(style.heading("Written"));
  write(`  ${provider} / ${model}`);
  write(`  ${style.muted(`${dataRoot}/config.toml`)}`);
  write(`  ${style.muted(`${dataRoot}/secrets/${provider}.secret`)}`);
  if (report.outcome === "succeeded") {
    write(`  ${style.muted(`Verified in ${report.latencyMs}ms`)}`);
  }
  write("");
  write(style.heading("Next"));
  if (report.outcome === "succeeded") {
    write(`  ${style.accent("ohara serve")}  ${style.muted("start the host")}`);
  } else {
    const command = report.nextCommand ?? "ohara onboard --verify-only";
    write(`  ${style.accent(command)}`);
    // The caption follows the command, because the two repairs are not the same words: `--verify-only` reuses
    // the written profile and asks nothing, and a plain `onboard` asks the step that was wrong. One caption for
    // both would promise a run of questions to a retry that has none.
    write(`  ${style.muted(command.includes("--verify-only")
      ? "Retries the check without asking again."
      : "Asks the step that was wrong; the rest is already written.")}`);
  }
}

/**
 * Prints the result of a `change` that had to verify what it wrote.
 *
 * Not `printOutcome`, because that printer reads a step refusal as "nothing was written" — which is what a
 * refusal means on the add path, where the value is refused before the document is touched. A change writes
 * first and verifies second, so a failure to find the credential leaves the field written; reporting it as
 * "Not written" would tell the reader their change did not take, and the next run would rewrite it.
 */
function printChanged(
  style: TerminalStyle,
  write: (text: string) => void,
  report: OnboardingVerification,
  provider: string,
  model: string,
  dataRoot: string,
  profileId: string,
): void {
  write("");
  if (report.outcome === "succeeded") {
    write(style.ok("Connected"));
    write(`  ${style.muted(`${profileId} is written and a real call succeeded.`)}`);
  } else {
    write(style.fail("Not connected"));
    // §Verification: "A failed verification does not roll back the configuration. The profile stays written
    // and inactive." The changed field is already in the file, so the sentence names what stands rather than
    // claiming the write did not happen.
    write(`  ${style.muted(`${profileId} is written with the new ${provider} / ${model}, but no call has succeeded.`)}`);
    if (report.error !== undefined) write(`  ${style.fail(report.error.message)}`);
  }
  write("");
  write(style.heading("Written"));
  write(`  ${style.muted(`${dataRoot}/config.toml`)}`);
  write(`  ${profileId}  ${style.muted(`${provider} / ${model}`)}`);
  if (report.outcome === "succeeded") write(`  ${style.muted(`Verified in ${report.latencyMs}ms`)}`);
  write("");
  write(style.heading("Next"));
  if (report.outcome === "succeeded") {
    write(`  ${style.accent("ohara serve")}  ${style.muted("start the host")}`);
  } else {
    write(`  ${style.accent(report.nextCommand ?? "ohara onboard --verify-only")}`);
  }
}

/**
 * Prints the result of `ohara onboard --verify-only` for a reader at a terminal.
 *
 * `docs/run-lifecycle.md` §Output mode: "Which of the two each run prints is decided by where stdout
 * goes, not by a flag, because the stream is where the reader is." A person who ran only the check is
 * still a person, so the object is the answer for a caller and this is the answer for them.
 *
 * The provider is taken rather than read from the report: an outcome carries the model it asked about,
 * and the message a person needs names both halves of what was verified.
 */
/**
 * Prints what a check found, for one profile or for every profile the document declares.
 *
 * A verification writes nothing, so it does not print what an onboarding run prints: no "Written" block and
 * no secrets path, because `docs/onboarding.md` §What a verification costs has it "does not write the
 * profile, does not store a credential". What it prints is the answer it set out to get — whether each named
 * profile resolves, and, when `--live` sent one, whether the model answered.
 */
export function reportVerify(options: {
  terminal: SessionTerminal;
  style: TerminalStyle;
  reports: readonly OnboardingVerification[];
  live: boolean;
}): void {
  const write = (text: string): void => { options.terminal.output.write(`${text}\n`); };
  write("");
  options.reports.forEach((report, index) => {
    if (index > 0) write("");
    const heading = options.reports.length > 1
      ? `${report.profileId}  ${options.style.muted(report.model)}`
      : `${report.profileId} / ${report.model}`;
    write(options.style.heading(heading));
    if (report.outcome === "succeeded") {
      write(`  ${options.style.ok("Connected")}  ${options.style.muted(`a real call answered in ${report.latencyMs}ms`)}`);
    } else if (report.outcome === "resolved") {
      // §What a verification costs: resolving reaches the registration and catalog refusals "with no call
      // made". Reporting it as a failure would send a person to repair a credential no provider refused.
      write(`  ${options.style.ok("Resolvable")}  ${options.style.muted("the provider, the model and the credential all resolve")}`);
    } else {
      write(`  ${options.style.fail("Not connected")}`);
      if (report.error !== undefined) write(`  ${options.style.fail(report.error.message)}`);
      else if (report.error === undefined && report.outcome === "failed") {
        write(`  ${options.style.muted("The profile could not be checked.")}`);
      }
    }
  });
  if (!options.live && options.reports.some((report) => report.outcome === "resolved")) {
    write("");
    write(options.style.muted("No call was sent. `--live` sends one completion per profile."));
  }
}

/**
 * Step 2: a filterable list of providers the catalog serves.
 *
 * The ordering is a claim about the common case, not a ranking: a provider that carries its own endpoint
 * works with a key alone, and one that does not reaches an account or a deployment that has to exist
 * already. Showing the first kind first makes the likely answer a row rather than a search result.
 */
async function askProvider(
  options: OnboardingSessionOptions,
  style: TerminalStyle,
): Promise<string | undefined> {
  const write = (text: string): void => { options.terminal.output.write(`${text}\n`); };
  const entries = cataloguedProviderEntries();
  const ordered = [...entries].sort((left, right) => {
    if (left.carriesEndpoint !== right.carriesEndpoint) return left.carriesEndpoint ? -1 : 1;
    return left.name.localeCompare(right.name);
  });
  const candidates: ChoiceCandidate[] = ordered.map((entry) => ({
    id: entry.id,
    label: entry.name,
    detail: [
      entry.modelCount === 0 ? "no models" : `${entry.modelCount} models`,
      entry.oauth === undefined ? "key" : "key or sign-in",
      entry.carriesEndpoint ? undefined : "needs your own endpoint",
    ].filter((part) => part !== undefined).join(" · "),
  }));

  write("");
  write(style.step(STEP_TITLES.provider, positionOf("provider"), TOTAL_STEPS));
  try {
    const outcome = await readChoice(options.terminal, { prompt: "  Choose a provider:", candidates });
    if (outcome.kind === "chosen") return outcome.candidate.id;
    // Typed text at a list with no match. The name is refused by the service if it is not one a launch could
    // register, and the refusal names the nearest entry — so this does not refuse here, where it would have
    // to keep a second copy of the rule.
    return outcome.text;
  } catch (error) {
    if (error instanceof ChoiceCancelled) return undefined;
    throw error;
  }
}

type CredentialAnswer =
  | { kind: "pasted"; value: string }
  | { kind: "signed-in" };

/**
 * Step 3: the ways this provider declares, with the sign-in first where it has one.
 *
 * `docs/onboarding.md` §Credential: "Where a provider declares both, browser sign-in comes first, because a
 * subscription holder has no key to paste." The choice is built from the declaration rather than from a
 * table, so a provider that gains OAuth upstream gains the option.
 */
async function askCredential(
  options: OnboardingSessionOptions,
  style: TerminalStyle,
  providerId: string,
): Promise<CredentialAnswer | undefined> {
  const write = (text: string): void => { options.terminal.output.write(`${text}\n`); };
  const entry = cataloguedProvider(providerId);
  write("");
  write(style.step(STEP_TITLES.credential, positionOf("credential"), TOTAL_STEPS));

  const signIn = entry?.oauth;
  const takesKey = entry?.acceptsApiKey ?? true;
  // An unknown provider has no declaration to read. The run still offers the paste, because the provider step
  // is where an unknown name is refused, and refusing again here would report the same fault twice.
  if (signIn === undefined && !takesKey) {
    write(`  ${style.muted(`${providerId} declares no way to authenticate.`)}`);
    return undefined;
  }

  const candidates: ChoiceCandidate[] = [
    ...(signIn === undefined
      ? []
      : [{
          id: "sign-in",
          label: signIn.label,
          detail: signIn.isSubscription ? "uses your subscription" : undefined,
        }]),
    ...(takesKey ? [{ id: "paste", label: "Paste an API key" }] : []),
  ];

  let method: "sign-in" | "paste";
  if (candidates.length === 1) {
    // One declared way is not a question. Asking it would be a choice with one answer, which reads as a
    // decision the person has to make and is not one.
    method = candidates[0]!.id === "sign-in" ? "sign-in" : "paste";
    write(`  ${candidates[0]!.label}`);
  } else {
    try {
      const outcome = await readChoice(options.terminal, { prompt: "  How do you want to authenticate?", candidates });
      method = outcome.kind === "chosen" && outcome.candidate.id === "sign-in" ? "sign-in" : "paste";
    } catch (error) {
      if (error instanceof ChoiceCancelled) return undefined;
      throw error;
    }
  }

  if (method === "sign-in") {
    write(`  ${style.muted("Waiting for the provider.")}`);
    const outcome = await signInWith(providerId, {
      dataRoot: options.dataRoot,
      environment: options.environment,
      driver: {
        prompt: async (prompt) => await answerAuthPrompt(options.terminal, prompt),
        notify: (event) => {
          const text = eventText(event);
          if (text !== undefined) write(`  ${text.split("\n").join("\n  ")}`);
        },
      },
    });
    if (!outcome.ok) {
      write(`  ${style.fail(outcome.message)}`);
      return undefined;
    }
    return { kind: "signed-in" };
  }

  // §Credential: "Pasting a key reads without echo. An empty value fails the step; a value is never echoed
  // back, not even truncated."
  options.terminal.output.write("  Paste the key: ");
  let value: string;
  try {
    value = await readHiddenLine(options.terminal);
  } catch (error) {
    if (error instanceof HiddenInputCancelled) return undefined;
    throw error;
  }
  if (value.length === 0) {
    write(`  ${style.fail("An empty value is not an answer.")}`);
    return undefined;
  }
  write(`  ${style.ok("Credential stored")}`);
  return { kind: "pasted", value };
}

/**
 * Answers one prompt from a provider's flow.
 *
 * The flow asks in four shapes and each maps onto something this session already knows how to do: a select
 * is a list, a secret is a read without echo, and a text or manual-code answer is a line. Nothing here knows
 * what the question means, which is the point — a provider's flow can ask anything the shape allows.
 */
async function answerAuthPrompt(terminal: SessionTerminal, prompt: AuthPrompt): Promise<string> {
  const write = (text: string): void => { terminal.output.write(`${text}\n`); };
  if (prompt.type === "select") {
    const candidates: ChoiceCandidate[] = prompt.options.map((option) => ({
      id: option.id,
      label: option.label,
      ...(option.description === undefined ? {} : { detail: option.description }),
    }));
    const outcome = await readChoice(terminal, { prompt: `  ${prompt.message}`, candidates });
    // A select has no free-text answer, so anything that is not a listed option falls back to the first one
    // the flow offered: the flow's own default is a better answer than the text of a filter it did not match.
    return outcome.kind === "chosen" ? outcome.candidate.id : (prompt.options[0]?.id ?? "");
  }
  if (prompt.type === "secret") {
    terminal.output.write(`  ${prompt.message} `);
    return await readHiddenLine(terminal);
  }
  write(`  ${prompt.message}`);
  return await readLine(terminal.input, terminal.output);
}

/** One echoéd line, for the prompts that are not secret. */
function readLine(input: SessionTerminal["input"], output: SessionTerminal["output"]): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let value = "";
    const onData = (chunk: Buffer): void => {
      for (const character of chunk.toString("utf8")) {
        if (character === "\r" || character === "\n") {
          input.off("data", onData);
          input.pause?.();
          output.write("\n");
          resolve(value);
          return;
        }
        if (character === "\u0003") {
          input.off("data", onData);
          input.pause?.();
          reject(new ChoiceCancelled());
          return;
        }
        if (character === "\u0008" || character === "\u007f") {
          value = [...value].slice(0, -1).join("");
          continue;
        }
        value += character;
      }
    };
    input.on("data", onData);
    input.resume?.();
  });
}

/**
 * The name this run writes, asked only when the composed one is already taken.
 *
 * §What it writes: "The profile id is the one the run composes from the provider and the model, and the user
 * may replace it. A composed id that another profile already holds is not silently suffixed: the run asks
 * for a name instead."
 *
 * A document without a collision is not asked anything: the composed id is the answer, and a question whose
 * default is right for everyone who has not been here before is a question that costs a keystroke to say
 * "yes" to. A collision is the one case where the composed name cannot be the answer.
 */
async function askProfileId(
  options: OnboardingSessionOptions,
  style: TerminalStyle,
  provider: string,
  model: string,
): Promise<string | undefined> {
  const write = (text: string): void => { options.terminal.output.write(`${text}\n`); };
  const composed = profileIdFrom(provider, model);
  const declared = options.service.declaredProfiles().map((profile) => profile.profileId);
  if (!declared.includes(composed)) return composed;

  write("");
  write(`  ${style.muted(`${composed} is already a profile id in this document. This one needs its own name.`)}`);
  // The refusal repeats until the answer is one the document can hold, rather than falling back to a
  // number: the run asked precisely because a name nobody chose would be wrong.
  for (;;) {
    const answer = await askText(options.terminal, "  Name this profile: ");
    // Ctrl+C at the question stops the run, as it does at every other prompt here. A loop that could only
    // exit on a valid name would hold the reader at a question they have changed their mind about.
    if (answer === undefined) return undefined;
    const typed = answer.trim();
    if (isProfileId(typed) && !declared.includes(typed)) return typed;
    write(`  ${style.fail(isProfileId(typed)
      ? `${typed} is already a profile id in this document.`
      : "A profile name is lowercase letters, digits and dashes, and may not begin or end with a dash.")}`);
  }
}

/**
 * Step 2's question: what this run does to the document.
 *
 * `docs/onboarding.md` §The library names five answers. The three that edit an existing profile are offered
 * only when one exists, and `add` is what a bare Enter takes, because a run that started on a fresh data
 * root is a run that came here to write the first profile.
 *
 * `Cancel` is not among them: it belongs to the two subflows that ask a follow-up question — a rename whose
 * id the reader is typing, and a removal whose confirmation is the last chance to stop — where the model
 * offers it beside the write. At the library the way to change nothing is the end of the list, which is
 * `finish`.
 */
async function askIntent(
  options: OnboardingSessionOptions,
  style: TerminalStyle,
  hasProfiles: boolean,
): Promise<"add" | "change" | "rename" | "remove" | "finish"> {
  const candidates: ChoiceCandidate[] = [
    { id: "add", label: "Add a profile", detail: "write a new one, keep these" },
    ...(hasProfiles
      ? [
          { id: "change", label: "Change a profile", detail: "rewrite one field of an existing profile" },
          { id: "rename", label: "Rename a profile", detail: "change its id" },
          { id: "remove", label: "Remove a profile", detail: "delete it, and its selection if it holds it" },
        ]
      : []),
    { id: "finish", label: "Finish here", detail: "report what is already written" },
  ];
  options.terminal.output.write("\n");
  const outcome = await readChoice(options.terminal, { prompt: "  What should this run do?", candidates });
  return outcome.kind === "chosen" ? (outcome.candidate.id as "add" | "change" | "rename" | "remove" | "finish") : "add";
}

/** The profile a `change`, `rename` or `remove` applies to. */
async function askTarget(service: OnboardingService, options: OnboardingSessionOptions, prompt: string): Promise<ProfileSection | undefined> {
  const declared = service.declaredProfiles();
  const candidates: ChoiceCandidate[] = declared.map((profile) => ({
    id: profile.profileId,
    label: profile.profileId,
    detail: `${profile.provider} / ${profile.model}`,
  }));
  const outcome = await readChoice(options.terminal, { prompt, candidates });
  if (outcome.kind !== "chosen") return undefined;
  return declared.find((profile) => profile.profileId === outcome.candidate.id);
}

/**
 * A rename or a removal: choose the profile, confirm nothing, then write.
 *
 * A removal asks for confirmation because it deletes a section; a rename does not, because the id it
 * replaces is one the reader typed a moment ago and can type again. §The library also says what a removal
 * does *not* delete, which is the sentence a person about to delete a profile needs.
 */
async function editProfile(
  options: OnboardingSessionOptions,
  style: TerminalStyle,
  write: (text: string) => void,
  intent: "rename" | "remove",
  dataRoot: string,
): Promise<OnboardingVerification> {
  const target = await askTarget(
    options.service,
    options,
    intent === "rename" ? "  Which profile to rename?" : "  Which profile to remove?",
  );
  if (target === undefined) return stopped(style, write, "Profiles", options.service);

  if (intent === "remove") {
    write("");
    write(`  Removing ${target.profileId}  ${style.muted(`${target.provider} / ${target.model}`)}`);
    write(`  ${style.muted("It deletes no run, no record, no probe and no credential file.")}`);
    const confirmed = await askYesNo(options.terminal, "Remove it? [y/N] ");
    if (!confirmed) {
      write(`  ${style.muted("Nothing was changed.")}`);
      return stopped(style, write, "Profiles", options.service);
    }
  }

  if (intent === "rename") {
    return await renameChosenTarget(options, style, write, target, dataRoot);
  }

  const report = await options.service.removeProfile(target.profileId);
  if (!report.ok) {
    write(`  ${style.fail(report.error ?? "The removal was refused.")}`);
    return stopped(style, write, "Profiles", options.service);
  }
  write(`  ${style.ok(`Removed ${target.profileId}.`)}`);
  return printed(style, write, options.service, dataRoot);
}

/**
 * Asks a new name for a target already chosen, and writes it.
 *
 * Shared by `rename` and by a `change` whose field was the name, because both have the same target in hand
 * and differ only in how they got here: the fold has one prompt, one grammar check and one refusal, rather
 * than a copy of each per branch.
 */
async function renameChosenTarget(
  options: OnboardingSessionOptions,
  style: TerminalStyle,
  write: (text: string) => void,
  target: ProfileSection,
  dataRoot: string,
): Promise<OnboardingVerification> {
  write("");
  // `docs/product-experience/cli/onboarding.md` `rename-input`: a malformed or duplicate id is answered
  // where the value was typed — `(stay-at rename-input)` — rather than ending the run. The document's own
  // refusal already names which rule the value broke, so the branch reads it and asks again.
  for (;;) {
    const answer = await askText(options.terminal, `  New name [${target.profileId}]: `);
    if (answer === undefined) return stopped(style, write, "Profiles", options.service);
    const to = answer.trim().length === 0 ? target.profileId : answer.trim();
    if (to === target.profileId) {
      // Keeping the id is not a rename, and writing one would rewrite the header with the value it already
      // holds while reporting a change.
      write(`  ${style.muted(`Kept the name ${target.profileId}; nothing was changed.`)}`);
      return stopped(style, write, "Profiles", options.service);
    }
    const report = await options.service.renameProfile(target.profileId, to);
    if (!report.ok) {
      write(`  ${style.fail(report.error ?? "The rename was refused.")}`);
      // The refusal is the question's own answer, so the question is asked again rather than the run
      // ending and making the reader start over from the library.
      continue;
    }
    write(`  ${style.ok(`Renamed ${target.profileId} to ${to}.`)}`);
    return printed(style, write, options.service, dataRoot);
  }
}

/**
 * A `change`: pick the profile, pick the field, ask only what that field needs.
 *
 * §What it writes: "A change of one field rewrites that field and nothing else". The provider is the one
 * field a change cannot ask alone — a profile is provider, model and credential reference together, so a
 * new provider would leave a model its catalog may not serve and a reference its store may not hold — so
 * that one field runs the three steps a launch would.
 */
async function changeProfile(
  options: OnboardingSessionOptions,
  style: TerminalStyle,
  write: (text: string) => void,
  dataRoot: string,
): Promise<OnboardingVerification> {
  const target = await askTarget(options.service, options, "  Which profile to change?");
  if (target === undefined) return stopped(style, write, "Profiles", options.service);

  // The order the product model's `change-fields` lists them, which is the order the flow asks the values
  // when it writes a profile: provider, model, credential, then the name.
  const fields: ChoiceCandidate[] = [
    { id: "provider", label: "Provider", detail: `now ${target.provider}; also re-asks model and credential` },
    { id: "model", label: "Model", detail: `now ${target.model}` },
    { id: "credential", label: "Credential", detail: `now ${target.credentialRef}` },
    { id: "name", label: "Name", detail: `now ${target.profileId}` },
  ];
  write("");
  const outcome = await readChoice(options.terminal, { prompt: `  What to change in ${target.profileId}?`, candidates: fields });
  const field = outcome.kind === "chosen" ? outcome.candidate.id : "provider";

  if (field === "name") {
    // The target is already chosen, so the name is asked about this profile rather than asking again which
    // one: the product model advances `id` straight to `rename-input`, and a second selection here would
    // let a run rename a different profile than the one whose field the reader picked.
    return await renameChosenTarget(options, style, write, target, dataRoot);
  }

  if (field === "credential") {
    // Only this branch collects a value: §What it writes — "A change to a field other than the credential
    // collects none, because the reference the profile keeps already names the value it would have asked
    // for."
    const credential = await askCredential(options, style, target.provider);
    if (credential === undefined) return stopped(style, write, "Credential", options.service);
    const written = await options.service.replaceProfileValues({
      profileId: target.profileId,
      provider: target.provider,
      model: target.model,
      // The reference the section already holds: the provider did not change, and a recomputed one would
      // rewrite a key the user may have pointed elsewhere.
      credentialRef: target.credentialRef,
      credential: credential.kind === "signed-in" ? undefined : credential.value,
    });
    if (!written.ok) {
      write(`  ${style.fail(written.error ?? "The change was refused.")}`);
      return stopped(style, write, "Credential", options.service);
    }
    write(`  ${style.ok(`Updated the credential reference for ${target.profileId}.`)}`);
    // A new credential is the one change whose whole point is whether it is accepted, so it goes on to the
    // call: the product model routes a pasted credential onward to the model and then to verification, and
    // a run that stored a key and never used it would report a working profile it never tested.
    return await verifyWrittenChange(options, style, write, target.profileId, target.provider, target.model, dataRoot);
  }

  if (field === "model") {
    const model = await askModel(options, style, target.provider);
    if (model === undefined) return stopped(style, write, "Model", options.service);
    const written = await options.service.replaceProfileValues({ ...target, model });
    if (!written.ok) {
      write(`  ${style.fail(written.error ?? "The change was refused.")}`);
      return stopped(style, write, "Model", options.service);
    }
    return await verifyWrittenChange(options, style, write, target.profileId, target.provider, model, dataRoot);
  }

  // The provider field is the one that re-asks the other two, because a profile is the three values
  // together: keep the folder's own sequence rather than inventing a second one for this branch.
  const provider = await askProvider(options, style);
  if (provider === undefined) return stopped(style, write, "Provider", options.service);
  const credential = await askCredential(options, style, provider);
  if (credential === undefined) return stopped(style, write, "Credential", options.service);
  const model = await askModel(options, style, provider);
  if (model === undefined) return stopped(style, write, "Model", options.service);
  const written = await options.service.replaceProfileValues({
    profileId: target.profileId,
    provider,
    model,
    credentialRef: `ohara://credential/${provider}`,
    ...(credential.kind === "signed-in" ? {} : { credential: credential.value }),
  });
  if (!written.ok) {
    write(`  ${style.fail(written.error ?? "The change was refused.")}`);
    return stopped(style, write, "Model", options.service);
  }
  return await verifyWrittenChange(options, style, write, target.profileId, provider, model, dataRoot);
}

/**
 * The step every `change` ends with: say what is being called, call it, and report.
 *
 * `docs/onboarding.md`: "between writing and a successful call the state reads written unverified and never
 * ready". A change writes before it verifies, so each branch would otherwise repeat the same three lines and
 * the same caption — and a branch that forgot one would report a profile nobody had called.
 */
async function verifyWrittenChange(
  options: OnboardingSessionOptions,
  style: TerminalStyle,
  write: (text: string) => void,
  profileId: string,
  provider: string,
  model: string,
  dataRoot: string,
): Promise<OnboardingVerification> {
  write("");
  write(style.step(STEP_TITLES.verify, positionOf("verify"), TOTAL_STEPS));
  write(`  ${style.muted(`Sending one real call to ${provider} / ${model}.`)}`);
  const report = await options.service.verifyNamed(profileId);
  printChanged(style, write, report, provider, model, dataRoot, profileId);
  return report;
}

/**
 * What a run that changed the document and stopped reports.
 *
 * The rename and removal paths end here: they wrote a section's name or its presence, and there is no
 * call to verify, so reporting a verification outcome would claim one that never happened.
 */
function printed(
  style: TerminalStyle,
  write: (text: string) => void,
  service: OnboardingService,
  dataRoot: string,
): OnboardingVerification {
  const declared = service.declaredProfiles();
  write("");
  write(style.heading("Written"));
  write(`  ${style.muted(`${dataRoot}/config.toml`)}`);
  for (const profile of declared) {
    write(`  ${profile.profileId}  ${style.muted(`${profile.provider} / ${profile.model}`)}`);
  }
  write("");
  write(style.heading("Next"));
  write(`  ${style.accent("ohara serve")}  ${style.muted("start the host")}`);
  // `not_verified`, not `succeeded`: nothing was sent, and §Verification makes a successful completion the
  // only thing a report may call a success. The printed record says what is written, which is the whole
  // claim this run can make.
  return {
    // A document declares profiles and chooses none of them, so a run that wrote or removed one has no
    // single profile to name in the report. The ids are what the reader just watched change.
    profileId: "",
    model: "",
    outcome: "not_verified",
    latencyMs: 0,
    nextCommand: "ohara serve",
  };
}

/**
 * Step 4: a filterable list of what this provider serves.
 *
 * `docs/onboarding.md` §Flow: "choose from what that provider serves". An exact name from the list is
 * accepted as-is; typed text goes to the service, which refuses what the runtime does not resolve and names
 * the nearest entry. The recommendation is the seed's own model where this provider serves it, because that
 * is the name this repository has tested against and the one a first run should get if it asks for nothing.
 */
async function askModel(
  options: OnboardingSessionOptions,
  style: TerminalStyle,
  providerId: string,
): Promise<string | undefined> {
  const write = (text: string): void => { options.terminal.output.write(`${text}\n`); };
  const served = cataloguedModels(providerId);
  write("");
  write(style.step(STEP_TITLES.model, positionOf("model"), TOTAL_STEPS));

  const recommended = DEFAULT_MODEL;
  const candidates: ChoiceCandidate[] = served.map((id) => ({
    id,
    label: id,
    ...(id === recommended ? { detail: "recommended" } : {}),
  }));
  // A provider with no model list is one the catalog does not carry or one whose models are deployed. The
  // step still asks, because the name may be one a declaration serves, and the service is what decides.
  if (candidates.length === 0) {
    write(`  ${style.muted("The catalog lists no models for this provider; type the name it serves.")}`);
    write("  Model: ");
    try {
      return (await readLine(options.terminal.input, options.terminal.output)).trim() || undefined;
    } catch {
      return undefined;
    }
  }

  const ordered = recommended !== undefined && served.includes(recommended)
    ? [candidates.find((candidate) => candidate.id === recommended)!, ...candidates.filter((candidate) => candidate.id !== recommended)]
    : candidates;
  try {
    const outcome = await readChoice(options.terminal, { prompt: "  Choose a model:", candidates: ordered });
    return outcome.kind === "chosen" ? outcome.candidate.id : outcome.text;
  } catch (error) {
    if (error instanceof ChoiceCancelled) return undefined;
    throw error;
  }
}

/** The model the seed configuration names, so a first run that presses Enter gets what this repository tests. */
const DEFAULT_MODEL = "claude-sonnet-4-5";

/**
 * A yes/no question with the default stated in the prompt.
 *
 * `preferred` is what a bare Enter answers, and it is a parameter rather than always `false` because
 * "no" is only the safe answer where saying no leaves something that works: keeping a working profile
 * is safe, keeping one the host cannot launch is not.
 */
async function askYesNo(terminal: SessionTerminal, prompt: string, preferred = false): Promise<boolean> {
  terminal.output.write(`  ${prompt}`);
  try {
    const answer = (await readLine(terminal.input, terminal.output)).trim().toLowerCase();
    if (answer.length === 0) return preferred;
    return answer === "y" || answer === "yes";
  } catch {
    return preferred;
  }
}

/**
 * One line of typed text.
 *
 * Echoed, unlike a credential: a name is the reader's own word and they are about to see it written into
 * the file. The prompt carries the current value in brackets so a bare Enter keeps it, which is the same
 * safe answer `askYesNo` defaults to.
 */
/**
 * One line of typed text, or `undefined` when the reader pressed Ctrl+C.
 *
 * Echoed, unlike a credential: a name is the reader's own word and they are about to see it written into
 * the file. The prompt carries the current value in brackets so a bare Enter keeps it, which is the same
 * safe answer `askYesNo` defaults to.
 *
 * A cancellation is not an empty line. Returning `""` for both made a prompt that re-asks until it has a
 * valid answer loop forever on Ctrl+C — the escape the rest of this session already offers (`askProvider`
 * returns `undefined` on `ChoiceCancelled`) was the one thing the name prompts could not do.
 */
async function askText(terminal: SessionTerminal, prompt: string): Promise<string | undefined> {
  terminal.output.write(`  ${prompt}`);
  try {
    return await readLine(terminal.input, terminal.output);
  } catch (error) {
    if (error instanceof ChoiceCancelled) return undefined;
    throw error;
  }
}
