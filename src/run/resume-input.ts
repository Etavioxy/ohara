/**
 * The ordinary input a resumed generation is started with.
 *
 * `docs/run-lifecycle.md` §Checkpoints: "The host restarts from the safe anchor and supplies
 * the context manifest and persisted child outcomes as ordinary input, without inventing
 * tool-use/result pairs." §Session-branch construction states the same requirement from the
 * other side: "It does not replay past external commands, inject an orphaned tool result or
 * describe checkpoint administration to the Agent."
 *
 * So this module produces prose, not frames. What it writes is the recorded facts a new
 * session needs in order to continue work: the references the context manifest groups, each
 * child's recorded outcome or its unresolved state, the goal position, and the fact that the
 * session is continuing rather than starting. What it does not write is equally load-bearing
 * — no tool-call structure, no shell line, and no word about checkpoints, because the first
 * two would describe a conversation this native file does not contain and the third would
 * expose machinery that `concepts.md §3a` keeps invisible to the agent.
 *
 * The input is derived from the continuation record alone. It reads no clock and no file, so
 * the same checkpoint produces the same input.
 */
import type { ContextManifest } from "./continuation-state.js";

/** One invocation the checkpoint's continuation resolves, as it was recorded. */
export interface ContinuationCall {
  invocationId: string;
  childExecutionId: string;
  depth: number;
  state: string;
  parentToolCallId: string;
  /** The result the child published, when it settled with one. */
  resultRef?: string;
}

/**
 * The facts a continuation resolves.
 *
 * This is the payload `publishContinuationState` writes; it is declared here so the reader
 * and the writer are checked against one shape rather than two that happen to agree.
 */
export interface ContinuationState {
  executionId: string;
  generation: string;
  calls: ContinuationCall[];
  /** The invocation identifiers whose work has no settled outcome. */
  unresolved: string[];
  goal?: { roundsConsumed: number; roundCeiling: number };
  orchestration: { id: string; conditionJson: string; state: string }[];
  inbox: {
    id: string;
    kind: string;
    state: string;
    payloadRef: string;
    sourceRefs: string[];
    derivedFrom?: string[];
  }[];
  contextManifest: ContextManifest;
}

/** The lines under one heading, or nothing when the group is empty. */
function section(title: string, lines: readonly string[]): string[] {
  return lines.length === 0 ? [] : [title, ...lines.map((line) => `- ${line}`)];
}

/** One child's line: its recorded outcome, or that it has none. */
function callLine(call: ContinuationCall, unresolved: ReadonlySet<string>): string {
  const what = `Child execution ${call.childExecutionId} at depth ${call.depth}`;
  if (call.resultRef !== undefined) return `${what} returned ${call.resultRef}.`;
  if (unresolved.has(call.invocationId)) return `${what} is unresolved: no settled result was recorded.`;
  // A call the store reports as settled without a result settled on an empty answer. Saying
  // so is not the same as saying it returned nothing useful, and the difference is what a
  // reader needs in order to decide whether to ask again.
  return `${what} settled without publishing a result.`;
}

/**
 * The prompt a resumed generation receives.
 *
 * It opens by saying the session continues: a branch that was announced only by its content
 * would read as a fresh task, and the model would start the work again.
 */
export function composeResumeInput(state: ContinuationState): string {
  const unresolved = new Set(state.unresolved);
  const lines: string[] = [
    "Continue the work this session was doing. Do not repeat steps whose outcome is recorded below.",
  ];

  const calls = state.calls.map((call) => callLine(call, unresolved));
  const tasks = section("Tasks this work belongs to:", state.contextManifest.tasks);
  const findings = section("Findings recorded so far:", state.contextManifest.findings);
  const sources = section("Material those findings rest on:", state.contextManifest.sources);

  const recorded: string[] = [...calls, ...tasks, ...findings, ...sources];
  if (recorded.length === 0) {
    // An initial-position continuation carries nothing. An empty body would reach the model
    // as no instruction at all rather than as an empty record, so the absence is stated.
    lines.push("No recorded calls, findings or source material were carried by this continuation.");
  } else {
    lines.push(...recorded);
  }

  if (state.goal !== undefined) {
    lines.push(
      `Goal rounds already spent: ${state.goal.roundsConsumed} of ${state.goal.roundCeiling}.`,
    );
  }

  const pendingDeliveries = state.orchestration.filter((entry) => entry.state === "pending");
  if (pendingDeliveries.length > 0) {
    // Named by identity rather than by condition: the condition is a recorded predicate, and
    // restating it here would be a second statement of when the delivery is due.
    lines.push(`Scheduled deliveries still waiting: ${pendingDeliveries.map((entry) => entry.id).join(", ")}.`);
  }

  return `${lines.join("\n")}\n`;
}
