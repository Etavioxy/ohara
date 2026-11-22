# Probe Workspace

> - **Document scope** — Defines how a reader browses, filters and relates retained Probes; publication, retrieval ranking and adoption events belong to [probe-retrieval](../probe-retrieval.md), and page placement belongs to [app-workspace](../app-workspace.md).
> - **Breadth and frequency** — Calendar cells count distinct revisions for the selected metric; the reuse matrix exposes individual adoption events.
> - **Authorization precedes aggregation** — Rows, columns, totals and labels are built only from records the reader may read.
> - **Use is not quality** — Frequency shows that a Probe was adopted, never that its analysis is correct.

Terminology follows [concepts.md §Probe, §Probe Brief, §Probe Tag and §Reuse Heatmap](../../concepts.md). This document owns the visual and interaction rules of the Probe surface; the facts it displays are owned by [probe-retrieval](../probe-retrieval.md).

## Page contract

The interface below is the `viewState` payload of the `probe` view kind in [app-workspace §View identity and navigation](../app-workspace.md#view-identity-and-navigation) `ViewDescriptor`; view identity, placement and restoration are owned there and are not redeclared here.

```typescript
interface ProbeWorkspaceViewState {
  calendar: { month: string; timeZone: string; metric: ProbeCalendarMetric };
  filters: { tags: string[]; tagMode: "all" | "any"; producerExecutionId?: string };
  selectedProbe?: { probeId: string; revision: string };
  listScrollPx: number;
  matrix: { axis: "execution" | "probe"; collapsed: boolean };
}

type ProbeCalendarMetric = "published" | "read" | "adopted";
```

`month` is a calendar month in `timeZone`. The reader's time zone is recorded explicitly rather than inferred at render time, so a restored page shows the same days it showed before. Changing the time zone re-buckets events; it does not change which events exist.

`filters` is the live filter state of this view. It is the payload a saved view captures: saving the current selection stores `{tags, tagMode, producerExecutionId}` under a name, and opening that saved view seeds a new view's `filters` from it. Editing the filters afterwards changes this view only; the saved view is rewritten only by an explicit save. [app-workspace §Saved views](../app-workspace.md#saved-views) owns the saved-view identity and lifetime.

## Calendar

The calendar is the default entry. One cell is one day; the cell's intensity encodes the count for the selected metric.

| Metric | Counts |
| --- | --- |
| `published` | Probe revisions first published that day |
| `read` | Distinct Probe revisions whose full record was read that day |
| `adopted` | Distinct Probe revisions adopted by at least one execution that day |

The three metrics are separate and are never summed into one "activity" number. A day with many reads and no adoptions is visibly different from a day with one adoption.

An event is bucketed by the day it occurred in `timeZone`, not by the Probe's publication date. An adoption of an old Probe therefore appears on the day of adoption. A cell whose count cannot be computed because the underlying records are unavailable renders as unknown, distinct from a zero cell; an unauthorized Probe contributes nothing and is not represented by a placeholder that reveals its existence.

Selecting a day lists the Probes matching the current metric and filters for that day. The legend is derived from the displayed count range, and no threshold implies evidence quality.

## Probe list

Each row is a Probe revision presented as a card:

```typescript
interface ProbeCard {
  probeId: string;
  revision: string;
  brief: string;
  tags: string[];
  producerExecutionId: string;
  recordedAt: string;
  lastAdoptedAt?: string;
  applicability: { premises: string[]; coverage: string[] };
}
```

The brief is the primary text; tags are the primary filter affordance. A card whose brief is missing or invalid is shown as unavailable rather than filled with an excerpt, because a keyword hit is not a brief.

Filters combine: `tagMode: "all"` requires every selected tag, `"any"` requires at least one. Tag matching uses the normalized form defined in [probe-retrieval §Probe Tags](../probe-retrieval.md#probe-tags). Filtering is a structured query over tag associations, not a text search over the report body.

## Probe detail

Selecting a card opens the detail surface with four regions:

| Region | Content |
| --- | --- |
| Report | The published report at the selected revision, with sources |
| Applicability | Premises, coverage and period as recorded |
| Reuse | Which executions adopted it, with recorded reasons and adopted findings |
| History | Earlier revisions, with the differences between them |

Reuse entries distinguish `reuse`, `supplement` and `investigate_new`. A `supplement` entry names the missing questions; an `investigate_new` entry names why the record did not support the request. A Probe that was read but never adopted shows reads separately and shows no adoption entry.

Opening a report, a source or a consuming execution is an intent forwarded to the page layer. The workspace does not fetch records itself and does not advance any cursor.

## Reuse matrix

The matrix relates Probes to the executions that adopted them. One axis is Probe revisions, the other is consuming executions; a cell carries the distinct adoption identifiers for that pair.

```typescript
interface ReuseMatrixCell {
  probeId: string;
  revision: string;
  executionId: string;
  adoptionIds: string[];
  decisionRefs: string[];
  outputRefs: string[];
}
```

A zero cell and an omitted cell are different: zero means the execution is readable and adopted nothing, omitted means the pair is not readable. Selecting a cell shows the adoption reasons, the adopted findings and the resulting output reference.

Search appearances and full-record reads are not matrix entries. Clicking a Probe card is a read interaction and is never recorded as adoption.

## Probe Tags

A Probe Tag is published with the report and brief as one revision. The Agent supplies tags at publication; the host validates and stores them with the same revision identity. [probe-retrieval §Probe Tags](../probe-retrieval.md#probe-tags) owns the tag set and its normalization; this section owns how the workspace presents, selects and filters by them.

The workspace shows tags in their normalized form and never invents a display variant that would split one tag into two filter entries. A user may add, remove or correct tags; the edit carries the expected Probe revision and produces a new Probe revision, so the workspace shows the new revision rather than mutating the displayed one. A conflicting expected revision returns a conflict and leaves the published revision intact.

A tag is descriptive metadata. It grants no access, does not widen a scope and does not make a restricted Probe readable. Tag counts and suggestions are computed over readable Probes only, so an aggregate cannot disclose a restricted record's tags.

## Tag selection

Tag selection is one reusable component, not a control each view reimplements. Its interaction model follows GitHub's label and qualifier search: a single text field, a live-filtered candidate list beneath it, and committed values shown as removable chips above the field.

```typescript
interface TagSelection {
  keys: string[];
  mode: "all" | "any";
}

interface TagCandidate {
  key: string;
  count: number;
  lastUsedAt: string;
}

interface TagSelectionProps {
  value: TagSelection;
  /** Resolves candidates for the current query text; the host authorizes. */
  search: (query: string, signal: AbortSignal) => Promise<TagCandidate[]>;
  onChange: (next: TagSelection) => void;
  /** Restores the query text and open state a page saved. */
  initialQuery?: string;
  disabled?: boolean;
}
```

`search` is a query seam, not a preloaded array: the component asks for candidates as the reader types, so a large tag set is not loaded into every view. A new keystroke aborts the previous request through `signal`, so a slow response cannot overwrite a newer one. The host resolves candidates against readable Probes only, which is what keeps completion from disclosing a restricted record's tags.

### Interaction

The field is always editable and always focused on open. Typing filters the list; the list is never a static menu the reader scrolls.

| Input | Result |
| --- | --- |
| Typing | Filters candidates by normalized prefix, then substring |
| `ArrowDown` / `ArrowUp` | Moves the active candidate; wraps at either end |
| `Enter` | Commits the active candidate as a chip and clears the query |
| `Backspace` on an empty query | Removes the last chip |
| `Escape` | Closes the list, keeps the committed chips |
| Clicking a candidate | Same as `Enter` for that candidate |

A committed key is removed by its chip's remove control or by `Backspace`, never by editing the query — the query is a filter over what is available, not a representation of what is selected.

### Candidate rows

Each row shows the normalized key, the number of readable Probe revisions carrying it, and the most recent revision that carries it. The count is what makes the list useful: a reader choosing between two similar keys can see which one the corpus actually uses.

Candidates order by count descending, then by recency. Matching uses normalized keys only, so a difference in case or whitespace does not produce two candidates.

### Creating a key

A query that matches no existing key offers the normalized form as a new key, marked as new and placed after the matching candidates rather than replacing them. Confirming it creates the key; an input that differs from an existing key only in case or whitespace normalizes to the existing key rather than creating a second one.

Creation is offered only where the caller permits it. A filter surface that must not introduce vocabulary passes `disabled` creation, and the new-key row is absent rather than present and failing.

### Mode

The mode control sits beside the field and reads `all` or `any`. It applies to the committed set, not to the query: changing it re-filters the page without touching the chips.

### Accessibility

The field is a combobox with `aria-expanded`, `aria-controls` and `aria-activedescendant`; the list is a `listbox` and each row an `option`. The active candidate is announced as it moves, so the list is usable without sight. The committed chips are a separate group with a label, so a screen reader reads selection and candidates as two things rather than one long list.

The component is presentation only. It does not write a Probe revision, does not record an adoption and does not persist a saved view; those are actions its caller performs with the committed `TagSelection`.

## Tag selection state

The component's own state is part of the page's `viewState`, so a restored page reopens with the same query text, the same open state and the same selection. It is not a second store: the page owns the state and passes it in.

```typescript
interface TagSelectionState {
  selection: TagSelection;
  query: string;
  open: boolean;
}
```

`query` and `open` are transient reading state, coalesced like any other typing; they are not journal entries. `selection` is the meaningful value: a committed selection is recorded as a filter change, because it changes what the page shows.

A page that restores a selection re-runs `search` for the restored query rather than restoring a candidate list. Candidates are a function of current authority, so a restored list could show a key the reader may no longer read.

## Empty, failure and waiting states

| Situation | Presentation |
| --- | --- |
| No Probes readable | Empty state explaining that no retained analysis is available, not a fabricated list |
| Calendar month with no events | Month grid with zero cells and an explicit "no recorded events" note |
| Metric unavailable | Metric selector shows the metric as unavailable with the reason |
| Detail read failed | Error state retaining the card list, with a retry for the same revision |
| Archived Probe | Unavailable state naming the archive, with a restore action when authorized |
| Revision conflict on tag edit | Conflict notice showing the current revision and the attempted change |
| Matrix pair unreadable | Cell omitted, with a note that some pairs are not shown |

## Verification

Verification uses recorded adoption, read and publication events. Changing time zone reassigns the same recorded events to days before per-day revision deduplication; daily counts and their sum may change. A day with reads and no adoptions shows zero adoptions. An unauthorized Probe is absent from cells, totals and tag counts. A tag edit with a stale expected revision returns a conflict and leaves the published revision unchanged. Two tags differing only in case or whitespace collapse to one filter entry. If one revision is adopted twice on the same day, the `adopted` calendar cell counts it once. The relevant matrix cells expose both event identities and link to the revision listed for that day.
