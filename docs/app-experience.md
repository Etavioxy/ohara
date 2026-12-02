# App Experience

> - **Document scope** — Defines the application's user journeys, navigation entry points and expected effects; view, tab and restore contracts belong to [app-workspace](app-workspace.md), visual tokens to [app-design-system](app-design-system.md), and the desktop shell to [desktop-app](desktop-app.md).
> - **Task first** — The application is organized around task-bearing execution; a conversation surface is one presentation of a Fork, not the product's centre.
> - **Attachment** — Every view attaches to execution owned by a host; closing a view never stops work.
> - **One home per fact** — Domain rules stay in their owning documents; this document states what the user sees and can do.

Terminology follows [concepts.md §App Workspace](../concepts.md). The application is one Svelte workspace served by the host and, in the desktop build, hosted by an Electron shell. Both builds present the same views and the same navigation model.

## Two session surfaces

```text
Agent Run (task-bearing)          Fork (task unloaded)
  goal, rounds, deliveries          no goal continuation
  RLM invocations                   RLM invocations
  Memory, Probe, Trajectory         Memory, Probe, Trajectory
        │                                  │
        └────────── Chat surface ──────────┘
```

A **Chat** is the application's presentation of a Fork started from a root checkpoint of a Run with the task unloaded. It is not a new concept and not a new execution type. A Chat shares RLM and Memory with its source, gains no capability the source lacked, and has no automatic return or merge into the source. It does not inherit the source run's goal continuation, round ceiling or pending orchestration deliveries. A Fork that carries a task is presented as a task-bearing surface, not as Chat.

## Daily activation

A daily automatic activation is one task-bearing Run. Several task-bearing Runs may exist on the same day; the date groups them in the interface and is not an identity.

```text
schedule ──→ host submits start ──→ Run admitted
                    │
                    ├─ previous automatic run non-terminal → deferred (previous_run_active)
                    └─ host asleep at the due instant → missed (not replayed)
```

The application is not the scheduler. Activation is submitted by the host or by user-managed system scheduling; a closed window does not time anything, and the interface never claims that closing it keeps a timer running. A missed activation is shown with its due instant and is not replayed as a burst on wake. A deferred activation is shown with its reason and can be started by the user. Neither state stops or restarts an existing Run.

## Navigation model

The table lists the workspace's tab types. Home, Run and Fork are tabs, just like Search, Memory and the Editor. The Run tab contains Run Workspace. The identifiers in the table name the view kind for each tab's content; see [app-workspace](app-workspace.md) for identity, targets, layout and restoration.

| Tab type | Purpose |
| --- | --- |
| `home` | Today's activations, recent Runs, Chats and unfinished work |
| `run` | One task-bearing execution: state, controls, trajectory, results |
| `fork` | One Fork: Chat surface or task-bearing surface |
| `probe` | Probe records, briefs, tags and reuse |
| `memory` | Memory documents, links and history |
| `search` | Unified search across authorized objects |
| `toolset` | Managed CLI catalog and bindings |
| `storage` | Archive, backup, restore and index rebuild |
| `configuration` | Model profiles, limits, prices and connection |
| `presentation` | A published presentation payload |
| `editor` | Editing a document or draft |

Application-level destinations (Home, Search, Probe, Memory, Toolset, Storage and Configuration) are reachable from the command palette, the Home resource links, or a reference from another object. The sidebar is not a destination list. Specific Runs and Forks are reached through the session list, search or execution references. Reports and Editor tabs open from the objects or actions that supply their targets. A viable reference opens its target; an inaccessible target shows the reason it cannot be opened.

## Default composition

```text
Workspace window
├─ Shared shell
│  ├─ Toolbar sidebar toggle
│  ├─ Sidebar: one session list in three modes
│  ├─ Host connection status
│  └─ Command palette
└─ Tiled workspace
   ├─ Primary tab group
   └─ Documents tab group
```

### Shared shell

The left sidebar is outside the tab layout. An always-visible toggle in the window toolbar shows or hides it. Hiding the sidebar gives its width back to the tab area without closing any tabs; reopening it restores the sidebar, not a different tab. The toggle is operable by keyboard and exposes its expanded state. If the sidebar closes while focus is inside it, focus returns to the toggle; opening it from the toggle leaves focus there so the next Tab key enters the sidebar. Each window remembers its own choice. Sidebar visibility is independent of the document column folding in a narrow window.

The connection indicator describes the host, not whether an execution is running. The command palette is a window-level overlay: layout commands use the focused group, and commands that act on a view use that view's context rather than the last Run the user visited.

### Sidebar

