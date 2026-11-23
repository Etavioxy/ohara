/**
 * The sidebar's session list, assembled from the places a session's facts live.
 *
 * `docs/app-experience.md` §Sidebar: "**Index** groups: it starts with a page of recent unarchived
 * sessions... Sort sessions by start time descending with stable identity as the tie-breaker.
 * Execution state is a row label, not a sort key. Forks and Chats nest under their actual source
 * Run."
 *
 * It is a combination rather than a store. The sessions come from the execution projection the
 * observation socket already carries; the archive flag comes from the workspace's own
 * `sessionArchive`. `docs/run-lifecycle.md` §Session naming and archive is what makes that split
 * correct: archiving "write[s] no host record", so the flag is the device's, while the sessions are
 * the host's.
 *
 * Nothing here mutates. Archiving is an intent the workspace applies, and
 * "Archiving an open session leaves its tabs open" — a list that reached into the views would be
 * the one thing the operation must not do.
 */

/**
 * What kind of session a row is, as the sidebar names it.
 *
 * `chat` is not a role: `docs/run-lifecycle.md` §Fork makes a released Fork "conversation" without
 * creating "no Chat execution role, persistence type or parallel runtime". So it is a reading of a
 * Fork's recorded direction, decided here once rather than guessed at each call site.
 */
export type SessionKind = "run" | "fork" | "chat";

/** The parts of an execution row the list needs. */
export interface ListedExecution {
  id: string;
  role: string;
  state: string;
  /** The execution this one branched from, when it did. */
  parentId?: string;
  /**
   * The direction a Fork was started with.
   *
   * Absent on a Run, and on a Fork whose row predates the column — `docs/run-lifecycle.md` §Fork
   * direction on the record makes that absence mean unknown rather than either direction, so an
   * undirected Fork reads as `fork` and never as `chat`.
   */
  direction?: "retain_task" | "release_task";
  /** When the host accepted the execution; what an unnamed session is sorted and shown by. */
  startedAt?: string;
  /** The task the run opened with, shown beside the start for an unnamed session. */
  firstTaskSummary?: string;
}

/** The part of an archive row the list needs. */
export interface ArchivedSession {
  hostId: string;
  executionId: string;
  archived: boolean;
  displayName?: string;
}

export interface SessionListInput {
  hostId: string;
  executions: readonly ListedExecution[];
  archive: readonly ArchivedSession[];
}

export interface SessionListRow {
  hostId: string;
  executionId: string;
  /** What the row shows: the user's name for it, or a placeholder derived from the session. */
  name: string;
  state: string;
  role: string;
  kind: SessionKind;
  /**
   * Whether this device keeps the session out of the default list.
   *
   * Carried on the row rather than recomputed by each consumer, because every list that shows a
   * session row has to offer the opposite action: a row in Archived Sessions restores, and one in the
   * default list archives. A derivation that read the flag from the list it happened to be building
   * would offer `Archive` on a session that is already archived.
   */
  archived: boolean;
  /** The execution this row nests under, when it did. */
  parentId?: string;
  startedAt?: string;
  /** The task the run opened with, which Find a session searches but the row does not always show. */
  firstTaskSummary?: string;
}

export interface SessionList {
  /** The sessions visible in the default list, newest first. */
  default: SessionListRow[];
  /** The sessions in Archived Sessions, newest first. */
  archived: SessionListRow[];
}

/**
 * Builds both lists from one projection and one archive.
 *
 * An archive row naming a session this host has not projected is ignored. The archive outlives a
 * host's records — it is device state — so a stale row is expected, and honouring it would put a
 * session in Archived Sessions that no execution could open.
 *
 * A row for another host is ignored for the same reason `WorkspaceSessionKey` is a pair: two hosts
 * can issue the same execution id, and one host's archive must not hide another's session.
 */
