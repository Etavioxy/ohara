/**
 * The ordinary input a resumed generation is started with.
 *
 * `docs/run-lifecycle.md` §Checkpoints: "The host restarts from the safe anchor and supplies
 * the context manifest and persisted child outcomes as ordinary input, without inventing
 * tool-use/result pairs." §Session-branch construction states the same requirement from the
 * other side: "It does not replay past external commands, inject an orphaned tool result or
 * describe checkpoint administration to the Agent."
 *
 * So this module produces prose, not frames, and it takes *outcomes* rather than references:
 * `resolvedResults` is what the caller read back out of the records the continuation names.
 * The distinction is the whole point of the contract sentence — a reference is a locator a
 * reader could resolve, and handing it to the model as the child's contribution would say
 * that an answer exists somewhere the model cannot look. Resolving them is therefore the
 * caller's job, which is where an unreadable result becomes a refusal rather than a thinner
 * prompt here.
 *
 * What it does not write is equally load-bearing: no tool-call structure, no shell line, and
 * no word about checkpoints, because the first two would describe a conversation this native
 * file does not contain and the third would expose machinery `concepts.md §3a` keeps
 * invisible to the agent.
 *
 * The input is derived from the continuation record and the results read from it. It reads
 * no clock and no file, so the same checkpoint produces the same input.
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
 * One child's result, read back out of the record its invocation row names.
 *
 * The fields are the runtime's own `InvocationResult`, restated here as the subset the
 * composer writes. It is a subset rather than an alias because the composer must not depend
 * on the runtime module, and every field it does take is copied, not asserted through.
 */
export interface ResolvedChildResult {
  invocationId: string;
  childExecutionId: string;
  outcome: "completed" | "limited" | "cancelled" | "failed";
  reportRef?: string;
  supportedFindingRefs: string[];
  unresolvedQuestions: string[];
  error?: { code: string; message: string };
}

/**
 * The facts a continuation resolves.
 *
 * This is the payload `publishContinuationState` writes, and the writer annotates its object
 * with this type so a field the reader needs cannot go missing from the producer without the
 * compiler saying so.
 */
