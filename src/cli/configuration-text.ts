/**
 * The line edits onboarding makes to the configuration document.
 *
 * One TOML document is the only representation of configuration, and onboarding edits it as text rather
 * than re-serialising it: `docs/views/app-configuration.md` §Configuration file — "The panel edits it; the
 * host reads it. There is no second representation that could disagree with the file", and §Raw file
 * editing — the editor "does not reformat the file on save". A round-trip through a parser would drop the
 * user's comments and key order, which are part of what they wrote.
 *
 * These functions are separated from the flow that calls them because they answer a different question.
 * The flow decides what a run asks and in what order; these decide what one document says afterwards, and
 * they are the only place that knows the document's shape. Three surfaces write through them — onboarding,
 * the scenario harness and the tests — so a section written by one and read by another cannot disagree.
 */

/**
 * The section ids a document declares, in document order.
 *
 * A run composing an id reads this first: `docs/onboarding.md` §What it writes asks for a name when the
 * composed one is already held, because a suffix would state a relationship between two profiles that
 * nobody chose.
 */
export function declaredProfileIdsOf(value: Record<string, unknown>): string[] {
  const profiles = value["profiles"];
  if (typeof profiles !== "object" || profiles === null) return [];
  return Object.keys(profiles as Record<string, unknown>);
}

/**
 * The span a `[profiles.<id>]` section occupies: its header line and the lines under it, up to the next
 * header but excluding the blank line that separates tables.
 *
 * Shared by every profile edit because they all need the same answer to "where does this section end",
 * and a second way of finding it is how one edit rewrites a section another edit appended past.
 */
