# App Workspace

> - **Document scope** — Defines view identity, tab placement, split layouts, navigation, interface history and recovery; execution behavior belongs to [run-lifecycle](run-lifecycle.md), native integration to [desktop-app](desktop-app.md).
> - **Content independence** — Moving or restoring a view never repeats the business operation that produced its content.
> - **Local continuity** — Layout and reading state belong to a device profile, not to the remote execution host.

Terminology follows [concepts](../concepts.md). App Workspace contains content views; Run Workspace is one view form, not the whole application. Web and desktop use the same view registry and layout engine. A Workspace Window is a layout container that holds zero or more tabs; it is not an execution concept and does not own any run's lifetime.

## View identity and navigation

A view is content; a layout is placement. The two are separate types with separate owners, so moving a view never rewrites what it shows and changing what a view shows never rewrites the layout.

```typescript
type ViewKind = "home" | "run" | "fork" | "probe" | "memory" | "search"
  | "toolset" | "storage" | "configuration" | "presentation" | "editor";
interface ViewTarget {
  recordRef?: string;
  revision?: string;
  anchor?: string;
}
interface ViewDescriptor {
  viewId: string;
  hostId: string | null;
  kind: ViewKind;
  target: ViewTarget;
  viewState: Record<string, unknown>;
  draftRef?: string;
}
type OpenPlacement = "current" | "tab" | "split-left" | "split-right"
  | "split-up" | "split-down" | "window";
type OpenViewPlacement =
  | { placement: "current"; destinationGroupId?: never; duplicateView?: never }
  | { placement: "tab"; destinationGroupId?: string; duplicateView?: boolean }
  | { placement: Exclude<OpenPlacement, "current" | "tab">;
      destinationGroupId?: never; duplicateView?: never };
type ViewIntent =
  | ({ kind: "open"; view: Omit<ViewDescriptor, "viewId"> } & OpenViewPlacement)
  | { kind: "activate"; viewId: string }
  | { kind: "retarget"; viewId: string; recordRef: string }
  | { kind: "move"; viewId: string; destinationId: string; index: number }
  | { kind: "close"; viewId: string }
  | { kind: "pin_tab"; viewId: string; pinned: boolean }
  | { kind: "close_tabs"; groupId: string; mode: "others" | "unpinned"; keepViewId?: string }
  | { kind: "restore_closed" }
  | { kind: "request_submitted"; hostId: string; requestId: string }
  | { kind: "request_settled"; hostId: string; requestId: string }
  | { kind: "navigate"; viewId: string; direction: "back" | "forward" }
  | { kind: "search_filters"; viewId: string; criteria: SearchCriteria }
  | { kind: "session_archive"; sessionKey: WorkspaceSessionKey;
      archived: boolean; displayName?: string }
  | { kind: "restore_default_layout" }
  | { kind: "clear_history" };
```

The registry owns identity, labels, capabilities and validation for each view kind. `hostId` pins an enrolled host identity, not an arbitrary URL; only host-independent setup/home views use null. This build has no enrollment record to read, so the client states the origin it was served from and marks the difference: `hostId` is the serving origin until an enrolled identity exists, and this build therefore records the gap rather than presenting the origin as an enrollment. Targets use logical authorized references, never host-private filesystem paths. A domain view declares its own serializable `viewState` and supported intents. Unknown view kinds remain recoverable as unavailable views; they do not execute restored data.

`activate` changes which view of a region is showing without moving it, and `retarget` re-points a view at the record it now reads — a dataset replacement gives the run a new identity, and the views reading it follow while keeping their own identity and reading state. The replaced target's revision and anchor are dropped rather than carried: they name content in the dataset that is gone, while the view's own filters, query text and expanded nodes describe what the reader was looking for and survive it.

Reference links, search results and inspectable dialogs use the same open-placement menu and keyboard actions. The open intent resolves placement before reusing a view:

- **Default open (`tab`)**: In the current window, reuse a tab with the same host, view kind, resource reference and revision target. Prefer a match in the focused group, then the first match in layout and tab order. With no match, open a tab in the focused group.
- **Current tab (`current`)**: Navigate the focused tab in place. If it is pinned, unrelated navigation opens a new tab in that group instead. With no active tab, create one in the focused group.
- **Explicit placement**: A split or window placement creates an independent view at that destination. With `tab` and a `destinationGroupId`, reuse is limited to that group; if the group no longer exists, report the placement failure instead of falling back to another group. `duplicateView` always creates an independent view. Moving an existing tab is a separate intent.

