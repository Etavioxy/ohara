/**
 * The sidebar's session queries.
 *
 * `docs/host-connection-protocol.md` §HTTP surface serves `POST /api/query` with a `runs` kind, and
 * `docs/run-lifecycle.md` §Session listing owns its selection: `hostIds`, `startedAfter`,
 * `startedBefore`, `roles` and `direction`. `docs/app-workspace.md` §Workspace sidebar adds the
 * device side — "Index and Find a session keep separate pagination, which is per query... Apply each
 * response only to the mode and criteria that requested it; do not reuse a cursor from a superseded
 * query."
 *
 * Two things follow, and both are the reason this module exists rather than a fetch in the shell:
 *
 * - Each mode has its own cursor and page, because one mode's continuation says nothing about the
 *   other's.
 * - A response is applied only if it answers the query still being asked. A slow answer for old text
 *   must not replace the rows for the current text, which would show results for a query the reader
 *   has already replaced.
 */

/** One page of sessions as the sidebar consumes it. */
export interface SessionQueryRow {
  executionId: string;
  startedAt?: string;
  firstTaskSummary?: string;
  role: string;
  parentId?: string;
  direction?: "retain_task" | "release_task";
}

/** What one selection has produced so far. */
export type SessionQueryState =
  /** Nothing has been requested for this mode yet. */
  | { kind: "idle" }
  | { kind: "loading"; rows: SessionQueryRow[] }
  | { kind: "ready"; rows: SessionQueryRow[]; nextCursor?: string }
  /** Rows arrived but the list is known to be incomplete; the existing rows stay. */
  | { kind: "partial"; rows: SessionQueryRow[]; nextCursor?: string; reason: string }
  /** The last continuation failed. Existing rows stay, and the reader may retry. */
  | { kind: "failed"; rows: SessionQueryRow[]; reason: string }
  /** This host cannot answer the query at all. */
  | { kind: "unavailable"; reason: string };

export interface SessionQueryStates {
  index: SessionQueryState;
  "session-search": SessionQueryState;
}

/** The filter as the sidebar states it, which is what a query is derived from. */
export interface SessionQueryFilter {
  text: string;
  kind: "any" | "run" | "fork" | "chat";
  /** Inclusive local days, as `docs/app-workspace.md` §Workspace sidebar declares them. */
  startDateRange?: { firstDay: string; lastDay: string };
}

/** The selection the host takes for these criteria. */
export interface RunsSelection {
  hostIds: string[];
  startedAfter?: string;
  startedBefore?: string;
  roles?: ("main" | "child" | "fork")[];
  direction?: "retain_task" | "release_task";
}

export interface SessionQueryOptions {
  /**
   * The host's own identity, which the selection is scoped by.
   *
   * `docs/run-lifecycle.md` §Session listing makes `hostIds` part of the closed selection, and a host
   * whose identity is not the origin it was reached on filters out every row a selection named the
   * origin in. It is read through a getter rather than taken once, because the identity arrives from
   * the host's hello after this object exists.
   */
  hostId: string | (() => string);
  /** The zone the reader's days are in, which is what makes a date filter mean one day. */
  timeZone: string;
  /** Asks the host for one page; rejects when the host or the connection cannot answer. */
  request(input: {
    queryId: string;
    selection: RunsSelection;
    pageSize: number;
    cursor?: string;
  }): Promise<{ queryId: string; items: SessionQueryRow[]; nextCursor?: string }>;
  /** How many rows a page holds. */
  pageSize?: number;
  /** Mints a query identity, so a response can be matched to the request that produced it. */
  newQueryId?: () => string;
}

const DAY = 86_400_000;

/**
 * The selection a filter asks for.
 *
 * Text is not part of it: `docs/app-experience.md` §Find a session matches "name, title or stored
 * summary", and the host's `runs` selection has no text field, so the text is applied to the rows
 * that arrive. Sending it would either be ignored or misread as something the host does not filter
 * by.
 */
export function selectionOf(
  filter: SessionQueryFilter,
  hostId: string,
  timeZone: string,
): RunsSelection {
  const selection: RunsSelection = { hostIds: [hostId] };
  if (filter.kind === "run") selection.roles = ["main"];
  else if (filter.kind === "fork") {
    selection.roles = ["fork"];
    selection.direction = "retain_task";
  } else if (filter.kind === "chat") {
    selection.roles = ["fork"];
    selection.direction = "release_task";
  }
  const range = filter.startDateRange;
  // A range is asked for whole or not at all. One unparseable day leaves the reader's two controls
  // describing something this build cannot resolve, and sending the side that did parse would narrow
  // the list by a day the reader never confirmed while the other control still showed a date — a
  // partially applied filter reads as a filter that works. Both days are resolved first and the range
  // is dropped together, which is the state the reader sees: no date narrowing on screen.
  if (range !== undefined) {
    // The range is inclusive of both days, so the upper bound is the start of the day after the
    // last one: a half-open interval is the only way an instant at exactly midnight belongs to one
    // side rather than to both.
    const [firstDay, lastDay] = range.firstDay <= range.lastDay
      ? [range.firstDay, range.lastDay]
      : [range.lastDay, range.firstDay];
    const after = startOfDay(firstDay, timeZone);
    const before = startOfDay(dayAfter(lastDay), timeZone);
    // The two days are a span, and a reader can type the later one first. Reading the pair in the
    // order it was recorded would send a window ending before it starts, which lists nothing for a
    // range the reader did fill in.
    if (after !== undefined && before !== undefined) {
      selection.startedAfter = after;
      selection.startedBefore = before;
    }
  }
  return selection;
}

