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
import type { OnboardingService, OnboardingStep, OnboardingVerification } from "./onboarding.js";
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
const TOTAL_STEPS = 6;

const STEP_TITLES: Record<OnboardingStep, string> = {
  "data-root": "Data root",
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
  write(style.step(STEP_TITLES["data-root"], 1, TOTAL_STEPS));
  write(`  ${style.muted(dataRoot)}`);
  write(`  ${style.muted("Set OHARA_DATA_ROOT to use a different directory.")}`);

  const existing = existingProfileOf(options.service);
  if (existing !== undefined) {
    // §Failure and recovery: "Existing profile | Shows the current value and asks before replacing". A
    // second run over a working configuration is the case a person is most afraid of.
    //
    // A profile whose model the catalog no longer serves is written but unlaunchable, and the two states
    // are not the same repair. Reported as "already configured" it would end the run with `ohara serve`,
    // which then fails at startup — the launch failure §Ones the catalog does not serve exists to prevent,
    // arriving through the step that was supposed to catch it.
    const served = servesModel(existing.provider, existing.model);
    write("");
    if (!served) {
      const nearest = nearestCataloguedModel(existing.provider, existing.model);
      write(style.fail(`Not launchable: ${existing.provider} / ${existing.model}`));
      write(
        `  ${style.muted(
          nearest === undefined
            ? `The catalog no longer serves this model.`
            : `The catalog no longer serves this model; ${nearest} is the nearest one it does.`,
        )}`,
      );
      // A bare Enter repairs it: the default answer is "no" only where the configuration actually works,
      // and keeping a profile the host cannot launch is not the safe choice here.
      const repair = await askYesNo(options.terminal, "Resolve it? [Y/n] ", true);
      if (!repair) {
        write(style.warn("Kept the configuration; the host will not start until the model is changed."));
        const kept = options.service.report();
        return { ...kept, outcome: kept.outcome === "succeeded" ? "succeeded" : "failed" };
      }
    } else {
      write(style.warn(`Already configured: ${existing.provider} / ${existing.model}`));
      const replace = await askYesNo(options.terminal, "Replace it? [y/N] ");
      if (!replace) {
        write(style.ok("Kept the existing configuration."));
        write("");
        write(style.heading("Next"));
        write(`  ${style.accent("ohara serve")}  ${style.muted("start the host")}`);
        const kept = options.service.report();
        return { ...kept, outcome: kept.outcome === "succeeded" ? "succeeded" : "failed" };
      }
    }
  }

  const provider = await askProvider(options, style);
  if (provider === undefined) return stopped(style, write, "Provider", options.service);

  const credential = await askCredential(options, style, provider);
  if (credential === undefined) return stopped(style, write, "Credential", options.service);

  const model = await askModel(options, style, provider);
  if (model === undefined) return stopped(style, write, "Model", options.service);

  // §Flow step 5 offers the two files and records the step as passed rather than done: "Opening is not
  // writing, so this step records skipped". The files are seeded by the host's first run, so what is
  // offered here is their location, not a prompt for content.
  write("");
  write(style.step(STEP_TITLES.inputs, 5, TOTAL_STEPS));
  write(`  ${INPUT_FILENAMES.aboutMe}  and  ${INPUT_FILENAMES.whither}`);
  write(`  ${style.muted(`Under ${dataRoot}; editable at any time.`)}`);

  write("");
  write(style.step(STEP_TITLES.verify, 6, TOTAL_STEPS));
  write(`  ${style.muted(`Sending one real call to ${provider} / ${model}.`)}`);

  const report = await options.service.complete({
    provider,
    model,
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

function existingProfileOf(service: OnboardingService): { provider: string; model: string } | undefined {
  // The service decides whether a profile exists, so this asks it rather than reading the file a second way:
  // two readers of the same document would eventually disagree about which fields make a profile.
  const profile = service.currentProfile();
  return profile === undefined ? undefined : { provider: profile.provider, model: profile.model };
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
  "configuration_invalid",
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
 * Prints the result of `ohara onboard --verify-only` for a reader at a terminal.
 *
 * `docs/run-lifecycle.md` §Output mode: "Which of the two each run prints is decided by where stdout
 * goes, not by a flag, because the stream is where the reader is." A person who ran only the check is
 * still a person, so the object is the answer for a caller and this is the answer for them.
 *
 * The provider is taken rather than read from the report: an outcome carries the model it asked about,
 * and the message a person needs names both halves of what was verified.
 */
export function reportVerifyOnly(options: {
  terminal: SessionTerminal;
  style: TerminalStyle;
  report: OnboardingVerification;
  dataRoot: string;
  provider: string;
}): void {
  const write = (text: string): void => { options.terminal.output.write(`${text}\n`); };
  write("");
  printOutcome(options.style, write, options.report, options.provider, options.report.model, options.dataRoot);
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
  write(style.step(STEP_TITLES.provider, 2, TOTAL_STEPS));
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
  write(style.step(STEP_TITLES.credential, 3, TOTAL_STEPS));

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
  write(style.step(STEP_TITLES.model, 4, TOTAL_STEPS));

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
