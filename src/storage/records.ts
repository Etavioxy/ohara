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

import { contentLocatorOf, type ContentObjectStore } from "./content-objects.js";
import type { ExecutionStore, RecordRow } from "./execution-store.js";
import type { RecordKind } from "./reference.js";

export interface PublishRecordInput {
  id: string;
  revision: string;
  kind: RecordKind;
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

/**
 * Reports whether the producer may publish under a policy.
 *
 * Publication validates producer authority: a producer that cannot write under
 * `policyRef` cannot create a record governed by it.
 */
export type ProducerAuthority = (policyRef: string) => boolean;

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
   * Publication checks producer authority before anything is written, so a
   * producer cannot create a record under a policy it may not write. A revision
   * that already exists is not republished: the first published payload for an
   * identity is the one later reads resolve. The returned digest is read back
   * from the row rather than taken from this call's write, so a concurrent
   * publish of the same identity reports the payload that actually won.
   */
  async publish(input: PublishRecordInput, authority: ProducerAuthority): Promise<PublishedRecord> {
    if (!authority(input.policyRef)) {
      throw new Error(`the producer may not publish under ${input.policyRef}`);
    }

    const existing = this.#store.readRecord(input.id, input.revision, authority);
    if (existing !== undefined) {
      return { id: existing.id, revision: existing.revision, sha256: existing.sha256 };
    }

    const content = typeof input.content === "string" ? Buffer.from(input.content, "utf8") : input.content;
    const written = await this.#objects.write(content);
    this.#store.putRecord({
      id: input.id,
      revision: input.revision,
      kind: input.kind,
      // The locator names where the payload lives, which is the content-object
      // path rather than the digest: a digest is the identity, and the same
      // identity can move into an archive bundle.
      contentLocator: contentLocatorOf(written.sha256),
      sha256: written.sha256,
      policyRef: input.policyRef,
      ...(input.producerId === undefined ? {} : { producerId: input.producerId }),
      recordedAt: input.recordedAt,
    });

    // `putRecord` keeps the first row for an identity, so the row is the
    // authority on which payload holds this revision.
    const stored = this.#store.readRecord(input.id, input.revision, authority);
    if (stored === undefined) {
      throw new Error(`the record row disappeared after it was written: ${input.id}@${input.revision}`);
    }
    return { id: stored.id, revision: stored.revision, sha256: stored.sha256 };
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
   *
   * The payload is located through the record's locator rather than by rebuilding
   * the content-object path from the digest: once a payload moves into an archive
   * bundle, the locator is what still points at it.
   */
  async read(
    id: string,
    revision: string,
    authorize: (policyRef: string) => boolean,
  ): Promise<Buffer | undefined> {
    const row = this.#store.readRecord(id, revision, authorize);
    if (row === undefined) return undefined;
    const locator = this.#store.readRecordLocator(id, revision);
    if (locator === undefined) return undefined;
    return this.#objects.readAt(locator, row.sha256);
  }
}
