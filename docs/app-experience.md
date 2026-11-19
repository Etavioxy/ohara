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

The workspace is a set of views arranged in tabs, split regions and windows. [app-workspace](app-workspace.md) owns view identity, the view-kind identifiers, open targets, layout and restore. This document states which views exist and what each is for.

| View kind | Purpose |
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

Every view is reachable from at least two entry points: the navigation surface and a reference from another object. A reference that cannot open its target is a defect, not a dead end.

## Default composition

The default workspace has three regions: sessions and navigation on the left, the current execution's goal, state and timeline in the middle, and documents and results on the right, expanded on demand. The middle region starts focused, so a view opened without a named destination lands there; before anything is opened its tab shows the home view. The right region collapses as the window narrows and the workspace becomes a single column, with the current view taking the available width. The collapse is the right region's, not whichever region is focused: it is the documents column that is "expanded on demand", and narrowing the window must not hide the execution the reader is working on. A column the reader splits off is not the documents region, so narrowing leaves it in place. The saved arrangement is unchanged either way, so widening the window brings the column back without restoring anything.

Progress and results are shown by default; debug information, raw record references and internal identifiers are collapsed until expanded.

The default composition is an initial state, not an enforced layout: any region can be moved, split or closed, and restoring the default is an explicit action.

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
