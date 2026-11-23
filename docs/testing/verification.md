# Verification

> - **Document scope** — Defines what each area's checks exercise and which lane establishes it; the behavior being checked belongs to the document that owns it, and how a check is built belongs to [AGENTS](AGENTS.md).
> - **Lane before claim** — A check is stated with the lane that establishes it, because a passing check in one lane is not evidence in another.
> - **Recorded input** — A check that can run against recorded facts does, so it needs no live Agent, no provider call and no wall-clock wait.

Each section names the area, the lane, and the facts the checks establish. The owning document states the contract; this document states how it is established.

## Application experience

Lane: browser, over the normal host, data link and renderer.

First-run completion, daily activation states, intervention acceptance, and reference navigation between views. View restore after reload is *not* observed here: the workspace is held in memory, so a reload starts from the default composition and nothing restores it. Restoring a saved arrangement belongs to the persistence work `app/spec.md` §Technical Selections names, and until that lands this lane does not claim it. A recorded frame sequence replays to the same view model as the live session. Credential-free interaction uses the scripted decision source; native compatibility is established separately by its real-Pi lane and is not inferred from a simulated session.

The default composition is observed by resizing one page rather than by reading the saved arrangement: the documents region is visible wide, hidden narrow, and visible again when the window is widened, and a region the reader splits off itself survives the narrowing. Each step is appended to the action trace and each state is screenshotted; the trace records the viewport each screenshot was taken at, which is what makes two widths comparable.

## Application workspace

Lane: browser and desktop, over actual persistence and window adapters.

A restore check compares view identities, layout, filters, semantic anchors and draft references before and after exit, and a command counter stays unchanged by restore. Cross-window failure retains exactly one owner. A permission revocation clears protected content from every interested view and search preview. Keyboard placement produces the same layout state as drag placement.

## Design system

Lane: computed values and browser.

Contrast is computed from the token pairs rather than sampled from screenshots. Focus return from an overlay, density and theme switching are checked below the browser today — the focus and appearance sections in `tests/unit/web/` — and reduced-motion is asserted against the stylesheet. Keyboard traversal has no check anywhere: the region is not one tab stop and nothing presses Tab, so that clause is unmet rather than observed in a weaker lane. The browser complement for all of them is a gap.

## Desktop shell

Lane: unit, over the shell's own modules. **The packaged shell is not built and the Playwright lane is not written.**

`desktop/` holds the shell — a main entry, a preload that exposes the bridge through `contextBridge`, and the rule modules the two compose — with Electron declared locally rather than installed, so nothing here runs a real Electron process. What the lane proves is that each rule is consulted: the assembly drives the window options through `windowOptionsFor`, answers `host.discover` through the identity check in `discoverHost`, and registers no channel at all for a page under a remote origin.

The behaviours this section's contract lists — window restore clamping, atomic view handoff, gesture-gated window opening, quit-versus-stop — have logic and unit tests and have not been exercised through a window a user can open. `tests/unit/desktop/unwired-rules.test.ts` names the rules no running path consults, so a rule not in force is a listed debt rather than a silent gap.

When no real provider is available, one substitute replaces only the model response; Pi, the host and storage remain real.

## Guidance

Lane: browser, plus a direct check of each completion kind.

Exploration completes without provider credentials, attaches an existing host, exercises missing-profile and readiness feedback, and returns after skipping guidance. Scenario decisions replace only the agent source; normal host transport, persistence and UI remain in the path.

A guidance check drives each completion kind against its real fact: a `durable_write` step stays incomplete until its store acknowledges, a skipped step is recorded as skipped rather than completed, and a version bump preserves completed steps while leaving new ones incomplete. The same path is presented in two different hosts to confirm the capability renders no view of its own.

## Pi integration

Lane: unit, integration and browser.

Unit checks exercise session ownership, cancellation, event normalization and request reconciliation through a controllable session implementation. Integration checks exercise real Pi source modules and pi-web-access with the same configuration path. Browser checks cover attachment and controls. Test fixtures are not evidence of provider or extension compatibility, and a session substitute cannot satisfy the native-continuation lane.

## Run workspace

Lane: recorded frames.

Recorded frames reproduce the same view model, including client-originated connection frames. Checks cover independent duplicate views, separate connection and execution states, pending-control reconciliation and source-independent Forks. Two clauses this section used to assert are not written: nothing exercises checkpoint warnings or close-without-stop, so they are contract rather than evidence. Model-response replacement does not replace real sessions, records or observation transport.

## Trajectory timeline

Lane: recorded windows, with no running Agent.

A recorded window replayed through `layoutTimeline` twice yields equal results, and the same window with a different viewport yields the same mark identities. A window containing a mark without an instant places it in the gutter and never at the range start. A truncated window reports truncation and a continuation. Keyboard and pointer selection produce the same `TimelineSelection`. The text fallback and the graphical frame list the same marks in the same order.

## Probe workspace

Lane: recorded publication, read and adoption events.

A day with reads and no adoptions shows zero adoptions. An unauthorized Probe is absent from cells, totals and tag counts. A tag edit with a stale expected revision returns a conflict and leaves the published revision unchanged. Two tags differing only in case or whitespace collapse to one filter entry. The calendar and matrix use the distinct counting units defined in [probe-workspace §Verification](../views/probe-workspace.md#verification).

## Memory workspace

Lane: recorded repository revisions.

A document read at a pinned revision returns that revision's content, and a later publication does not change the pinned read. An incoming-link query excludes an unreadable target from both entries and totals. A diff between two revisions of one document lists changed lines; a diff across documents is rejected. A stale expected revision on an edit returns a conflict and leaves the published revision unchanged. A paused subscription resumes from its retained position.

## Unified search

Lane: recorded source revisions.

Fixtures include English identifiers, Chinese two-character words, one-character queries, mixed punctuation, composed and decomposed Unicode, literal FTS operators and denied records. The same source revision yields stable anchors before and after index rebuild. A two-character hit does not depend on a trigram MATCH success. Checks distinguish no result, partial scan, unavailable storage and missing permission, and prove that opening or restoring a result view sends no execution command.

## Toolset browser

Lane: recorded catalog revision.

Expanding and selecting nodes issues no execution request. A node with a missing dependency renders unavailable and its detail names the dependency. A search for a description phrase returns the node with the matched field identified. A revision change that removes the selected node clears the detail. Keyboard and pointer selection produce the same detail state. No check runs a catalog command.

## Storage management

Lane: temporary data root.

An archived record remains readable by identity after archiving and its access policy is unchanged. A backup with an unreachable remote marks the export failed and leaves the local bundle intact. A restore into an active root is refused, and a restore into a new root does not activate it. A failed index rebuild leaves the previous index serving reads. No check writes to the user's real data root.

## Workspace editor

Lane: recorded revisions and a stub host.

A save with a stale expected revision returns a conflict and leaves the published revision unchanged. A draft survives closing and reopening the view and is not published. A `file` target on an unreachable host produces no local file. A Probe edit produces a new revision and leaves the previous revision readable. A selection reference resolves to the same range after the view is restored.
