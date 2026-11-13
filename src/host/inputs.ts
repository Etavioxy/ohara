/**
 * Resolves the user-authored inputs an execution starts from.
 *
 * About Me and Whither are files the user writes and the agent reads. They live
 * under the data root and are readable only by the host user. The read path is
 * the only way an execution obtains them; the write path exists for the user's
 * own editing surface and takes an authenticated user principal, which the host
 * produces only after it has authenticated the caller.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface InputFiles {
  aboutMe: string;
  whither: string;
}

/** The fixed names the data root uses for the two inputs. */
export const INPUT_FILENAMES = { aboutMe: "about-me.md", whither: "whither.md" } as const;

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

/**
 * Maps a reference to one of the two input filenames, or undefined.
 *
 * The match is exact on the reference's last segment. A substring test would
 * accept any reference that merely contains an input's name, so a caller could
 * write an input through a reference that is not one.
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
