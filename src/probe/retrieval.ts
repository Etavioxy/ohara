/**
 * Retrieves published Probe records lexically.
 *
 * Search filters authorized records before exposing fragments, identifiers, hit
 * counts or rank metadata. Ranking is lexicographic: matched distinct term
 * count descending, total matched occurrences descending, then requested
 * temporal distance ascending, then stable record identity.
 *
 * Text and terms are segmented at grapheme boundaries, NFKC-normalized and
 * lowercased, then concatenated for literal substring matching. Every emitted
 * fragment retains its original byte range.
 */

import { randomUUID } from "node:crypto";
import type { LexicalIndex } from "../storage/lexical-index.js";
import { normalizeTag, type ProbeRecord, type ProbeStore } from "./store.js";

export interface RetrievalRequest {
  need: string;
  queryTerms: string[];
  /**
   * The stored tag associations that narrow the candidate set.
   *
   * `docs/probe-retrieval.md` §Retrieval Interface: "`tagFilter` narrows
   * candidates by stored tag association before lexical matching; `all` requires
   * every listed tag, `any` requires at least one, and an empty tag list is
   * rejected rather than treated as no filter."
   */
  tagFilter?: { tags: string[]; mode: "all" | "any" };
  matchPolicy: { tolerance: "strict" | "broad"; desiredCandidates: number };
  temporalWeight: { basis: "recorded" | "applicability" | "verified"; referenceTime: string; influence: "none" | "prefer_near" };
}

export interface Fragment {
  revision: string;
  offset: number;
  text: string;
}

export interface Candidate {
  probeId: string;
  revision: string;
  brief: string;
  matchedTerms: number;
  occurrences: number;
  fragments: Fragment[];
  temporalDistance?: number;
  verifiedAt?: string;
}

export interface CandidatePage {
  queryId: string;
  candidates: Candidate[];
  cursor?: string;
  truncated: boolean;
  total: number;
}

export interface RetrievalServiceOptions {
  probes: ProbeStore;
  index: LexicalIndex;
  authorize(probeId: string, policyRef: string): boolean;
}

export class RetrievalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetrievalError";
  }
}

const SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export interface NormalizedText {
  /** The concatenated normalized segments, used for literal substring matching. */
  normalized: string;
  /** For each segment, its start offset in the original text's UTF-8 bytes. */
  segmentByteOffsets: number[];
  /** For each segment, its end offset in the original text's UTF-8 bytes. */
  segmentByteEnds: number[];
  /** For each segment, its start index in `normalized` (UTF-16 units). */
  segmentNormalizedStarts: number[];
}

/**
 * Segments text at grapheme boundaries, normalizes each segment and lowercases
 * it.
 *
 * The two offset arrays are kept separate because they are different
 * coordinate systems: a match index in `normalized` is not a byte offset in the
 * original text, and comparing them directly would place a fragment before its
 * match whenever the text before it is not ASCII.
 */
export function normalizeSegments(text: string): NormalizedText {
  const segments: string[] = [];
  const segmentByteOffsets: number[] = [];
  const segmentByteEnds: number[] = [];
  const segmentNormalizedStarts: number[] = [];
  let byteOffset = 0;
  let normalizedLength = 0;

  for (const { segment } of SEGMENTER.segment(text)) {
    const normalizedSegment = segment.normalize("NFKC").toLowerCase();
    segmentByteOffsets.push(byteOffset);
    segmentNormalizedStarts.push(normalizedLength);
    segments.push(normalizedSegment);
    byteOffset += Buffer.byteLength(segment, "utf8");
    segmentByteEnds.push(byteOffset);
    normalizedLength += normalizedSegment.length;
  }

  return { normalized: segments.join(""), segmentByteOffsets, segmentByteEnds, segmentNormalizedStarts };
}

/**
 * Whether a record's published tags satisfy the filter.
 *
 * `all` requires every listed tag; `any` requires at least one. The tags are
 * already normalized on both sides, so the comparison is string equality rather
 * than a second normalization pass that could disagree with the stored form.
 */
function admitsTags(recordTags: readonly string[], filter: { tags: string[]; mode: "all" | "any" }): boolean {
  return filter.mode === "all"
    ? filter.tags.every((tag) => recordTags.includes(tag))
    : filter.tags.some((tag) => recordTags.includes(tag));
}

/** Counts left-to-right non-overlapping occurrences of `term` in `text`. */
export function countOccurrences(text: string, term: string): number {
  if (term.length === 0) return 0;
  let count = 0;
  let index = text.indexOf(term);
  while (index !== -1) {
    count += 1;
    index = text.indexOf(term, index + term.length);
  }
  return count;
}

export class RetrievalService {
  readonly #options: RetrievalServiceOptions;

