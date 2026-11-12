# Memory

> - **Document scope** — Defines Memory access, mutation, links and subscription delivery; physical record placement belongs to [storage](storage.md).
> - **Published revisions** — Readers see an accepted repository revision, not a partially modified working tree.
> - **Shared authority** — Execution branches refer to one shared Memory history instead of maintaining private copies.

Terminology follows [concepts.md §Memory and §Memory Repository](../concepts.md). Application reads, initial prompt assembly, link queries and subscriptions cross the same authorized Interface.

## Access Interface

```typescript
interface MemoryRevision {
  documentId: string;
  repositoryRevision: string;
  contentRef: string;
  policyRef?: string;
}
interface MemoryChange {
  requestId: string;
  expectedRepositoryRevision: string;
  edits: { documentId: string; expectedContentRef?: string;
    markdown?: string; delete?: true }[];
  rationale: string;
}
```

The `memory` tool exposes `read`, `change`, `links`, `subscribe` and `unsubscribe`, with operation-tagged payloads. `read` takes a document ID and optional repository revision. `links` takes a document ID, `incoming` or `outgoing`, and an optional revision. `subscribe` takes an execution ID and document-ID set; `unsubscribe` takes the subscription ID. The authenticated identity and scope are supplied by the host. Reads resolve `documentId` at a requested published revision or at the latest published revision. Identity Gate checks both the historical resource policy and current authorization; referring to an old revision cannot restore revoked access. An absent `policyRef` means ordinary shared Memory, still subject to execution scope.

Unavailable and denied documents have the same public lookup result. Derived content retains its source restrictions. Credentials are excluded from Memory content. Application resource identifiers do not expose protected filesystem paths to the caller.

## Transactional writes

A change validates its expected repository revision and every edited content reference under the single writer. Create, replace and delete are explicit operations; an edit cannot both replace and delete. Missing expected content is valid only for creation of an absent document. Empty changes are rejected.

```text
Authorize and compare revisions
              ↓
Persist mutation intent
              ↓
Build candidate Markdown revision
              ↓
Create independent VCS commit
              ↓
Publish revision and mutation outcome atomically
```

The candidate is invisible to application readers until publication. One accepted modification transaction produces one independent Git commit containing that transaction's edits and rationale. The owner invokes Git with argument arrays, stages only the transaction's candidate tree and uses `commit-tree` to create the commit without exposing an intermediate working tree. The published pointer is the SQLite `memory_publication` row; a private Git ref pins every candidate before publication and every accepted commit afterward. A request ID maps to its candidate and commit, so retry does not create another commit. Conflicting revisions return a conflict without automatic overwrite or merge.

The publication transaction rechecks authority and the unchanged base revision, advances the repository revision pointer and records the successful mutation. Mutation intent fixes the candidate tree, parent commit and commit metadata, so recovery can reproduce the same commit identity. Before publication, crash recovery verifies the candidate commit against the intent and finishes publication, or leaves the intent failed and the prior revision visible. It never reports a partial edit set as committed. Link indexes are associated with their source revision and are rebuilt or bypassed when stale.

Out-of-band repository changes are detected by revision comparison; application writes stop with a conflict until those changes are explicitly reconciled. The application does not silently discard them. The VCS repository is an internal persistence surface, not an alternate unmediated Agent read path.

## Memory Links

The bare Git repository stores each document as its UUID plus `.md` at the tree root. Its Markdown heading supplies the display title; access policy is owner metadata, not editable frontmatter. Markdown links whose URL has scheme `ohara`, host `memory_revision` and a document UUID path create Memory Links. An optional `revision` query pins a historical revision; otherwise navigation resolves the current publication. The fragment selects an anchor. Markdown parsing uses remark-parse rather than regex extraction.

Links store source document, target document and source revision. Updating Markdown replaces that revision's outgoing-link set; incoming-reference queries reverse the stored directed relation without writing a reverse link into the target.

A broken target does not invalidate the source document; navigation reports it unavailable. Queries authorize the source and target before exposing link metadata or counts. Restricted incoming links do not leak their existence through totals. Document identifiers remain stable across title changes; deletion does not reassign an identifier to another document.

## Memory Subscription

A subscription records subscriber execution, selected document IDs, the delivered repository position and enabled state. Enabling begins at the latest published revision; historical backfill is an explicit read, not an implied subscription replay.

At wake-up, the owner resolves changes since that position and constructs an authorized delivery batch. Both sides of each displayed diff require access; newly granted access can supply current content without exposing an unauthorized old version. Revoked documents contribute no content. No relevant readable changes means an empty batch and a position advance, not an interrupt.

A batch has a stable delivery ID, from/to revisions and permitted differences. Its cursor advances only after the corresponding native input is durably observed. On a crash between submission and acknowledgment, the owner reconciles that input before resending or advancing. A batch cannot be lost through early cursor advancement or duplicated merely because a viewer disconnected. Pausing a subscription retains its position; resuming continues from that position under current authorization.

## Checkpoint reads

A checkpoint's Memory revision supports provenance and authorized historical reads. Normal reads after execution resume resolve current published Memory; the repository pointer is not rewound. The owner supplies an authorized change batch from the checkpoint reference when needed, even for an execution without an ongoing subscription. This recovery batch does not silently create a subscription.

Deleted or archived referenced material is resolved through [storage](storage.md); an unavailable source is reported rather than replaced with a different document.