function dayAfter(day: string): string {
  const parsed = Date.parse(`${day}T00:00:00.000Z`);
  if (Number.isNaN(parsed)) return day;
  return new Date(parsed + DAY).toISOString().slice(0, 10);
}

/**
 * The instant a local day begins in `timeZone`.
 *
 * A day is not a fixed offset from UTC: the zone may be east or west, and it may change its offset
 * within the day. The offset is read from the zone itself at the candidate instant and applied, then
 * read again at the result — one correction is enough for every zone whose rules change at most once
 * around the boundary, and a second read makes the smaller errors harmless.
 *
 * An unparseable day answers `undefined` rather than a guess: a filter that silently widened to
 * "any date" would list rows the reader did not ask for.
 */
export function startOfDay(day: string, timeZone: string): string | undefined {
  const naive = Date.parse(`${day}T00:00:00.000Z`);
  if (Number.isNaN(naive)) return undefined;
  let instant = naive;
  for (let pass = 0; pass < 2; pass += 1) {
    const offset = offsetAt(instant, timeZone);
    if (offset === undefined) return undefined;
    instant = naive - offset;
  }
  return new Date(instant).toISOString();
}

/** The zone's offset from UTC at one instant, in milliseconds. */
function offsetAt(instant: number, timeZone: string): number | undefined {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(instant));
    const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
    const asUtc = Date.UTC(read("year"), read("month") - 1, read("day"), read("hour"), read("minute"), read("second"));
    if (Number.isNaN(asUtc)) return undefined;
    // The formatted wall clock read as UTC, minus the instant itself, is the offset.
    return asUtc - instant;
  } catch {
    return undefined;
  }
}

/** Whether two filters ask the same question, so a re-ask can be skipped. */
export function sameFilter(left: SessionQueryFilter, right: SessionQueryFilter): boolean {
  return left.text === right.text
    && left.kind === right.kind
    && left.startDateRange?.firstDay === right.startDateRange?.firstDay
    && left.startDateRange?.lastDay === right.startDateRange?.lastDay;
}

/**
 * Which mode a filter belongs to.
 *
 * Index has no filter beyond the archive list, so it asks one unfiltered query and keeps that page;
 * Find a session asks again whenever its criteria change.
 */
export type SessionQueryMode = "index" | "session-search";

/**
 * Runs one query per mode and keeps the page each has reached.
 *
 * `#inFlight` is the query identity currently being asked. An answer bearing another identity is
 * dropped, which is what keeps a superseded query's rows from replacing the current ones.
 */
export class SessionQueries {
  readonly #options: SessionQueryOptions;
  #states: SessionQueryStates = { index: { kind: "idle" }, "session-search": { kind: "idle" } };
  #filter: SessionQueryFilter = { text: "", kind: "any" };
  /** The filter each mode's current page answers, so a repeat of the same question is not re-asked. */
  readonly #asked = new Map<SessionQueryMode, string>();
  readonly #inFlight = new Map<SessionQueryMode, string>();
  /** The query identity each mode's page was answered under, which its cursor continues. */
  readonly #answered = new Map<SessionQueryMode, string>();
  #minted = 0;

  constructor(options: SessionQueryOptions) {
    this.#options = options;
  }

  states(): SessionQueryStates {
    return this.#states;
  }