The sidebar holds the session list and nothing else. Its header is one row of three mutually exclusive icon buttons — **Index**, **Find a session**, **Recent** — each with an accessible name and a tooltip, with the selected one visibly distinct. **Index** is the initial mode. Below that row is one region the three modes share: choosing a button changes how its rows are organised and where they come from, not where the region sits, its scroll container or its row height. It replaces no view and opens no dialog, and it does not change the active tab. When hidden, the sidebar leaves no icon rail. Selecting an openable row opens or activates its target without changing another tab's observation or control target.

Workspace destinations are opened from the command palette rather than listed in the sidebar, and **New Run** from the command palette and from Home. [global-search](views/global-search.md) is a separate view and is never the way out of a sidebar list that cannot load.

**Index** groups: it starts with a page of recent unarchived sessions. **Show earlier** appends an older page in place, preserving visible rows, expansion, focus and the active tab. Keep existing rows on a continuation failure and offer retry; distinguish partial coverage from a complete empty list. Sort sessions by start time descending with stable identity as the tie-breaker. Execution state is a row label, not a sort key. Forks and Chats nest under their actual source Run. If the source is readable but outside the current list, show a non-opening source heading without restoring a closed or archived session; if the source is unreadable, show the authorized Fork or Chat independently without disclosing the source. A newly displayed group is placed by the source Run's start time if the Run has its own row, and otherwise by the newest included session. If a continuation adds the original Run row to an existing source-only group, keep that group's position for the current list. Expanding or collapsing a group does not open a session.

#### Find a session

**Find a session** is the same region with a search field, a session-type selector and a date control above it; the date control is always visible and defaults to **Any date**. Choose a day or range in the configured time zone; match each session's own start time, not its source Run's start time. Text matches name, title or stored summary, not message body or tool output. Text, date and type filters combine; choose **Chat only** or browse by date without entering text. The current or archived list and the configured host scope still apply.

Its results are flat, not grouped, and rank by start time. Grouping exists in Index because a reader who does not yet know which session they want needs the source relation; a reader who has already stated a query needs the matching row, and nesting it under its source would make them expand a group to reach it. A Fork or Chat row therefore carries its source as a secondary detail beside the title rather than under a group heading.

Matches are marked inside the text the row already shows, under the same normalisation global search uses; each mark expands to whole original graphemes rather than slicing bytes. Because the filter covers name, title and stored summary, a match can fall in a field the row does not otherwise show — that field is then shown as detail and marked there. A row is never listed with no visible reason for matching.

The query covers eligible sessions beyond the pages loaded in Index. Clearing filters resets this list without switching mode or changing Index's expansion. Search here does not open a tab or record an entry in global search history.

#### Recent

**Recent** is a flat list of actively opened sessions and readable Probe, Memory and report objects. It is ordered by the user's last explicit successful open, not host activity. Reopening the same logical object moves its existing row to the top and updates its opening target. Restores and background updates do not count; Home, Configuration and Search are not Recent objects. Archived sessions are omitted from the default Recent list. It is not filtered, grouped or marked, and offers no archive action: it answers what this reader touched, not what a session is. This list is distinct from Home's recent work and from search history.

### New Run