export interface ContinuationState {
  executionId: string;
  generation: string;
  calls: ContinuationCall[];
  /** The invocation identifiers whose work has no settled outcome. */
  unresolved: string[];
  /**
   * Invocations whose child never launched.
   *
   * The store keeps the reservation so a restart can reconcile it rather than start a second
   * child; such a row has no child execution to name, so it is carried here instead of being
   * given an invented identity or dropped silently.
   */
  unlaunched: { invocationId: string; requestId: string; state: string }[];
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

/** What the composer is given: the record's facts plus the results read out of it. */
export interface ResumeFacts extends ContinuationState {
  resolvedResults: readonly ResolvedChildResult[];
}

/** The lines under one heading, or nothing when the group is empty. */
function section(title: string, lines: readonly string[]): string[] {
  return lines.length === 0 ? [] : [title, ...lines.map((line) => `- ${line}`)];
}

/** One child's line: its recorded outcome, or that it has none. */
function callLine(
  call: ContinuationCall,
  unresolved: ReadonlySet<string>,
  results: ReadonlyMap<string, ResolvedChildResult>,
): string {
  // The pending-call descriptor: `docs/run-lifecycle.md:150` supplies "pending-call
  // descriptors as ordinary input", and a descriptor that named neither the invocation nor
  // the tool call it answers could not be related to the call the model made.
  const what = `Invocation ${call.invocationId} (answering ${call.parentToolCallId}) `
    + `for child execution ${call.childExecutionId} at depth ${call.depth}`;
  const result = results.get(call.invocationId);
  if (result !== undefined) {
    const produced = result.reportRef === undefined ? "" : ` It produced ${result.reportRef}.`;
    const gaps = result.unresolvedQuestions.length === 0
      ? ""
      : ` It left unresolved: ${result.unresolvedQuestions.join("; ")}.`;
    const failure = result.error === undefined ? "" : ` It reported ${result.error.code}: ${result.error.message}.`;
    return `${what} finished as ${result.outcome}.${produced}${gaps}${failure}`;
  }
  if (unresolved.has(call.invocationId)) return `${what} is unresolved: no settled result was recorded.`;
  // A call the store reports as settled without a resolvable result settled on an empty
  // answer. Saying so is not the same as saying it returned nothing useful, and the
  // difference is what a reader needs in order to decide whether to ask again.
  return `${what} settled without a readable result.`;
}

/**
 * The prompt a resumed generation receives.
 *
 * It opens by saying the session continues: a branch announced only by its content would
 * read as a fresh task, and the model would start the work again.
 */
export function composeResumeInput(state: ResumeFacts): string {
  const unresolved = new Set(state.unresolved);
  const results = new Map(state.resolvedResults.map((result) => [result.invocationId, result]));
  const lines: string[] = [
    "Continue the work this session was doing. Do not repeat steps whose outcome is recorded below.",
  ];

  const calls = state.calls.map((call) => callLine(call, unresolved, results));
  // A reservation whose child never started is not a call with a result: it is work that was
  // promised and never began.
  const unlaunched = state.unlaunched.map((entry) =>
    `Invocation ${entry.invocationId} (request ${entry.requestId}) was recorded as ${entry.state} and never launched.`
  );
  const tasks = section("Tasks this work belongs to:", state.contextManifest.tasks);
  const findings = section("Findings recorded so far:", state.contextManifest.findings);
  const sources = section("Material those findings rest on:", state.contextManifest.sources);
  // Deliveries the parent accepted but never took: `docs/run-lifecycle.md:140` lists the
  // inbox among what a continuation resolves, and a resumed generation that could not see
  // them would leave work the user was told had been accepted.
  const inbox = section(
    "Accepted deliveries not yet taken:",
    state.inbox
      .filter((entry) => entry.state !== "delivered")
      .map((entry) => `${entry.id} (${entry.kind}, ${entry.state}) from ${entry.payloadRef}`),
  );

  const recorded: string[] = [...calls, ...unlaunched, ...inbox, ...tasks, ...findings, ...sources];
  if (recorded.length === 0) {
    // An initial-position continuation carries nothing. An empty body would reach the model
    // as no instruction at all rather than as an empty record, so the absence is stated.
    lines.push("No recorded calls, launches, deliveries, findings or source material were carried by this continuation.");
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

/** Reports whether a value is an array of strings. */
function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

/**
 * The continuation a published payload records, or `undefined` when it is not one.
 *
 * The payload crosses a record boundary: it was written by this process and read back from
 * storage, possibly after a restart, so a field the composer needs can be absent through a
 * version skew rather than a programming error. Every field is therefore checked and the
 * value is constructed field by field — an assertion here would stand in for exactly the
 * check that makes a resume safe, and a cast would let a shape the writer never produced
 * reach the prompt.
 */
export function readContinuationState(value: unknown): ContinuationState | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as {
    executionId?: unknown;
    generation?: unknown;
    calls?: unknown;
    unresolved?: unknown;
    unlaunched?: unknown;
    goal?: unknown;
    orchestration?: unknown;
    inbox?: unknown;
    contextManifest?: unknown;
  };
  if (typeof candidate.executionId !== "string" || typeof candidate.generation !== "string") return undefined;
  if (!isStringArray(candidate.unresolved)) return undefined;

  const calls = readCalls(candidate.calls);
  if (calls === undefined) return undefined;
  const unlaunched = readUnlaunched(candidate.unlaunched);
  if (unlaunched === undefined) return undefined;
  const orchestration = readOrchestration(candidate.orchestration);
  if (orchestration === undefined) return undefined;
  const inbox = readInbox(candidate.inbox);
  if (inbox === undefined) return undefined;
  const contextManifest = readManifest(candidate.contextManifest);
  if (contextManifest === undefined) return undefined;
  const goal = readGoal(candidate.goal);
  if (goal === false) return undefined;

  return {
    executionId: candidate.executionId,
    generation: candidate.generation,
    calls,
    unresolved: [...candidate.unresolved],
    unlaunched,
    orchestration,
    inbox,
    contextManifest,
    ...(goal === undefined ? {} : { goal }),
  };
}

function readCalls(value: unknown): ContinuationCall[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const calls: ContinuationCall[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) return undefined;
    const call = entry as {
      invocationId?: unknown;
      childExecutionId?: unknown;
      depth?: unknown;
      state?: unknown;
      parentToolCallId?: unknown;
      resultRef?: unknown;
    };
    if (typeof call.invocationId !== "string" || typeof call.childExecutionId !== "string") return undefined;
    if (typeof call.depth !== "number" || typeof call.state !== "string") return undefined;
    if (typeof call.parentToolCallId !== "string") return undefined;
    if (call.resultRef !== undefined && typeof call.resultRef !== "string") return undefined;
    calls.push({
      invocationId: call.invocationId,
      childExecutionId: call.childExecutionId,
      depth: call.depth,
      state: call.state,
      parentToolCallId: call.parentToolCallId,
      ...(call.resultRef === undefined ? {} : { resultRef: call.resultRef }),
    });
  }
  return calls;
}

function readUnlaunched(value: unknown): ContinuationState["unlaunched"] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries: ContinuationState["unlaunched"] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) return undefined;
    const row = entry as { invocationId?: unknown; requestId?: unknown; state?: unknown };
    if (typeof row.invocationId !== "string" || typeof row.requestId !== "string") return undefined;
    if (typeof row.state !== "string") return undefined;
    entries.push({ invocationId: row.invocationId, requestId: row.requestId, state: row.state });
  }
  return entries;
}

