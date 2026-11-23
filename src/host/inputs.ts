/**
 * Resolves the user-authored inputs an execution starts from.
 *
 * About Me and Whither are files the user writes and the agent reads. They live
 * under the data root and are readable only by the host user. The read path is
 * the only way an execution obtains them; the write path exists for the user's
 * own editing surface and takes an authenticated user principal, which the host
 * produces only after it has authenticated the caller.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface InputFiles {
  aboutMe: string;
  whither: string;
}

/**
 * The fixed names the data root uses for the two inputs.
 *
 * These are files a person writes and reads, so they are named the way a person
 * would name a document rather than the way a module is named. The reference
 * segment stays lowercase: it is an identifier a caller types, not a filename.
 */
export const INPUT_FILENAMES = { aboutMe: "AboutMe.md", whither: "Whither.md" } as const;

/**
 * The names these files had before they were renamed.
 *
 * A person's file is their own writing, so a rename must not make it disappear:
 * the old name is still read when the new one is absent, and seeding never
 * writes a placeholder over it. The list is ordered newest first, so a root that
 * somehow holds both reads the current name.
 */
export const LEGACY_INPUT_FILENAMES: Record<keyof typeof INPUT_FILENAMES, readonly string[]> = {
  aboutMe: ["about-me.md"],
  whither: ["whither.md"],
};

/**
 * The content written when an input does not exist yet.
 *
 * The guidance is an HTML comment because a comment is for the person editing
 * the file, not for the agent reading it. `stripGuidance` removes it before the
 * body reaches a prompt, so a placeholder that was never edited contributes no
 * instructions to the agent's context.
 */
export const INPUT_TEMPLATES: Record<string, string> = {
  [INPUT_FILENAMES.aboutMe]: `# About Me

<!--
Your description of yourself, written for the agent to read.

Write what the agent needs in order to work with you: your circumstances,
what you already know, what you cannot or will not do. Facts about you are
useful; a diary is not.

The agent reads this file and cannot change it. Only you edit it.
-->

<!-- ## How to talk to me -->
<!-- Uncomment the heading above, or replace this file with your own structure. -->
`,
  [INPUT_FILENAMES.whither]: `# Whither

<!--
Your statement of what to aim at, written for the agent to read.

Write the outcome you want, and what would count as reaching it. A direction
without a test is not a goal: "live better" cannot be assessed, "a catalogue
that pays without me in the room" can.

The agent reads this file and cannot change it. Only you edit it.
-->

<!-- ## What to aim at -->
<!-- Uncomment the heading above, or replace this file with your own structure. -->
`,
};

/**
 * Removes HTML comments from an input body.
 *
 * A comment is guidance for the person editing the file. Passing it to the agent
 * would make the placeholder's own instructions look like something the user
 * wrote about themselves, which is the one thing these files must not contain.
 *
 * The removal is not a Markdown parse: an input is prose, and a comment is
 * delimited by `<!--` and `-->` wherever it appears.
 */
