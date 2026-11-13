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
}

export interface LexicalHit {
  probeId: string;
  revision: string;
}

export interface LexicalQuery {
  terms: string[];
  match: "strict" | "broad";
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
         primary key (probe_id, revision)
       )`,
    );
  }

  index(probe: IndexedProbe): void {
    const normalized = normalizeText(probe.text);
    this.#store.transaction(() => {
      this.#store.run(`delete from probe_fts where probe_id = ?`, probe.probeId);
      this.#store.run(`delete from probe_normalized where probe_id = ?`, probe.probeId);
      this.#store.run(
        `insert into probe_fts (probe_id, revision, normalized_report) values (?, ?, ?)`,
        probe.probeId,
        probe.revision,
        normalized,
      );
      this.#store.run(
        `insert into probe_normalized (probe_id, revision, normalized_report) values (?, ?, ?)`,
        probe.probeId,
        probe.revision,
        normalized,
      );
    });
  }

  drop(): void {
    this.#store.run(`delete from probe_fts`);
    this.#store.run(`delete from probe_normalized`);
  }

  rebuild(probes: readonly IndexedProbe[]): void {
    this.drop();
    for (const probe of probes) this.index(probe);
  }

  /**
   * Searches indexed text. Every term is normalized and quoted as a literal, so
   * raw user text never becomes FTS grammar.
   */
  search(query: LexicalQuery): LexicalHit[] {
    if (query.terms.length === 0) {
      throw new Error("a lexical query needs at least one non-empty term; an empty list is not unrestricted enumeration");
    }
    const normalizedTerms = query.terms.map(normalizeText).filter((term) => term.length > 0);
    if (normalizedTerms.length === 0) {
      throw new Error("a lexical query needs at least one non-empty term; an empty list is not unrestricted enumeration");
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
      const rows = this.#store.query<{ probe_id: string; revision: string; normalized_report: string }>(
        `select probe_id, revision, normalized_report from probe_normalized`,
      );
      for (const row of rows) {
        const matches =
          query.match === "strict"
            ? shortTerms.every((term) => row.normalized_report.includes(term))
            : shortTerms.some((term) => row.normalized_report.includes(term));
        if (matches) {
          candidates.set(row.probe_id, { probeId: row.probe_id, revision: row.revision });
        }
      }
    }

    // Candidate rows are verified by the literal matching contract before ranking.
    const verified: LexicalHit[] = [];
    for (const candidate of candidates.values()) {
      const row = this.#store.query<{ normalized_report: string }>(
        `select normalized_report from probe_normalized where probe_id = ? and revision = ?`,
        candidate.probeId,
        candidate.revision,
      )[0];
      if (row === undefined) continue;
      const matches =
        query.match === "strict"
          ? normalizedTerms.every((term) => row.normalized_report.includes(term))
          : normalizedTerms.some((term) => row.normalized_report.includes(term));
      if (matches) verified.push(candidate);
    }

    return verified.sort((left, right) => left.probeId.localeCompare(right.probeId));
  }
}
