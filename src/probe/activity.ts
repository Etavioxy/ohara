/**
 * Buckets recorded Probe events into calendar days.
 *
 * `docs/views/probe-workspace.md` §Calendar: "One cell is one day ... The three
 * metrics are separate and are never summed into one 'activity' number ...
 * An event is bucketed by the day it occurred in `timeZone`, not by the Probe's
 * publication date ... an unauthorized Probe contributes nothing and is not
 * represented by a placeholder that reveals its existence."
 *
 * The aggregation is a read over the store's recorded events, not a second
 * record: publication, read and adoption events each carry their own instant and
 * identity, and this module only groups them.
 */

import { normalizeTag, type ProbeStore } from "./store.js";

/** The metric a calendar cell counts. */
export type ProbeCalendarMetric = "published" | "read" | "adopted";

export interface ProbeCalendarRequest {
  /** A calendar month, as `YYYY-MM`. */
  month: string;
  timeZone: string;
  metric: ProbeCalendarMetric;
}

/**
 * One reuse-matrix cell, as `docs/views/probe-workspace.md` §Reuse matrix
 * declares it.
 */
export interface ReuseMatrixCell {
  probeId: string;
  revision: string;
  executionId: string;
  adoptionIds: string[];
  decisionRefs: string[];
  outputRefs: string[];
}

/** One tag the reader can select, as the workspace's `TagCandidate` describes it. */
export interface TagCandidate {
  key: string;
  count: number;
  lastUsedAt: string;
}

export interface ProbeCalendarDay {
  /** The day in `timeZone`, as `YYYY-MM-DD`. */
  day: string;
  count: number;
}

export interface ProbeCalendar {
  month: string;
  timeZone: string;
  metric: ProbeCalendarMetric;
  days: ProbeCalendarDay[];
  total: number;
}

export interface ProbeActivityOptions {
  /** Authorizes a Probe before it contributes an entry or a count. */
  authorize(probeId: string, policyRef: string): boolean;
  /**
   * Authorizes the execution a cell relates the Probe to.
   *
   * `docs/views/probe-workspace.md` §Reuse matrix: "zero means the execution is
   * readable and adopted nothing, omitted means the pair is not readable." A
   * matrix that checked only the Probe would disclose which execution adopted it,
   * which is the relation the cell exists to show.
   */
  authorizeExecution?(executionId: string): boolean;
}

/** The calendar day an instant falls on in the named zone. */
export function dayOf(instant: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(instant));
  const year = parts.find((part) => part.type === "year")?.value ?? "";
  const month = parts.find((part) => part.type === "month")?.value ?? "";
  const day = parts.find((part) => part.type === "day")?.value ?? "";
  return `${year}-${month}-${day}`;
}

/** How many days the named month has. */
function daysInMonth(month: string): number {
  const [year, monthIndex] = month.split("-").map(Number);
  return new Date(Date.UTC(year!, monthIndex!, 0)).getUTCDate();
}

export class ProbeActivity {
  readonly #probes: ProbeStore;
  readonly #options: ProbeActivityOptions;

  constructor(probes: ProbeStore, options: ProbeActivityOptions) {
    this.#probes = probes;
    this.#options = options;
  }

