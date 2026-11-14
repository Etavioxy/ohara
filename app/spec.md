# O'Hara App Specification

This specification governs the shared application package. Terminology and concept relationships are defined in [Concepts](../concepts.md); host-side contracts are in the [root specification](../spec.md).

## Technical Selections

| Selection | Reason |
| --- | --- |
| Svelte 5 | Compose views with runes-based reactivity. |
| Vite | Build the SPA and serve it in development. |
| Tailwind CSS 4 | Declare design tokens in CSS. |
| shadcn-svelte | Reuse accessible interaction primitives. |
| CodeMirror 6 | Edit text with IME, undo and accessibility handled upstream. |
| @codemirror/merge | Present differences between two revisions. |
| @codemirror/lang-markdown | Highlight Markdown in the editor. |
| IndexedDB | Persist device-local workspace state transactionally. |

## Technical Decisions

### Delivery

- Build one SPA that the host serves and the desktop shell packages, so domain interaction does not diverge between delivery forms.
- Keep the build output a static directory, so no frontend daemon is required in production.

### Workspace

Mechanics in [app-experience](../docs/app-experience.md), [app-workspace](../docs/app-workspace.md) and [app-design-system](../docs/app-design-system.md).

- Treat Run Workspace as a view for one execution rather than the entire application so retained knowledge and reports can be browsed independently.
- Separate view identity from tab placement so one resource can have independently filtered or revision-pinned views.
- Keep tab arrangement in Workspace Layout rather than Experience Design so visual choices do not own navigation state.
- Treat a Workspace Window as a layout container holding zero or more tabs, so a window is not a synonym for a tab and an empty window remains a valid arrangement.
- Persist meaningful interface operations, layout, reading state and drafts per device so application exit does not discard work.
- Restore views without replaying business actions so reopening an application cannot duplicate execution or edits.
- Use shared inspectable content for dialogs and views so Open in Tab preserves context without duplicate implementations.
- Keep native windows and split regions as layout containers rather than execution concepts, so moving a view between windows never changes what it observes.
- Keep configuration at application scope so host settings do not appear owned by one Run; mechanics are in [app-configuration](../docs/views/app-configuration.md).
- Guide users through durable host/model/input setup rather than a welcome-only tour; mechanics are in [user-guide](../docs/user-guide.md).

### Run workspace

Mechanics in [run-workspace](../docs/views/run-workspace.md) and [execution-inspector](../docs/views/execution-inspector.md).

- Display each task-bearing daily or user-initiated Run independently so dates organize execution without being unique run identities.
- Present starting-point, task-released Forks as conversation only in the application so no parallel Chat execution model is introduced.
- Build an application-owned deep timeline Module for time, recursion and selection so complex layout behavior does not spread across callers.
- Treat Trajectory Timeline as the reading form of Trajectory rather than a second history, so recursive structure and elapsed progress are legible in one view without duplicating recorded facts.
- Keep timeline geometry deterministic and I/O outside rendering so the same recorded facts reproduce the same view.
- Expose ongoing work, waiting, limited outcomes and checkpoint controls together so incomplete work is not presented as success.
- Distinguish observed usage, estimated costs and billed amounts so Usage Meter does not present estimates as settled charges.

### Knowledge and resource views

Mechanics in [probe-workspace](../docs/views/probe-workspace.md), [memory-workspace](../docs/views/memory-workspace.md), [workspace-editor](../docs/views/workspace-editor.md), [toolset-browser](../docs/views/toolset-browser.md) and [storage-management](../docs/views/storage-management.md).

- Use calendar, list and consumption relationships together for Probe inspection so dated activity remains traceable to concrete reports.
- Preserve publication, reading and adoption as separate metrics so browsing does not inflate reuse.
- Generate Probe Tags with report and brief, and allow authorized revisioned corrections so labels support both agent publication and user organization.
- Keep editing behind each resource owner's revision and authorization rules so a common editor does not become unrestricted filesystem access.
- Keep CLI discovery separate from execution so opening a catalog tree does not run commands.
- Show archival, backup and restoration as different operations so storage management does not imply deletion or remote execution.

### Unified Search

Mechanics in [global-search](../docs/views/global-search.md).

- Use SQLite FTS5 trigram and companion bigram postings for candidate discovery so Chinese short words do not silently fail three-character matching.
- Verify ngram candidates against normalized source text so candidate overlap does not become a false match.
- Apply structured tags and authorization before exposing facets or counts so aggregation does not disclose inaccessible records.
- Keep user-facing cross-object search distinct from RAG so source navigation does not claim analytical reuse validity.

### Desktop and host connection

Mechanics in [desktop-app](../docs/desktop-app.md) and [host-connection-protocol](../docs/host-connection-protocol.md).

- Share HTTP control and WebSocket observation across local and remote clients so desktop packaging does not introduce another Agent transport.
- Require explicit remote trust, protocol negotiation and capability discovery so an address is not mistaken for a trusted host.
- Keep Electron's renderer isolated behind a typed narrow bridge so remote content cannot gain native filesystem or process privileges.
- Distinguish application-owned and attached hosts so closing or quitting the UI never implicitly terminates execution.
- Keep workspace state device-local and host data host-owned so multiple viewers do not overwrite each other's layouts or create distributed writers.

### Data link

- Own the socket, projection and view derivation in one layer, so a component never opens a socket or advances a cursor.
- Derive the view model as a pure function of projection state, so equal state yields equal output and a recorded frame sequence replays to the same view.
- Key record reads by host, reference, revision and authorization revision, so equal references on different hosts or under revoked authority cannot collide.

### Composition

- Translate view intents into layout operations or authorized domain actions in one composition root, so render modules emit intents rather than performing effects.
- Keep the workspace arrangement in a pure reducer, so layout behaviour is checked without a browser.

### Editing

- Use CodeMirror 6 for text editing, so input-method composition, undo and accessibility come from a maintained implementation rather than a local one.
- Use `@codemirror/merge` for comparison, so the diff shares the editor's document model instead of introducing a second text engine.
- Treat split and unified as two constructions rather than one runtime mode, because the library exposes them as different entry points.

### Persistence

- Store device-local workspace state in IndexedDB under a committed transaction, so a successful save is established by the transaction rather than by a shutdown callback.
- Keep draft bodies in a private revisioned store addressed by reference, so shared snapshots never carry draft text.

## Module Structure

```text
app/
├── spec.md                     This specification
├── package.json                Package manifest
├── vite.config.ts              Vite root and build output
├── index.html                  SPA entry document
├── main.ts                     Composition root
├── app-state.svelte.ts         Reactive view-model cell
├── link/                       Data link: socket, projection, view model
└── render/                     Svelte components over the view model
```

`link/` owns transport, projection and view derivation. `render/` owns styling and event forwarding, and imports only the view model from the link. The dependency runs one way: the link never imports rendering.

## Exclusions

- Server-side rendering — the application is a static SPA served by its host or packaged by the desktop shell.
- A component-side data fetch — a component that needs new content changes the declared view model or the query seam, not its own request.
- A second text engine — editing and comparison both use CodeMirror, so a diff never re-implements document handling.

## Risks

- CodeMirror's merge package exposes split and unified as separate constructions; a mode switch destroys and rebuilds the view, so selection state must be carried across explicitly.
- IndexedDB transactions can be aborted by the browser under storage pressure; a save that reports success before its transaction commits would lose data silently.