An anchor locates content within a target revision; it does not determine tab identity. On reuse, an explicit anchor navigates to that position and records the prior position in the tab's history. An open without an anchor preserves the reading position. The `navigate` intent restores the previous or next descriptor, including host, target and reading position, without changing other tabs. A new navigation drops only that tab's forward history.

## Layout model

```typescript
type LayoutNode =
  | { kind: "tabs"; id: string; viewIds: string[]; activeViewId?: string }
  | { kind: "split"; id: string; axis: "horizontal" | "vertical";
      ratio: number; first: LayoutNode; second: LayoutNode };
interface WorkspaceWindow {
  windowId: string;
  root: LayoutNode;
  focusedGroupId: string;
  presentation: "native" | "browser";
  bounds?: { x: number; y: number; width: number; height: number };
  sidebarVisible?: boolean;
  sidebarMode?: "index" | "session-search" | "recent";
  sessionFilter?: WorkspaceSessionFilter;
  expandedSessionGroups?: string[];
}

type WorkspaceShellIntent =
  | { kind: "set_sidebar_visible"; windowId: string; visible: boolean }
  | { kind: "set_sidebar_mode"; windowId: string;
      mode: "index" | "session-search" | "recent" }
  | { kind: "set_session_filter"; windowId: string; filter: WorkspaceSessionFilter }
  | { kind: "set_session_group_expanded"; windowId: string;
      groupId: string; expanded: boolean };
```

`sidebarVisible` is device-local presentation state for the owning window. A new window or an older snapshot without this field uses `true`. The shell intent saves the explicit value through Workspace State; it does not change the tiling tree, focused group, active views, or host attachment.

`sidebarMode`, `sessionFilter` and `expandedSessionGroups` are the same kind of state and travel the same way: device-local, owned by one window, saved through Workspace State, and restored with that window. A window without them starts in `index`, with an empty filter and nothing expanded. Restoring them re-establishes what the reader was looking at; it requests no host list on the reader's behalf beyond the page that window already shows, and it does not count as opening anything. Changing any of them is not a navigation and creates no view.

A **Workspace Window** is the top-level surface and owns one tiling tree. Split nodes arrange regions; each leaf is a tab group. A group holds an ordered list of tabs, with one active tab when the group is nonempty. More than one group's active tab can be visible in the same window. The focused group identifies where keyboard layout commands act; it does not deactivate the visible views in other groups.

```text
Window
└─ Tiling tree
   ├─ Tab group
   │  ├─ Tab → Home view
   │  └─ Tab → Run Workspace
   └─ Tab group
      └─ Tab → Presentation view
```

Each tab places one view. A group's `viewIds` record those placements in display order; `activeViewId` identifies the displayed view. Moving a tab changes the placement and keeps its view identity, target and reading state. Duplicating it creates a different view identity and independent state for the same target. Closing the last tab does not close the window; an empty window is valid. **Workspace State** retains the window list rather than assuming one implicit window.

Ratios are finite and strictly between zero and one; rendering clamps them against accessible minimum content sizes. A view identity occurs once across the saved window set. A duplicate view has a different view identity even when its target matches. Split operations retain the existing group and add the selected view on the requested side. Closing the last tab collapses its empty split branch; closing the last view of a window leaves that window empty rather than destroying it, and closing the last window leaves the home view. Maximize-group is reversible presentation state, not destruction of neighboring views.

Tabs support reorder, pin/unpin, duplicate view, close, close others, close unpinned and reopen closed. Drag previews identify the destination and side before committing. The preview follows the proposed drop position while the source tab stays in place. Successful placement moves the tab to the confirmed destination; cancellation or refusal removes the preview and leaves the source in place. With reduced motion these changes update without spatial movement; destination, focus and progress or failure feedback remain visible. Keyboard actions provide equivalent placement without dragging. Changing the active tab preserves all other view states. A narrow viewport folds the default composition's documents column away and keeps the saved tiled layout rather than rewriting it to a single column; which region that is belongs to [app-experience](app-experience.md#default-composition).

