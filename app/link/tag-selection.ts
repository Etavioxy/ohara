/**
 * Probe Tag selection.
 *
 * `docs/probe-retrieval.md` §Probe Tags: "Normalization runs before comparison and
 * storage: NFKC, trim, collapse internal whitespace runs to one space, then lowercase.
 * Empty tags and tags exceeding the configured length bound are rejected rather than
 * truncated." And `docs/views/probe-workspace.md` §Tag selection: a committed key is
 * removed by its chip or Backspace, "never by editing the query — the query is a filter
 * over what is available, not a representation of what is selected."
 *
 * This module owns the normalization, the candidate ordering and the selection rules. It
 * writes nothing: "The component is presentation only. It does not write a Probe
 * revision, does not record an adoption and does not persist a saved view."
 */

/** The live filter state of one view, as the page's `viewState` records it. */
export interface TagSelection {
  keys: string[];
  mode: "all" | "any";
}

/** One candidate row: what the list shows and what committing it would select. */
export interface TagCandidate {
  key: string;
  count: number;
  lastUsedAt: string;
}

/**
 * The normalized form of one tag.
 *
 * Returns `undefined` for a tag that normalizes to nothing: rejecting is the contract's
 * requirement, and returning an empty string would create a tag nobody can see or filter.
 */
export function normalizeTag(value: string): string | undefined {
  const normalized = value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  return normalized.length === 0 ? undefined : normalized;
}

/**
 * The length bound a tag may not exceed.
 *
 * Deployment configuration rather than a fixed product limit, so the default here is a
 * stated bound rather than a number this module invented: a caller with a configured bound
 * passes it, and the default is the one the escape check elsewhere in the client assumes.
 */
export const DEFAULT_TAG_LENGTH_BOUND = 64;

/** Whether a tag is acceptable under a bound, without truncating it. */
export function isAcceptableTag(value: string, bound = DEFAULT_TAG_LENGTH_BOUND): boolean {
  const normalized = normalizeTag(value);
  return normalized !== undefined && normalized.length <= bound;
}

/**
 * The candidates one query leaves, in the order the contract lists.
 *
 * `docs/views/probe-workspace.md` §Candidate rows: "Candidates order by count descending,
 * then by recency." §Interaction: "Typing filters candidates by normalized prefix, then
 * substring" — prefix matches come first because a reader typing the start of a key means
 * that key more often than one that merely contains the letters.
 */
export function filterTagCandidates(
  candidates: readonly TagCandidate[],
  query: string,
): TagCandidate[] {
  const normalizedQuery = normalizeTag(query);
  const ordered = [...candidates].sort((left, right) => {
    if (right.count !== left.count) return right.count - left.count;
    return right.lastUsedAt.localeCompare(left.lastUsedAt);
  });
  if (normalizedQuery === undefined) return ordered;

  const prefix: TagCandidate[] = [];
  const contains: TagCandidate[] = [];
  for (const candidate of ordered) {
    const key = normalizeTag(candidate.key);
    if (key === undefined) continue;
    if (key.startsWith(normalizedQuery)) prefix.push(candidate);
    else if (key.includes(normalizedQuery)) contains.push(candidate);
  }
  return [...prefix, ...contains];
}

/**
 * Whether a query offers to create a key.
 *
 * `docs/views/probe-workspace.md` §Creating a key: "A query that matches no existing key
 * offers the normalized form as a new key… Creation is offered only where the caller
 * permits it." A query that normalizes to an existing key never offers a new one — that is
 * how two keys differing only in case or whitespace would come to exist.
 */
export function offeredNewTag(
  candidates: readonly TagCandidate[],
  query: string,
  options: { allowCreation: boolean; bound?: number },
): string | undefined {
  if (!options.allowCreation) return undefined;
  const normalized = normalizeTag(query);
  if (normalized === undefined || normalized.length > (options.bound ?? DEFAULT_TAG_LENGTH_BOUND)) return undefined;
  const existing = candidates.some((candidate) => normalizeTag(candidate.key) === normalized);
  return existing ? undefined : normalized;
}

/** Adds one key to a selection, keeping every existing key and its order. */
export function selectTag(selection: TagSelection, key: string): TagSelection {
  const normalized = normalizeTag(key);
  if (normalized === undefined) return selection;
  // Selecting a key already chosen changes nothing: a duplicate would make `all` and `any`
  // describe the same set while looking like two filters.
  if (selection.keys.some((existing) => normalizeTag(existing) === normalized)) return selection;
  return { ...selection, keys: [...selection.keys, normalized] };
}

/** Removes one key from a selection by its committed form. */
export function deselectTag(selection: TagSelection, key: string): TagSelection {
  const normalized = normalizeTag(key);
  if (normalized === undefined) return selection;
  const keys = selection.keys.filter((existing) => normalizeTag(existing) !== normalized);
  return keys.length === selection.keys.length ? selection : { ...selection, keys };
}

/** The mode control: applied to the committed set, not to the query. */
export function setTagMode(selection: TagSelection, mode: "all" | "any"): TagSelection {
  return selection.mode === mode ? selection : { ...selection, mode };
}

/**
 * Whether one revision's tags satisfy a selection.
 *
 * `all` requires every selected tag; `any` requires at least one. An empty selection
 * matches everything, which is what makes it a filter rather than a requirement.
 */
export function matchesTagSelection(selection: TagSelection, tags: readonly string[]): boolean {
  if (selection.keys.length === 0) return true;
  const present = new Set(tags.flatMap((tag) => {
    const normalized = normalizeTag(tag);
    return normalized === undefined ? [] : [normalized];
  }));
  return selection.mode === "all"
    ? selection.keys.every((key) => present.has(key))
    : selection.keys.some((key) => present.has(key));
}
