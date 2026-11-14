# Probe Retrieval

> - **Document scope** — Defines Probe publication, tags, retrieval and reuse assessment; recursive expansion belongs to [rlm-runtime](rlm-runtime.md), and the browsing surface belongs to [probe-workspace](views/probe-workspace.md).
> - **Adoption evidence** — Matching discovers candidates; adoption requires a recorded applicability assessment.
> - **Revision consistency** — Fragments, briefs, tags and reports identify the same published record revision.
> - **Tags describe, never authorize** — A tag is metadata for filtering; it grants no access and widens no scope.

Terminology follows [concepts.md §Probe and §RAG](../concepts.md). RAG is a dedicated model-side tool harness, not a CLI or an instruction for the Agent to assemble search shell commands.

## Probe publication

```typescript
interface ProbeRecord {
  probeId: string;
  revision: string;
  inquiry: string;
  brief: string;
  tags: string[];
  report: string;
  sources: { sourceRef: string; retrievedAt: string;
    verifiedAt?: string }[];
  applicability: { premises: string[]; coverage: string[];
    period?: { from?: string; to?: string } };
  recordedAt: string;
  policyRef: string;
  producerExecutionId: string;
}
```

Publication validates required fields, a one-sentence brief, normalized tags, resolvable source references and producer authority. Report, brief and tags are published as one revision; a later correction creates a new revision rather than silently changing already adopted evidence. Incomplete drafts are not retrieval candidates. The record stores explicit findings and citations, not hidden model reasoning.

### Brief form

A brief is one sentence stating what the record establishes, so a reader can decide whether to open the report. Its boundary is defined mechanically, because "one sentence" is otherwise unjudgeable.

A brief is valid when all of the following hold:

- It contains no line break and no leading list marker.
- It ends with exactly one `.` and contains no other `.`, `!` or `?`.
- It contains no colon, semicolon or Markdown link.
- Its length does not exceed the configured maximum character count.

A brief ending in an abbreviation period is rejected rather than guessed at, so no brief depends on an ambiguous boundary. Exceeding the length bound is a validation failure, not truncation; the bound is deployment configuration, not a fixed number here.

Mechanical validity does not establish usefulness. A brief that only restates the inquiry, or asserts a conclusion the report does not support, fails review rather than validation. A brief is screened in batches, so it must be intelligible without the report; it is authored with the record and revised only by publishing a new revision.

`recordedAt` is publication time, `period` describes applicability, and `verifiedAt` belongs to source verification. Missing verification time remains absent, not inferred from publication time. Cross-execution references point to the same record instead of copying a recursive subtree.

## Probe Tags

A tag is a short descriptive label attached to a Probe revision. The Agent supplies tags when it publishes the report and brief; the host validates and stores them under the same revision identity, so a tag set never refers to a revision other than the one it was published with.

```typescript
interface ProbeTagSet {
  probeId: string;
  revision: string;
  tags: string[];
}
```

A tag carries no author and no source. It is a normalized string attached to a revision; two tags that normalize to the same string are the same tag regardless of who wrote them. A reader filtering by a tag is filtering by that string, not by who introduced it.

Normalization runs before comparison and storage: NFKC, trim, collapse internal whitespace runs to one space, then lowercase. Empty tags and tags exceeding the configured length bound are rejected rather than truncated; the bound is deployment configuration, not a fixed number here.

A user may add, remove or correct tags. The edit carries the expected Probe revision and produces a new Probe revision; it does not mutate the published revision in place. A stale expected revision returns a conflict and leaves the published revision intact. Manual editing is the only way a user introduces a tag; publication is the only way an Agent does.

Tags are descriptive metadata. A tag grants no access, does not widen a scope and does not make a restricted Probe readable. Tag counts, suggestions and filters are computed over readable Probes only, so an aggregate cannot disclose a restricted record's tags.

Tag filtering is a structured query over stored tag associations, not a text match against the report body. It narrows the candidate set before ranking and never replaces the literal matching contract below: a tag filter selects records, and the retrieval terms still decide which of them match.

