/**
 * Reads and writes the configuration document.
 *
 * `docs/views/app-configuration.md` §Configuration file: "Configuration is one TOML
 * document. The panel edits it; the host reads it. There is no second representation
 * that could disagree with the file." §Raw file editing adds the revision rule:
 * "Saving from raw editing carries the expected revision… A stale revision returns a
 * conflict and keeps the edited text."
 *
 * The revision is derived from the content rather than counted. A counter would be a
 * second representation of the same truth — the thing the contract forbids — and it
 * would go stale the moment a user edited the file in their own editor, which the
 * contract explicitly allows. A content hash is true of the bytes on disk whatever
 * wrote them.
 */

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIGURATION_FILENAME } from "./configuration-file.js";
import { parseToml, type TomlError } from "./toml.js";

export interface ConfigurationFileView {
  path: string;
  revision: string;
  text: string;
  parseErrors: TomlError[];
  /**
   * Why the file could not be read, when it could not be.
   *
   * Absent for a file that is not there: "there is nothing yet" is a state the panel shows. Present for
   * anything else — a path that is a directory, a permission this process does not have — because a
   * document this host cannot read is not a document with no settings, and
   * `docs/views/app-configuration.md` §Configuration file makes reporting it a startup failure rather
   * than a start on compiled defaults. Every reader that would act on a host's authority consults it: the
   * startup gate, the panel's GET and PUT, onboarding's profile write and its `--verify-only`. The readers
   * that take `value` are the ones that answer a command which runs no host — `ohara extension`, whose
   * fetch policy is read per command — or that run inside a `serve` the gate has already refused; for the
   * first, an absent document and an unreadable one give the same conservative answer, because the empty
   * allowlist denies every host.
   */
  unreadable?: string;
}

export type ConfigurationSaveResult =
  | { ok: true; revision: string }
  | { ok: false; code: "configuration_conflict"; currentRevision: string }
  | { ok: false; code: "configuration_invalid"; parseErrors: TomlError[] }
  | { ok: false; code: "configuration_unreadable"; message: string };

/** The revision of one document, as a value a client can compare and send back. */
export function configurationRevision(text: string): string {
  return `sha256-${createHash("sha256").update(text, "utf8").digest("hex").slice(0, 32)}`;
}

export class ConfigurationFileService {
  readonly #path: string;

  constructor(dataRoot: string) {
    this.#path = join(dataRoot, CONFIGURATION_FILENAME);
  }

  get path(): string {
    return this.#path;
  }

  /**
   * Reads the document.
   *
   * A missing file is reported as an empty document rather than as an error: the
   * panel opens before the host has written anything on a machine where the data
   * root was created by hand, and "there is nothing yet" is a state it can show.
   */
  read(): ConfigurationFileView & { value: ReturnType<typeof parseToml>["value"] } {
    let text = "";
    let unreadable: string | undefined;
    try {
      text = readFileSync(this.#path, "utf8");
    } catch (error) {
      text = "";
      // A missing file is the state before anything is written. Every other failure — the path is a
      // directory, the process may not read it — means there is a document this host cannot use.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") unreadable = (error as Error).message;
    }
    const parsed = parseToml(text);
    return {
      path: this.#path,
      revision: configurationRevision(text),
      text,
      parseErrors: parsed.errors,
      ...(unreadable === undefined ? {} : { unreadable }),
      value: parsed.value,
    };
  }

  /**
   * Writes the document when the caller's revision is the current one.
   *
   * The order is revision, then parse, then write: a stale save must not report a
   * parse error, because the user's text is then compared against a document that
   * is no longer the one they edited.
   */
  save(expectedRevision: string, text: string): ConfigurationSaveResult {
    const current = this.read();
    // A document this host cannot read has a revision derived from empty text — a fixed, guessable
    // string — so a save that matched it would replace a file nobody read. That is the replacement
    // `docs/views/app-configuration.md` §Configuration file forbids, and this is the write that would
    // perform it.
    if (current.unreadable !== undefined) {
      return { ok: false, code: "configuration_unreadable", message: current.unreadable };
    }
    if (expectedRevision !== current.revision) {
      return { ok: false, code: "configuration_conflict", currentRevision: current.revision };
    }
    const parsed = parseToml(text);
    if (parsed.errors.length > 0) {
      return { ok: false, code: "configuration_invalid", parseErrors: parsed.errors };
    }
    // `0o600`: the file names providers and paths. The mode is passed at creation and
    // the file is not created here — it exists, because the revision matched a
    // document that was read.
    writeFileSync(this.#path, text, { encoding: "utf8", mode: 0o600 });
    return { ok: true, revision: configurationRevision(text) };
  }
}
