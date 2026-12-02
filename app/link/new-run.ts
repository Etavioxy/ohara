/**
 * What **New Run** would start, and what stands in its way.
 *
 * `docs/app-experience.md` §New Run: "The dialog shows the configured launch host, its resolved model
 * profile and the About Me and Whither input references; an opening prompt is optional. The host is
 * not selectable in the dialog... Missing or unreachable host, denied start, unresolved profile,
 * missing credentials and unreadable inputs show their own reasons and next steps; never switch hosts
 * automatically or request provider secrets."
 *
 * Two consequences shape this module:
 *
 * - Every refusal names its own next step. A dialog that greyed out Start without saying which of the
 *   five conditions failed would send the reader to the configuration panel to guess.
 * - Nothing here chooses a host. The launch host is the one the document names, and if it cannot be
 *   read the dialog says so rather than falling back to whichever host answered.
 */

import type { ConfigurationParseError } from "./configuration-view.js";

/** The model profile a start would use, resolved from the configuration document. */
export interface ResolvedProfile {
  id: string;
  provider: string;
  model: string;
}

/**
 * Whether **Start Run** can act, and why not.
 *
 * `ready` carries everything the dialog shows; the other variants carry a reason and the next step,
 * which are separate strings because "there is no launch host" and "open Configuration" answer
 * different questions.
 */
export type NewRunReadiness =
  | {
      kind: "ready";
      host: string;
      profile: ResolvedProfile;
      aboutMe: string;
      whither: string;
    }
  | {
      /**
       * The document selects no profile.
       *
       * `docs/views/app-configuration.md` §Configuration file makes that a legal configuration, so this
       * is its own answer: the dialog names the choice that is missing and the field that states it,
       * rather than calling the document broken.
       */
      kind: "no_selection";
      next: string;
    }
  | {
      /** The selection names a section the document does not declare — two facts that disagree. */
      kind: "broken_selection";
      selectedId: string;
      next: string;
    }
  | {
      kind: "unavailable";
      reason: string;
      next: string;
    };

export interface NewRunInput {
  /** The configured launch host, as the composition root resolved it. */
  host: string | undefined;
  /** The configuration document's text, when the host served one. */
  configuration: { text: string; parseErrors: readonly ConfigurationParseError[] } | undefined;
  /** The About Me input's text, when it was readable. `undefined` is unreadable, not empty. */
  aboutMe: string | undefined;
  /** The Whither input's text, when it was readable. */
  whither: string | undefined;
}

/** The reference a start names for an input, as `docs/run-lifecycle.md` §Control Interface types it. */
export const INPUT_REFS = { aboutMe: "ohara://input/about-me", whither: "ohara://input/whither" } as const;

/**
 * Resolves what a start would do.
 *
 * The order of the checks is the order the reader can act on them: a host that is not configured
 * cannot be opened to be fixed, while a document that does not parse can.
 */
export function newRunReadiness(input: NewRunInput): NewRunReadiness {
  if (input.host === undefined) {
    return {
      kind: "unavailable",
      reason: "No host is configured, so there is nowhere to start a run.",
      next: "Connect a host first; the dialog never starts work on a host the reader did not choose.",
    };
  }
  const configuration = input.configuration;
  if (configuration === undefined) {
    return {
      kind: "unavailable",
      reason: "The host did not serve its configuration, so the model profile cannot be resolved.",
      next: "Open Configuration to see why the document is unavailable.",
    };
  }
  if (configuration.parseErrors.length > 0) {
    const first = configuration.parseErrors[0]!;
    return {
      kind: "unavailable",
      reason: `The configuration does not parse (line ${first.line}, column ${first.column}): ${first.message}`,
      next: "Fix the document in Configuration; a start uses the profile it declares.",
    };
  }
  const selection = selectedProfileOf(configuration.text);
  if (selection.kind === "none") {
    return {
      kind: "no_selection",
      next: 'Add a profile section under [profiles.<id>] in Configuration and set selected_profile to its id.',
    };
  }
  if (selection.kind === "broken") {
    return {
      kind: "broken_selection",
      selectedId: selection.id,
      next: `Declare [profiles.${selection.id}] in Configuration, or point selected_profile at a section the document declares.`,
    };
  }
  const profile = selection.profile;
  if (profile.credentialRef.length === 0) {
    // The dialog reports the absent reference and does not ask for the secret: "never switch hosts
    // automatically or request provider secrets."
    return {
      kind: "unavailable",
      reason: `Profile ${profile.id} names no credential reference, so the host cannot authenticate it.`,
      next: "Install the credential on the host and reference it from the profile's credential_ref.",
    };
  }
  if (input.aboutMe === undefined || input.whither === undefined) {
    return {
      kind: "unavailable",
      reason: "About Me or Whither could not be read, so a start would have no task to run.",
      next: "Open the input from Home; a start sends a reference to it, not a copy.",
    };
  }
  return {
    kind: "ready",
    host: input.host,
    profile: { id: profile.id, provider: profile.provider, model: profile.model },
    aboutMe: INPUT_REFS.aboutMe,
    whither: INPUT_REFS.whither,
  };
}

