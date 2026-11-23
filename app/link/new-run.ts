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
  const profile = defaultProfileOf(configuration.text);
  if (profile === undefined) {
    return {
      kind: "unavailable",
      reason: "The configuration declares no default model profile, so Start Run cannot resolve one.",
      next: "Add a [profiles.default] section in Configuration.",
    };
  }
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
 * The default profile the document declares.
 *
 * A narrow reader rather than a TOML parser: the dialog shows a provider, a model and whether a
 * credential is referenced, and those are three string values in one section. The host owns the
 * document's grammar — it parses it, reports positions and refuses an invalid file — so a second full
 * parser here would be a second answer to a question the host already answers.
 *
 * `undefined` means the document names no default profile, which is the `unresolved profile` state
 * the contract asks the dialog to report.
 */
export function defaultProfileOf(text: string): (ResolvedProfile & { credentialRef: string }) | undefined {
  const lines = text.split(/\r?\n/);
  let section: string | undefined;
  let found: (ResolvedProfile & { credentialRef: string }) | undefined;
  const fields: Record<string, string> = {};

  const flush = (): void => {
    if (found !== undefined || section === undefined) return;
    const id = section.startsWith("profiles.") ? section.slice("profiles.".length) : undefined;
    if (id === undefined) return;
    // The first profile is the default when several are declared: `[profiles.default]` is the
    // section the host writes on first run, and a document with more than one has not said which
    // the launch should use.
    const provider = fields["provider"];
    const model = fields["model"];
    if (provider === undefined || model === undefined) return;
    found = { id, provider, model, credentialRef: fields["credential_ref"] ?? "" };
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      flush();
      section = trimmed.replace(/^\[+/, "").replace(/\]+$/, "").trim();
      continue;
    }
    if (section === undefined || found !== undefined) continue;
    const assignment = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(trimmed);
    if (assignment === null) continue;
    fields[assignment[1]!] = unquote(assignment[2]!);
  }
  flush();
  return found;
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