  constructor(options: RetrievalServiceOptions) {
    this.#options = options;
  }

  /** Rebuilds the lexical index from published revisions. */
  reindex(): void {
    this.#options.index.rebuild(
      this.#options.probes.publishedRevisions().map((record) => ({
        probeId: record.probeId,
        revision: record.revision,
        text: record.report,
        policyRef: record.policyRef,
      })),
    );
  }

  /**
   * Searches authorized records.
   *
   * Unauthorized records are excluded before any fragment, identifier, count or
   * rank metadata is produced.
   */
  search(request: RetrievalRequest): CandidatePage {
    if (request.queryTerms.length === 0) {
      throw new RetrievalError("a retrieval request needs at least one non-empty term; an empty list is not unrestricted enumeration");
    }
    // An empty term is rejected rather than filtered out: `normalized.includes("")`
    // is always true, so it would count as a match, and `indexOf("")` never
    // advances, so fragment extraction would not terminate.
    if (request.queryTerms.some((term) => term.trim().length === 0)) {
      throw new RetrievalError("a retrieval request cannot carry an empty term");
    }
    if (!Number.isInteger(request.matchPolicy.desiredCandidates) || request.matchPolicy.desiredCandidates <= 0) {
      throw new RetrievalError("desiredCandidates must be a positive integer");
    }
    // An empty tag list is rejected rather than treated as no filter: the caller
    // asked to narrow by tags and named none.
    if (request.tagFilter !== undefined && request.tagFilter.tags.length === 0) {
      throw new RetrievalError("a tag filter needs at least one tag; an empty list is not no filter");
    }
    const tagFilter =
      request.tagFilter === undefined
        ? undefined
        : {
            tags: request.tagFilter.tags.map((tag) => normalizeTag(tag)),
            mode: request.tagFilter.mode,
          };

    const hits = this.#options.index.search({
      terms: request.queryTerms,
      match: request.matchPolicy.tolerance,
      authorize: (probeId, _revision, policyRef) => this.#options.authorize(probeId, policyRef),
    });

    const normalizedTerms = [...new Set(request.queryTerms.map((term) => term.normalize("NFKC").toLowerCase()))];
    const candidates: Candidate[] = [];

    for (const hit of hits) {
      const record = this.#options.probes.revision(hit.probeId, hit.revision);
      if (record === undefined) continue;
      if (!this.#options.authorize(record.probeId, record.policyRef)) continue;
      if (tagFilter !== undefined && !admitsTags(record.tags, tagFilter)) continue;

      const { normalized } = normalizeSegments(record.report);
      const matchedTerms = normalizedTerms.filter((term) => normalized.includes(term)).length;
      if (matchedTerms === 0) continue;
      const occurrences = normalizedTerms.reduce((total, term) => total + countOccurrences(normalized, term), 0);

      const candidate: Candidate = {
        probeId: record.probeId,
        revision: record.revision,
        brief: record.brief,
        matchedTerms,
        occurrences,
        fragments: this.#fragments(record, normalizedTerms),
        ...(request.temporalWeight.influence === "none"
          ? {}
          : { temporalDistance: temporalDistanceOf(record, request.temporalWeight) }),
        ...(record.sources[0]?.verifiedAt === undefined ? {} : { verifiedAt: record.sources[0].verifiedAt }),
      };
      candidates.push(candidate);
    }

    candidates.sort(compareCandidates);

    const page = candidates.slice(0, request.matchPolicy.desiredCandidates);
    return {
      // The query identity binds an assessment to the request that produced it,
      // so it is unique per search. A timestamp is not: two searches in the same
      // millisecond would share an identity and their assessments would collide.
      queryId: `query-${randomUUID()}`,
      candidates: page,
      truncated: candidates.length > page.length,
      total: candidates.length,
    };
  }

  /** Batch brief reads deduplicate `(probeId, revision)`. */
  briefs(pairs: readonly { probeId: string; revision: string }[]): { probeId: string; revision: string; brief: string }[] {
    const seen = new Set<string>();
    const briefs: { probeId: string; revision: string; brief: string }[] = [];
    for (const pair of pairs) {
      const key = `${pair.probeId}@${pair.revision}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const record = this.#options.probes.revision(pair.probeId, pair.revision);
      if (record === undefined) continue;
      if (!this.#options.authorize(record.probeId, record.policyRef)) continue;
      briefs.push({ probeId: record.probeId, revision: record.revision, brief: record.brief });
    }
    return briefs;
  }

  /** Full reads recheck authorization. */
  open(pair: { probeId: string; revision: string }): ProbeRecord {
    const record = this.#options.probes.revision(pair.probeId, pair.revision);
    if (record === undefined || !this.#options.authorize(record.probeId, record.policyRef)) {
      throw new RetrievalError("the record is unavailable");
    }
    return record;
  }

  /**
   * Emits one fragment per match.
   *
   * `offset` is a byte offset into the original report, and the text is taken
   * from the original bytes at that offset, so a fragment never invents an
   * offset in normalized text. The end is the end of the last whole grapheme that
   * fits the budget, not a fixed byte count: cutting at an arbitrary byte would
   * split a multi-byte character and produce a replacement character.
   */
  #fragments(record: ProbeRecord, terms: readonly string[]): Fragment[] {
    const { normalized, segmentByteOffsets, segmentByteEnds, segmentNormalizedStarts } = normalizeSegments(
      record.report,
    );
    const bytes = Buffer.from(record.report, "utf8");
    const fragments: Fragment[] = [];

    for (const term of terms) {
      let index = normalized.indexOf(term);
      while (index !== -1) {
        // Map the match index back through the normalized-start array, which is
        // the same coordinate system, then read the byte offset of that segment.
        const segmentIndex = segmentNormalizedStarts.findLastIndex((start) => start <= index);
        const offset = segmentByteOffsets[segmentIndex] ?? 0;
        const end = this.#graphemeAlignedEnd(segmentByteEnds, offset, bytes.byteLength);
        fragments.push({
          revision: record.revision,
          offset,
          text: bytes.subarray(offset, end).toString("utf8"),
        });
        index = normalized.indexOf(term, index + term.length);
      }
    }
    return fragments;
  }

  /**
   * The end offset of the last whole grapheme that fits the fragment budget.
   *
   * A grapheme that would cross the budget is left out rather than split, so the
   * fragment never ends mid-character.
   */
  #graphemeAlignedEnd(segmentByteEnds: readonly number[], offset: number, total: number): number {
    const budget = offset + FRAGMENT_BYTES;
    if (budget >= total) return total;
    let end = offset;
    for (const segmentEnd of segmentByteEnds) {
      if (segmentEnd <= offset) continue;
      if (segmentEnd > budget) break;
      end = segmentEnd;
    }
    // A single grapheme longer than the budget still has to produce something;
    // taking its whole extent keeps the text valid even though it exceeds the
    // budget.
    return end === offset ? (segmentByteEnds.find((segmentEnd) => segmentEnd > offset) ?? total) : end;
  }
}

/** How many bytes of the source a fragment carries. */
const FRAGMENT_BYTES = 80;

function compareCandidates(left: Candidate, right: Candidate): number {
  if (left.matchedTerms !== right.matchedTerms) return right.matchedTerms - left.matchedTerms;
  if (left.occurrences !== right.occurrences) return right.occurrences - left.occurrences;
  const leftDistance = left.temporalDistance ?? Number.POSITIVE_INFINITY;
  const rightDistance = right.temporalDistance ?? Number.POSITIVE_INFINITY;
  if (leftDistance !== rightDistance) return leftDistance - rightDistance;
  return left.probeId.localeCompare(right.probeId);
}

/**
 * Parses an instant, rejecting an unparsable one.
 *
 * A `NaN` distance would make the comparator return `NaN`, which the sort treats
 * as zero and silently degrades the ranking.
 */
function parseInstant(value: string, label: string): number {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw new RetrievalError(`the ${label} is not a valid instant: ${value}`);
  }
  return parsed;
}

/**
 * Temporal influence is a preference rather than an exclusion.
 *
 * Applicability distance is zero inside the recorded period; outside it,
 * distance is measured to the nearest known endpoint. A missing endpoint does
 * not invent an expiry.
 */
function temporalDistanceOf(
  record: ProbeRecord,
  weight: RetrievalRequest["temporalWeight"],
): number | undefined {
  const reference = parseInstant(weight.referenceTime, "reference time");

  if (weight.basis === "recorded") {
    return Math.abs(reference - parseInstant(record.recordedAt, "recorded time"));
  }

  if (weight.basis === "verified") {
    const verified = record.sources
      .map((source) => source.verifiedAt)
      .filter((value): value is string => value !== undefined)
      .map((value) => parseInstant(value, "verification time"));
    if (verified.length === 0) return undefined;
    return Math.abs(reference - Math.max(...verified));
  }

  const period = record.applicability.period;
  if (period === undefined) return undefined;
  const from = period.from === undefined ? undefined : parseInstant(period.from, "applicability start");
  const to = period.to === undefined ? undefined : parseInstant(period.to, "applicability end");
  if (from !== undefined && to !== undefined && reference >= from && reference <= to) return 0;
  const endpoints = [from, to].filter((value): value is number => value !== undefined);
  if (endpoints.length === 0) return undefined;
  return Math.min(...endpoints.map((endpoint) => Math.abs(reference - endpoint)));
}