**New Run** in Home and in the command palette opens the same dialog. The dialog shows the configured launch host, its resolved model profile and the About Me and Whither input references; an opening prompt is optional. The host is not selectable in the dialog. A link opens [app-configuration](views/app-configuration.md#client-preferences) and preserves the unsubmitted prompt. If the configured host changes, display the new target and recheck readiness before enabling **Start Run**. Missing or unreachable host, denied start, missing credentials and unreadable inputs show their own reasons and next steps; never switch hosts automatically or request provider secrets. Readable but empty inputs show a warning without blocking.

The model profile's readiness is finer than a single "unresolved" state. A resolved profile is displayed by id, provider and model. A document that selects nothing reads as "no profile selected" and links to the Profiles section, because the repair is a choice the reader has not made rather than a value they mistyped. A selection naming a section the document does not declare reads as a broken selection and names both ids. Neither reads as a profile the dialog would adopt on the reader's behalf: each reports its state and the next step, and the choice stays the reader's.

**Start Run** journals the request before sending and prevents duplicate submission while unsettled. A confirmed start in the originating dialog opens the exact Run returned by the host in a new tab. Refusal preserves the prompt. If the reply is lost, show an unknown outcome and look up the original request on the original host, regardless of later preference changes. Recovery that happens after leaving the dialog offers the confirmed Run as a link instead of moving focus.

### Session archive

The session list offers **Archive** on a session and an **Archived Sessions** entry for finding and restoring archived items. The default list and Home's recent session list omit archived entries; [global-search](views/global-search.md) defines how retained sessions can be found. Archiving an open session leaves its tabs open. **Restore to Session List** makes the entry visible in the default list again without opening a tab. Session Archive is local session organization, distinct from reopening a closed tab or restoring a storage backup.

### Tiled workspace

The primary group starts focused with a Home tab. A default open that needs a new tab uses the focused group. Opening a Run displays the complete [run-workspace](views/run-workspace.md#composition) in its tab, not a fixed execution panel in the shell. The right document group expands on demand for related documents, reports and results that the reader opens alongside the primary view. A result shown inside the Run is distinct from a result opened as its own tab.

In a narrow window the default document column folds without rewriting the saved arrangement. If it held focus, the primary group takes focus. When the folded group contains tabs, a **Documents** control in the window toolbar shows that group in place of the primary group. A successful open makes the destination tab visible, whether it creates or reuses a tab. If that tab is in the folded group, show that group and focus the destination tab. **Back to Primary** returns focus to the primary group and restores its active tab and reading state. This switch is temporary and does not move tabs between groups. Widening shows both groups again with their tabs and reading state intact. User-created splits are not treated as the default document column.

Progress and results are shown by default; debug information, raw record references and internal identifiers are collapsed until expanded. The default tiling is an initial state: readers can move, split or close tab groups and explicitly restore the default.

## Journeys

### First run

The first launch offers an explicitly simulated sample or attachment to an existing host. Real-host use selects an already configured model profile and prepares About Me/Whither without collecting provider secrets. Simulated use reaches designed recursive work and reports without any provider credential. [user-guide](user-guide.md) owns guidance and failure branches.

### Daily run

The user opens `home`, sees today's activation and its state, opens the Run view and reads progress. Progress is presented as execution over time with nested recursive work, not as a flat transcript; [execution-inspector](views/execution-inspector.md) owns that presentation.

### Intervention

Stop, resume and fork are submitted from the Run view with the revision of the execution the control acts on. The interface shows acceptance separately from completion; [app-workspace](app-workspace.md) owns how an unanswered submission is found again. [run-lifecycle](run-lifecycle.md) owns the actions and states.

### Investigation

A Probe is opened from a Run, from search, or from the Probe view. The Probe view separates what the record establishes from how it was used: brief and tags describe the record; retrieval appearances, reads and adoptions describe use. [probe-workspace](views/probe-workspace.md) owns that separation.

### Knowledge

The Memory view presents documents, outgoing and incoming links, history, and the executions that referenced them. [memory-workspace](views/memory-workspace.md) owns it.

### Search

Unified search finds Runs, Chats, Probes, Memory documents, presentations and catalog entries, and opens the exact position it found. [global-search](views/global-search.md) owns ranking, filters and short-term handling.

### Presentation

A published presentation opens as its own view by default and keeps its source references. [presentation-harness](presentation-harness.md) owns payloads and actions; [app-workspace](app-workspace.md) owns how the view is opened and restored.

## Module map

| Concern | Document |
| --- | --- |
| Views, tabs, layout, restore | [app-workspace](app-workspace.md) |
| Tokens, themes, keyboard, accessibility | [app-design-system](app-design-system.md) |
| First-run guidance and recovery text | [user-guide](user-guide.md) |
| Execution timeline and recursive inspection | [execution-inspector](views/execution-inspector.md) |
| Probe records, tags and reuse | [probe-workspace](views/probe-workspace.md) |
| Memory browsing | [memory-workspace](views/memory-workspace.md) |
| Editing and drafts | [workspace-editor](views/workspace-editor.md) |
| CLI catalog browsing | [toolset-browser](views/toolset-browser.md) |
| Archive, backup and restore | [storage-management](views/storage-management.md) |
| Unified search | [global-search](views/global-search.md) |
| Configuration editing | [app-configuration](views/app-configuration.md) |
| Desktop shell | [desktop-app](desktop-app.md) |
| Host connection | [host-connection-protocol](host-connection-protocol.md) |

## Failure and recovery

| Condition | What the user sees |
| --- | --- |
| Host unreachable | Connection state `offline`, last confirmed position, mutating controls disabled |
| Execution failed | Retained trajectory, stop reason, available recovery actions |
| Revision conflict | The conflicting revision and a reload action; no silent overwrite |
| Unauthorized target | The reference is shown as unavailable, not as empty content |
| View target cannot be restored | The view opens empty and names the missing target |

Connection state and execution state are displayed separately. An offline view never implies that execution stopped.

## Verification

First-run completion, daily activation states, intervention acceptance and reference navigation between views are what the browser lane is for; only the narrow composition is written as a browser check today, so the rest are contract rather than passing evidence. View restore after reload is not observable at all while the workspace is held in memory — [verification](testing/verification.md) records that. A recorded frame sequence replays to the same view model as the live session, per [run-workspace §Client data link and rendering](views/run-workspace.md#view-derivation-and-rendering). Credential-free interaction checks use the scripted source in [agent-scenario-generator](testing/agent-scenario-generator.md) and the normal host, data link and renderer. Native compatibility is established separately by its real-Pi lane, not inferred from a simulated session.