  /**
   * Counts one metric's events per day in the requested month and zone.
   *
   * Each metric counts distinct Probe revisions per the contract's table, and
   * its events are the ones the store recorded for it: a publication's instant is
   * the revision's, a read's is the read event's, an adoption's is its own rather
   * than the Probe's. An unauthorized Probe contributes nothing before any
   * grouping happens, so a cell cannot disclose that it exists.
   */
  calendar(request: ProbeCalendarRequest): ProbeCalendar {
    const [year, monthNumber] = request.month.split("-").map(Number);
    if (year === undefined || monthNumber === undefined || Number.isNaN(year) || Number.isNaN(monthNumber)) {
      throw new Error(`a calendar month is YYYY-MM, not ${request.month}`);
    }
    const length = daysInMonth(request.month);
    // Every day of the month is a cell, so a zero cell and an absent one are
    // distinguishable: zero means counted and nothing happened.
    const cells = new Map<string, Set<string>>();
    for (let day = 1; day <= length; day += 1) {
      cells.set(`${request.month}-${String(day).padStart(2, "0")}`, new Set());
    }

    for (const [revisionId, instant, probeId, policyRef] of this.#eventsOf(request.metric)) {
      if (!this.#options.authorize(probeId, policyRef)) continue;
      const day = dayOf(instant, request.timeZone);
      const cell = cells.get(day);
      // An event outside the requested month belongs to another calendar.
      if (cell === undefined) continue;
      // "Distinct Probe revisions": two reads of one revision are one.
      cell.add(revisionId);
    }

    const days: ProbeCalendarDay[] = [...cells.entries()].map(([day, revisions]) => ({
      day,
      count: revisions.size,
    }));
    return {
      month: request.month,
      timeZone: request.timeZone,
      metric: request.metric,
      days,
      total: days.reduce((total, day) => total + day.count, 0),
    };
  }

  /**
   * The tag candidates a reader's query text selects.
   *
   * `docs/probe-retrieval.md` §Probe Tags: "Tag counts, suggestions and filters
   * are computed over readable Probes only, so an aggregate cannot disclose a
   * restricted record's tags." Each candidate is the normalized key, the number
   * of readable revisions carrying it and the newest such revision's instant —
   * the shape `docs/views/probe-workspace.md` gives `TagCandidate`. The text is
   * matched as a normalized substring, because the control filters a list rather
   * than running a search.
   */
  tagCandidates(query = ""): TagCandidate[] {
    // An empty query is the whole candidate list, not a rejected tag: the
    // normalizer refuses empty tags because a stored tag cannot be one, while a
    // reader's empty filter is simply no filter.
    const normalizedQuery = query.trim().length === 0 ? "" : normalizeTag(query);
    const candidates = new Map<string, { count: number; lastUsedAt: string }>();
    for (const record of this.#probes.publishedRevisions()) {
      if (!this.#options.authorize(record.probeId, record.policyRef)) continue;
      for (const tag of record.tags) {
        if (normalizedQuery.length > 0 && !tag.includes(normalizedQuery)) continue;
        const existing = candidates.get(tag);
        if (existing === undefined) {
          candidates.set(tag, { count: 1, lastUsedAt: record.recordedAt });
          continue;
        }
        existing.count += 1;
        if (record.recordedAt > existing.lastUsedAt) existing.lastUsedAt = record.recordedAt;
      }
    }
    return [...candidates.entries()]
      .map(([key, value]) => ({ key, count: value.count, lastUsedAt: value.lastUsedAt }))
      .sort((left, right) => left.key.localeCompare(right.key));
  }

  /**
   * The reuse matrix: Probe revisions against the executions that adopted them.
   *
   * `docs/views/probe-workspace.md` §Reuse matrix: "One axis is Probe revisions,
   * the other is consuming executions; a cell carries the distinct adoption
   * identifiers for that pair." Every requested pair gets a cell so zero and
   * absent stay different, and a pair whose Probe the reader may not read is
   * omitted rather than rendered as zero — otherwise the omission itself would
   * say something exists.
   */
  matrix(request: { executions: string[]; probes: { probeId: string; revision: string }[] }): {
    cells: ReuseMatrixCell[];
  } {
    const cells: ReuseMatrixCell[] = [];
    for (const probe of request.probes) {
      const record = this.#probes.revisionUnchecked(probe.probeId, probe.revision);
      if (record === undefined || !this.#options.authorize(record.probeId, record.policyRef)) continue;
      for (const executionId of request.executions) {
        // An execution the reader may not read is omitted, not zeroed.
        if (this.#options.authorizeExecution !== undefined && !this.#options.authorizeExecution(executionId)) continue;
        const adoptions = this.#probes
          .adoptions()
          .filter(
            (adoption) =>
              adoption.executionId === executionId &&
              adoption.probeId === probe.probeId &&
              adoption.revision === probe.revision,
          );
        cells.push({
          probeId: probe.probeId,
          revision: probe.revision,
          executionId,
          adoptionIds: adoptions.map((adoption) => adoption.adoptionId),
          // The cell's remaining declared fields: "Selecting a cell shows the
          // adoption reasons, the adopted findings and the resulting output
          // reference."
          decisionRefs: [...new Set(adoptions.map((adoption) => adoption.decisionId))],
          outputRefs: [...new Set(adoptions.map((adoption) => adoption.outputRef))],
        });
      }
    }
    return { cells };
  }

  /** The recorded events for one metric, as `(revision, instant, probe, policy)`. */
  #eventsOf(metric: ProbeCalendarMetric): [string, string, string, string][] {
    if (metric === "published") {
      return this.#probes
        .publishedRevisions()
        .map((record) => [`${record.probeId}@${record.revision}`, record.recordedAt, record.probeId, record.policyRef]);
    }
    if (metric === "read") {
      return this.#probes.reads().map((read) => {
        const record = this.#probes.revisionUnchecked(read.probeId, read.revision);
        const key = `${read.probeId}@${read.revision}`;
        return [key, read.recordedAt, read.probeId, record?.policyRef ?? ""];
      });
    }
    return this.#probes.adoptions().map((adoption) => {
      const record = this.#probes.revisionUnchecked(adoption.probeId, adoption.revision);
      const key = `${adoption.probeId}@${adoption.revision}`;
      return [key, adoption.recordedAt, adoption.probeId, record?.policyRef ?? ""];
    });
  }
}
