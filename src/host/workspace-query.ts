/**
 * The `runs` kind of `POST /api/query`.
 *
 * `docs/host-connection-protocol.md` §HTTP surface owns the envelope — `{queryId, kind, selection,
 * cursor?, pageSize}` in, `{queryId, snapshotRevision, items, nextCursor?, completeness}` out, with
 * cursors bound to principal, policy revision, host, kind and canonical selection — and
 * `docs/run-lifecycle.md` §Session listing owns the selection and the row fields. This module
 * implements both and nothing else: the other eight kinds answer `unsupported_query`.
 *
 * Three rules from those sections decide the shape here:
 *
 * - The selection is closed. A host that forwarded an unknown field to the store would accept
 *   whatever a client invented, and the contract says arbitrary SQL and executable predicates are
 *   rejected rather than interpreted.
 * - Authorization precedes pagination and projection. `docs/host-connection-protocol.md` §HTTP
 *   surface: "Query counts, facets and fragments are filtered before pagination or projection." A
 *   row this principal may not read must not consume a page slot, or the page it displaces is a
 *   row the reader could have seen.
 * - Archive membership is device state, not a selection field. The client removes rows it knows
 *   are archived; asking the host to filter them would make the host's list the device's list.
 */

import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { ExecutionRow, ExecutionStore } from "../storage/execution-store.js";

/** One row of the session list, which is what the sidebar sorts, groups and labels by. */
export interface SessionListRow {
  executionId: string;
  startedAt?: string;
  firstTaskSummary?: string;
  role: ExecutionRow["role"];
  parentId?: string;
  direction?: NonNullable<ExecutionRow["direction"]>;
}

export interface SessionSelection {
  hostIds: string[];
  startedAfter?: string;
  startedBefore?: string;
  roles?: ExecutionRow["role"][];
  direction?: NonNullable<ExecutionRow["direction"]>;
}

/**
 * What the query needs from the host beyond the rows themselves.
 *
 * Both answers belong to the host rather than to this module: the grant is a policy evaluated
 * against the execution's owner, and the fingerprint is the policy store's own. A query module
 * that evaluated policies itself would be a second answer to a question the store already answers.
 */
export interface SessionAccess {
  authorizeExecution(principalId: string, executionId: string): boolean;
  /** A fingerprint of the policy revisions a cursor is bound to. */
  policyRevision(): string;
}

export interface RunsQueryInput {
  queryId?: string;
  selection: SessionSelection;
  cursor?: string;
  pageSize?: number;
  /** The principal the cursor is bound to, so a cursor cannot be replayed by another. */
  principalId: string;
}

export interface RunsQueryResult {
  queryId: string;
  snapshotRevision: string;
  items: SessionListRow[];
  nextCursor?: string;
  completeness: "complete" | "partial";
}

/** A request the route cannot interpret as the contract's shape. */
export class QueryRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueryRequestError";
  }
}

/** A continuation the host will not honour for the request it was presented with. */
export class QueryCursorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueryCursorError";
  }
}

const ROLES: readonly ExecutionRow["role"][] = ["main", "child", "fork"];
const DIRECTIONS: readonly NonNullable<ExecutionRow["direction"]>[] = ["retain_task", "release_task"];
const SELECTION_KEYS = new Set(["hostIds", "startedAfter", "startedBefore", "roles", "direction"]);

/**
 * Parses the selection, refusing a field the schema does not name.
 *
 * The refusal is what makes the schema closed: a permissive reader would accept `sql` or `path`
 * and find nothing to do with it, and the next reader would find a reason to use it.
 */
export function parseSessionSelection(value: unknown): SessionSelection {
  if (typeof value !== "object" || value === null) {
    throw new QueryRequestError("selection must be an object");
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!SELECTION_KEYS.has(key)) throw new QueryRequestError(`selection field ${key} is not part of the schema`);
  }
  const hostIds = record["hostIds"];
  if (!Array.isArray(hostIds) || hostIds.some((id) => typeof id !== "string")) {
    throw new QueryRequestError("selection.hostIds must be an array of strings");
  }
  const selection: SessionSelection = { hostIds: hostIds as string[] };

  for (const bound of ["startedAfter", "startedBefore"] as const) {
    const value = record[bound];
    if (value === undefined) continue;
    if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
      throw new QueryRequestError(`selection.${bound} must be an instant`);
    }
    selection[bound] = value;
  }
  const roles = record["roles"];
  if (roles !== undefined) {
    if (!Array.isArray(roles) || roles.some((role) => !ROLES.includes(role as ExecutionRow["role"]))) {
      throw new QueryRequestError("selection.roles must name execution roles");
    }
    selection.roles = roles as ExecutionRow["role"][];
  }
  const direction = record["direction"];
  if (direction !== undefined) {
    if (!DIRECTIONS.includes(direction as NonNullable<ExecutionRow["direction"]>)) {
      throw new QueryRequestError("selection.direction must name a Fork direction");
    }
    selection.direction = direction as NonNullable<ExecutionRow["direction"]>;
  }
  return selection;
}

