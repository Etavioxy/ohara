import { ScenarioError } from "./scenario-error.js";
import type { AgentScenario, ScriptedStep } from "./scenario-controller.js";

export type ScenarioAssertion =
  | { kind: "execution"; actor: string; fact: "state" | "direction" | "source_unchanged" | "return_slot"; equals: unknown }
  | { kind: "invocation"; actor: string; fact: "parent" | "outcome" | "usage_known" | "attempts"; equals: unknown }
  | { kind: "probe"; fixture: string; fact: "tags" | "reads" | "adoptions" | "adoption_days" | "supplement"; equals: unknown }
  | { kind: "memory"; fixture: string; fact: "revision_changed" | "conflict" | "shared_repository" | "subscription"; equals: unknown }
  | { kind: "workspace"; fixture: string; fact: "independent_views" | "layout_restored" | "draft_retained" | "action_count" | "report_tab"; equals: unknown }
  | { kind: "transport"; fact: "durable_request_count" | "catch_up" | "protected_preview_cleared"; equals: unknown }
  | { kind: "search"; query: string; includesFixture: string }
  | { kind: "timeline"; fact: "selected_actor" | "unknown_time_preserved" | "bounded_rows"; equals: unknown };

export interface ScenarioClaim {
  feature: string;
  contract: string;
  action: { kind: "step"; position: number } | { kind: "gate"; gate: string; command: string };
  assertion: ScenarioAssertion;
}

export interface ScenarioPack {
  title: string;
  description: string;
  program: AgentScenario;
  claims: ScenarioClaim[];
  /**
   * The claims this build cannot evaluate, with the contract each needs.
   *
   * A claim whose assertion no module can observe is not coverage. Reporting
   * the pack as applied would say the feature works when nothing checked it,
   * so the pack names what it cannot establish and the surface reports it.
   */
  unsupported: { feature: string; needs: string }[];
}

type Actor = AgentScenario["actors"][number];
interface PackTemplate {
  id: string;
  title: string;
  description: string;
  actors: Actor[];
  steps: ScriptedStep[];
  claims: ScenarioClaim[];
}

const main: Actor = { key: "main", role: "main", scopeFixture: "read-write" };
const child = (key: string, sourceKey = "main"): Actor => ({ key, role: "child", sourceKey, scopeFixture: "read-only" });
const say = (actor: string, text: string): ScriptedStep => ({ kind: "say", actor, text });
const gate = (name: string, actor = "main"): ScriptedStep => ({ kind: "await_input", actor, gate: name });
const done = (actor: string): ScriptedStep => ({ kind: "settle", actor, outcome: "completed" });
const invoke = (actor: string, callKey: string, task: string): ScriptedStep => ({
  kind: "call", actor, tool: "rlm", callKey, parameters: { task, scopeRef: "fixture://scope/read-only" },
});
const join = (actor: string, callKey: string): ScriptedStep => ({ kind: "await_result", actor, callKey });

const requiredFeatures: Readonly<Record<string, readonly string[]>> = {
  "daily-and-fork": ["daily-run", "initial-task-release", "conversation-waits", "source-task-retained"],
  "recursive-work": ["parallel-invocations", "nested-invocation", "inspect-waiting-parent", "report-in-tab"],
  "failure-and-limits": ["failed-invocation", "distinct-retry", "limited-not-success", "unknown-not-zero", "acknowledged-stop"],
  "probe-reuse": ["read-is-not-adoption", "explicit-adoption", "calendar-reuse", "normalized-tag-correction", "supplement-reuse"],
  "memory-and-editor": ["memory-subscription", "revision-checked-edit", "retained-conflicting-draft", "fork-shares-memory"],
  "workspace-continuity": ["duplicate-resource-views", "tiled-layout-restore", "modal-to-tab", "restore-does-not-replay"],
  "transport-and-access": ["accepted-request-reconciliation", "valid-cursor-replay", "expired-cursor-reset", "revocation-clears-previews"],
  "scale-and-mixed-text": ["dense-timeline-selection", "two-character-search", "unicode-search", "unknown-time-fallback"],
};

