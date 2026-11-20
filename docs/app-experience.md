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

Application-level destinations (Home, Search, Probe, Memory, Toolset, Storage and Configuration) are reachable from navigation or the command palette. Specific Runs and Forks are reached through the session list, search or execution references. Reports and Editor tabs open from the objects or actions that supply their targets, not from permanent sidebar buttons. A viable reference opens its target; an inaccessible target shows the reason it cannot be opened.

## Default composition

```text
Workspace window
├─ Shared shell
│  ├─ Toolbar sidebar toggle
│  ├─ Sidebar: navigation and session list
│  ├─ Host connection status
│  └─ Command palette
└─ Tiled workspace
   ├─ Primary tab group
   └─ Documents tab group
```

### Shared shell

The left sidebar is outside the tab layout. An always-visible toggle in the window toolbar shows or hides it. Hiding the sidebar gives its width back to the tab area without closing any tabs; reopening it restores the sidebar, not a different tab. The toggle is operable by keyboard and exposes its expanded state. If the sidebar closes while focus is inside it, focus returns to the toggle; opening it from the toggle leaves focus there so the next Tab key enters the sidebar. Each window remembers its own choice. Sidebar visibility is independent of the document column folding in a narrow window.

Selecting a Run or Fork in the session list opens or activates its tab without changing the observed child execution in another tab. The connection indicator describes the host, not whether an execution is running. The command palette is a window-level overlay: layout commands use the focused group, and commands that act on a view use that view's context rather than the last Run the user visited.

### Session archive

The session list offers **Archive** on a session and an **Archived Sessions** entry for finding and restoring archived items. The default list and Home's recent session list omit archived entries; search can still find them. Archiving an open session leaves its tabs open. **Restore to Session List** makes the entry visible in the default list again without opening a tab. Session Archive is local session organization, distinct from reopening a closed tab or restoring a storage backup.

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