function readOrchestration(value: unknown): ContinuationState["orchestration"] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries: ContinuationState["orchestration"] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) return undefined;
    const row = entry as { id?: unknown; conditionJson?: unknown; state?: unknown };
    if (typeof row.id !== "string" || typeof row.conditionJson !== "string" || typeof row.state !== "string") {
      return undefined;
    }
    entries.push({ id: row.id, conditionJson: row.conditionJson, state: row.state });
  }
  return entries;
}

function readInbox(value: unknown): ContinuationState["inbox"] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries: ContinuationState["inbox"] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) return undefined;
    const row = entry as {
      id?: unknown;
      kind?: unknown;
      state?: unknown;
      payloadRef?: unknown;
      sourceRefs?: unknown;
      derivedFrom?: unknown;
    };
    if (typeof row.id !== "string" || typeof row.kind !== "string") return undefined;
    if (typeof row.state !== "string" || typeof row.payloadRef !== "string") return undefined;
    if (!isStringArray(row.sourceRefs)) return undefined;
    if (row.derivedFrom !== undefined && !isStringArray(row.derivedFrom)) return undefined;
    entries.push({
      id: row.id,
      kind: row.kind,
      state: row.state,
      payloadRef: row.payloadRef,
      sourceRefs: [...row.sourceRefs],
      ...(row.derivedFrom === undefined ? {} : { derivedFrom: [...row.derivedFrom] }),
    });
  }
  return entries;
}

function readManifest(value: unknown): ContextManifest | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const manifest = value as { tasks?: unknown; findings?: unknown; sources?: unknown };
  if (!isStringArray(manifest.tasks) || !isStringArray(manifest.findings) || !isStringArray(manifest.sources)) {
    return undefined;
  }
  return { tasks: [...manifest.tasks], findings: [...manifest.findings], sources: [...manifest.sources] };
}

/** The goal position, `undefined` when absent, or `false` when malformed. */
function readGoal(value: unknown): ContinuationState["goal"] | false | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null) return false;
  const goal = value as { roundsConsumed?: unknown; roundCeiling?: unknown };
  if (typeof goal.roundsConsumed !== "number" || typeof goal.roundCeiling !== "number") return false;
  return { roundsConsumed: goal.roundsConsumed, roundCeiling: goal.roundCeiling };
}