const templates: PackTemplate[] = [
  {
    id: "daily-and-fork", title: "A day and a different direction",
    description: "Start a task-bearing day, then ask an independent question from its recorded initial checkpoint.",
    actors: [main, { key: "conversation", role: "fork", sourceKey: "main", scopeFixture: "read-write" }],
    steps: [
      gate("start-daily"), say("main", "I will investigate a practical focus for the day."),
      gate("fork-initial"), say("conversation", "What would a smaller plan look like?"),
      gate("send-question", "conversation"), say("conversation", "Choose one useful next step and leave the source task unchanged."),
      done("conversation"), gate("source-continues"), done("main"),
    ],
    claims: [
      { feature: "daily-run", contract: "docs/run-lifecycle.md#states-and-activation", action: { kind: "gate", gate: "start-daily", command: "start" }, assertion: { kind: "execution", actor: "main", fact: "state", equals: "running" } },
      { feature: "initial-task-release", contract: "docs/run-lifecycle.md#fork", action: { kind: "gate", gate: "fork-initial", command: "fork_initial_release_task" }, assertion: { kind: "execution", actor: "conversation", fact: "direction", equals: "release_task" } },
      { feature: "conversation-waits", contract: "docs/app-experience.md#two-session-surfaces", action: { kind: "step", position: 6 }, assertion: { kind: "execution", actor: "conversation", fact: "state", equals: "waiting" } },
      { feature: "source-task-retained", contract: "docs/run-lifecycle.md#fork", action: { kind: "gate", gate: "source-continues", command: "inspect_source" }, assertion: { kind: "execution", actor: "main", fact: "source_unchanged", equals: true } },
    ],
  },
  {
    id: "recursive-work", title: "Investigate, compare, synthesize",
    description: "Parallel questions and a nested verification keep the parent waiting without hiding child progress.",
    actors: [main, child("evidence"), child("alternatives"), child("verification", "evidence")],
    steps: [
      say("main", "I will compare the evidence with an independent alternative."),
      invoke("main", "evidence-call", "Investigate the available evidence"),
      invoke("main", "alternatives-call", "Investigate alternative explanations"),
      say("evidence", "The source has a condition worth checking."),
      invoke("evidence", "verification-call", "Verify the source condition"),
      gate("inspect-waiting"), say("alternatives", "The alternative explains only part of the observation."),
      done("alternatives"), say("verification", "The condition is satisfied for the fixture evidence."),
      done("verification"), join("evidence", "verification-call"), done("evidence"),
      join("main", "evidence-call"), join("main", "alternatives-call"),
      say("main", "The combined result retains the unresolved boundary."), gate("open-report"), done("main"),
    ],
    claims: [
      { feature: "parallel-invocations", contract: "docs/rlm-runtime.md#invocation-interface", action: { kind: "step", position: 2 }, assertion: { kind: "invocation", actor: "alternatives", fact: "parent", equals: "main" } },
      { feature: "nested-invocation", contract: "docs/rlm-runtime.md#invocation-interface", action: { kind: "step", position: 4 }, assertion: { kind: "invocation", actor: "verification", fact: "parent", equals: "evidence" } },
      { feature: "inspect-waiting-parent", contract: "docs/views/execution-inspector.md#timeline-model", action: { kind: "gate", gate: "inspect-waiting", command: "select_execution" }, assertion: { kind: "timeline", fact: "selected_actor", equals: "main" } },
      { feature: "report-in-tab", contract: "docs/app-workspace.md#content-hosts-and-data-flow", action: { kind: "gate", gate: "open-report", command: "open_in_tab" }, assertion: { kind: "workspace", fixture: "comparison-report", fact: "report_tab", equals: true } },
    ],
  },
  {
    id: "failure-and-limits", title: "Failure is not a successful answer",
    description: "A failed source, distinct retry, limit and cancellation retain separate outcomes and unknown usage.",
    actors: [main, child("first-attempt"), child("retry-attempt"), child("limited-child")],
    steps: [
      invoke("main", "first-call", "Check the unavailable source"),
      { kind: "fail", actor: "first-attempt", code: "source_unavailable", retryable: false },
      gate("retry"), invoke("main", "retry-call", "Retry the source as a distinct attempt"),
      say("retry-attempt", "The retry provides a partial answer."), done("retry-attempt"),
      invoke("main", "limited-call", "Investigate beyond the configured depth"),
      { kind: "settle", actor: "limited-child", outcome: "limited" },
      gate("inspect-unknown-usage"), gate("cancel-main"), { kind: "settle", actor: "main", outcome: "cancelled" },
    ],
    claims: [
      { feature: "failed-invocation", contract: "docs/rlm-runtime.md#invocation-interface", action: { kind: "step", position: 1 }, assertion: { kind: "invocation", actor: "first-attempt", fact: "outcome", equals: "failed" } },
      { feature: "distinct-retry", contract: "docs/views/execution-inspector.md#timeline-model", action: { kind: "gate", gate: "retry", command: "retry_invocation" }, assertion: { kind: "invocation", actor: "retry-attempt", fact: "attempts", equals: 2 } },
      { feature: "limited-not-success", contract: "docs/rlm-runtime.md#recursive-limits", action: { kind: "step", position: 7 }, assertion: { kind: "invocation", actor: "limited-child", fact: "outcome", equals: "limited" } },
      { feature: "unknown-not-zero", contract: "docs/views/run-workspace.md#usage-meter", action: { kind: "gate", gate: "inspect-unknown-usage", command: "inspect_usage" }, assertion: { kind: "invocation", actor: "limited-child", fact: "usage_known", equals: false } },
      { feature: "acknowledged-stop", contract: "docs/run-lifecycle.md#stopping", action: { kind: "gate", gate: "cancel-main", command: "stop" }, assertion: { kind: "execution", actor: "main", fact: "state", equals: "stopped" } },
    ],
  },
  {
    id: "probe-reuse", title: "A useful finding across several days",
    description: "A report, normalized tags, reading, adoption and supplementary work retain separate evidence.",
    actors: [main],
    steps: [
      say("main", "The earlier finding is relevant, with a premise that needs checking."),
      gate("publish-probe"), gate("read-probe"), gate("adopt-probe"),
      { kind: "advance_time", to: "2026-01-03T01:00:00.000Z" },
      gate("adopt-next-day"), gate("correct-tags"), gate("supplement"), done("main"),
    ],
    claims: [
      { feature: "read-is-not-adoption", contract: "docs/views/probe-workspace.md#calendar", action: { kind: "gate", gate: "read-probe", command: "read_probe" }, assertion: { kind: "probe", fixture: "prior-finding", fact: "adoptions", equals: 0 } },
      { feature: "explicit-adoption", contract: "docs/probe-retrieval.md#adoption-records", action: { kind: "gate", gate: "adopt-probe", command: "adopt_probe" }, assertion: { kind: "probe", fixture: "prior-finding", fact: "adoptions", equals: 1 } },
      { feature: "calendar-reuse", contract: "docs/views/probe-workspace.md#calendar", action: { kind: "gate", gate: "adopt-next-day", command: "adopt_probe" }, assertion: { kind: "probe", fixture: "prior-finding", fact: "adoption_days", equals: ["2026-01-02", "2026-01-03"] } },
      { feature: "normalized-tag-correction", contract: "docs/probe-retrieval.md#probe-tags", action: { kind: "gate", gate: "correct-tags", command: "set_probe_tags" }, assertion: { kind: "probe", fixture: "prior-finding", fact: "tags", equals: ["planning", "evidence"] } },
      { feature: "supplement-reuse", contract: "docs/probe-retrieval.md#reuse-decision-harness", action: { kind: "gate", gate: "supplement", command: "supplement_probe" }, assertion: { kind: "probe", fixture: "prior-finding", fact: "supplement", equals: true } },
    ],
  },
  {
    id: "memory-and-editor", title: "Shared knowledge, independent drafts",
    description: "Links, subscriptions and a competing edit expose a conflict without losing the draft.",
    actors: [main, { key: "conversation", role: "fork", sourceKey: "main", scopeFixture: "read-write" }],
    steps: [
      say("main", "The shared note links to a relevant section."), gate("subscribe-memory"), gate("edit-memory"),
      gate("competing-edit"), gate("save-conflict"), gate("inspect-shared-memory", "conversation"), done("main"), done("conversation"),
    ],
    claims: [
      { feature: "memory-subscription", contract: "docs/views/memory-workspace.md#subscriptions", action: { kind: "gate", gate: "subscribe-memory", command: "subscribe_memory" }, assertion: { kind: "memory", fixture: "shared-note", fact: "subscription", equals: true } },
      { feature: "revision-checked-edit", contract: "docs/views/workspace-editor.md#save-and-conflict", action: { kind: "gate", gate: "competing-edit", command: "replace_text" }, assertion: { kind: "memory", fixture: "shared-note", fact: "revision_changed", equals: true } },
      { feature: "retained-conflicting-draft", contract: "docs/views/workspace-editor.md#save-and-conflict", action: { kind: "gate", gate: "save-conflict", command: "replace_text" }, assertion: { kind: "workspace", fixture: "note-editor", fact: "draft_retained", equals: true } },
      { feature: "fork-shares-memory", contract: "docs/memory.md#transactional-writes", action: { kind: "gate", gate: "inspect-shared-memory", command: "read_memory" }, assertion: { kind: "memory", fixture: "shared-note", fact: "shared_repository", equals: true } },
    ],
  },
  {
    id: "workspace-continuity", title: "Read, arrange, leave, return",
    description: "Duplicate views, tiling, a report and an unsent draft survive restoration without replaying a command.",
    actors: [main],
    steps: [
      say("main", "The report is ready for a separate reading surface."), gate("duplicate-view"), gate("tile-view"),
      gate("promote-report"), gate("leave-draft"), gate("restore-workspace"), done("main"),
    ],
    claims: [
      { feature: "duplicate-resource-views", contract: "docs/app-workspace.md#view-identity-and-navigation", action: { kind: "gate", gate: "duplicate-view", command: "duplicate_page" }, assertion: { kind: "workspace", fixture: "run-page", fact: "independent_views", equals: true } },
      { feature: "tiled-layout-restore", contract: "docs/app-workspace.md#restore-and-concurrent-windows", action: { kind: "gate", gate: "restore-workspace", command: "restore_workspace" }, assertion: { kind: "workspace", fixture: "reading-layout", fact: "layout_restored", equals: true } },
      { feature: "modal-to-tab", contract: "docs/app-experience.md#navigation-model", action: { kind: "gate", gate: "promote-report", command: "open_in_tab" }, assertion: { kind: "workspace", fixture: "comparison-report", fact: "report_tab", equals: true } },
      { feature: "restore-does-not-replay", contract: "docs/app-workspace.md#restore-and-concurrent-windows", action: { kind: "gate", gate: "restore-workspace", command: "restore_workspace" }, assertion: { kind: "workspace", fixture: "unsent-turn", fact: "action_count", equals: 0 } },
    ],
  },
  {
    id: "transport-and-access", title: "The link is not the execution",
    description: "Real transport faults and policy changes test reconciliation, catch-up and protected-cache removal.",
    actors: [main],
    steps: [
      gate("accept-and-disconnect"), say("main", "The accepted work continues while the viewer is detached."),
      gate("reconnect-valid"), gate("reconnect-expired"), gate("revoke-access"), done("main"),
    ],
    claims: [
      { feature: "accepted-request-reconciliation", contract: "docs/host-connection-protocol.md#http-surface", action: { kind: "gate", gate: "accept-and-disconnect", command: "disconnect_after_acceptance" }, assertion: { kind: "transport", fact: "durable_request_count", equals: 1 } },
      { feature: "valid-cursor-replay", contract: "docs/host-connection-protocol.md#observation-frames", action: { kind: "gate", gate: "reconnect-valid", command: "reconnect_valid_cursor" }, assertion: { kind: "transport", fact: "catch_up", equals: "replay" } },
      { feature: "expired-cursor-reset", contract: "docs/host-connection-protocol.md#observation-frames", action: { kind: "gate", gate: "reconnect-expired", command: "reconnect_expired_cursor" }, assertion: { kind: "transport", fact: "catch_up", equals: "reset_then_snapshot" } },
      { feature: "revocation-clears-previews", contract: "docs/host-connection-protocol.md#observation-frames", action: { kind: "gate", gate: "revoke-access", command: "revoke_policy" }, assertion: { kind: "transport", fact: "protected_preview_cleared", equals: true } },
    ],
  },
  {
    id: "scale-and-mixed-text", title: "Dense work and mixed scripts",
    description: "Long labels, missing time and Unicode search keep their original evidence instead of fabricated defaults.",
    actors: [main, ...Array.from({ length: 24 }, (_, index) => child(`branch-${index + 1}`))],
    steps: [
      say("main", "Compare a deliberately long research label without hiding its unresolved boundary or changing its record identity."),
      ...Array.from({ length: 24 }, (_, index) => say(`branch-${index + 1}`, `Independent fixture branch ${index + 1} has a bounded observation.`)),
      gate("inspect-dense-tree"), gate("search-short-cjk"), gate("search-unicode"), gate("inspect-missing-time"), done("main"),
    ],
    claims: [
      { feature: "dense-timeline-selection", contract: "docs/views/execution-inspector.md#timeline-model", action: { kind: "gate", gate: "inspect-dense-tree", command: "select_execution" }, assertion: { kind: "timeline", fact: "selected_actor", equals: "branch-24" } },
      { feature: "two-character-search", contract: "docs/views/global-search.md#ngram-storage", action: { kind: "gate", gate: "search-short-cjk", command: "search" }, assertion: { kind: "search", query: "计划", includesFixture: "mixed-script-note" } },
      { feature: "unicode-search", contract: "docs/views/global-search.md#ngram-storage", action: { kind: "gate", gate: "search-unicode", command: "search" }, assertion: { kind: "search", query: "café", includesFixture: "mixed-script-note" } },
      { feature: "unknown-time-fallback", contract: "docs/views/execution-inspector.md#timeline-model", action: { kind: "gate", gate: "inspect-missing-time", command: "inspect_unknown_time" }, assertion: { kind: "timeline", fact: "unknown_time_preserved", equals: true } },
    ],
  },
];