export function sessionListOf(input: SessionListInput): SessionList {
  const archivedKeys = new Set(
    input.archive
      .filter((entry) => entry.hostId === input.hostId && entry.archived)
      .map((entry) => entry.executionId),
  );
  const names = new Map(
    input.archive
      .filter((entry) => entry.hostId === input.hostId && entry.displayName !== undefined)
      .map((entry) => [entry.executionId, entry.displayName!]),
  );

  const rows = input.executions
    .map((execution) => ({
      hostId: input.hostId,
      executionId: execution.id,
      name: names.get(execution.id) ?? unnamedSessionLabel(execution),
      state: execution.state,
      role: execution.role,
      kind: sessionKindOf(execution),
      archived: archivedKeys.has(execution.id),
      ...(execution.parentId === undefined ? {} : { parentId: execution.parentId }),
      ...(execution.startedAt === undefined ? {} : { startedAt: execution.startedAt }),
      ...(execution.firstTaskSummary === undefined ? {} : { firstTaskSummary: execution.firstTaskSummary }),
    }))
    .sort(compareSessionRows);

  return {
    default: rows.filter((row) => !row.archived),
    archived: rows.filter((row) => row.archived),
  };
}

/**
 * Orders two rows the way the list shows them.
 *
 * `docs/app-experience.md` §Sidebar asks for start time descending with "stable identity as the
 * tie-breaker", and `docs/run-lifecycle.md` §Session listing repeats both. The identity break is not
 * cosmetic: two executions can be accepted in the same millisecond, and an order that fell back to
 * insertion would reorder the list whenever the projection arrived differently.
 *
 * A row without a start time sorts last. Its position is unknown, and putting it first would present
 * the oldest sessions as the newest.
 */
export function compareSessionRows(left: SessionListRow, right: SessionListRow): number {
  const leftStart = left.startedAt === undefined ? undefined : Date.parse(left.startedAt);
  const rightStart = right.startedAt === undefined ? undefined : Date.parse(right.startedAt);
  if (leftStart !== rightStart) {
    if (leftStart === undefined) return 1;
    if (rightStart === undefined) return -1;
    return rightStart - leftStart;
  }
  return left.executionId < right.executionId ? -1 : left.executionId > right.executionId ? 1 : 0;
}

/** What a row is, read from its role and its recorded Fork direction. */
export function sessionKindOf(execution: Pick<ListedExecution, "role" | "direction">): SessionKind {
  if (execution.role !== "fork") return "run";
  // `run-lifecycle` §Fork direction on the record: a released Fork is the one the App presents as
  // conversation. A retaining Fork, and one whose direction is unknown, is still a Fork.
  return execution.direction === "release_task" ? "chat" : "fork";
}

/**
 * What an unnamed session is called.
 *
 * `docs/run-lifecycle.md` §Session naming and archive: "An unnamed session is displayed by its
 * start time and first task summary." Both, in that order, because either alone is ambiguous —
 * several runs can open with the same task, and several can start in the same minute.
 *
 * The identity is not a fallback. It is an opaque UUID that changes every run, so a list showing
 * it is both unreadable and unstable: two runs of the same scenario produce different rows.
 *
 * A row written before the columns existed has neither fact. The label says so rather than
 * inventing one, and the identity stays on the row for the reader who needs to identify it.
 */
function unnamedSessionLabel(execution: ListedExecution): string {
  const when = execution.startedAt;
  const task = execution.firstTaskSummary?.trim();
  if (when === undefined && task === undefined) return "Unnamed session";
  if (task === undefined) return when!;
  if (when === undefined) return task;
  return `${when} · ${task}`;
}

/**
 * One group of Index rows: a source Run and the Forks and Chats that nest under it.
 *
 * `docs/app-workspace.md` §Workspace sidebar types this as `WorkspaceSessionGroup`: `source` is the
 * Run's own entry, or a label alone when the source is readable but outside the current page — a
 * heading that opens nothing, because restoring a closed or archived session from a heading is not
 * something the reader asked for.
 */
export interface SessionGroup {
  /** The source execution identity; the group's identity in the DOM and in expansion state. */
  id: string;
  source: SessionListRow | { label: string };
  /** The Forks and Chats that nest here, newest first. */
  forks: SessionListRow[];
}

