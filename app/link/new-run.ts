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
      /**
       * A start is possible, and it names the profile it runs.
       *
       * `docs/pi-integration.md` §Which profile a launch resolves: "A launch names the profile it runs.
       * There is no document-level selection." So the dialog carries every declared profile and the
       * reader's choice travels with the start, rather than the document stating a preference.
       */
      kind: "ready";
      host: string;
      profiles: readonly (ResolvedProfile & { credentialRef: string })[];
      aboutMe: string;
      whither: string;
    }
  | {
      /**
       * The document declares no profile.
       *
       * `docs/views/app-configuration.md` §Configuration file makes that a legal configuration, so this is
       * its own answer: the dialog names what is missing rather than calling the document broken.
       */
      kind: "no_profile";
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
  const declared = declaredProfiles(configuration.text);
  if (declared.length === 0) {
    return {
      kind: "no_profile",
      next: "Add a profile section under [profiles.<id>] in Configuration; a start names the profile it runs.",
    };
  }
  // The dialog's first row is the reader's default in the sense that a form starts on its first field; it
  // is not a document-level preference, and a reader may pick any of them.
  const profile = declared[0]!;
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
    profiles: declared,
    aboutMe: INPUT_REFS.aboutMe,
    whither: INPUT_REFS.whither,
  };
}

/**
 * The profiles the document declares, in document order.
 *
 * A narrow reader rather than a TOML parser: the dialog shows each profile's provider, model and whether a
 * credential is referenced, and those are three string values in one section. The host owns the document's
 * grammar — it parses it, reports positions and refuses an invalid file — so a second full parser here
 * would be a second answer to a question the host already answers.
 *
 * A section missing `provider`, `model` or `credential_ref` is left out: the host refuses it at the
 * reference, and listing it would present a row a start cannot use.
 */
export function declaredProfiles(text: string): (ResolvedProfile & { credentialRef: string })[] {
  const lines = text.split(/\r?\n/);
  let section: string | undefined;
  const sections = new Map<string, Record<string, string>>();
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
    // A bare key before the first header is a document-level value, not a profile field.
    if (section === undefined) continue;
    fields[assignment[1]!] = unquote(assignment[2]!);
  }
  flush();

  const declared: (ResolvedProfile & { credentialRef: string })[] = [];
  for (const [name, values] of sections) {
    if (!name.startsWith("profiles.")) continue;
    const id = name.slice("profiles.".length);
    const provider = values["provider"];
    const model = values["model"];
    const credentialRef = values["credential_ref"];
    // `credential_ref` is required to *be there* — a section without it is not a profile the host
    // resolves — but an empty value is the separate "no credential installed" state that
    // `docs/app-experience.md` §New Run gives its own reason. Dropping it here would report that state as
    // "no profile", which is a different repair.
    if (id.length === 0 || provider === undefined || model === undefined || credentialRef === undefined) continue;
    declared.push({ id, provider, model, credentialRef });
  }
  return declared;
}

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
