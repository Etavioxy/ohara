/**
 * Resolves the user-authored inputs an execution starts from.
 *
 * About Me and Whither are files the user writes and the agent reads. They live
 * under the data root, are readable only by the host user, and are never
 * writable through an agent tool: the resolution here is the only read path, and
 * there is no write path at all.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface InputFiles {
  aboutMe: string;
  whither: string;
}

/** The fixed names the data root uses for the two inputs. */
export const INPUT_FILENAMES = { aboutMe: "about-me.md", whither: "whither.md" } as const;

/**
 * Reads an input reference for a principal.
 *
 * `undefined` means the input is missing or unreadable; the caller treats both
 * as "not readable" and refuses activation. A reference that does not name one
 * of the two known inputs is not readable either, so a caller cannot use this
 * path to read an arbitrary file.
 */
export function readInputFor(dataRoot: string): (reference: string, principalId: string) => string | undefined {
  return (reference) => {
    const name = inputNameOf(reference);
    if (name === undefined) return undefined;
    try {
      return readFileSync(join(dataRoot, name), "utf8");
    } catch {
      return undefined;
    }
  };
}

/** Maps a reference to one of the two input filenames, or undefined. */
export function inputNameOf(reference: string): string | undefined {
  if (reference.includes(INPUT_FILENAMES.aboutMe) || reference.endsWith("about-me")) {
    return INPUT_FILENAMES.aboutMe;
  }
  if (reference.includes(INPUT_FILENAMES.whither) || reference.endsWith("whither")) {
    return INPUT_FILENAMES.whither;
  }
  return undefined;
}