interface CursorPayload {
  version: 1;
  queryId: string;
  /** The principal, host, kind and canonical selection, digested: a cursor names its list. */
  binding: string;
  snapshotRevision: string;
  offset: number;
}

const cursorDigest = (body: string): string =>
  createHmac("sha256", CURSOR_KEY).update(`ohara-query-cursor\n${body}`).digest("hex").slice(0, 32);

/**
 * The key query cursors are signed with.
 *
 * A per-process key is enough for the contract this code keeps: it binds a cursor to the request
 * that issued it and refuses one this host did not sign. Making it durable is what would let a
 * restarted host honour its own cursors, and that belongs with the host's other keys rather than
 * being invented here.
 */
const CURSOR_KEY = randomBytes(32);

function sameDigest(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  return timingSafeEqual(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function canonicalSelection(selection: SessionSelection): string {
  return JSON.stringify({
    hostIds: [...selection.hostIds].sort(),
    ...(selection.startedAfter === undefined ? {} : { startedAfter: selection.startedAfter }),
    ...(selection.startedBefore === undefined ? {} : { startedBefore: selection.startedBefore }),
    ...(selection.roles === undefined ? {} : { roles: [...selection.roles].sort() }),
    ...(selection.direction === undefined ? {} : { direction: selection.direction }),
  });
}

export class WorkspaceQuery {
  readonly #store: ExecutionStore;
  readonly #access: SessionAccess;
  readonly #hostId: string;

  constructor(options: { store: ExecutionStore; access: SessionAccess; hostId: string }) {
    this.#store = options.store;
    this.#access = options.access;
    this.#hostId = options.hostId;
  }

  /**
   * Answers a `runs` query.
   *
   * Ordering is `startedAt` descending with execution identity breaking ties, as
   * `docs/run-lifecycle.md` §Session listing requires. A row without a start time sorts last:
   * its position is unknown, and putting it first would present the oldest sessions as newest.
   */
  runs(input: RunsQueryInput): RunsQueryResult {
    const selection = input.selection;
    const snapshotRevision = this.#snapshotRevision();
    const binding = this.#bindingOf(selection, input.principalId);
    // Decoded once: a continuation carries both the query it belongs to and where it resumes, and
    // reading it twice would let the two readings disagree if the first succeeded and the second
    // threw.
    const continuation = input.cursor === undefined
      ? undefined
      : this.#decode(input.cursor, binding, snapshotRevision);
    const queryId = continuation?.queryId ?? input.queryId ?? randomUUID();
    const offset = continuation?.offset ?? 0;
    const pageSize = input.pageSize ?? 20;

    // Authorization before pagination: a row the principal cannot read must not consume a page
    // slot, or the list shows fewer rows than the reader is entitled to and the gap looks like
    // "nothing else exists".
    const rows = this.#readable(selection, input.principalId)
      .sort((left, right) => compareSessions(left, right))
      .map((row) => listedRowOf(row));

    const page = rows.slice(offset, offset + pageSize);
    const consumed = offset + page.length;
    const nextCursor = consumed >= rows.length
      ? undefined
      : this.#encode({ version: 1, queryId, binding, snapshotRevision, offset: consumed });
    return {
      queryId,
      snapshotRevision,
      items: page,
      ...(nextCursor === undefined ? {} : { nextCursor }),
      completeness: consumed >= rows.length ? "complete" : "partial",
    };
  }

  /** Every row this principal may read under this selection, before any page is taken. */
  #readable(selection: SessionSelection, principalId: string): ExecutionRow[] {
    // The store holds one host's rows, so a selection naming hosts that exclude this one selects
    // nothing here rather than falling through to "all rows".
    if (selection.hostIds.length > 0 && !selection.hostIds.includes(this.#hostId)) return [];
    return this.#store
      .readAllExecutions()
      .filter((row) => this.#admits(row, selection))
      .filter((row) => this.#access.authorizeExecution(principalId, row.id));
  }

  #admits(row: ExecutionRow, selection: SessionSelection): boolean {
    if (selection.roles !== undefined && !selection.roles.includes(row.role)) return false;
    if (selection.direction !== undefined && row.direction !== selection.direction) return false;
    // A row without a start time cannot be shown to fall inside a window; claiming it does would
    // put it in a list the reader narrowed by date for a reason nobody can check.
    if (selection.startedAfter !== undefined
      && (row.startedAt === undefined || Date.parse(row.startedAt) < Date.parse(selection.startedAfter))) {
      return false;
    }
    if (selection.startedBefore !== undefined
      && (row.startedAt === undefined || Date.parse(row.startedAt) >= Date.parse(selection.startedBefore))) {
      return false;
    }
    return true;
  }

  /**
   * The digest of everything a cursor is bound to, other than the snapshot.
   *
   * `docs/host-connection-protocol.md` §HTTP surface: "Cursors bind principal, policy revision,
   * host, kind and canonical selection." Omitting the host or the policy revision would let a
   * cursor issued before a revocation continue to page rows that grant no longer covers.
   */
  #bindingOf(selection: SessionSelection, principalId: string): string {
    return createHash("sha256")
      .update(["runs", this.#hostId, principalId, this.#access.policyRevision(), canonicalSelection(selection)].join("\u0000"))
      .digest("hex")
      .slice(0, 32);
  }

  /**
   * The identity of the snapshot a cursor is bound to.
   *
   * `docs/host-connection-protocol.md` §HTTP surface binds a cursor to the snapshot as well as the
   * selection, so a page cannot mix two revisions of the same list. The digest covers every row's
   * identity and revision, so a row changing without the count changing still moves it — a count
   * and a highest revision alone would leave that mutation invisible.
   */
  #snapshotRevision(): string {
    const rows = this.#store.readAllExecutions()
      .map((row) => `${row.id}@${row.revision}`)
      .sort();
    return `runs-${createHash("sha256").update(rows.join("\u0000")).digest("hex").slice(0, 16)}`;
  }

  #encode(payload: CursorPayload): string {
    const body = JSON.stringify(payload);
    return Buffer.from(JSON.stringify({ body, digest: cursorDigest(body) }), "utf8").toString("base64url");
  }

  #decode(cursor: string, binding: string, snapshotRevision: string): CursorPayload {
    let payload: CursorPayload;
    try {
      const envelope = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
        body?: unknown;
        digest?: unknown;
      };
      if (typeof envelope.body !== "string" || typeof envelope.digest !== "string") throw new Error("malformed");
      if (!sameDigest(envelope.digest, cursorDigest(envelope.body))) throw new Error("unauthenticated");
      payload = JSON.parse(envelope.body) as CursorPayload;
    } catch {
      throw new QueryCursorError("the cursor is not a continuation this host issued");
    }
    // Authentication before interpretation, then the bindings: a cursor from another list, another
    // principal or a superseded snapshot is refused rather than answered from the wrong position.
    if (payload.version !== 1 || payload.binding !== binding) {
      throw new QueryCursorError("the cursor belongs to a different query; restart the list");
    }
    if (payload.snapshotRevision !== snapshotRevision) {
      throw new QueryCursorError("the cursor was bound to a superseded snapshot; restart the list");
    }
    return payload;
  }
}

/**
 * Orders two sessions the way the list does.
 *
 * Newest first; rows without a start time after every dated one; equal starts broken by execution
 * identity, which is stable and unique, so the same list cannot come out two ways.
 */
export function compareSessions(left: ExecutionRow, right: ExecutionRow): number {
  const leftStart = left.startedAt === undefined ? undefined : Date.parse(left.startedAt);
  const rightStart = right.startedAt === undefined ? undefined : Date.parse(right.startedAt);
  if (leftStart !== rightStart) {
    if (leftStart === undefined) return 1;
    if (rightStart === undefined) return -1;
    return rightStart - leftStart;
  }
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function listedRowOf(row: ExecutionRow): SessionListRow {
  return {
    executionId: row.id,
    ...(row.startedAt === undefined ? {} : { startedAt: row.startedAt }),
    ...(row.firstTaskSummary === undefined ? {} : { firstTaskSummary: row.firstTaskSummary }),
    role: row.role,
    ...(row.parentId === undefined ? {} : { parentId: row.parentId }),
    ...(row.direction === undefined ? {} : { direction: row.direction }),
  };
}
