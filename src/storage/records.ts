/**
 * Publishes and reads immutable record payloads.
 *
 * A record's content lives in the content-object store, addressed by its
 * SHA-256; the database row carries the identity, the digest and the policy
 * reference. Reading resolves the policy before the payload, so an unauthorized
 * caller sees the same result as one asking for a record that does not exist.
 *
 * Each published revision stays addressable: a later revision of the same
 * identity does not overwrite the earlier payload.
 */

import type { ContentObjectStore } from "./content-objects.js";
import type { ExecutionStore, RecordRow } from "./execution-store.js";

export interface PublishRecordInput {
  id: string;
  revision: string;
  kind: string;
  content: string | Buffer;
  policyRef: string;
  producerId?: string;
  recordedAt: string;
}

export interface PublishedRecord {
  id: string;
  revision: string;
  sha256: string;
}

export class RecordService {
  readonly #store: ExecutionStore;
  readonly #objects: ContentObjectStore;

  constructor(store: ExecutionStore, objects: ContentObjectStore) {
    this.#store = store;
    this.#objects = objects;
  }

  /**
   * Writes the payload and records its identity.
   *
   * A revision that already exists is not republished: the first published
   * payload for an identity is the one later reads resolve, so a retry cannot
   * silently change what an event reference points at.
   */
  async publish(input: PublishRecordInput): Promise<PublishedRecord> {
    const existing = this.#store.readRecord(input.id, input.revision, () => true);
    if (existing !== undefined) {
      return { id: existing.id, revision: existing.revision, sha256: existing.sha256 };
    }

    const content = typeof input.content === "string" ? Buffer.from(input.content, "utf8") : input.content;
    const written = await this.#objects.write(content);
    this.#store.putRecord({
      id: input.id,
      revision: input.revision,
      kind: input.kind,
      contentLocator: written.sha256,
      sha256: written.sha256,
      policyRef: input.policyRef,
      ...(input.producerId === undefined ? {} : { producerId: input.producerId }),
      recordedAt: input.recordedAt,
    });
    return { id: input.id, revision: input.revision, sha256: written.sha256 };
  }

  /** The record row, when the policy authorizes it. */
  describe(id: string, revision: string, authorize: (policyRef: string) => boolean): RecordRow | undefined {
    return this.#store.readRecord(id, revision, authorize);
  }

  /**
   * The payload, when the policy authorizes it.
   *
   * Authorization is resolved before the payload is read, and a denied read
   * returns nothing rather than an error, so denial and absence are
   * indistinguishable.
   */
  async read(
    id: string,
    revision: string,
    authorize: (policyRef: string) => boolean,
  ): Promise<Buffer | undefined> {
    const row = this.#store.readRecord(id, revision, authorize);
    if (row === undefined) return undefined;
    return this.#objects.read(row.sha256);
  }
}
