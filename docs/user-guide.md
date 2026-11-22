# User Guide

> - **Document scope** — Defines the reusable guidance capability, its step and completion contract, and the first-use path built on it; page structure belongs to [app-workspace](app-workspace.md), host fields to [app-configuration](views/app-configuration.md).
> - **Guidance is data** — A guide is a declared path with steps, not a screen; the same capability serves any path that has a durable completion fact.
> - **Completion is a fact** — A step completes on a durable acknowledgment, never on page dwell time, a click or a dismissal.
> - **Immediate exploration** — Understanding the panel does not require a provider account or API key.
> - **Honest source** — Simulated history remains distinguishable from host-owned real work.
> - **Recoverable failure** — Each failure explains what is missing and the available next action.

Terminology follows [concepts](../concepts.md). Guidance is part of the application rather than a manual required before opening it. The application manages execution and retained information; it does not provision provider secrets.

## Guidance capability

A guide is a declared path, not a component. The capability owns the path model, step completion and progress retention; a caller supplies the path and the facts that complete each step.

```typescript
type StepCompletion =
  | { kind: "durable_write"; subjectRef: string }
  | { kind: "resource_selected"; subjectRef: string }
  | { kind: "record_exists"; subjectRef: string }
  | { kind: "acknowledged"; by: "user" };

interface GuideStep {
  stepId: string;
  title: string;
  body: string;
  completion: StepCompletion;
  optional?: boolean;
}

interface GuidePath {
  guideId: string;
  version: number;
  steps: GuideStep[];
}

interface GuideProgress {
  guideId: string;
  version: number;
  completedStepIds: string[];
  skippedStepIds: string[];
  updatedAt: string;
}
```

Completion is evaluated against the declared fact, not against interaction with the guide. A `durable_write` step completes when the write is acknowledged by its owning store; a `resource_selected` step completes when the selection is committed; a `record_exists` step completes when the referenced record is readable; an `acknowledged` step completes only on an explicit user confirmation. A step whose fact is not established stays incomplete.

Progress is device-local and versioned. A guide whose version advances keeps the steps already completed under the previous version and re-evaluates the rest; it does not silently mark new steps complete. Skipping a step records it as skipped, never as completed, and the path can be resumed from the first incomplete step.

The capability renders no page of its own. A caller decides where a path appears and which page hosts it; the same path can be presented inline, in a side region or as a dedicated page without changing its completion semantics.

## First-use path

First use is one path built on the capability, not the capability's definition. It has an end: complete configuration, produce a first result, then let that result introduce history and forking.

```text
First launch
├─ Explore a sample → isolated host → choose a feature pack → inspect and interact
└─ Connect a host   → authenticated attachment → existing profile → personal inputs
```

The exploration path attaches to an isolated host that serves a designed dataset. It needs no real provider configuration, preserves an explicit simulated-source label, and can pause at designed long-work states. It offers recursive work, Probe reuse, Memory, reports and workspace restoration rather than a static welcome tour. Exploration never writes to the user's real data root.

## Existing host

Desktop discovers the authenticated existing endpoint before offering to start an isolated or configured local host. Web connects to its serving or explicitly enrolled remote host; it does not claim filesystem discovery or process spawning. Discovery, identity, pairing and remote trust follow [host-connection-protocol](host-connection-protocol.md).

| Condition | Guidance |
| --- | --- |
| No host available | Explore a scenario, or show the explicit host-start instructions |
| Existing lease | Attach to its owner; do not start a second writer |
| Remote unreachable | Show the selected endpoint and retry; never fall back to a local host silently |
| Wrong identity or incompatible protocol | Explain the trust/compatibility failure and disable mutation |
| Missing optional capability | Keep available pages usable and identify the unsupported operation |

## Profile and personal inputs

Real execution selects a profile already configured by the host operator. The panel can edit supported nonsecret profile settings through [app-configuration](views/app-configuration.md), but has no provider-key input, secret import, credential deletion or credential-validation wizard. A missing/revoked credential is a safe host-readiness status with instructions to configure the host externally; it does not block scenario exploration. Host connection authentication remains required and is not a model-provider credential.

Configuring a model is part of the guide, not a prerequisite the user is expected to satisfy before it. The first-use path includes it because a user who has just installed O'Hara has no profile, and telling them to edit a configuration file assumes they know what it should contain. The CLI presentation of that step is [onboarding](onboarding.md); the panel presentation is [app-configuration](views/app-configuration.md). Both write the same profile through the same revision-checked path.

