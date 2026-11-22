/**
 * The sidebar's session list, assembled from the two places a session's facts live.
 *
 * `docs/app-experience.md` §Navigation: "The session list offers **Archive** on a session and an
 * **Archived Sessions** entry for finding and restoring archived items. The default list and Home's
 * recent session list omit archived entries."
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

/** The parts of an execution row the list needs. */
export interface ListedExecution {
  id: string;
  role: string;
  state: string;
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
}

export interface SessionList {
  /** The sessions visible in the default list, in projection order. */
  default: SessionListRow[];
  /** The sessions in Archived Sessions, in projection order. */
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

  const rows = input.executions.map((execution) => ({
    hostId: input.hostId,
    executionId: execution.id,
    name: names.get(execution.id) ?? unnamedSessionLabel(execution),
    state: execution.state,
    role: execution.role,
  }));

  return {
    default: rows.filter((row) => !archivedKeys.has(row.executionId)),
    archived: rows.filter((row) => archivedKeys.has(row.executionId)),
  };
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
