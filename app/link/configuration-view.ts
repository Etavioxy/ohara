/**
 * The configuration panel's state.
 *
 * `docs/views/app-configuration.md` §Configuration file: "Configuration is one TOML
 * document. The panel edits it; the host reads it. There is no second representation
 * that could disagree with the file." §Raw file editing adds the revision rule:
 * "Saving from raw editing carries the expected revision… A stale revision returns a
 * conflict and keeps the edited text."
 *
 * So this module holds one text, the revision it was read at, and the verdict the
 * host gave that text. It parses nothing: the host owns the TOML schema, and a
 * second parser here would be the second representation the contract forbids. What
 * it does own is the distinction the panel has to show — edited, saved, and
 * rejected — because a panel that cannot tell those apart saves a value the user
 * believes they changed.
 */

/** A parse error as the host reports it, with the position it names. */
export interface ConfigurationParseError {
  line: number;
  column: number;
  message: string;
}

/** The document as the host last described it. */
export interface ConfigurationDocument {
  path: string;
  revision: string;
  text: string;
  parseErrors: ConfigurationParseError[];
}

export type ConfigurationState =
  /** Nothing has been read yet. */
  | { kind: "loading" }
  /** The host served no configuration at all; this is not an empty file. */
  | { kind: "unavailable"; reason: string }
  | { kind: "ready"; document: ConfigurationDocument };

/** What a save attempt produced, as the panel has to show it. */
export type ConfigurationSaveOutcome =
  | { kind: "saved"; revision: string }
  /**
   * The file changed under the draft.
   *
   * The edited text is kept and the panel offers the current file for comparison:
   * discarding either side would lose work the user can still see.
   */
  | { kind: "conflict"; currentRevision: string }
  /** The text does not parse; the host names the position. */
  | { kind: "invalid"; parseErrors: ConfigurationParseError[] }
  /** The save did not reach the host. The draft is untouched and still unsaved. */
  | { kind: "failed"; reason: string };

/**
 * One editing session over the configuration document.
 *
 * `text` is the draft; `document.text` is what the host last confirmed. They are
 * separate because a save can fail, and a panel that overwrote the draft with the
 * confirmed text on failure would discard an edit the reader still wants.
 */
export interface ConfigurationSession {
  readonly state: ConfigurationState;
  /** The edited text, or the confirmed text before anything was edited. */
  text(): string;
  /** Whether the draft differs from what the host confirmed. */
  edited(): boolean;
  /** The revision a save has to name, taken from the last read or save. */
  baseRevision(): string | undefined;
  /** Replaces the draft; returns the text a reader should see. */
  edit(text: string): void;
  /** Discards the draft and returns to the confirmed text. */
  revert(): void;
  /** Reads the document again, keeping any draft. */
  reload(): Promise<ConfigurationState>;
  /** Submits the draft, expecting the revision it was edited against. */
  save(requestId: string): Promise<ConfigurationSaveOutcome>;
}

/** The transport the panel needs; the composition root supplies it. */
export interface ConfigurationOwner {
  read(): Promise<ConfigurationDocument>;
  /**
   * Writes the document at an expected revision.
   *
   * The transport reports the three outcomes the contract names — saved, conflict,
   * invalid — rather than throwing for them, because each is a result the panel
   * shows differently. A thrown error means the save did not reach the host.
   */
  save(request: { requestId: string; expectedRevision: string; text: string }): Promise<
    | { kind: "saved"; revision: string }
    | { kind: "conflict"; currentRevision: string }
    | { kind: "invalid"; parseErrors: ConfigurationParseError[] }
  >;
}

/**
 * Opens a session over one host's configuration.
 *
 * The initial read is part of opening, so a caller never sees a session that claims
 * to be ready without having read anything.
 */
export async function openConfigurationSession(owner: ConfigurationOwner): Promise<ConfigurationSession> {
  let state: ConfigurationState = { kind: "loading" };
  let draft: string | undefined;
  let baseRevision: string | undefined;

  try {
    const document = await owner.read();
    state = { kind: "ready", document };
    baseRevision = document.revision;
  } catch (error) {
    state = { kind: "unavailable", reason: error instanceof Error ? error.message : "configuration_unavailable" };
  }

  const confirmedText = (): string => state.kind === "ready" ? state.document.text : "";

  return {
    get state() {
      return state;
    },
    text: () => draft ?? confirmedText(),
    edited: () => draft !== undefined && draft !== confirmedText(),
    baseRevision: () => baseRevision,
    edit(text) {
      // An edit equal to the confirmed text is not a draft: keeping it would leave
      // the panel reporting unsaved work nobody did.
      draft = text === confirmedText() ? undefined : text;
    },
    revert() {
      draft = undefined;
    },
    async reload() {
      try {
        const document = await owner.read();
        state = { kind: "ready", document };
        baseRevision = document.revision;
      } catch (error) {
        state = { kind: "unavailable", reason: error instanceof Error ? error.message : "configuration_unavailable" };
      }
      return state;
    },
    async save(requestId) {
      if (state.kind !== "ready") return { kind: "failed", reason: "configuration_unavailable" };
      const text = draft ?? state.document.text;
      if (baseRevision === undefined) return { kind: "failed", reason: "configuration_unread" };
      if (draft === undefined) {
        // Saving an unedited document would write a revision nobody changed and
        // present the previous write as this request's result.
        return { kind: "failed", reason: "nothing_to_save" };
      }
      try {
        const outcome = await owner.save({ requestId, expectedRevision: baseRevision, text });
        if (outcome.kind === "saved") {
          baseRevision = outcome.revision;
          state = { kind: "ready", document: { ...state.document, revision: outcome.revision, text, parseErrors: [] } };
          draft = undefined;
        } else if (outcome.kind === "invalid") {
          // The text did not parse, so the host did not write it. The draft stays and
          // the errors are shown beside it: the reader has to fix what they typed.
          state = { kind: "ready", document: { ...state.document, parseErrors: outcome.parseErrors } };
        }
        return outcome;
      } catch (error) {
        return { kind: "failed", reason: error instanceof Error ? error.message : "configuration_save_failed" };
      }
    },
  };
}

/**
 * The sections the panel offers, in the order the contract lists them.
 *
 * A section is a region of one document, not a view identity: switching sections
 * changes what is shown, not which view is open. The identifier is stable so a link
 * can open the panel at a section.
 */
export const CONFIGURATION_SECTIONS = [
  { id: "profiles", label: "Profiles" },
  { id: "pi", label: "Pi" },
  { id: "limits", label: "Limits" },
  { id: "tools", label: "Tools" },
  { id: "prices", label: "Prices" },
  { id: "connection", label: "Connection" },
  { id: "appearance", label: "Appearance" },
  { id: "shortcuts", label: "Shortcuts" },
  { id: "notifications", label: "Notifications" },
  { id: "authority", label: "Authority" },
] as const;

export type ConfigurationSectionId = (typeof CONFIGURATION_SECTIONS)[number]["id"];

/** Reads the section a view state names, defaulting to the first. */
export function readConfigurationSection(value: unknown): ConfigurationSectionId | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const section = (value as Record<string, unknown>)["section"];
  return CONFIGURATION_SECTIONS.find((candidate) => candidate.id === section)?.id;
}