  /**
   * Says this host cannot answer the list at all.
   *
   * The capability is a host's own statement about what it serves, and `docs/host-connection-protocol.md`
   * §Negotiation has a missing capability disable its feature. So the mode reports the absence rather
   * than the route's refusal: one is "this build does not list sessions", the other is "the request I
   * made was refused", and only the second is worth retrying.
   */
  unavailable(reason: string): void {
    this.#states = {
      index: { kind: "unavailable", reason },
      "session-search": { kind: "unavailable", reason },
    };
  }

  /** The host identity the next question is scoped by. */
  #hostId(): string {
    const hostId = this.#options.hostId;
    return typeof hostId === "function" ? hostId() : hostId;
  }

  /**
   * Asks for the first page of one mode.
   *
   * A repeat of the question the mode already answers is not asked again: a mode change back and
   * forth would otherwise re-fetch, and the reader would watch their list reload for a query that has
   * not changed.
   */
  async first(mode: SessionQueryMode, filter: SessionQueryFilter): Promise<void> {
    this.#filter = filter;
    const key = keyOf(mode, filter);
    if (this.#asked.get(mode) === key && this.#states[mode].kind === "ready") return;
    await this.#ask(mode, filter, undefined);
  }

  /** Asks for the next page of one mode, keeping the rows already shown on failure. */
  async earlier(mode: SessionQueryMode): Promise<void> {
    const current = this.#states[mode];
    const cursor = current.kind === "ready" || current.kind === "partial" ? current.nextCursor : undefined;
    if (cursor === undefined) return;
    await this.#ask(mode, this.#filter, cursor);
  }

  async #ask(mode: SessionQueryMode, filter: SessionQueryFilter, cursor: string | undefined): Promise<void> {
    const key = keyOf(mode, filter);
    // Index asks one unfiltered question, so its selection is not the search criteria the other mode
    // is narrowing by. `#filter` still records what Find a session is asking for, because that is
    // what its own continuation repeats.
    const asked = mode === "index" ? EMPTY_CRITERIA : filter;
    // A continuation belongs to the query its cursor was issued for, and the host answers under that
    // identity: `docs/host-connection-protocol.md` §HTTP surface binds a cursor to "principal, policy
    // revision, host, kind and canonical selection", so the query — not the request — is what a page
    // is a page of. Minting a new identity for the continuation would make every second page look
    // like the answer to a question this mode is not asking, and it would be dropped.
    const continued = cursor === undefined ? undefined : this.#answered.get(mode);
    const queryId = continued ?? (this.#options.newQueryId ?? (() => `session-query-${this.#minted++}`))();
    this.#inFlight.set(mode, queryId);
    // Rows stay on screen only while the question is the one they answer: a continuation of the same
    // query, or a retry of it. A query whose criteria changed replaces them, because the previous
    // page's rows are exactly the ones the new criteria may exclude — merging would leave sessions
    // above the matches and the list would report a filter that did not apply.
    const keeping = this.#asked.get(mode) === key ? rowsOf(this.#states[mode]) : [];
    this.#states = { ...this.#states, [mode]: { kind: "loading", rows: keeping } };

    try {
      const page = await this.#options.request({
        queryId,
        selection: selectionOf(asked, this.#hostId(), this.#options.timeZone),
        pageSize: this.#options.pageSize ?? 20,
        ...(cursor === undefined ? {} : { cursor }),
      });
      if (this.#inFlight.get(mode) !== queryId) return;
      // The reply has to name the question it answers. `docs/host-connection-protocol.md` §HTTP
      // surface puts `queryId` in the response envelope for exactly this: without the check, a page
      // carrying someone else's identity would be applied to the criteria that happen to be in
      // flight, and the rows would be attributed to a query that never produced them.
      if (page.queryId !== queryId) return;
      // The identity this page was answered under, which its own cursor continues.
      this.#answered.set(mode, page.queryId);
      const rows = mergeRows(keeping, page.items);
      this.#states = {
        ...this.#states,
        [mode]: page.nextCursor === undefined
          ? { kind: "ready", rows }
          : { kind: "partial", rows, nextCursor: page.nextCursor, reason: "More sessions are available." },
      };
      this.#asked.set(mode, keyOf(mode, filter));
    } catch (error) {
      if (this.#inFlight.get(mode) !== queryId) return;
      const reason = error instanceof Error ? error.message : String(error);
      this.#states = {
        ...this.#states,
        [mode]: keeping.length === 0
          ? { kind: "unavailable", reason }
          : { kind: "failed", rows: keeping, reason },
      };
    }
  }
}

/** The criteria an unfiltered question carries: `docs/app-workspace.md` §Workspace sidebar's default. */
const EMPTY_CRITERIA: SessionQueryFilter = { text: "", kind: "any" };

function keyOf(mode: SessionQueryMode, filter: SessionQueryFilter): string {
  // Index asks one unfiltered query; the search mode's identity is its criteria.
  return mode === "index"
    ? "index"
    : JSON.stringify([filter.text, filter.kind, filter.startDateRange?.firstDay, filter.startDateRange?.lastDay]);
}

function rowsOf(state: SessionQueryState): SessionQueryRow[] {
  return state.kind === "ready" || state.kind === "partial" || state.kind === "failed" ? state.rows : [];
}

function cursorOf(state: SessionQueryState): string | undefined {
  return state.kind === "ready" || state.kind === "partial" ? state.nextCursor : undefined;
}

/**
 * Adds a page to the rows already shown.
 *
 * A row already present is left where it is rather than moved: the host continues one order, but a
 * session that moved while the reader was paging would otherwise jump to the end of the list as a
 * duplicate.
 */
function mergeRows(existing: readonly SessionQueryRow[], arriving: readonly SessionQueryRow[]): SessionQueryRow[] {
  const seen = new Set(existing.map((row) => row.executionId));
  return [...existing, ...arriving.filter((row) => !seen.has(row.executionId))];
}
