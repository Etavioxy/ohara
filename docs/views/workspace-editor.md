# Workspace Editor

> - **Document scope** — Defines the shared editing surface, its draft handling and its target-specific write routing; page placement belongs to [app-workspace](../app-workspace.md), and each target's write contract belongs to the document that owns it.
> - **One editor, many owners** — The editor provides text editing and comparison; it never owns the write transaction of the thing being edited.
> - **Drafts are local** — An unsaved draft belongs to the reader's device and is never published as a revision.
> - **No path translation** — A remote target is edited through its owning host Interface, never through a local filesystem write.

Terminology follows [concepts.md §About Me, §Whither, §Memory and §Probe Record](../../concepts.md). The editor is a shared capability; the authority and transaction for each target remain with that target's owning document.

## Page contract

The interface below is the `viewState` payload of the `editor` view kind in [app-workspace §View identity and navigation](../app-workspace.md#view-identity-and-navigation) `ViewDescriptor`; view identity, placement and restoration are owned there and are not redeclared here.

```typescript
interface EditorViewState {
  target: EditorTarget;
  mode: "edit" | "preview" | "diff";
  diffBase?: string;
  cursor?: { line: number; column: number };
  selection?: { from: number; to: number };
  scrollTopPx: number;
  draftRef?: string;
}

type EditorTarget =
  | { kind: "about_me" }
  | { kind: "whither" }
  | { kind: "memory"; documentId: string; revision?: string }
  | { kind: "probe"; probeId: string; revision: string }
  | { kind: "file"; hostId: string; path: string };
```

`draftRef` identifies a local draft. Restoring a page restores the draft reference and the cursor; it does not re-send a save.

## Target routing

Each target kind has one owner and one write path. The editor collects text and submits it to that owner; it does not implement a second write path.

| Target | Owner | Write shape |
| --- | --- | --- |
| `about_me`, `whither` | [run-lifecycle](../run-lifecycle.md) input contract | Whole-file replacement of a user-authored input |
| `memory` | [memory §Transactional writes](../memory.md#transactional-writes) | Expected repository revision, one independent commit |
| `probe` | [probe-retrieval §Probe Tags](../probe-retrieval.md#probe-tags) and publication | New Probe revision, never an in-place edit |
| `file` | The host that owns the path | Host-side write under that host's authorization |

A target whose owner rejects the write reports the owner's error. The editor does not retry with a different path, does not fall back to a local write and does not silently drop the change.

Editing `about_me` or `whither` changes the input for a subsequent execution. It does not alter an execution already running, and the editor states that boundary at the point of save rather than implying a live change.

Editing a Probe never mutates a published revision. A correction produces a new revision, and the editor shows the revision it is based on.

## Drafts

A draft is written locally as the reader types, keyed by target identity and base revision. It is not a revision, is not visible to any execution and is not included in a backup of host data. Draft bodies live in the private revisioned draft store owned by [app-workspace §State and meaningful operations](../app-workspace.md#state-and-meaningful-operations); this document owns what a draft means for an edited target, not where the store lives.

```typescript
interface EditorDraft {
  draftRef: string;
  target: EditorTarget;
  baseRevision?: string;
  text: string;
  updatedAt: string;
  state: "clean" | "dirty" | "conflicted";
}
```

Reopening a target with a draft restores the draft rather than the published content, and shows that the displayed text is unsaved. A draft whose base revision is no longer current is marked `conflicted`; the reader chooses between keeping the draft, discarding it and reloading the current revision. The editor never resolves that choice silently.

Discarding a draft requires an explicit action. Closing a page with a dirty draft keeps the draft; closing the application keeps it as well, because the draft is stored outside the page lifetime.

## Save and conflict

A save submits the target's expected revision together with the text. A stale expected revision returns a conflict; the editor keeps the draft, shows the current revision and offers a diff between the draft and the current content.

A successful save clears the draft and shows the new revision. A failed save leaves the draft intact and reports the owner's error code. A save that the owner reports as partially applied is not presented as success.

## Diff and selection reference

The diff view compares the draft against its base revision, or two published revisions of the same target. It shows added, removed and unchanged lines with positions in both sides. A diff across different targets is rejected.

Editing and comparison both use CodeMirror 6. The editor is an `EditorView` with `@codemirror/lang-markdown`; the diff is `@codemirror/merge`, which is the same author's comparison layer over the same editor model. There is no second text engine.

### Two constructions, not one mode

Split and unified are different constructions, not a runtime flag on one instance. Switching between them destroys and rebuilds the view.

```typescript
// Split: two editors side by side, unchanged lines aligned.
new MergeView({
  a: { doc: base, extensions: [EditorState.readOnly.of(true), EditorView.lineWrapping] },
  b: { doc: current, extensions: [EditorState.readOnly.of(true), EditorView.lineWrapping] },
  parent,
  highlightChanges: true,
  gutter: true,
  collapseUnchanged: { margin: 3, minSize: 4 },
});

// Unified: one editor, deleted text shown as widgets above the new text.
new EditorView({
  doc: current,
  extensions: [
    EditorState.readOnly.of(true),
    EditorView.lineWrapping,
    unifiedMergeView({
      original: base,
      highlightChanges: true,
      gutter: true,
      mergeControls: false,
      allowInlineDiffs: true,
      collapseUnchanged: { margin: 3, minSize: 4 },
    }),
  ],
  parent,
});
```

`collapseUnchanged.margin` is the number of unchanged lines kept visible around a change; `minSize` is how many collapsible lines must be present before folding happens. Both are the library's own options, not values this project invents.

`allowInlineDiffs` exists only in the unified construction: it renders chunks that look like inline edits inline rather than as separate deleted and inserted lines. Split has no equivalent because it already shows both sides.

`wrap` is `EditorView.lineWrapping` from `@codemirror/view`, applied to each editor. It is not a merge option, and it changes presentation only: the same two revisions produce the same chunks in either setting.

### Read-only comparison

The diff is a reading surface. Both constructions set `EditorState.readOnly.of(true)`, and the unified construction sets `mergeControls: false` so no accept or reject button appears. The split construction omits `revertControls` for the same reason.

A reader who wants to change the content returns to the editor; the diff does not become an editing surface by accident.

### Chunks and navigation

`@codemirror/merge` exposes the comparison as chunks rather than rows:

```typescript
interface Chunk {
  readonly changes: readonly Change[];
  readonly fromA: number;
  readonly toA: number;
  readonly fromB: number;
  readonly toB: number;
  readonly precise: boolean;
}
```

`precise` is false when the diff fell back to a faster, less exact algorithm — on a large, very different input, for instance. The view reports that rather than presenting an approximate alignment as exact.

`goToNextChunk` and `goToPreviousChunk` move between changes; `getChunks` reads the current set. These are the library's commands, so keyboard navigation between changes does not need a second implementation.

### What the page owns

The page owns which two revisions are compared, the read-only flag, and the choice between the two constructions. It does not own line alignment, folding, scroll synchronization or the diff algorithm.

A Memory revision diff and a draft diff use the same construction with different documents; neither implements its own comparison.

Selecting text produces a reference the reader can attach to a subsequent instruction. The reference carries the target identity, revision and the selected range, so an instruction that cites it names content that can be re-read later. A reference to a draft names the draft, not a published revision, and is marked as unsaved.

## Remote targets

A `file` target names a host and a path on that host. The editor reads and writes through that host's Interface; it does not mount the remote path, does not translate it into a local path and does not write through a local filesystem call.

When the host is unreachable, the editor reports the target as unavailable and keeps the draft. It does not create a local file at a matching path, because a local write would silently diverge from the remote content the reader believes they are editing.

Authorization is checked by the owning host on read and on write. A path the reader may not write is reported as unavailable rather than offered as a read-only editor that fails at save time.

## Empty, failure and waiting states

| Situation | Presentation |
| --- | --- |
| Target not yet loaded | Loading state with the target identity, no editable body |
| Target unavailable | Unavailable state naming the host or record, draft retained |
| Draft conflicted | Conflict banner with keep, discard and reload actions |
| Save rejected | Error state with the owner's code and the draft intact |
| Remote host unreachable | Offline state, editing disabled, draft retained |
| Read-only target | Read-only state explaining which authority is missing |
| Empty new document | Empty editor with an explicit create action, not an implicit save |

## Verification

Verification uses recorded revisions and a stub host. A save with a stale expected revision returns a conflict and leaves the published revision unchanged. A draft survives closing and reopening the page and is not published. A `file` target on an unreachable host produces no local file. A Probe edit produces a new revision and leaves the previous revision readable. A selection reference resolves to the same range after the page is restored.