A view can be dragged out of a window into a new one, moved between existing windows, or moved between displays. A cross-window move uses one transfer identity. The source retains its view until the destination acknowledges ownership; a failed creation leaves it at the source. Retried acknowledgments cannot create duplicate tabs. Native and browser window capabilities follow [desktop-app](desktop-app.md); a blocked browser popup is a visible failed placement, not a silently lost view, and the view stays where it was.

## Workspace shell component contracts

The shared renderer composes the shell per workspace window. The user-facing arrangement is in [app-experience §Shared shell](app-experience.md#shared-shell).

### Workspace sidebar

The sidebar receives display-ready rows for one session list and emits an open intent with a target, not a host request. The toolbar toggle remains mounted independently of the sidebar.

```typescript
type WorkspaceOpenIntent = Extract<ViewIntent, { kind: "open" }>;
interface WorkspaceSidebarEntry {
  id: string;
  label: string;
  detail?: string;
  open: WorkspaceOpenIntent;
}
interface WorkspaceSessionKey {
  hostId: string;
  executionId: string;
}
interface WorkspaceSessionEntry extends WorkspaceSidebarEntry {
  sessionKey: WorkspaceSessionKey;
  /** Whether this device keeps the session out of the default list. */
  archived: boolean;
}
type WorkspaceSessionGroup = {
  id: string;
  source: WorkspaceSessionEntry | { label: string };
  forks: readonly WorkspaceSessionEntry[];
  expanded: boolean;
};
interface WorkspaceSessionFilter {
  text: string;
  kind: "any" | "run" | "fork" | "chat";
  startDateRange?: { firstDay: string; lastDay: string }; // inclusive local YYYY-MM-DD
}
/** One object this device opened, keyed by what identifies it rather than by a display row. */
interface WorkspaceRecentEntry {
  hostId: string;
  kind: "session" | "probe" | "memory" | "report";
  /** The logical authorized target: an execution, a Probe record, a Memory record or a report revision. */
  targetId: string;
  /** The open intent recorded at the last explicit open, so reopening needs no extra lookup. */
  open: WorkspaceOpenIntent;
  openedAt: string;
}
/**
 * A marked run of the field a row matched in, under global search's normalisation.
 * `start` and `end` are offsets in UTF-16 code units into the string the row shows
 * for that field, so a renderer marks it with the string's own indexing and never
 * slices bytes.
 */
type WorkspaceMatchSpan = { field: "label" | "detail"; start: number; end: number };
interface WorkspaceSidebarProps {
  panelId: string;
  visible: boolean;
  mode: "index" | "session-search" | "recent";
  /** Grouped rows; empty in the other modes, which do not group. */
  sessions: readonly (WorkspaceSessionEntry | WorkspaceSessionGroup)[];
  /** Flat rows for the search mode, with the spans that say what each row matched. */
  matches: readonly (WorkspaceSessionEntry & { marks: readonly WorkspaceMatchSpan[] })[];
  /** Flat rows for the recent mode: sessions and the other objects this device opened. */
  recent: readonly WorkspaceSidebarEntry[];
  sessionState: "loading" | "ready" | "partial" | "unavailable";
  earlier: "available" | "loading" | "failed" | "exhausted";
  sessionList: "default" | "archived";
  sessionFilter: WorkspaceSessionFilter;
  onSessionFilterChange(filter: WorkspaceSessionFilter): void;
  onModeChange(mode: "index" | "session-search" | "recent"): void;
  onGroupExpansionChange(groupId: string, expanded: boolean): void;
  onShowEarlier(): void;
  onSessionListChange(list: "default" | "archived"): void;
  onSessionArchiveChange(sessionKey: WorkspaceSessionKey, archived: boolean): void;
  onOpen(intent: WorkspaceOpenIntent): void;
}
interface WorkspaceSidebarToggleProps {
  panelId: string;
  visible: boolean;
  onVisibilityChange(visible: boolean): void;
}
```

The toggle is a button with `aria-controls` set to `panelId` and `aria-expanded` set to `visible`; it requests the opposite value. The panel carries the matching ID and is hidden from keyboard navigation and assistive technology when closed. The shell adapts the callback to `WorkspaceShellIntent` with its own `windowId`. A `ready` session list with no rows shows an empty state, distinct from loading, partial and unavailable. Archive callbacks carry the session's enrolled host and execution identity, not the display row ID or label. The composition root updates `sessionArchive` under that key in device-local workspace state; no host request is sent.

The three modes share the panel, its scroll container and the four state cases; they do not share a row. `sessions` is the grouped shape only Index uses, `matches` is the flat shape only Find a session uses, and `recent` is the flat shape only Recent uses, so a component cannot render one mode's rows in another's arrangement. A mode change renders a different list in the same place; it is not a navigation and creates no view.

| Mode | Shape | Ordered by | Offers |
| --- | --- | --- | --- |
| `index` | grouped by source Run | session start time | group expansion, archive |
| `session-search` | flat, each row marked | session start time | filter, archive |
| `recent` | flat, sessions and other opened objects | this device's last explicit open | — |

The composition root applies the configured sidebar scope and supplies authorized groups, pagination state and open intents. The scope in a `runs` selection is the host's own advertised `hostId` from [host-connection-protocol §Negotiation](host-connection-protocol.md#negotiation), not the serving-origin `hostId` a view target states in this build: the two are different values, and a selection naming the origin selects nothing on a host whose identity is durable. A host that does not advertise `workspace_queries` has not offered the list, and the sidebar reports that rather than the route's refusal. Each window owns the selected mode and its session filter. Index and Find a session keep separate pagination, which is per query; group expansion belongs to Index alone, because the other two modes do not group. Changing search text, type or date restarts only Find a session; changing archive mode or host scope invalidates both lists. Apply each response only to the mode and criteria that requested it; do not reuse a cursor from a superseded query. The renderer emits filter changes; the composition root resolves the selected day or inclusive day range to a half-open interval in the configured time zone.

A sidebar filter is not a `filter_change` operation: that kind names a view's own filter and carries a `viewId`, and the sidebar is not a view. The journal records the resulting `sidebarMode`, `sessionFilter` and `expandedSessionGroups` through the shell intents above, which is what a restore reads back.

A day range is applied whole or not at all. A stored filter can name a day this build cannot resolve, and sending the end that did resolve would narrow the list by a date the reader never confirmed while both controls still showed one; the day narrowing is dropped and the rest of the filter still applies.

A match is reported as spans into the text the row already shows, so marking stays a rendering act and cannot disagree with the row it belongs to. The composition root normalises and matches, as [global-search §Ngram storage](views/global-search.md#ngram-storage) does, and expands each span to whole original graphemes. A match in a field the row does not show is supplied as that row's `detail` with its spans, because a listed row with no visible reason says nothing about why it is there.

Recent belongs to the device profile, keyed by `(hostId, kind, logical target)` with the last explicit open location; it holds no record bodies or excerpts. Revalidate entries against current access before exposing or opening them; remove affected labels and targets on revocation.

An entry is written only by an explicit successful open: the reader asked for that object and the host or device state confirmed it. Restoring a saved window, refilling a list in the background, applying a layout change and reopening an already-open tab do not write one. Reopening the same logical target moves its existing entry to the top and replaces its open intent instead of adding a row. Home, Configuration and Search are not Recent objects, so opening them writes nothing.

### Window controls and layout components

| Component | Receives | Emits |
| --- | --- | --- |
| Host connection indicator | Host label, connection state | — |
| Command palette | Available commands, open state | Dismiss, invoke command ID |
| Workspace tab strip | Group ID, ordered tabs, active view ID | View and tab intents |
| Split layout | Layout tree, focused group | Group focus, split, resize intents |

The tab strip composes the Tabs primitive and emits activation, close, pin and move intents by view identity without mutating descriptors. The split layout places the active view content in each visible group without choosing view targets. The composition root resolves palette commands against current focus and availability. Keyboard and focus behaviour follow [app-design-system §Keyboard](app-design-system.md#keyboard).

The palette's command set is closed. Besides the layout and tab commands it already carries, it offers one command per workspace destination and one for starting work:

| Command | Enabled when |
| --- | --- |
| Search | always |
| Probe | always |
| Memory | always |
| Storage | always |
| Toolset | always |
| Configuration | always |
| New Run | a host is configured and a profile is selected that resolves |

A destination command is enabled by whether its view can be opened, not by whether the host can fill it: the view states its own unavailable reason when a capability or a connection is missing, so a destination is never unreachable merely because this host serves less. `New Run` is the exception, because a dialog that cannot start a run has nothing to do; it stays listed with the reason and never switches hosts on its own. `New Run` is available with no tab open. These commands open their destination as a view through the ordinary open placement; they are not a second navigation mechanism.

## State and meaningful operations

```typescript
interface ViewNavigation {
  viewId: string;
  back: ViewDescriptor[];
  forward: ViewDescriptor[];
}
interface WorkspaceSnapshot {
  schemaVersion: number;
  revision: number;
  profileId: string;
  views: ViewDescriptor[];
  windows: WorkspaceWindow[];
  lastFocusedWindowId?: string;
  pendingRestoreWindowIds?: string[];
  closedWindows: WorkspaceWindow[];
  sessionArchive?: (WorkspaceSessionKey & { archived: boolean; displayName?: string })[];
  pinnedTabIds?: string[];
  navigation?: ViewNavigation[];
  recent?: WorkspaceRecentEntry[];
  pendingRequestRefs: { hostId: string; requestId: string }[];
}
interface WorkspaceOperation {
  operationId: string;
  at: string;
  kind: "page_open" | "page_close" | "page_move" | "navigate"
    | "layout_change" | "filter_change" | "selection_change" | "retarget"
    | "session_archive"
    | "history_cleared"
    | "draft_saved" | "request_submitted" | "request_settled"
    | "window_open" | "window_close" | "window_move";
  viewId?: string;
  windowId?: string;
  subjectRef?: string;
  hostId?: string;
  requestId?: string;
}
```

Closed views are retained as descriptors rather than bare identities, because an identity alone cannot restore what the view was showing. A closed window retains its own tree so reopening it restores the arrangement it had, not a flattened list of its views.

Each device profile stores snapshots and an ordered interface-operation journal. Navigation, opening/closing, placement, meaningful filters, committed selections and draft saves are recorded; pointer movement and token-by-token display are not separate journal entries. Continuous scrolling, resizing and typing coalesce into their latest recoverable view state. A request reference is recorded before its submission is presented as retained. The journal is not Trajectory and cannot replay external effects.

Workspace snapshots and drafts persist in transactional IndexedDB under the page's own origin, which is the host origin for the web build and the fixed application origin for the desktop build. A committed transaction, not a shutdown callback, establishes a successful save. Lifecycle background/close events request an additional flush but are not the only saving mechanism. Draft bodies live in a private revisioned draft store addressed by `draftRef`; shared snapshots and ordinary activity entries do not contain those bodies. Credentials and secret-field input are never placed in either store. Storage failure leaves the current view usable with an explicit unsaved indicator and a safe draft-export action.

View modules retain, as applicable, query text, object/tag/date filters, sorting, expanded nodes, semantic scroll anchors, time range, zoom, selected event and draft reference. They do not persist DOM nodes, sockets, functions or cached authorization decisions. Workspace preferences and history can be cleared separately from host records. Undo of a layout/navigation operation is local; reversing a remote edit or execution action requires that domain's explicit operation.

## Restore and concurrent windows

Restore loads the last committed snapshot, migrates recognized schema versions transactionally, validates view/layout references, and then reauthenticates hosts. An unsupported version is retained for recovery rather than overwritten. Unresolved references render unavailable views with retry, remove and open-source actions. Cached sensitive content is not displayed before current authorization is established; a permission reset clears affected cached content and snippets while preserving a content-free navigation target when safe.

Hosts are reconciled by enrolled identity. A changed host identity at the same address is not automatically trusted. A disconnected host leaves last-confirmed positions visibly stale. Pending requests are looked up by the `(hostId, requestId)` pair, because request identity is the host's and two hosts may issue the same id; missing outcomes remain unknown until reconciliation or explicit user action. A submission is recorded before its acceptance is presented, and its reference is dropped by the answer that settles it. Restoration never sends a saved draft, resubmits an edit, restarts a Run or replays a report control.

One local coordinator serializes workspace revisions across windows. Web windows use a shared-origin coordination channel and transactional storage; desktop windows use the main-process coordinator. Unrelated view-state updates merge by view identity; competing layout updates require a new revision and retain the losing proposal for undo instead of silently overwriting it. A closed window's saved views are retained until explicit removal.

Restoring a saved window restores its bounds where supported, tiling tree, tab order, view state and sidebar visibility. Reloading a live window restores that same window.

The workspace coordinator records `lastFocusedWindowId` when a workspace window gains focus. At launch, restore that window if it remains in `windows` and is not pending restore. Otherwise use the first non-pending window in saved order, or open Home if none qualifies. Put the remaining saved window IDs in `pendingRestoreWindowIds` without creating their windows.

**Restore Window** opens one selected pending window. Remove its ID from the pending set only after creation succeeds; failure, including a blocked browser popup, keeps it available for retry. New snapshots keep pending window descriptors in `windows` and preserve their IDs across app restarts. Pending windows are neither live windows nor entries in `closedWindows`.

Window history separately records windows the user explicitly closed. **Reopen Closed Window** restores the most recent entry's complete tiling tree rather than flattening its views into a list. Window history has a configured bound; beyond it the oldest entry is discarded.

## Clearing local state

Three entries are independent and each names its own scope:

| Entry | Removes | Does not remove |
| --- | --- | --- |
| Clear history | operation journal, closed views, window history, navigation, Recent and search history | drafts, Saved Views, host records |
| Clear drafts | every unsaved editing draft on this device | saved revisions, interface history |
| Restore default layout | resets windows and tiling to the default composition, keeping views and their reading state unless the user also chooses to close them | views the user keeps, host records |

Each entry lists the categories and counts it will delete before it runs, and reports the actual scope afterwards. A clear operation never touches host records, never reverses a committed edit and never affects a running execution.

## Saved views

A saved view is a named filter selection stored as a view target. It records a name, the object kinds it covers, its filter conditions and an optional display preference; it records no result set, so opening it re-evaluates against current authority.

```typescript
interface SavedView {
  viewId: string;
  name: string;
  kinds: ViewKind[];
  filters: Record<string, unknown>;
  display?: Record<string, unknown>;
}
```

A saved view has its own identity and can be renamed, duplicated and deleted; deleting one deletes no object it selected. Opening it produces an ordinary view with its own reading position, so the same view can be open in several tabs with independent scroll and selection, and it participates in layout and restore like any other view.

A view's live filters and a saved view are the same shape at different lifetimes. A domain view declares its filter state; saving captures that state under a name, and opening a saved view seeds a new view's filter state from it. Editing filters after opening a saved view changes that view only — it does not rewrite the saved view, and the saved view is updated only by an explicit save. This is what keeps one saved view openable several times with different live filters.

`filters` is the owning view kind's own filter payload, not a second schema: a `probe` saved view carries the probe view's tag selection and mode, a `search` saved view carries its query and object filters. The saved view stores the payload opaquely and validates it against the kind's declared shape when it is opened, so a saved view whose payload no longer matches its kind opens as unavailable rather than silently dropping the filters it cannot apply.

Three things stay separate and cannot substitute for each other: an object's tags describe the object and are published with its revision; a view's filters are what this reader wants to see now and belong to device-local view state; a usage record is the behavioural fact of what a reader opened, saved or adopted. A frequent click does not change an object's tags, and recording a click as an adoption would misreport browsing as a reuse decision.

## Content hosts and data flow

Inspectable content can be hosted in a dialog, side preview or tab using the same content module. Open in Tab transfers its target, revision, selection and reading position; it does not copy a second implementation. Destructive confirmations, credential forms and transient transaction prompts remain dialogs.

Presentation Harness outputs normally open as presentation tabs, retaining report identity, revision and provenance. A later report revision offers refresh or parallel comparison without moving the user's reading position unexpectedly. Report generation and control authorization remain in [presentation-harness](presentation-harness.md).

The composition root translates ViewIntent into layout operations or authorized domain actions. Render modules consume view models and emit intents; they never open sockets, construct host requests or mutate execution projections. A host data link is shared by interested views. Closing one duplicate view removes only its interest; it does not detach another view or cancel the host execution. Inactive views can suspend painting and ephemeral streams without losing durable history.

## Observable behavior

A restore check compares view identities, layout, filters, semantic anchors and draft references before and after exit. A command counter must remain unchanged by restore. Cross-window failure retains exactly one owner. A permission-revocation check clears protected content from every interested view and search preview. Keyboard placement must produce the same layout state as drag placement. These checks use actual persistence and window adapters rather than substituting the workspace itself.