/**
 * Which profile the document selects.
 *
 * A narrow reader rather than a TOML parser: the dialog shows a provider, a model and whether a
 * credential is referenced, and those are three string values in one section. The host owns the
 * document's grammar — it parses it, reports positions and refuses an invalid file — so a second full
 * parser here would be a second answer to a question the host already answers.
 *
 * Three answers rather than one absence, because `docs/pi-integration.md` §Which profile a launch
 * resolves separates them and the dialog says something different for each: a document that selects
 * nothing is legal, a selection naming no declared section disagrees with itself, and only the third
 * case is a profile a start can use.
 */
export type ProfileSelection =
  | { kind: "selected"; profile: ResolvedProfile & { credentialRef: string } }
  | { kind: "none" }
  | { kind: "broken"; id: string };

export function selectedProfileOf(text: string): ProfileSelection {
  const lines = text.split(/\r?\n/);
  let section: string | undefined;
  const sections = new Map<string, Record<string, string>>();
  let selection: string | undefined;
  const fields: Record<string, string> = {};

  const flush = (): void => {
    if (section === undefined) return;
    sections.set(section, { ...fields });
    for (const key of Object.keys(fields)) delete fields[key];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      flush();
      section = trimmed.replace(/^\[+/, "").replace(/\]+$/, "").trim();
      continue;
    }
    const assignment = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(trimmed);
    if (assignment === null) continue;
    const key = assignment[1]!;
    if (section === undefined) {
      // A bare key before the first header is a document-level value. `selected_profile` is one of
      // those: written under a section it would be that section's key, which nothing reads.
      if (key === SELECTION_KEY) selection = unquote(assignment[2]!);
      continue;
    }
    fields[key] = unquote(assignment[2]!);
  }
  flush();

  if (selection === undefined || selection.length === 0) return { kind: "none" };
  const declared = sections.get(`profiles.${selection}`);
  if (declared === undefined) return { kind: "broken", id: selection };
  const provider = declared["provider"];
  const model = declared["model"];
  // A section without a provider and a model is not a profile the dialog can show; the host refuses it
  // at the reference, and calling it selected here would present an empty row as a launch.
  if (provider === undefined || model === undefined) return { kind: "broken", id: selection };
  return { kind: "selected", profile: { id: selection, provider, model, credentialRef: declared["credential_ref"] ?? "" } };
}

/** The document-level key that names the profile a launch resolves. */
const SELECTION_KEY = "selected_profile";

/** A TOML string value without its quotes; anything else is returned as written. */
function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) return trimmed.slice(1, -1);
  return trimmed;
}

/**
 * The prompt a start would carry.
 *
 * Optional, and blank is not a prompt: `docs/run-lifecycle.md` §Control Interface types it `prompt?`,
 * and sending an empty string would be a task that says nothing.
 */
export function promptOf(text: string): string | undefined {
  const trimmed = text.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}