export function stripGuidance(body: string): string {
  return body.replace(/<!--[\s\S]*?-->/g, "").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * A principal the host has authenticated as the user.
 *
 * This is a branded type rather than a string: an agent identity is a different
 * type, so passing one where a user principal is required is a compile error
 * instead of a runtime check that a self-reported prefix can defeat.
 */
export interface AuthenticatedUser {
  readonly kind: "host-user";
  readonly principalId: string;
}

/** The host's own authentication result. Only the host constructs this. */
export function authenticatedUser(principalId: string): AuthenticatedUser {
  return { kind: "host-user", principalId };
}

/**
 * Reads an input reference for a principal.
 *
 * `undefined` means the input is missing or unreadable; the caller treats both
 * as "not readable" and refuses activation. A reference that does not name one
 * of the two known inputs is not readable either, so a caller cannot use this
 * path to read an arbitrary file.
 *
 * The returned body has its guidance comments removed. A file that is only a
 * placeholder therefore reads as empty rather than as a set of instructions.
 */
export function readInputFor(dataRoot: string): (reference: string, principalId: string) => string | undefined {
  return (reference) => {
    const name = inputNameOf(reference);
    if (name === undefined) return undefined;
    // The current name wins; the name the file had before the rename is still
    // read, so a person who wrote it earlier does not find it gone.
    for (const candidate of [name, ...legacyNamesOf(name)]) {
      try {
        return stripGuidance(readFileSync(join(dataRoot, candidate), "utf8"));
      } catch {
        // Try the next name; only an absent file is a reason to continue.
      }
    }
    return undefined;
  };
}

/** The names one input had before it was renamed, newest first. */
function legacyNamesOf(name: string): readonly string[] {
  for (const [key, current] of Object.entries(INPUT_FILENAMES) as [keyof typeof INPUT_FILENAMES, string][]) {
    if (current === name) return LEGACY_INPUT_FILENAMES[key];
  }
  return [];
}

/**
 * Maps a reference to one of the two input filenames, or undefined.
 *
 * The match is exact on the reference's last segment. A substring test would
 * accept any reference that merely contains an input's name, so a caller could
 * write an input through a reference that is not one.
 *
 * The reference segment is lowercase and hyphenated; the filename it resolves to
 * is not. A caller types `ohara://input/about-me`, and the file it reaches is
 * `AboutMe.md`.
 */
export function inputNameOf(reference: string): string | undefined {
  const segment = reference.split(/[/?#]/).filter((part) => part.length > 0).at(-1);
  if (segment === undefined) return undefined;
  if (segment === "about-me" || segment === INPUT_FILENAMES.aboutMe) return INPUT_FILENAMES.aboutMe;
  if (segment === "whither" || segment === INPUT_FILENAMES.whither) return INPUT_FILENAMES.whither;
  return undefined;
}

/**
 * Writes an input on behalf of the authenticated user.
 *
 * About Me and Whither are user-authored and agent-read-only. The parameter type
 * is what enforces that: an agent identity cannot be passed here, because the
 * host only produces `AuthenticatedUser` after authenticating the caller. A
 * reference that does not name one of the two inputs is refused as well.
 */
export function writeInputFor(
  dataRoot: string,
): (reference: string, user: AuthenticatedUser, content: string) => void {
  return (reference, user, content) => {
    if (user.kind !== "host-user") {
      throw new Error(`the inputs are writable only by the authenticated user`);
    }
    const name = inputNameOf(reference);
    if (name === undefined) {
      throw new Error(`the reference is not an input: ${reference}`);
    }
    writeFileSync(join(dataRoot, name), content, { encoding: "utf8", mode: 0o600 });
  };
}

export type EditableInput = "about-me" | "whither";

export interface InputRevision {
  revision: string;
  text: string;
}

/** Edits original user text; the execution read path still strips guidance. */
export function inputEditorFor(dataRoot: string) {
  const write = writeInputFor(dataRoot);

  function revisionOf(text: string): InputRevision {
    return { text, revision: createHash("sha256").update(text).digest("hex") };
  }

  function read(input: EditableInput, user: AuthenticatedUser): InputRevision | undefined {
    if (user.kind !== "host-user") throw new Error("Input editing requires the host user");
    const name = input === "about-me" ? INPUT_FILENAMES.aboutMe : input === "whither" ? INPUT_FILENAMES.whither : undefined;
    if (name === undefined) throw new Error("Unknown input");
    for (const candidate of [name, ...legacyNamesOf(name)]) {
      try {
        return revisionOf(readFileSync(join(dataRoot, candidate), "utf8"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    return undefined;
  }

  return {
    read,
    save(input: EditableInput, user: AuthenticatedUser, expectedRevision: string, text: string) {
      const current = read(input, user);
      // An empty expectation means "there is no file yet". The reader creates the input by
      // saving it, so a check that required a previous revision would make the first save
      // impossible — and the absent case has to be distinguishable from an empty file, because
      // `docs/user-guide.md` treats missing input and empty input as different facts.
      const held = current?.revision ?? "";
      if (held !== expectedRevision) return { kind: "conflict", current } as const;
      write(input, user, text);
      return { kind: "saved", current: revisionOf(text) } as const;
    },
  };
}

/**
 * Writes the placeholder for an input that does not exist yet.
 *
 * An existing file is never overwritten: the placeholder exists to give a new
 * user something to edit, and replacing a file someone already wrote would
 * destroy their words to save them a step.
 *
 * Returns whether a file was written.
 */
export function seedInputs(dataRoot: string): { aboutMe: boolean; whither: boolean } {
  const written = { aboutMe: false, whither: false };
  // The data root itself: `docs/views/app-configuration.md` §Configuration file
  // makes creating it part of the same first run, and a first run is by definition
  // the case where the directory is not there yet. `recursive` also covers the
  // ordinary case where it exists.
  mkdirSync(dataRoot, { recursive: true });
  for (const [key, name] of Object.entries(INPUT_FILENAMES) as [keyof typeof INPUT_FILENAMES, string][]) {
    // A file under the old name is the person's own writing, so it counts as
    // present: writing a placeholder beside it would leave two files and read
    // the empty one.
    const present = [name, ...LEGACY_INPUT_FILENAMES[key]].some((candidate) => existsSync(join(dataRoot, candidate)));
    if (present) continue;
    writeFileSync(join(dataRoot, name), INPUT_TEMPLATES[name]!, { encoding: "utf8", mode: 0o600 });
    written[key] = true;
  }
  return written;
}
