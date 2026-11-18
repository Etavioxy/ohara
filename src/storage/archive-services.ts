/**
 * Builds the archive service over the host's own store.
 *
 * The service moves inactive payloads into bundles and records where they went.
 * Two of its inputs are host questions rather than caller arguments: whether a
 * caller may read an archived reference, and which policy governs that reference.
 * Both are answered from the store, so a caller cannot archive restricted content
 * under a looser policy and keep reading it after the move.
 */

import { ArchiveService } from "./archive.js";
import type { ContentObjectStore } from "./content-objects.js";
import type { ExecutionStore } from "./execution-store.js";
import type { PolicyStore } from "./policies.js";
import type { RecordService } from "./records.js";
import { parseReference } from "./reference.js";

export interface ArchiveServicesOptions {
  /** The host's data root; bundles live under it. */
  root: string;
  store: ExecutionStore;
  objects: ContentObjectStore;
  records: RecordService;
  policies: PolicyStore;
  /** The principal an archive operation runs as. */
  principalId?: string;
  /**
   * The resource an execution policy grants on.
   *
   * A policy that governs one execution grants on the execution, not on the record filed
   * under it: a checkpoint's own id is its UUID and never equals the execution it belongs
   * to, so asking by record id refused every such record. The caller supplies this rather
   * than storage importing the rule, which would invert the dependency between the
   * storage layer and the host that owns execution identity.
   */
  resourceOfPolicy?: (policyRef: string) => string | undefined;
}

export function buildArchiveService(options: ArchiveServicesOptions): ArchiveService {
  const principalId = options.principalId ?? "host-user";

  return new ArchiveService({
    root: options.root,
    objects: options.objects,
    // Denial and absence look alike: a caller that may not read an archived
    // reference sees the same result as one asking for a reference that is not
    // archived.
    authorize: (reference, policyRef) => {
      // The resource a policy grants on comes from the caller: an execution policy grants
      // on its execution, and a checkpoint's own id never equals that execution, so asking
      // by record id refused records filed under such a policy. A policy that grants on a
      // named resource falls back to the record's own id, which is that resource.
      const owner = options.resourceOfPolicy?.(policyRef);
      let resource: string;
      if (owner !== undefined) {
        resource = owner;
      } else {
        try {
          resource = parseReference(reference).id;
        } catch {
          return false;
        }
      }
      return options.policies.authorizes(policyRef, principalId, resource, "read");
    },
    // The policy comes from the record, not from the caller.
    policyOfRecord: (reference) => {
      let id: string;
      let revision: string;
      try {
        const parsed = parseReference(reference);
        id = parsed.id;
        revision = parsed.revision;
      } catch {
        return undefined;
      }
      return options.records.describe(id, revision, () => true)?.policyRef;
    },
    // The locator change is published in the owning store, so a reference
    // resolves to the bundle only after that bundle exists and has been verified.
    publishLocator: (reference, bundleLocator) => {
      let id: string;
      let revision: string;
      try {
        const parsed = parseReference(reference);
        id = parsed.id;
        revision = parsed.revision;
      } catch {
        return;
      }
      const row = options.records.describe(id, revision, () => true);
      if (row === undefined) return;
      options.store.recordArchive({
        id: reference,
        manifestRef: "archives/manifest.json",
        bundleLocator,
        sha256: row.sha256,
        state: "archived",
      });
    },
  });
}