function profileSectionSpan(lines: readonly string[], profileId: string): { start: number; end: number } | undefined {
  const header = `[profiles.${profileId}]`;
  const start = lines.findIndex((line) => line.trim() === header);
  if (start === -1) return undefined;
  let end = start + 1;
  while (end < lines.length && !/^\s*\[/.test(lines[end]!)) end += 1;
  // The blank line before the next header belongs to the document's spacing, not to this section.
  let content = end;
  while (content > start + 1 && lines[content - 1]!.trim() === "") content -= 1;
  return { start, end: content };
}

/**
 * One `[profiles.<id>]` section: the id it is filed under and the three values it holds.
 *
 * A type rather than four loose parameters because they are one thing wherever they travel: the writer
 * composes them into a section, the reader returns them, and the verifier takes the two it can use. An
 * id passed beside them in one place and bundled in another is how a writer and a reader end up
 * addressing different sections.
 */
export interface ProfileSection {
  profileId: string;
  provider: string;
  model: string;
  credentialRef: string;
}

/**
 * Rewrites `[profiles.<id>]` in place, or appends it when the document declares no such section.
 *
 * The whole section rather than one field: a run that adds a profile knows all three values, and a run
 * that changes one rewrites through the record it read, so the two paths land on the same shape.
 * `docs/onboarding.md` §What it writes states the position guarantee this preserves: "the section keeps
 * its id, its other values and its position in the file".
 */
export function replaceProfileSection(text: string, profile: ProfileSection): string {
  const header = `[profiles.${profile.profileId}]`;
  const replacement = [
    header,
    `provider = "${profile.provider}"`,
    `model = "${profile.model}"`,
    `credential_ref = "${profile.credentialRef}"`,
  ];
  const lines = text.split("\n");
  const span = profileSectionSpan(lines, profile.profileId);
  if (span === undefined) {
    // No section yet: append one, with a blank line so the document stays readable.
    return `${text.replace(/\n*$/, "\n")}\n${replacement.join("\n")}\n`;
  }
  return [...lines.slice(0, span.start), ...replacement, ...lines.slice(span.end)].join("\n");
}

/**
 * Renames a profile's section, leaving its values untouched.
 *
 * One act, because a caller that edited the header and then the values separately could stop between them
 * and leave a section half-renamed. Nothing else in the document refers to the old id: a document declares
 * profiles and chooses none of them, so there is no selection to keep in step.
 *
 * Returns the text unchanged when the source section does not exist: a rename of a profile the library
 * did not list is not a rename, and writing one anyway would create a section nobody asked for.
 */
export function renameProfileIn(text: string, from: string, to: string): string {
  const lines = text.split("\n");
  const span = profileSectionSpan(lines, from);
  if (span === undefined) return text;
  const renamed = [
    `[profiles.${to}]`,
    ...lines.slice(span.start + 1, span.end),
  ];
  return [...lines.slice(0, span.start), ...renamed, ...lines.slice(span.end)].join("\n");
}

/**
 * Removes a profile's section and nothing else.
 *
 * `docs/onboarding.md` §What it writes: "removing it deletes a section and nothing else, because a profile
 * is a document section rather than a pointer into one."
 *
 * A removal deletes no run, no record, no probe and no credential file: those are separate stores, and
 * §The library says so in the sentence a person about to delete a profile needs.
 */
export function removeProfileIn(text: string, profileId: string): string {
  const lines = text.split("\n");
  const span = profileSectionSpan(lines, profileId);
  if (span === undefined) return text;
  // The section and nothing else. A profile is a document section rather than a pointer into one, so a
  // removal has no other value to keep in step.
  return [...lines.slice(0, span.start), ...lines.slice(span.end)].join("\n");
}

/**
 * Records which bind the run chose, in the `[connection]` section.
 *
 * `docs/onboarding.md` §Modes makes the bind the one thing `local` adds to
 * `quickstart`, so it is the one connection value a mode decides. Everything else in
 * the section is the default the file already holds.
 */
export function replaceConnectionBind(text: string, bind: "loopback" | "configurable"): string {
  const line = `bind = "${bind}"`;
  const lines = text.split("\n");
  const start = lines.findIndex((candidate) => candidate.trim() === "[connection]");
  if (start === -1) return `${text.replace(/\n*$/, "\n")}\n[connection]\n${line}\n`;
  let end = start + 1;
  while (end < lines.length && !/^\s*\[/.test(lines[end]!)) end += 1;
  // The run of lines between two headers ends with the blank line that separates them, and that blank
  // belongs to the document rather than to the section above it: appending after it puts the new key on
  // the next table's doorstep, where the file reads as though the table were part of this section.
  let content = end;
  while (content > start + 1 && lines[content - 1]!.trim() === "") content -= 1;
  const section = lines.slice(start + 1, content);
  const existing = section.findIndex((candidate) => candidate.trim().startsWith("bind"));
  const next = existing === -1
    ? [...section, line]
    : [...section.slice(0, existing), line, ...section.slice(existing + 1)];
  return [...lines.slice(0, start + 1), ...next, ...lines.slice(content)].join("\n");
}

/**
 * The section id a run composes from the pair it asked about.
 *
 * `docs/onboarding.md` §What it writes: "The id is a name for *this model in this configuration*, which is
 * why it comes from the pair rather than from the provider alone — `deepseek` serves `deepseek-flash` and
 * `deepseek-v4-pro` alike."
 *
 * A model id that already begins with the provider is used as it stands, because its vendor named it and
 * prefixing `deepseek` onto `deepseek-flash` states the provider twice. Every other pair is joined, and the
 * result is brought into §Configuration file's grammar — lowercase letters, digits and `-` — since that
 * grammar is what keeps the environment variable derived from the id an upper-cased spelling of it.
 */
export function profileIdFrom(provider: string, model: string): string {
  const alreadyNamesProvider = model.toLowerCase().startsWith(`${provider.toLowerCase()}-`)
    || model.toLowerCase() === provider.toLowerCase();
  const composed = alreadyNamesProvider ? model : `${provider}-${model}`;
  const normalized = composed
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-]+|[-]+$/g, "");
  // A pair that normalizes to nothing — a model named entirely of characters the grammar excludes —
  // still has to produce a name, and the provider alone is the only part of the pair that survived.
  return normalized.length > 0 ? normalized : "profile";
}

/**
 * Whether a name is one the document's grammar accepts, as §Configuration file states it.
 *
 * The rule is the document's and nothing more: "one or more lowercase letters, digits or `-`, not beginning
 * or ending with `-`". A doubled dash is legal under that sentence, and refusing it here would reject an id
 * the contract declares valid — the environment variable derived from an id is an upper-cased spelling of it
 * either way, which is the only thing the restriction exists to protect.
 */
export function isProfileId(value: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(value);
}
