/**
 * Lexical index over published Probe text.
 *
 * FTS5 with the trigram tokenizer handles terms of three or more Unicode code
 * points. Shorter terms use `instr` against the same normalized column, because
 * a trigram index cannot match them. Byte length is never the decision: a
 * two-character Chinese term is six bytes and still short.
 *
 * The index is a derived structure. It can be rebuilt from published revisions
 * and carries no identity of its own.
 */

import type { ExecutionStore } from "./execution-store.js";

export interface IndexedProbe {
  probeId: string;
  revision: string;
  text: string;
  /** The policy that governs reading this revision; used to filter before projection. */
  policyRef: string;
}

export interface LexicalHit {
  probeId: string;
  revision: string;
}

export interface LexicalQuery {
  terms: string[];
  match: "strict" | "broad";
  /**
   * Decides whether a candidate may be projected at all. It runs before any
   * identifier, count or rank metadata is produced, so an unauthorized record
   * cannot leak through a hit count.
   */
  authorize(probeId: string, revision: string, policyRef: string): boolean;
}

/** Normalizes text for indexing and matching. */
export function normalizeText(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

/** Counts Unicode code points, not bytes and not UTF-16 units. */
export function codePointLength(text: string): number {
  return [...text].length;
}

/** Quotes one normalized term as an FTS literal, doubling embedded quotes. */
export function toFtsLiteral(term: string): string {
  return `"${term.replaceAll('"', '""')}"`;
}

export class LexicalIndex {
  readonly #store: ExecutionStore;

  constructor(store: ExecutionStore) {
    this.#store = store;
    this.#store.run(
      `create virtual table if not exists probe_fts using fts5(
         probe_id unindexed, revision unindexed, normalized_report,
         tokenize='trigram case_sensitive 1'
       )`,
    );
    this.#store.run(
      `create table if not exists probe_normalized (
         probe_id text not null, revision text not null, normalized_report text not null,
         policy_ref text not null,
         primary key (probe_id, revision)
       )`,
    );
  }

  index(probe: IndexedProbe): void {
    this.#store.transaction(() => this.#insert(probe));
  }

  #insert(probe: IndexedProbe): void {
    const normalized = normalizeText(probe.text);
    this.#store.run(`delete from probe_fts where probe_id = ?`, probe.probeId);
    this.#store.run(`delete from probe_normalized where probe_id = ?`, probe.probeId);
    this.#store.run(
      `insert into probe_fts (probe_id, revision, normalized_report) values (?, ?, ?)`,
      probe.probeId,
      probe.revision,
      normalized,
    );
    this.#store.run(
      `insert into probe_normalized (probe_id, revision, normalized_report, policy_ref) values (?, ?, ?, ?)`,
      probe.probeId,
      probe.revision,
      normalized,
      probe.policyRef,
    );
  }

  drop(): void {
    this.#store.transaction(() => {
      this.#store.run(`delete from probe_fts`);
      this.#store.run(`delete from probe_normalized`);
    });
  }

  /** Rebuilds both derived structures in one transaction, so a crash cannot leave them disagreeing. */
  rebuild(probes: readonly IndexedProbe[]): void {
    this.#store.transaction(() => {
      this.#store.run(`delete from probe_fts`);
      this.#store.run(`delete from probe_normalized`);
      for (const probe of probes) this.#insert(probe);
    });
  }

  /**
   * Searches indexed text. Every term is normalized and quoted as a literal, so
   * raw user text never becomes FTS grammar.
   *
   * Authorization runs on each candidate before it enters the result, so an
   * inaccessible record contributes no identifier, no hit count and no rank
   * position.
   */
  search(query: LexicalQuery): LexicalHit[] {
    if (query.terms.length === 0) {
      throw new Error("a lexical query needs at least one term; an empty list is not unrestricted enumeration");
    }
    const normalizedTerms = query.terms.map(normalizeText).filter((term) => term.length > 0);
    if (normalizedTerms.length === 0) {
      throw new Error("a lexical query needs at least one term that survives normalization");
    }

    const longTerms = normalizedTerms.filter((term) => codePointLength(term) >= 3);
    const shortTerms = normalizedTerms.filter((term) => codePointLength(term) < 3);

    const candidates = new Map<string, LexicalHit>();

    if (longTerms.length > 0) {
      const expression = longTerms.map(toFtsLiteral).join(query.match === "strict" ? " AND " : " OR ");
      const rows = this.#store.query<{ probe_id: string; revision: string }>(
        `select probe_id, revision from probe_fts where probe_fts match ?`,
        expression,
      );
      for (const row of rows) {
        candidates.set(row.probe_id, { probeId: row.probe_id, revision: row.revision });
      }
    }

    if (shortTerms.length > 0) {
      // A trigram index cannot match a term shorter than three code points, so
      // the same normalized column is queried with instr rather than MATCH.
      const predicate = shortTerms
        .map(() => `instr(normalized_report, ?) > 0`)
        .join(query.match === "strict" ? " and " : " or ");
      const rows = this.#store.query<{ probe_id: string; revision: string }>(
        `select probe_id, revision from probe_normalized where ${predicate}`,
        ...shortTerms,
      );
      for (const row of rows) {
        candidates.set(row.probe_id, { probeId: row.probe_id, revision: row.revision });
      }
    }

    // FTS5 trigram matching is a candidate filter, not the matching contract:
    // recheck every candidate against the literal terms, and drop it before it
    // is projected if the caller may not read it.
    const verified: LexicalHit[] = [];
    for (const candidate of candidates.values()) {
      const row = this.#store.query<{ normalized_report: string; policy_ref: string }>(
        `select normalized_report, policy_ref from probe_normalized where probe_id = ? and revision = ?`,
        candidate.probeId,
        candidate.revision,
      )[0];
      if (row === undefined) continue;
      if (!query.authorize(candidate.probeId, candidate.revision, row.policy_ref)) continue;
      const matches =
        query.match === "strict"
          ? normalizedTerms.every((term) => row.normalized_report.includes(term))
          : normalizedTerms.some((term) => row.normalized_report.includes(term));
      if (matches) verified.push(candidate);
    }

    return verified.sort((left, right) => left.probeId.localeCompare(right.probeId));
  }
}