/**
 * Groups Index rows under their source Run.
 *
 * `docs/app-experience.md` §Sidebar: "Forks and Chats nest under their actual source Run. If the
 * source is readable but outside the current list, show a non-opening source heading... if the
 * source is unreadable, show the authorized Fork or Chat independently without disclosing the
 * source. A newly displayed group is placed by the source Run's start time if the Run has its own
 * row, and otherwise by the newest included session."
 *
 * `earlierSessions` is the pages already loaded, which is how a source outside the current page can
 * still be named instead of reading as unreadable.
 *
 * A child execution is not a session of its own here: `docs/run-lifecycle.md` §Run Orchestration
 * makes a child an invocation of a Run, so it is not listed beside the Run that spawned it.
 */
export function groupSessions(
  rows: readonly SessionListRow[],
  earlierSessions: readonly SessionListRow[] = [],
  previousGroupIds: readonly string[] = [],
): SessionGroup[] {
  const byId = new Map(rows.map((row) => [row.executionId, row]));
  const grouped = new Map<string, SessionListRow[]>();
  const headings = new Map<string, { label: string; sessions: SessionListRow[] }>();

  for (const row of rows) {
    if (row.role === "main") continue;
    if (row.role === "child") continue;
    const parentId = row.parentId;
    if (parentId !== undefined && byId.has(parentId)) {
      // The source has its own row in this page, so the fork nests under it.
      const members = grouped.get(parentId) ?? [];
      members.push(row);
      grouped.set(parentId, members);
      continue;
    }
    // No source row in this page: one heading per source, whether the source is merely on an
    // earlier page or not readable at all. A fork must never be dropped for want of its source.
    const key = parentId ?? row.executionId;
    const heading = headings.get(key) ?? {
      label: parentId === undefined ? "Source not in this list" : sourceLabelOf(parentId, earlierSessions),
      sessions: [],
    };
    heading.sessions.push(row);
    headings.set(key, heading);
  }

  const groups: { group: SessionGroup; start: number }[] = [];
  for (const row of rows) {
    if (row.role !== "main") continue;
    groups.push({
      group: { id: row.executionId, source: row, forks: [...(grouped.get(row.executionId) ?? [])].sort(compareSessionRows) },
      start: startOf(row),
    });
  }
  for (const [id, heading] of headings) {
    // Placed by the newest session it holds, which is what a reader scanning by date expects of a
    // heading that names no start time of its own.
    groups.push({
      group: { id, source: { label: heading.label }, forks: [...heading.sessions].sort(compareSessionRows) },
      start: Math.max(...heading.sessions.map(startOf)),
    });
  }

  return groups
    .sort((left, right) => {
      // A group that was already on screen before this page keeps the position it held.
      // `docs/app-experience.md`: "If a continuation adds the original Run row to an existing
      // source-only group, keep that group's position for the current list." Re-sorting it to the
      // place its newly arrived Run would take would move rows the reader is looking at.
      const leftKept = previousGroupIds.indexOf(left.group.id);
      const rightKept = previousGroupIds.indexOf(right.group.id);
      if (leftKept !== -1 && rightKept !== -1) return leftKept - rightKept;
      if (leftKept !== -1) return -1;
      if (rightKept !== -1) return 1;
      return (right.start - left.start) || (left.group.id < right.group.id ? -1 : 1);
    })
    .map((entry) => entry.group);
}

/** A row's start as a sortable instant; a row without one sorts after every dated row. */
function startOf(row: SessionListRow): number {
  return row.startedAt === undefined ? Number.NEGATIVE_INFINITY : Date.parse(row.startedAt);
}

/**
 * What a source-only heading says.
 *
 * It names the source where this device can still name it, and says only that the source is not
 * listed where it cannot: `docs/app-experience.md` asks for the row to appear "without disclosing
 * the source" when the source is unreadable, and a heading that named an unreadable execution would
 * disclose exactly that.
 */
function sourceLabelOf(parentId: string, earlierSessions: readonly SessionListRow[]): string {
  const earlier = earlierSessions.find((candidate) => candidate.executionId === parentId);
  return earlier?.name ?? "Source not in this list";
}