A guide step that configures a model completes on a successful completion, not on the prompts ending. A profile that was written but never verified is reported as written and unverified, so the user does not discover the problem on their first real run.

About Me and Whither are user-authored inputs that agents cannot change. The guide offers concise prompts, partial drafts and revision-aware saves. It explains that a Run captures them at start and later edits affect subsequent Runs, not the active task. Missing/unreadable input identifies the authorized resource and repair action without exposing host-private paths. Empty input can be saved with a visible missing-context warning.

### Input placeholders

A data root with no inputs gets a placeholder for each, written once and never overwritten. The placeholder is a heading plus an HTML comment explaining what the file is for and what makes a useful entry.

```markdown
# About Me

<!--
Your description of yourself, written for the agent to read.

Write what the agent needs in order to work with you: your circumstances,
what you already know, what you cannot or will not do. Facts about you are
useful; a diary is not.

The agent reads this file and cannot change it. Only you edit it.
-->

<!-- ## How to talk to me -->
<!-- Uncomment the heading above, or replace this file with your own structure. -->
```

The guidance is a comment because a comment is for the person editing the file, not for the agent reading it. HTML comments are stripped before the body reaches a prompt, so a placeholder that was never edited contributes no instructions to the agent's context — it reads as empty, which is what it is.

The commented heading is a suggestion, not a required structure. A user who uncomments it gets a section to fill; a user who replaces the file entirely loses nothing.

Whither's placeholder asks for a test as well as a direction, because a direction without one cannot be assessed:

```markdown
# Whither

<!--
Your statement of what to aim at, written for the agent to read.

Write the outcome you want, and what would count as reaching it. A direction
without a test is not a goal: "live better" cannot be assessed, "a catalogue
that pays without me in the room" can.

The agent reads this file and cannot change it. Only you edit it.
-->
```

An existing file is never replaced. The placeholder exists to give a new user something to edit, and overwriting a file someone already wrote would destroy their words to save them a step.

A setup step that writes content completes only after durable acknowledgment. Selecting an existing resource does not claim a write occurred. Skipping the guide never marks an unperformed step complete.

## First observable result

A scenario can be advanced to a known call, gate or report immediately. A real Run shows progress from its host without requiring a predicted completion time. Waiting, interrupted, failed and limited work remain distinct from completed work. The first result links back to its source, related Probe and timeline event using ordinary page placement.

The first result is the first authorized, readable result published by the execution followed in the chosen route. Progress, a gate or a terminal status alone is not a result. In exploration, use the isolated scenario's published record and keep the simulated label on its links. In the real route, use the confirmed Run's published record and never substitute a sample. Link to the producing execution and the exact trajectory event; offer a fork only when an eligible checkpoint is recorded.

## Contextual help

Controls link directly to explanations of viewing versus execution, independent Forks, checkpoint limits, shared Memory and task-released Fork conversation. Help does not require users to know Pi's internal sessions. Exploration controls are labeled as exploration controls, not as agent task actions.

| Situation | Explanation and action |
| --- | --- |
| Execution failed | Retained stop reason and history; open inspector or explicitly start new work |
| Host lost | Execution was interrupted, not proven unsuccessful; reconnect and inspect safe continuation |
| Revision conflict | Show held/current revisions; retain draft and reapply explicitly |
| Record inaccessible | Show unavailable, not empty; choose an authorized alternative |
| Offline view | Show last-confirmed position and reconnect; do not claim work stopped |
| Restored draft | Show unsent/unsaved state; never submit it automatically |

## Observable checks

Browser checks complete exploration without provider credentials, attach an existing host, exercise missing-profile/readiness feedback and return after skipping guidance. Scenario decisions replace only the agent source; normal host transport, persistence and UI remain in the path. Native compatibility checks separately use real Pi with a scripted model source. No check treats a simulated session as proof of provider compatibility or sends a paid call merely to show the first screen.

A guidance check drives each completion kind against its real fact: a `durable_write` step stays incomplete until its store acknowledges, a skipped step is recorded as skipped rather than completed, and a version bump preserves completed steps while leaving new ones incomplete. The same path is presented in two different hosts to confirm the capability renders no page of its own.