export function validateScenarioPack(pack: ScenarioPack): void {
  const features = requiredFeatures[pack.program.id];
  if (features === undefined) throw new ScenarioError("scenario_unknown_pack");
  for (const feature of [...pack.program.covers, ...pack.claims.map((claim) => claim.feature)]) {
    if (!features.includes(feature)) throw new ScenarioError("scenario_unknown_feature");
  }
  for (const feature of features) {
    if (!pack.program.covers.includes(feature) || !pack.claims.some((claim) => claim.feature === feature)) {
      throw new ScenarioError("scenario_missing_feature");
    }
  }
  for (const claim of pack.claims) {
    const action = claim.action;
    if (action.kind === "step") {
      if (!Number.isSafeInteger(action.position) || action.position < 0 || action.position >= pack.program.steps.length) {
        throw new ScenarioError("scenario_unreachable_action");
      }
    } else if (!action.command.trim() || !pack.program.steps.some((step) => step.kind === "await_input" && step.gate === action.gate)) {
      throw new ScenarioError("scenario_unreachable_action");
    }
  }
}

export function listScenarioPacks(): { id: string; title: string; description: string }[] {
  return templates.map(({ id, title, description }) => ({ id, title, description }));
}

/** Descriptions are designed checks, never evidence that a product feature passed. */
/**
 * The contract a claim's assertion needs in order to be evaluated.
 *
 * An assertion the kernel can observe — an execution's state, an invocation's
 * parent — is checked against the recorded facts. Everything else needs a
 * module this build does not have, so the pack reports it as unsupported
 * rather than letting the claim pass unexamined.
 */