A tag selection is a filter, not a fact about the Probe. It can be saved as a named view and reopened later, and it is re-evaluated against current authority each time it is opened, so a saved selection never carries a stale result set or a record the reader may no longer read. Saving a selection does not tag anything and does not record an adoption. The selection control itself belongs to [probe-workspace §Tag selection](views/probe-workspace.md#tag-selection).

## Retrieval Interface

```typescript
interface RetrievalRequest {
  need: string;
  queryTerms: string[];
  tagFilter?: { tags: string[]; mode: "all" | "any" };
  matchPolicy: { tolerance: "strict" | "broad"; desiredCandidates: number };
  temporalWeight: { basis: "recorded" | "applicability" | "verified";
    referenceTime: string; influence: "none" | "prefer_near" };
}
```

`desiredCandidates` must be a positive integer and expresses a target, not a guarantee. Strict matching requires all supplied query terms; broad matching admits any supplied term. Empty terms are rejected rather than interpreted as unrestricted enumeration. `tagFilter` narrows candidates by stored tag association before lexical matching; `all` requires every listed tag, `any` requires at least one, and an empty tag list is rejected rather than treated as no filter. Text normalization and lexical indexing are internal to the retrieval Module; no grep or vector backend is required by this Interface.

```text
Request → authorized lexical candidates → fragments + Probe IDs
                                                   ↓ deduplicate
                                               batch briefs
                                                   ↓ select
                                              full records
                                                   ↓ assess
                                         reuse / supplement / new
```

Search filters authorized records before exposing fragments, identifiers, hit counts or rank metadata. A fragment contains record revision, source offset and text. Batch brief reads deduplicate `(probeId, revision)`. Full reads recheck authorization.

Ranking is lexicographic: matched distinct term count descending, total matched occurrences descending, then requested temporal distance ascending, then stable record identity. Text and terms are segmented with `Intl.Segmenter` at grapheme boundaries, each segment is NFKC-normalized and lowercased with `toLowerCase`, and the segments are concatenated for literal substring matching. Identical normalized terms count once; occurrences are counted left-to-right without overlap for each term. Every emitted segment retains its original byte range, so fragments expand to whole source graphemes rather than inventing offsets in normalized text. Temporal influence is a preference rather than an exclusion. Missing dates receive no temporal preference. Applicability distance is zero inside the recorded period; outside it, distance is measured to the nearest known endpoint. A missing endpoint does not invent an expiry. Equal ranks use stable record identity ordering. Pagination binds to the request and published candidate snapshot; no total includes inaccessible records.

The `rag` tool exposes `search`, `briefs`, `open`, `assess` and `adopt`. `search` returns a query ID, candidate page, opaque cursor and explicit truncation flag. `briefs`/`open` take exact Probe revision pairs. `assess` takes the query ID and the structured assessment below; `adopt` binds that assessment to a produced output. `none` temporal influence omits the distance key. Verified-time distance uses the most recent known source verification; missing dates sort after known dates without removing the record.

Probe publication is not a retrieval operation. A recursive invocation publishes through a `finish` call that carries the report, sources, brief and tags; the host validates them and creates the record. A `finish` without those fields settles the invocation without publishing. [rlm-runtime §Invocation Interface](rlm-runtime.md#invocation-interface) owns that call's shape.

## Reuse Decision Harness

An assessment records request identity, candidate revisions, outcome, reasons, supported finding references and unresolved gaps. Outcomes are `reuse`, `supplement` or `investigate_new`. The assessment addresses intent, premises, coverage, source changes, evidence, required assurance and access. Unknown evidence is a gap, not assumed agreement.

`reuse` names the supported findings adopted for the request. `supplement` additionally identifies missing questions to investigate without discarding supported findings. `investigate_new` explains why the candidates do not support this request. None of these request-specific decisions globally invalidates a record or authorizes repeating an external operation.

The Agent makes the assessment; the harness requires its structure and supporting references. Source-change checks use authorized fresh evidence through [tool-execution §Web Search extension](tool-execution.md#web-search-extension). Retrieval alone cannot establish that a source is unchanged.

## Adoption records

A search appearance, a full-record read and adoption are distinct events. Adoption stores `executionId`, decision ID, `(probeId, revision)`, finding references, and the resulting report/output reference. Recording the same adoption ID twice does not inflate reuse counts. Supplementation can create another Probe Record linked to the adopted source revision.

[probe-workspace §Reuse matrix](views/probe-workspace.md#reuse-matrix) consumes adoption records. It does not infer adoption from search rank or full-record reads.

## Unavailable material

An authorized archived record is resolved through [storage](storage.md) before expansion. A failed restore returns unavailable with a retryable storage error to the authorized caller; it does not return an empty report. Index recovery does not change Probe identities or analytical applicability. Corrupt or mismatched content is excluded from expansion until its referenced revision can be verified.
