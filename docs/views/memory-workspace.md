# Memory Workspace

> - **Document scope** — Defines how a reader browses Memory documents, their links, revisions and subscriptions; access and transactional writes belong to [memory](../memory.md), and page placement belongs to [app-workspace](../app-workspace.md).
> - **One shared history** — The workspace reads the published repository revision; it never shows a partially modified working tree as current.
> - **Links are directed** — Outgoing links come from the document; incoming links come from the stored reverse query, and neither grants access to the other end.
> - **Restriction survives navigation** — A document the reader may not read is reported unavailable, not rendered as an empty document.

Terminology follows [concepts.md §Memory, §Memory Link and §Memory Subscription](../../concepts.md). This document owns the browsing, comparison and subscription surfaces; the access Interface and write transaction are owned by [memory](../memory.md).

## Page contract

The interface below is the `viewState` payload of the `memory` view kind in [app-workspace §View identity and navigation](../app-workspace.md#view-identity-and-navigation) `ViewDescriptor`; view identity, placement and restoration are owned there and are not redeclared here.

```typescript
interface MemoryWorkspaceViewState {
  documentId?: string;
  revision?: string;
  mode: "read" | "diff" | "links";
  diffBase?: string;
  linkDirection: "outgoing" | "incoming";
  searchTerms: string[];
  outlineCollapsed: boolean;
  scrollAnchor?: string;
}
```

`revision` absent means the latest published revision. `scrollAnchor` is a heading or block identity, not a pixel offset, so a restored page lands on the same content after a revision change.

## Document browsing

The browser lists readable documents with their display titles. A title comes from the document's Markdown heading; the document identifier is stable across title changes and is never reassigned after deletion.

Selecting a document opens the reader with an outline derived from its headings, the body rendered as structured Markdown, and the document's current revision shown. Raw HTML in the body is not executed; unsupported nodes render as text.

Search over documents uses the same authorized lexical path as [storage §Lexical index](../storage.md#lexical-index) and returns document identity, revision and matched fragments. A fragment is shown with its source location so the reader can open the document at that position.

## Links

```typescript
interface MemoryLinkView {
  documentId: string;
  revision: string;
  direction: "outgoing" | "incoming";
  target: { documentId: string; anchor?: string; revision?: string };
  available: boolean;
}
```

Outgoing links are read from the selected revision. Incoming links are read from the stored reverse relation for that revision. A link with a pinned `revision` resolves that historical revision; without one it resolves the current publication.

A broken target renders as unavailable with the recorded target identity, and does not invalidate the source document. A target the reader may not read renders as unavailable without revealing its title, and incoming-link totals exclude it, so a count cannot disclose a restricted document's existence.

Navigating a link is an intent forwarded to the page layer. The workspace does not resolve the target itself and does not widen access by following a link.

## Revisions and diff

The history list shows published revisions of the selected document with their commit identity and time. Selecting two revisions opens a diff.

The diff is computed between two published revisions of the same document. It shows added, removed and unchanged lines with their positions in each revision. A diff between revisions of different documents is rejected rather than rendered as a whole-document replacement.

A revision the reader may not read is absent from the history list rather than shown as a locked entry, because the list itself is an authorized projection. Comparing a readable revision against an unreadable one reports the comparison as unavailable.

## Execution references

The page shows which executions referenced or modified each document: the executions that read it, the executions that committed a revision of it, and the revision each modification produced.

```typescript
interface MemoryExecutionReference {
  executionId: string;
  kind: "read" | "modified";
  revision: string;
  at: string;
  timelineRef?: string;
}
```

Reference and modification are two distinct facts: a reference means an execution read a revision of the document, a modification means an execution committed a new revision. Both carry execution identity and time, and both can navigate to the corresponding timeline position.

Only executions the reader may view are listed. An invisible execution is neither counted nor hinted at with a placeholder, so a count never discloses the existence of work the reader cannot see.

## Subscriptions

```typescript
interface SubscriptionView {
  subscriptionId: string;
  executionId: string;
  documentIds: string[];
  deliveredRevision: string;
  enabled: boolean;
  pendingChanges: number;
}
```

The subscription surface lists subscriptions with their delivered position and enabled state. Enabling begins at the latest published revision; historical backfill is an explicit read, not an implied replay.

`pendingChanges` counts readable changes since the delivered position. A subscription with no readable changes shows zero and does not imply an interrupt. Pausing retains the position; resuming continues from it under current authorization.

## Editing entry

Editing a document is an intent that opens the editor page with the document and revision as its target. The write itself follows [memory §Transactional writes](../memory.md#transactional-writes): expected revision, one independent commit, conflict on a stale base. The workspace does not write Memory directly and does not offer a save path that bypasses the transaction.

## Empty, failure and waiting states

| Situation | Presentation |
| --- | --- |
| No readable documents | Empty state explaining that no Memory is readable, not an empty document |
| Document unavailable | Unavailable state naming the document identity, without content |
| Broken link target | Unavailable entry retaining the recorded target identity |
| Diff base unreadable | Comparison reported unavailable, with the readable revision still shown |
| Repository conflict | Conflict notice naming the base revision and the current revision |
| Subscription paused | Paused state showing the retained position |
| Subscription with no changes | Zero pending changes, no interrupt implied |

## Verification

Verification uses recorded repository revisions. A document read at a pinned revision returns that revision's content, and a later publication does not change the pinned read. An incoming-link query excludes an unreadable target from both entries and totals. A diff between two revisions of one document lists changed lines; a diff across documents is rejected. A stale expected revision on an edit returns a conflict and leaves the published revision unchanged. A paused subscription resumes from its retained position.