const CONTRACT_OF_ASSERTION: Partial<Record<ScenarioAssertion["kind"], string>> = {
  probe: "docs/probe-retrieval.md",
  memory: "docs/memory.md",
  workspace: "docs/app-workspace.md",
  transport: "docs/host-connection-protocol.md",
  search: "docs/views/global-search.md",
  timeline: "docs/views/execution-inspector.md",
};

/**
 * The execution and invocation facts this build records.
 *
 * A claim naming a fact outside these sets is unsupported even though its
 * assertion kind is one the kernel can partly observe: `direction` and
 * `source_unchanged` are asserted by the daily pack, and no module records
 * either.
 */
const OBSERVABLE_FACTS: Readonly<Record<string, ReadonlySet<string>>> = {
  execution: new Set(["state"]),
  invocation: new Set(["parent", "outcome", "attempts"]),
};

export function loadScenarioPack(id: string, options: { seed: string }): ScenarioPack {
  const template = templates.find((candidate) => candidate.id === id);
  if (template === undefined) throw new ScenarioError("scenario_unknown_pack");
  const { title, description, actors, steps, claims } = structuredClone(template);
  const pack: ScenarioPack = {
    title, description,
    program: {
      id, seed: options.seed, epoch: "2026-01-02T09:00:00.000Z", timeZone: "Asia/Shanghai",
      actors, initialDataRef: `fixture://${id}`, steps, covers: [...requiredFeatures[id]!],
    },
    claims,
    unsupported: claims.flatMap((claim) => {
      const assertion = claim.assertion;
      const needs = CONTRACT_OF_ASSERTION[assertion.kind];
      if (needs !== undefined) return [{ feature: claim.feature, needs }];
      // An assertion kind the kernel can partly observe still names a fact it
      // may not record; a claim about such a fact is unsupported, not coverage.
      const observable = OBSERVABLE_FACTS[assertion.kind];
      if (observable === undefined) return [{ feature: claim.feature, needs: claim.contract }];
      const fact = "fact" in assertion ? assertion.fact : undefined;
      if (fact !== undefined && !observable.has(fact)) {
        return [{ feature: claim.feature, needs: claim.contract }];
      }
      return [];
    }),
  };
  validateScenarioPack(pack);
  return pack;
}
