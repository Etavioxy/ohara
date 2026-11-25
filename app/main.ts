/**
 * The composition root.
 *
 * This is the only file that wires the data link to the render layer: it owns
 * the socket, the projection store, the workspace arrangement and the record
 * cache, derives a view model on every change and hands that view model to the
 * shell. The components below it never see a socket, a store or a cursor.
 */

import { mount } from "svelte";
import App from "./render/App.svelte";
import { ObservationSocket, type ServerFrame } from "./link/observation-socket.ts";
import { InMemoryProjectionStore, type ProjectionState } from "./link/projection-store.ts";
import {
  ReaderSelection,
  RunObservationInterestTracker,
  type RunObservationAttachmentEffect,
  type SelectionFrame,
} from "./link/observation-interests.ts";
import {
  controlledExecutionId, deriveViewModel, executionCheckpoints,
  type Overlay, type ViewInputs,
} from "./link/view-model.ts";
import { PendingRequests, type PendingRequestKey } from "./link/pending-requests.ts";
import { isSettled, reconcileOutstanding, refusalReasonOf } from "./link/pending-reconcile.ts";

import {
  markWorkspaceUnsaved, configurationViewState, publishConfigurationViews, publishSearchViews,
  publishShellUiState, searchViewState, publishViewState, shellUiState, viewState, workspaceUnsaved,
  type ConfigurationPanelState, type ShellUiState,
} from "./app-state.svelte.ts";
import { createSearchSession, readSearchCriteria, SearchRestart, type SearchCriteria, type SearchHit, type SearchPage, type SearchState } from "./link/search-session.ts";
import { openWorkspacePersistence, openWorkspaceSession } from "./link/workspace-persistence.ts";
import { QueryCache } from "./link/query-cache.ts";
import { DevelopmentClient, type DevelopmentState, type ScenarioDevelopmentCommand } from "./link/development.ts";
import { ControlClient, ControlRefusal, type ControlOutcome } from "./link/control.ts";
import { applyAppearance, applyLogicalTime, readAppearance, writeAppearance, type Appearance } from "./link/appearance.ts";
import {
  EMPTY_SESSION_FILTER, applyIntent, emptyWorkspace, executionTargetOf, historyClearScope,
  layoutResetScope, openView, readSessionFilter,
  type OpenPlacement, type SessionFilter, type ViewDescriptor, type WorkspaceIntent, type WorkspaceSnapshot,
} from "./link/workspace.ts";
import {
  openConfigurationSession, readConfigurationSection,
  type ConfigurationDocument, type ConfigurationOwner, type ConfigurationParseError,
  type ConfigurationSectionId, type ConfigurationSession,
} from "./link/configuration-view.ts";
import {
  EMPTY_GUIDE_FACTS, emptyGuideProgress, recordCompletion, reviewGuide, skipStep,
  type GuideFacts, type GuidePath, type GuideProgress,
} from "./link/guide-progress.ts";
import { readUsageReading, type UsageReading } from "./link/usage-meter.ts";
import {
  emptyStorageManagement, readStorageSection,
  type StorageManagementViewModel, type StorageSectionId,
} from "./link/storage-view.ts";
import { readPresentation, type PresentationViewModel } from "./link/presentation-view.ts";
import { declaresViewState, initialViewState } from "./link/view-state.ts";
import { SessionQueries, type SessionQueryRow } from "./link/session-query.ts";
import { promptOf, newRunReadiness as readinessOf, type NewRunReadiness } from "./link/new-run.ts";
import { canSubmit, isUnsettled, submitNewRun, type NewRunSubmission } from "./link/new-run-submission.ts";
import { compareRevisions, isRefusal } from "./link/memory-diff.ts";
import type { MemoryComparisonViewModel } from "./link/view-model.ts";
import { editorPanelStateOf, type EditorPanel, type InputAnswer } from "./link/input-editor.ts";
import { openInputEditing, InputUnavailable, type InputOwner } from "./link/input-editing.ts";
import { EditorRevisionConflict } from "./link/editor-session.ts";
import { inputRouteOf, readInputAnswer, type EditableInputKind } from "./link/input-transport.ts";
import type { TagSelection } from "./link/tag-selection.ts";
import { hostTargetOf, type HostTargetInput } from "../desktop/src/host-target.ts";
import { hostRequest } from "./link/host-request.ts";
import "./render/app.css";

const store = new InMemoryProjectionStore();
const bodies = new Map<string, string>();
/** Entries whose read failed, so the row says so rather than reading as empty. */
const unreadable = new Set<string>();

/**
 * The editor tab's answer about its input, by view id.
 *
 * `undefined` is "the read has not returned", which the panel draws as `loading`. Holding
 * `unavailable` here instead would make a tab that is still loading say the host cannot serve
 * inputs, which is a different and often false claim.
 */
const inputAnswers = new Map<string, InputAnswer>();
/** The text the reader has typed, before any save. Kept apart from the answer above. */
/**
 * The editor's drafts and published text.
 *
 * Assignable rather than a bare `let` because it is opened asynchronously during restore, and because a window
 * whose store failed still has to draw an editor.
 */
let inputEditing: Awaited<ReturnType<typeof openInputEditing>> | undefined;

/** The editor panels as the store last answered them, by view id. */
const editorStates = new Map<string, EditorPanel>();

/**
 * Re-reads one editor's state from the store and redraws.
 *
 * A draft that still matches the published text is not an edit: reporting it as `dirty` would tell a reader who has
 * typed nothing that their work is unpublished, which is the opposite of what the panel's status line exists to say.
 */
async function refreshEditors(viewId: string): Promise<void> {
  if (inputEditing !== undefined) {
    try {
      const state = await inputEditing.open(viewId);
      editorStates.set(viewId, {
        kind: "document",
        text: state.text,
        publishedText: state.published.text,
        status: state.text === state.published.text ? "clean" : state.status,
        ...(state.published.revision === "" ? {} : { revision: state.published.revision }),
      });
    } catch (error) {
      if (!(error instanceof InputUnavailable)) throw error;
      editorStates.delete(viewId);
      inputAnswers.set(viewId, { kind: "unavailable", reason: error.message });
    }
  }
  refresh();
}

/**
 * The host this document was loaded from.
 *
 * The workspace records host identity, not address; this build has no enrollment
 * record to read, so the origin — what the socket, the pairing exchange and the
 * record reads are all addressed to — is the identity this client can state. The
 * name says "serving" rather than "enrolled" for that reason: it is the host the
 * document came from, and calling it an enrollment would make the gap look
 * closed. It is named once here rather than repeated, so the day an enrollment
 * identity arrives there is one place to change.
 */
/**
 * Whether this build runs under the desktop shell.
 *
 * The shell serves the document from the workspace scheme and supplies the host origin; a host-served
 * build has neither. That is the whole difference, and it is read from what actually arrived rather
 * than from a build flag, so a web build opened in a browser is not mistaken for a shell.
 */
function inShell(): boolean {
  return window.location.origin.startsWith("app://") || suppliedHostOrigin() !== undefined;
}

/**
 * The host this workspace sends its requests to.
 *
 * `docs/desktop-app.md` §Workspace origin: the desktop loads the workspace from a fixed application
 * origin, so the page's own origin is the document's and never the host's. The shell supplies the host
 * address; on the web build there is none to supply and the host is what served the page.
 */
function servingHost(): string {
  return hostTargetOf({
    hostOrigin: suppliedHostOrigin(),
    pageOrigin: window.location.origin,
  }) ?? "null";
}

/**
 * The two facts only the page has, for the address seam.
 *
 * A value rather than a function that builds the URL: the address is built where the request is made, and this
 * supplies only the two facts that are the page's to know. Handing them over as a value keeps the decision in
 * `app/link/host-request.ts`, which is the only module in the renderer that calls `fetch`.
 */
function pageAddress(): HostTargetInput {
  return { hostOrigin: suppliedHostOrigin(), pageOrigin: window.location.origin };
}

/**
 * The host origin the shell supplied, when this build has a shell.
 *
 * Read from the preload's own object at call time rather than captured at load: the preload runs before
 * the document's scripts, but a build without it must still answer, and `undefined` is that answer.
 */
function suppliedHostOrigin(): string | undefined {
  // The document the shell served carries the host origin in a meta tag; a host-served build leaves
  // the placeholder, which is not an origin and reads as none. Not a bridge call: that is asynchronous,
  // and the first request goes out before a promise could settle.
  const meta = document.querySelector('meta[name="ohara-host-origin"]');
  const content = meta?.getAttribute("content")?.trim();
  if (content === undefined || content === "" || content.includes("ohara-host-origin")) return undefined;
  return content;
}

let workspace: WorkspaceSnapshot = emptyWorkspace("local-profile");
let trajectoryOpen = false;
let paletteOpen = false;
let sessionToken: string | undefined;
let workspaceSession: Awaited<ReturnType<typeof openWorkspaceSession>> | undefined;
let simulated: DevelopmentState | undefined;
/** Submissions whose outcome the host has not yet reported, keyed by host and request. */
const pendingRequests = new PendingRequests();

/**
 * The follow-up this client is still waiting to have answered.
 *
 * The pending store holds outcomes, not action kinds, and a follow-up is the one
 * action whose acceptance the reader is waiting on inside the composer rather than in
 * the source list. It is tracked by the request identity that was recorded before it
 * left, so it clears exactly when the host answers it.
 */
let outstandingFollowUp: string | undefined;

/** How many drafts the last Clear drafts removed, for the report the contract requires. */
let draftsCleared = 0;

/**
 * The sidebar's two session queries.
 *
 * `docs/app-workspace.md` §Workspace sidebar keeps "separate pagination, which is per query" for Index
 * and Find a session, and requires each answer to be applied "only to the mode and criteria that
 * requested it". Both rules live in `SessionQueries`, so the shell only says when to ask.
 *
 * The scope is the host's own identity, read from `GET /api/host` rather than assumed: the `runs`
 * selection carries `hostIds`, and a host that is named something other than the origin it was reached
 * on would filter every row out of a selection that named the origin. `docs/host-connection-protocol.md`
 * §Negotiation is where that identity comes from, and the read is what makes this client a client of a
 * host rather than of a URL.
 */
const queries = new SessionQueries({
  get hostId() { return hostIdentity ?? ""; },
  timeZone: configuredTimeZone(),
  request: async (input) => {
    const response = await http.request("/api/query", { method: "POST", body: JSON.stringify({
      queryId: input.queryId,
      kind: "runs",
      selection: input.selection,
      pageSize: input.pageSize,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
    }) });
    if (response.status !== 200) {
      const body = response.body as { code?: unknown; message?: unknown } | undefined;
      throw new Error(typeof body?.message === "string"
        ? body.message
        : `The host did not answer the session list (${response.status})${typeof body?.code === "string" ? `: ${body.code}` : ""}.`);
    }
    const body = response.body as { queryId?: unknown; items?: unknown; nextCursor?: unknown } | undefined;
    if (typeof body?.queryId !== "string" || !Array.isArray(body.items)) throw new Error("query_response_malformed");
    return {
      queryId: body.queryId,
      items: body.items as SessionQueryRow[],
      ...(typeof body.nextCursor === "string" ? { nextCursor: body.nextCursor } : {}),
    };
  },
});

/** The host's own identity, read from its hello. `undefined` until the negotiation has answered. */
let hostIdentity: string | undefined;

/**
 * Reads the host's identity and capabilities.
 *
 * `docs/host-connection-protocol.md` §Negotiation: `GET /api/host` returns the `hostId`, the protocol
 * version and the capability names, and "a missing capability disables its feature rather than falling
 * back to unrestricted access". The sidebar's query is one of those features, so the list is asked for
 * only when `workspace_queries` is advertised; a host that does not offer it says so in the sidebar
 * rather than being asked a route it does not serve.
 */
async function readHostHello(): Promise<void> {
  try {
    const response = await http.request("/api/host", { method: "GET" });
    const body = response.body as { hostId?: unknown; capabilities?: unknown } | undefined;
    if (response.status === 200 && typeof body?.hostId === "string") hostIdentity = body.hostId;
    servesSessionList = Array.isArray(body?.capabilities) && body.capabilities.includes("workspace_queries");
  } catch {
    // A hello that could not be read is not a host that offers nothing: the sidebar reports the list as
    // unread rather than as empty, which is what an unanswered question is.
    servesSessionList = false;
  }
}

/** Whether this host advertised the session list. */
let servesSessionList = false;

/** Which archive list the reader is showing, which is shell state rather than a query. */
let sessionList: "default" | "archived" = "default";

/** The filter the sidebar is narrowing by, read from the window that owns it. */
function sidebarFilter(): SessionFilter {
  return readSessionFilter(workspace.windows[0]?.sessionFilter) ?? EMPTY_SESSION_FILTER;
}

/**
 * Asks the host for the page the sidebar's current mode needs.
 *
 * Called once the token exists and again whenever the mode or its criteria change. `SessionQueries`
 * drops a repeat of a question it already answers, so this is safe to call from a path that cannot
 * know whether the rows are already there.
 */
function askSidebar(): void {
  const mode = workspace.windows[0]?.sidebarMode ?? "index";
  // Recent reads this device's own record, which is already in the workspace: there is nothing to ask
  // a host for, and asking would be a request whose answer the mode never shows.
  if (mode === "recent") return;
  if (!servesSessionList) {
    queries.unavailable("This host does not offer the session list, so it cannot say what it holds.");
    refresh();
    return;
  }
  void ask(() => queries.first(mode, sidebarFilter()));
}

/**
 * Runs one sidebar query and re-derives the view model once it has settled.
 *
 * The rows are the query's, and the sidebar is derived from them: a request that was sent and never
 * re-derived leaves the region showing the page the previous criteria produced. Starting the request
 * is not the fact to redraw on — the answer is — so the refresh follows the settlement, including a
 * failure, whose state the region reports.
 */
async function ask(request: () => Promise<void>): Promise<void> {
  try {
    await request();
  } finally {
    refresh();
  }
}

/**
 * The zone a date filter is resolved in.
 *
 * `docs/app-workspace.md` §Workspace sidebar: "the composition root resolves the selected day or
 * inclusive day range to a half-open interval in the configured time zone". The configuration is
 * device-local and not read on startup, so this is the browser's own zone — the one the reader's days
 * are in — rather than a stated preference that no code has loaded.
 */
function configuredTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** Whether the New Run dialog is open, and what the reader typed in it. */
let newRunOpen = false;
let newRunPromptState = "";
/**
 * What the last submission became.
 *
 * `docs/app-experience.md` §New Run: "**Start Run** journals the request before sending and prevents
 * duplicate submission while unsettled... Refusal preserves the prompt. If the reply is lost, show an
 * unknown outcome and look up the original request on the original host." The state lives here rather
 * than in the dialog so a refusal's reason and the unsubmitted prompt survive the dialog closing.
 */
let newRunSubmission: NewRunSubmission = { kind: "idle" };
/** What the dialog would start, resolved from the configuration and the two inputs. */
let newRunReadiness: NewRunReadiness = {
  kind: "unavailable",
  reason: "The host has not been read yet, so no launch target is known.",
  next: "Open New Run again once the workspace has connected.",
};

function newRunPrompt(): string {
  return newRunPromptState;
}

/** Whether the dialog's Start button can act. */
function newRunPending(): boolean {
  // What the button says, which is not what disables it: `docs/app-experience.md` §New Run keeps
  // "Starting…" for a submission that was made and not yet answered, and an unavailable readiness
  // has nothing in flight.
  return isUnsettled(newRunSubmission);
}

/** The reason a submission ended in, when it ended in one. */
function newRunRefusal(): string | undefined {
  return newRunSubmission.kind === "refused" ? newRunSubmission.reason : undefined;
}

function followUpPending(): boolean {
  return outstandingFollowUp !== undefined && pendingRequests.entries()
    .some((entry) => entry.requestId === outstandingFollowUp);
}

/** The device-local appearance, applied before the first render. */
let appearance: Appearance = readAppearance();
applyAppearance(appearance);
let scenarioError: string | undefined;

const observationInterests = new RunObservationInterestTracker();
/** What this reader is observing, so moving it withdraws the interest it leaves. */
const readerSelection = new ReaderSelection();
const socket = new ObservationSocket({
  open(origin, token) {
    const url = new URL("/api/observe", origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(url);
    // Frames sent before the socket opens are queued rather than dropped: the
    // socket authenticates immediately after `open` returns, when the transport
    // is still connecting, and a dropped authenticate frame would leave the
    // workspace in `connecting` forever.
    const pending: string[] = [];
    ws.addEventListener("open", () => {
      for (const frame of pending.splice(0)) ws.send(frame);
    });
    return {
      send(frame) {
        const encoded = JSON.stringify(frame);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(encoded);
          return;
        }
        if (ws.readyState === WebSocket.CONNECTING) pending.push(encoded);
      },
      close() {
        ws.close();
      },
      onMessage(listener) {
        ws.addEventListener("message", (event) => {
          listener(JSON.parse(String(event.data)) as ServerFrame);
        });
      },
      onClose(listener) {
        ws.addEventListener("close", () => listener());
      },
      onError(listener) {
        ws.addEventListener("error", () => listener(new Error("the observation link failed")));
      },
    };
  },
  reconnectDelayMs: 1_000,
});

/** The run this workspace is attached to, from the view's own query string. */
const runId = new URLSearchParams(window.location.search).get("run") ?? undefined;

const searchSessions = new Map<string, ReturnType<typeof createSearchSession>>();

function publishSearch(): void {
  publishSearchViews(new Map([...searchSessions].map(([id, session]) => [id, session.state()])));
}

function searchStateForView(viewId: string): SearchState | undefined {
  const live = searchViewState(viewId);
  if (live !== undefined) return live;
  // Read the published cell so restoring or replacing the descriptor invalidates this lookup.
  viewState();
  const view = workspace.views.find((candidate) => candidate.viewId === viewId && candidate.kind === "search");
  const criteria = view?.hostId === servingHost() ? readSearchCriteria(view.viewState) : undefined;
  return criteria === undefined ? undefined : { ...criteria, status: "idle" };
}

/**
 * Runs one search, or asks for the next page when no criteria were supplied.
 *
 * The criteria carry every filter the contract declares — kinds, tags with a mode, and a date
 * range with its zone — because the host accepts all of them: a client that sent only text would
 * leave the search engine's filters unreachable from the surface that promises them.
 */
async function runSearch(viewId: string, criteria?: SearchCriteria): Promise<void> {
  if (!workspace.views.some((view) => view.viewId === viewId && view.kind === "search" && view.hostId === servingHost())) return;
  let session = searchSessions.get(viewId);
  if (session === undefined) {
    session = createSearchSession(async (request) => {
      if (sessionToken === undefined) throw new Error("search_unauthenticated");
      const response = await hostRequest(pageAddress(), "/api/search", { method: "POST", headers: {
        authorization: `Bearer ${sessionToken}`, "content-type": "application/json",
      }, body: JSON.stringify(request) });
      if (response.status === 409) throw new SearchRestart();
      if (!response.ok) throw new Error("search_unavailable");
      const page = await response.json() as SearchPage;
      if (!Array.isArray(page.hits) || typeof page.snapshotRevision !== "string") throw new Error("search_response_invalid");
      return page;
    }, () => crypto.randomUUID());
    searchSessions.set(viewId, session);
  }
  if (criteria !== undefined) {
    // The descriptor records the filters so a restored tab re-runs the same query rather than an
    // empty one; the session's own state carries them for the pages already shown.
    void dispatch({
      kind: "search_filters", viewId,
      criteria: {
        text: criteria.text,
        ...(criteria.kind === undefined ? {} : { kind: criteria.kind }),
        ...(criteria.kinds === undefined ? {} : { kinds: criteria.kinds }),
        ...(criteria.tagKeys === undefined ? {} : { tagKeys: criteria.tagKeys }),
        ...(criteria.tagMode === undefined ? {} : { tagMode: criteria.tagMode }),
        ...(criteria.date === undefined ? {} : { date: criteria.date }),
      },
    });
  }
  const pending = criteria === undefined ? session.more() : session.submit(criteria);
  publishSearch();
  await pending;
  publishSearch();
}

function openScopedSearch(kind: SearchHit["kind"]): void {
  const id = `view-search-${kind}`;
  const hostId = servingHost();
  const existing = workspace.views.find((candidate) => (candidate.viewId === id || new RegExp(`^${id}-\\d+$`).test(candidate.viewId))
    && candidate.kind === "search" && candidate.hostId === hostId);
  if (existing) void dispatch({ kind: "activate", viewId: existing.viewId });
  else void dispatch({ kind: "open", placement: "tab", viewId: id, duplicateView: true,
    view: { kind: "search", hostId, target: {}, viewState: { text: "", kind } } });
}

/**
 * The comparison each Memory tab is showing.
 *
 * `docs/views/memory-workspace.md` §Revisions and diff makes the pairing a fact the page holds
 * rather than the component: a comparison is computed from two reads, and a rendering component
 * that fetched its own bodies would be the second data path the data link rules out.
 */
const memoryComparisons = new Map<string, MemoryComparisonViewModel>();

/**
 * The document a Memory reference names.
 *
 * `ohara://memory_revision/<documentId>` is the form the host emits, so the identity is read from
 * the reference rather than from `viewState.documentId`, which is optional and unused by this
 * client. Returning `undefined` leaves the comparison's cross-document check without a basis, which
 * is honest: a reference this client cannot read is not evidence that two revisions share a
 * document.
 */
function memoryDocumentIdOf(recordRef: string | undefined): string | undefined {
  if (recordRef === undefined) return undefined;
  try {
    const reference = new URL(recordRef);
    if (reference.protocol !== "ohara:" || reference.hostname !== "memory_revision") return undefined;
    return decodeURIComponent(reference.pathname.slice(1)) || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads both revisions of a picked pair and compares them.
 *
 * The refusal cases are decided by `compareRevisions` rather than here, so the page and this
 * function cannot disagree about which pairings are legal. A body that does not read leaves its
 * side absent, which the comparison reports as unavailable — that is the contract's answer for
 * "a readable revision against an unreadable one", not a silently shorter diff.
 */
async function loadMemoryComparison(viewId: string): Promise<void> {
  const view = workspace.views.find((candidate) => candidate.viewId === viewId && candidate.kind === "memory");
  const state = view?.viewState as { mode?: unknown; diffBase?: unknown; revision?: unknown; documentId?: unknown } | undefined;
  const base = typeof state?.diffBase === "string" ? state.diffBase : undefined;
  const target = typeof state?.revision === "string" ? state.revision : undefined;
  if (state?.mode !== "diff" || base === undefined || target === undefined) {
    memoryComparisons.delete(viewId);
    return;
  }
  const documentId = memoryDocumentIdOf(view?.target.recordRef);
  const recordRef = view?.target.recordRef;
  // Captured before the reads start: the reset may happen while they are in flight, and reading
  // the counter afterwards would compare the new value with itself.
  const generation = recordReadGeneration;

  /** One revision's body, or absent when the host would not serve it. */
  const read = async (revision: string): Promise<string | undefined> => {
    if (recordRef === undefined) return undefined;
    try {
      return await records.read({
        hostId: servingHost(), recordRef, revision, authorizationRevision: authorizationRevision(),
      });
    } catch {
      return undefined;
    }
  };

  const [before, after] = await Promise.all([read(base), read(target)]);
  /**
   * A read that started before an authority reset must not land after it.
   *
   * `forgetReadBodies` clears this map, but an in-flight pair would otherwise be written when it
   * finishes, repopulating text read under authority that no longer holds. The generation is the
   * same one the record bodies use, so both caches are invalidated by one event.
   */
  if (generation !== recordReadGeneration) return;
  const result = compareRevisions(
    // The document identity comes from the reference, which is what actually names the document:
    // `viewState.documentId` is optional and this client never writes it, so reading it here would
    // have made the cross-document check compare two empty strings and always pass.
    { documentId: documentId ?? "", revision: base, ...(before === undefined ? {} : { markdown: before }) },
    { documentId: documentId ?? "", revision: target, ...(after === undefined ? {} : { markdown: after }) },
  );
  memoryComparisons.set(viewId, isRefusal(result)
    ? { kind: "refused", reason: result.reason, detail: result.detail }
    : { kind: "compared", base: result.base, target: result.target });
  refresh();
}

/**
 * The state a view opens with, when its kind declares one.
 *
 * Every open site goes through this rather than writing `{}`: a kind that declares a `viewState`
 * and opens without one produces a tab that fails its own restore check and renders unavailable.
 * A kind that declares none keeps an empty object, because it has no reading state to seed.
 */
function viewStateFor(kind: ViewDescriptor["kind"]): Record<string, unknown> {
  return declaresViewState(kind) ? { ...initialViewState(kind) } : {};
}

function openSearchHit(hit: SearchHit): void {
  void dispatch({ kind: "open", placement: "tab", viewId: `view-${hit.kind}`, view: {
    hostId: servingHost(), kind: hit.kind, viewState: viewStateFor(hit.kind), target: {
      recordRef: hit.recordRef, revision: hit.revision, ...(hit.anchor === undefined ? {} : { anchor: hit.anchor }),
    },
  } });
}

/**
 * The usage records this client read for the attached run.
 *
 * `docs/host-connection-protocol.md` makes `usage` a published reference, so the
 * numbers live in a record rather than in the event. They are read here and kept apart
 * from the projection: the projection holds which references exist, and this holds what
 * the ones that were read said. A reference that has not been read is absent, which the
 * meter reports as unknown rather than as zero.
 */
const usageReadings = new Map<string, UsageReading>();
/** Usage references whose read failed, so the meter can say unread rather than unknown. */
const unreadUsage = new Set<string>();

/** Reads the usage records the projection names, once each. */
async function loadUsage(): Promise<void> {
  for (const reference of store.state().usageRefs) {
    if (usageReadings.has(reference) || unreadUsage.has(reference)) continue;
    const revision = revisionOf(reference);
    if (revision === undefined) continue;
    try {
      const reference_id = new URL(reference);
      const id = decodeURIComponent(reference_id.pathname.slice(1));
      const response = await hostRequest(
        pageAddress(),
        `/api/records/${encodeURIComponent(id)}?revision=${encodeURIComponent(revision)}`,
        { headers: sessionToken === undefined ? {} : { authorization: `Bearer ${sessionToken}` } },
      );
      if (!response.ok) throw new Error("usage_unavailable");
      const payload = (await response.json()) as { body?: unknown };
      // The body of a record is the published payload; some transports hand it back as
      // JSON text, so both shapes are accepted rather than assuming one.
      const body = typeof payload.body === "string" ? JSON.parse(payload.body) as unknown : payload.body;
      const reading = readUsageReading(store.state().runId ?? "", revision, body);
      if (reading === undefined) {
        // A record that is not a usage reading is a fact worth reporting, not a zero.
        unreadUsage.add(reference);
        continue;
      }
      usageReadings.set(reference, reading);
    } catch {
      unreadUsage.add(reference);
    }
  }
  refresh();
}

/** The readings, in the order the host published them. */
function usageReadingsInOrder(): UsageReading[] {
  return store.state().usageRefs.flatMap((reference) => {
    const reading = usageReadings.get(reference);
    return reading === undefined ? [] : [reading];
  });
}

/** Reads a confirmed record body at a concrete revision. */
const records = new QueryCache({
  async fetch(key) {
    const reference = new URL(key.recordRef);
    const id = decodeURIComponent(reference.pathname.slice(1));
    const response = await hostRequest(
      pageAddress(),
      `/api/records/${encodeURIComponent(id)}?revision=${encodeURIComponent(key.revision)}`,
      { headers: sessionToken === undefined ? {} : { authorization: `Bearer ${sessionToken}` } },
    );
    if (!response.ok) throw new Error("record_unavailable");
    const body = (await response.json()) as { body?: string };
    if (typeof body.body !== "string") throw new Error("record_unavailable");
    return body.body;
  },
});

/**
 * Exchanges the pairing token in the fragment for a browser session token.
 *
 * The token is removed from the address bar before the exchange, so it never
 * reaches history or a referrer.
 */
async function exchangePairingToken(): Promise<string | undefined> {
  const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const pairing = fragment.get("pair");
  if (pairing === null) {
    return sessionStorage.getItem("ohara.session") ?? undefined;
  }
  window.history.replaceState(null, "", window.location.pathname + window.location.search);

  // The pairing handshake is answered by the host, which is the page's own origin only when the host served the
  // document. Under the shell the fragment is never read (the token lane is the shell's), but a relative call
  // here would still be a request to the workspace scheme, so it is addressed the same way as every other.
  const response = await hostRequest(pageAddress(), "/auth/exchange", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: pairing }),
  });
  if (!response.ok) return undefined;
  const body = (await response.json()) as { token?: string };
  if (typeof body.token !== "string") return undefined;
  sessionStorage.setItem("ohara.session", body.token);
  return body.token;
}

/**
 * The inputs the view derivation needs, assembled once.
 *
 * Both the published cell and the shell's fallback read the same inputs, so
 * building the literal twice would let one of them drift: a field added to one
 * call site and not the other is exactly the omission the required fields are
 * meant to catch.
 */
function viewInputs(): ViewInputs {
  return {
    bodies,
    unreadable,
    workspace,
    // The sidebar's session list is built from the executions the connection has projected.
    // `undefined` rather than `[]` before a snapshot arrives: "no sessions" and "nothing received
    // yet" read differently to a user, and only the second is true at startup.
    executions:
      store.state().executions.size === 0
        ? undefined
        : [...store.state().executions.values()].map((row) => ({
            id: row.id,
            role: row.role,
            state: row.state,
            // What an unnamed session is displayed by. The projection carries them because the
            // store does: a row the host keeps and this drops would leave the list unable to name
            // a session except by its identity.
            ...(row.startedAt === undefined ? {} : { startedAt: row.startedAt }),
            ...(row.firstTaskSummary === undefined ? {} : { firstTaskSummary: row.firstTaskSummary }),
          })),
    // The sidebar's rows come from the host's own list, not from the attached run's executions:
    // `docs/app-experience.md` §Sidebar has Index and Find a session cover "sessions beyond the pages
    // loaded in Index", which only the host can answer.
    sessionQueries: queries.states(),
    sessionList,
    newRun: newRunReadiness,
    selectedExecutionId: readerSelection.selected(),
    heldExecutionId: readerSelection.heldSelection(),
    hostId: servingHost(),
    simulated,
    pending: pendingRequests.entries(),
    usage: usageReadingsInOrder(),
    overlay: openOverlay(),
  };
}

/**
 * Reads what a start would do, before the dialog offers one.
 *
 * `docs/app-experience.md` §New Run gives the dialog the configured launch host, the resolved model
 * profile and the two input references. All three are read from their owners rather than guessed: the
 * configuration comes over its own route, the inputs over theirs, and an input that cannot be read is
 * `undefined` — unreadable, which the dialog reports differently from empty.
 */
async function loadNewRunReadiness(): Promise<void> {
  // The page was served by a host or it was not; `window.location.origin` is `"null"` in a file
  // context, which is not an origin any request can be sent to.
  const origin = servingHost();
  const host = origin === "null" ? undefined : origin;
  let configuration: { text: string; parseErrors: ConfigurationParseError[] } | undefined;
  try {
    const response = await configurationOwner.read();
    configuration = { text: response.text, parseErrors: response.parseErrors };
  } catch {
    // No document is a state the dialog reports with its own reason; it is not an empty profile list.
    configuration = undefined;
  }
  const aboutMe = await readInputText("about-me");
  const whither = await readInputText("whither");
  newRunReadiness = readinessOf({ host, configuration, aboutMe, whither });
  refresh();
}

/**
 * One input's text, or `undefined` when it could not be read.
 *
 * The distinction is the contract's: "Readable but empty inputs show a warning without blocking",
 * while an unreadable one refuses the start — so an absent file answers `""` and a failed read answers
 * `undefined`.
 */
async function readInputText(kind: EditableInputKind): Promise<string | undefined> {
  try {
    const response = await http.request(inputRouteOf(kind), { method: "GET" });
    if (response.status !== 200) return undefined;
    const body = response.body as { text?: unknown } | undefined;
    return typeof body?.text === "string" ? body.text : "";
  } catch {
    return undefined;
  }
}

/**
 * Submits the start the dialog describes.
 *
 * `docs/app-experience.md` §New Run: "**Start Run** journals the request before sending and prevents
 * duplicate submission while unsettled. A confirmed start in the originating dialog opens the exact Run
 * returned by the host in a new tab. Refusal preserves the prompt. If the reply is lost, show an unknown
 * outcome and look up the original request on the original host, regardless of later preference
 * changes."
 *
 * The rules themselves live in `app/link/new-run-submission.ts`, which takes the journal, the transport
 * and the identity as arguments. What is left here is the device's half: the journal is the workspace
 * reducer's, and the tab that opens is the shell's.
 */
async function startRun(): Promise<void> {
  if (!canSubmit(newRunSubmission, newRunReadiness)) return;
  newRunSubmission = { kind: "sending", requestId: "", hostId: servingHost() };
  refresh();
  const requestId = controls.newRequestId();
  const hostId = servingHost();
  const prompt = promptOf(newRunPromptState);
  newRunSubmission = await submitNewRun({
    state: { kind: "idle" },
    readiness: newRunReadiness,
    requestId,
    hostId,
    ...(prompt === undefined ? {} : { prompt }),
    journal: {
      record: (key) => dispatch({ kind: "request_submitted", hostId: key.hostId, requestId: key.requestId }),
      settle: async (key) => { await dispatch({ kind: "request_settled", hostId: key.hostId, requestId: key.requestId }); },
    },
    transport: {
      start: (host, body) => http.request("/api/requests", { method: "POST", body: JSON.stringify(body) }),
      lookup: (host, id) => http.request(`/api/requests/${encodeURIComponent(id)}`, { method: "GET" }),
    },
  });

  if (newRunSubmission.kind === "started") {
    // "A confirmed start in the originating dialog opens the exact Run returned by the host in a new
    // tab" — the identity is the host's, not one this client predicted.
    newRunOpen = false;
    newRunPromptState = "";
    openRunView("tab", newRunSubmission.executionId);
  }
  refresh();
}

/** The input one editor view edits, read from the view id the shell opens it under. */
function inputKindOfView(viewId: string): EditableInputKind | undefined {
  // By prefix: the shell keeps splitting a region, so the second and third view of one target are
  // `editor-about-me-split`, `editor-about-me-split-2`, and an exact table would miss the third.
  if (viewId.startsWith("editor-about-me")) return "about-me";
  if (viewId.startsWith("editor-whither")) return "whither";
  return undefined;
}

/**
 * Reads one input through the host and records the answer for its tab.
 *
 * `docs/views/workspace-editor.md` §Drafts: reopening a target restores the draft rather than the
 * published content. A read therefore does not overwrite a draft the reader has already typed —
 * the answer is recorded, and the draft stays what the editor shows.
 */
/**
 * The host's side of an editor target, over the same request seam every other call uses.
 *
 * A non-success is thrown rather than returned as an answer: `openEditorSession` reports a conflict as a decision
 * and everything else as "the host could not be asked", so the distinction is made here once.
 */
function inputOwner(): InputOwner {
  return {
    async read(recordRef) {
      const kind = inputKindOf(recordRef);
      const response = await hostRequest(pageAddress(), inputRouteOf(kind));
      const answer = await readInputAnswer(response);
      if (answer.kind !== "loaded" || answer.revision === null) {
        throw new Error(answer.kind === "loaded" ? "this host does not publish its inputs" : answer.reason);
      }
      return { revision: answer.revision, text: answer.text ?? "" };
    },
    async save({ recordRef, text, expectedRevision }) {
      const kind = inputKindOf(recordRef);
      const response = await hostRequest(pageAddress(), inputRouteOf(kind), {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedRevision, text }),
      });
      if (response.status === 409) {
        const body = (await response.json()) as { current?: { text: string; revision: string } | null };
        if (body.current === null || body.current === undefined) throw new EditorRevisionConflict({ revision: "", text: "" });
        throw new EditorRevisionConflict(body.current);
      }
      const answer = await readInputAnswer(response);
      if (answer.kind !== "loaded" || answer.revision === null) {
        throw new Error(answer.kind === "loaded" ? "the host answered a save without a revision" : answer.reason);
      }
      return { revision: answer.revision, text: answer.text ?? "" };
    },
  };
}

/** The input a target reference names. */
function inputKindOf(recordRef: string): EditableInputKind {
  return recordRef.endsWith("/whither") ? "whither" : "about-me";
}

async function loadInput(viewId: string, kind: EditableInputKind): Promise<void> {
  // One read, through the session: it asks the host for the published revision and reads whatever draft the store
  // holds for the same target. Reading separately here would ask twice and could show one revision above another.
  if (inputEditing !== undefined) {
    await refreshEditors(viewId);
    return;
  }
  // A window whose store failed still shows the document; it just cannot keep a draft.
  try {
    const response = await hostRequest(pageAddress(), inputRouteOf(kind), {
      headers: sessionToken === undefined ? {} : { authorization: `Bearer ${sessionToken}` },
    });
    inputAnswers.set(viewId, await readInputAnswer(response));
  } catch (error) {
    // A transport failure is not "the host cannot do this": it is "we could not ask". Both draw
    // as unavailable, and the reason is what tells the reader which happened.
    inputAnswers.set(viewId, { kind: "unavailable", reason: (error as Error).message });
  }
  refresh();
}

/**
 * Saves the draft for one editor tab.
 *
 * §Save and conflict: "A save submits the target's expected revision together with the text. A
 * stale expected revision returns a conflict; the editor keeps the draft, shows the current
 * revision and offers a diff between the draft and the current content."
 */
async function saveInput(viewId: string): Promise<void> {
  if (inputEditing === undefined) return;
  try {
    if (await inputEditing.publish(viewId)) {
      inputAnswers.delete(viewId);
      void loadInput(viewId, inputKindOfView(viewId) ?? "about-me");
    } else {
      // The session answers "no" for a stale base and keeps the draft; the panel shows the conflict, and the
      // current revision is what the reader diffs against.
      const state = await inputEditing.open(viewId);
      inputAnswers.set(viewId, {
        kind: "conflict",
        draft: state.text,
        current: state.published.revision === "" ? null : state.published,
      });
    }
  } catch (error) {
    if (!(error instanceof InputUnavailable)) throw error;
    inputAnswers.set(viewId, { kind: "save-failed", draft: "", error: error.message });
  }
  refresh();
}

/**
 * The overlay the shell is showing, when it is showing one.
 *
 * One expression rather than two: the view derivation's `overlay` input and the shell cell's
 * `overlay` fact are the same question, and answering it twice is how a dismiss command would
 * disable itself while the palette it names is on screen.
 */
function openOverlay(): Overlay | undefined {
  return paletteOpen ? "palette" : trajectoryOpen ? "trajectory" : undefined;
}

/**
 * The shell facts as the composition root currently holds them.
 *
 * Gathered here rather than at the mount call site because they change on almost every action,
 * and a value collected once is exactly what made `Mod+K` set the flag without opening the dialog.
 */
function shellState(): ShellUiState {
  const refusal = newRunRefusal();
  const overlay = openOverlay();
  return {
    ...(overlay === undefined ? {} : { overlay }),
    newRun: {
      open: newRunOpen,
      prompt: newRunPrompt(),
      ...(refusal === undefined ? {} : { refusal }),
      pending: newRunPending(),
    },
    appearance,
    draftsCleared,
    followUpPending: followUpPending(),
    ...(scenarioError === undefined ? {} : { scenarioError }),
  };
}

/** Re-derives the view model and publishes it to the reactive cell. */
function refresh(): void {
  // The document states the scenario's logical time beside its appearance, so a
  // capture reads the time the run is at rather than noting that none is pinned.
  applyLogicalTime(simulated?.logicalTime);
  publishViewState(deriveViewModel(store.state(), viewInputs()));
  // The shell's own state is published beside the view model: it is read through a getter, so
  // publishing is what tells Svelte the dialog opened, the theme changed or a follow-up is pending.
  publishShellUiState(shellState());
}

function observedRunIdOfView(view: ViewDescriptor | undefined): string | undefined {
  return view?.hostId === servingHost() ? executionTargetOf(view) : undefined;
}

function applyObservationEffects(effects: RunObservationAttachmentEffect[]): void {
  for (const effect of effects) {
    if (effect.kind === "attach") socket.attach(effect.runId);
    else socket.detach(effect.runId);
  }
}

/**
 * Starts and stops configuration sessions as their views come and go.
 *
 * A session is opened when its view appears and dropped when the view is gone: the
 * document belongs to the host, and a closed tab holding a draft would keep text
 * nobody can see and nobody asked to save. The section a panel chose is dropped with
 * it, because the next open is a fresh panel and reopening an old section would
 * present a preference the reader did not restate.
 */
function syncConfigurationViews(previousViews: readonly ViewDescriptor[]): void {
  const previous = new Set(previousViews.filter((view) => view.kind === "configuration").map((view) => view.viewId));
  const current = new Set(workspace.views.filter((view) => view.kind === "configuration").map((view) => view.viewId));
  for (const viewId of previous) {
    if (current.has(viewId)) continue;
    configurationSessions.delete(viewId);
    configurationSections.delete(viewId);
    configurationErrors.delete(viewId);
    configurationSaving.delete(viewId);
  }
  for (const viewId of current) {
    if (previous.has(viewId) || configurationSessions.has(viewId)) continue;
    void loadConfiguration(viewId);
  }
  publishConfiguration();
}

/**
 * Reads a presentation when its tab appears and forgets it when the tab is gone.
 *
 * A presentation is a published record, so the read happens once per tab rather than on
 * every render. A closed tab drops its copy: the text is content the reader no longer has
 * on screen, and keeping it would leave a withdrawn or superseded report readable nowhere.
 */
function syncPresentationReads(previousViews: readonly ViewDescriptor[]): void {
  const before = new Set(previousViews.filter((view) => view.kind === "presentation").map((view) => view.viewId));
  const now = new Set(workspace.views.filter((view) => view.kind === "presentation").map((view) => view.viewId));
  for (const viewId of before) {
    if (!now.has(viewId)) presentationReads.delete(viewId);
  }
  for (const viewId of now) {
    if (before.has(viewId) || presentationReads.has(viewId)) continue;
    void readPresentationFor(viewId);
  }
}

/**
 * Reads the comparison a restored Memory tab says it is showing.
 *
 * `docs/views/memory-workspace.md` §Page contract puts `mode`, `diffBase` and `revision` in
 * `viewState`, so a restored page opens in the diff mode. The comparison itself is a read of two
 * bodies, and a restored tab that never loads them would show the section with nothing in it while
 * its own state claimed a pair.
 *
 * The previous-views comparison keeps this from re-reading on every unrelated render: the bodies
 * are read when a tab appears or its pair changes, not once per frame.
 */
function syncMemoryComparisons(previousViews: readonly ViewDescriptor[]): void {
  const before = new Map(previousViews.filter((view) => view.kind === "memory").map((view) => {
    const state = view.viewState as { mode?: unknown; diffBase?: unknown; revision?: unknown };
    return [view.viewId, state.mode === "diff" ? `${state.diffBase}\u0000${state.revision}` : ""] as const;
  }));
  for (const id of before.keys()) {
    if (!workspace.views.some((view) => view.viewId === id && view.kind === "memory")) memoryComparisons.delete(id);
  }
  for (const view of workspace.views) {
    if (view.kind !== "memory") continue;
    const state = view.viewState as { mode?: unknown; diffBase?: unknown; revision?: unknown };
    const pair = state.mode === "diff" ? `${state.diffBase}\u0000${state.revision}` : "";
    if (pair === "") continue;
    // Armed twice would read twice: the pair string is what changed, not the view identity.
    if (before.get(view.viewId) === pair && memoryComparisons.has(view.viewId)) continue;
    void loadMemoryComparison(view.viewId);
  }
}

/**
 * Writes one view's reading state into the descriptor and persists it.
 *
 * `docs/views/probe-workspace.md` §Tag selection state calls the query and open state "transient
 * reading state, coalesced like any other typing; they are not journal entries", and the page
 * contract puts the calendar's month and metric in `viewState` so a restored page shows the same
 * days. "Not journal entries" is about the operation record, not about the revision: the store's
 * save refuses a snapshot whose revision did not advance, so a change that skips the bump reaches
 * memory and then silently fails to persist.
 *
 * A reading-state change therefore advances the revision and writes no operation. Callers pass the
 * viewState they want merged, so the three sites cannot drift on how they spell the write.
 *
 * The kind is required rather than inferred. Folding three writers into one dropped the guard each
 * of them had, so a callback naming a view of another kind would have merged a probe calendar into
 * an editor and advanced its revision — a shape the per-kind validator then rejects on restore.
 */
function saveReadingState(kind: ViewDescriptor["kind"], viewId: string, viewState: Record<string, unknown>): void {
  const view = workspace.views.find((candidate) => candidate.viewId === viewId && candidate.kind === kind);
  if (view === undefined) return;
  workspace = {
    ...workspace,
    revision: workspace.revision + 1,
    views: workspace.views.map((candidate) => candidate === view
      ? { ...candidate, viewState: { ...candidate.viewState, ...viewState } }
      : candidate),
  };
  void workspaceSession?.save(workspace).then((saved) => {
    if (!saved) markWorkspaceUnsaved();
  }).catch(() => markWorkspaceUnsaved());
}

/** Applies one workspace intent and re-renders through the projection change. */
async function dispatch(intent: WorkspaceIntent): Promise<boolean> {
  const result = applyIntent(workspace, intent, {
    at: new Date().toISOString(),
    operationId: crypto.randomUUID(),
  });
  const previousViews = workspace.views;
  const changed = workspace !== result.snapshot;
  workspace = result.snapshot;
  const saving = changed ? workspaceSession?.save(workspace, result.operation) : undefined;
  if (previousViews !== workspace.views) {
    const previousRuns = new Map(previousViews.map((view) => [view.viewId, observedRunIdOfView(view)]));
    const nextRuns = new Map(workspace.views.map((view) => [view.viewId, observedRunIdOfView(view)]));
    for (const [id, run] of previousRuns) {
      if (run !== undefined && run !== nextRuns.get(id)) applyObservationEffects(observationInterests.release(id));
    }
    for (const [id, run] of nextRuns) {
      if (run !== undefined && run !== previousRuns.get(id)) applyObservationEffects(observationInterests.retain(id, run));
    }
    syncConfigurationViews(previousViews);
    syncPresentationReads(previousViews);
    syncMemoryComparisons(previousViews);
  }
  if (result.unsupported !== undefined) {
    console.warn(`unsupported workspace capability: ${result.unsupported}`);
  }
  refresh();
  if (!changed) return false;
  const saved = await saving === true;
  if (!saved) markWorkspaceUnsaved();
  return saved;
}

/**
 * The view kind a record reference names, when it names one this build renders.
 *
 * `ohara://<kind>/<id>` is the reference form (`src/storage/reference.ts` lists the
 * kinds), so the kind is read from the reference rather than guessed from the view that
 * held it: an unavailable tab may have been pointed at a kind other than its own, and
 * opening the source should show what the reference actually names.
 */
function recordKindOf(recordRef: string): ViewDescriptor["kind"] | undefined {
  try {
    const reference = new URL(recordRef);
    if (reference.protocol !== "ohara:") return undefined;
    const known: ViewDescriptor["kind"][] = ["home", "run", "fork", "probe", "memory", "search",
      "toolset", "storage", "configuration", "presentation", "editor"];
    const kind = reference.hostname;
    return known.includes(kind as ViewDescriptor["kind"]) ? kind as ViewDescriptor["kind"] : undefined;
  } catch {
    return undefined;
  }
}

function openRunView(placement: OpenPlacement = "tab", targetRunId = runId): void {
  if (targetRunId === undefined) return;
  dispatch({
    kind: "open",
    viewId: `view-run-${targetRunId}`,
    // The target names the execution, not a record revision: a run view follows
    // the execution's current state, so pinning a revision here would freeze it
    // at a position the client never confirmed.
    view: { hostId: servingHost(), kind: "run", target: { recordRef: `ohara://execution/${encodeURIComponent(targetRunId)}` }, viewState: {} },
    placement,
  });
}

/**
 * Reads the bodies of the entries the projection knows about.
 *
 * A body is read only for a confirmed entry reference, and a failed read leaves
 * the row without text rather than substituting a placeholder. The revision
 * comes from the reference the host published: inventing one would ask for a
 * revision the client never confirmed.
 */
let recordReadGeneration = 0;

async function loadBodies(): Promise<void> {
  const generation = recordReadGeneration;
  for (const entry of store.state().entries.values()) {
    if (bodies.has(entry.entryRef)) continue;
    const revision = revisionOf(entry.entryRef);
    if (revision === undefined) continue;
    try {
      const body = await records.read({
        hostId: servingHost(),
        recordRef: entry.entryRef,
        revision,
        // The authority the read is made under. The host binds a cursor to the
        // authorization revision it was issued under, so the cursor is the
        // client's only evidence of that revision; a revocation invalidates the
        // cursor, and the cache entry with it.
        authorizationRevision: authorizationRevision(),
      });
      if (generation !== recordReadGeneration) return;
      bodies.set(entry.entryRef, body);
      unreadable.delete(entry.entryRef);
    } catch {
      if (generation !== recordReadGeneration) return;
      // A read that failed is not a read that has not happened. Recording the
      // failure keeps the row from reading as an empty turn the agent produced.
      unreadable.add(entry.entryRef);
    }
  }
  refresh();
}

/**
 * The authority the client's reads are made under.
 *
 * A cursor is bound to the authorization revision it was issued under, so a
 * cursor that the host still accepts is evidence that the authority has not
 * changed. Without one the client has no evidence, and says so rather than
 * claiming an authority it cannot name.
 */
function authorizationRevision(): string {
  return store.state().cursor ?? "unattached";
}

/** Reads the concrete revision a published reference names. */
function revisionOf(recordRef: string): string | undefined {
  try {
    const revision = new URL(recordRef).searchParams.get("revision");
    return revision === null || revision.length === 0 ? undefined : revision;
  } catch {
    return undefined;
  }
}

/**
 * Drops every body read under authority or a dataset that no longer holds.
 *
 * Two paths need this and they are the same operation: a reset means the
 * authority the reads were made under is gone, and a dataset replacement means
 * the references name content in a run that no longer exists. Keeping either
 * would serve text the client can no longer justify.
 *
 * A presentation read is one of these bodies. `docs/presentation-harness.md` §Recipient and
 * publication lifecycle: "Source revocation withdraws affected projections; cached client
 * content is cleared on authorization reset." `presentationReads` holds the report text the
 * renderer shows, so leaving it here would serve a withdrawn report's body after the authority
 * that permitted it was gone — which is exactly the case the sentence is about.
 */
function forgetReadBodies(): void {
  recordReadGeneration += 1;
  records.clearHost(servingHost());
  bodies.clear();
  unreadable.clear();
  for (const search of searchSessions.values()) search.clear();
  searchSessions.clear();
  publishSearch();
  // The presentation tabs stay where they are and re-read on the next activation: dropping the
  // text is not closing the reader's tab.
  presentationReads.clear();
  /**
   * A comparison holds both document bodies, so it is content read under the authority that just
   * changed — the same reason the record bodies above are dropped. The tab stays where it is, and
   * the next sync reads the pair again under the current authorization; a comparison that cannot
   * be re-read then reports unavailable rather than showing the text from before the reset.
   */
  memoryComparisons.clear();
  // Dropping the text is not the whole operation: a tab still open in the diff mode has to read
  // its pair again under the new authority, or it stays blank until the reader picks the pair
  // again. Both reset call sites want that, so it lives here rather than beside each of them.
  syncMemoryComparisons([]);
  refresh();
}

// The socket emits its own state as a frame, so the projection has one entry
// point and a recorded sequence replays the same connection state.
void (async () => {
  for await (const frame of socket.frames()) {
    const outcome = store.apply(frame);
    if (outcome.kind === "reset_required") {
      // The socket reattaches its current run without a cursor. The cursor was
      // bound to the authority the reads were made under, so every body read
      // under that authority is dropped rather than revalidated. What the reader
      // is reading is not authority-dependent, so the selection stays and the
      // socket restates it with the subscription it renews.
      forgetReadBodies();
    }
    // A snapshot and a caught-up replay are the two frames that mean "the
    // attachment succeeded". Stated once, so a third frame that means the same
    // thing is one edit rather than two places to find.
    const attached = frame.type === "snapshot" || frame.type === "caught_up";
    if (attached) {
      // Opening a run is looking at it: the workspace displays the run's main
      // execution, so a reader that has clicked nothing is already reading one.
      // The claim names that execution rather than the run, because the run
      // identity is not an execution identity — a child or fork link displays an
      // execution of its own.
      //
      // `caught_up` is here because a cursor does not imply the claim was made:
      // a snapshot that arrived before the run had a main execution sets the
      // cursor and claims nothing, and the reattach that follows is answered with
      // events and `caught_up` rather than with another snapshot. Claiming only on
      // a snapshot would leave that reader with no recipient until they clicked.
      // A reader who did state a selection is unaffected: `observeDefault` returns
      // nothing once a statement exists, and the socket restates it itself.
      const main = [...store.state().executions.values()].find((row) => row.role === "main");
      const attachedRunId = store.state().runId;
      if (main !== undefined && attachedRunId !== undefined) {
        sendSelectionFrames(readerSelection.observeDefault(main.id), attachedRunId);
      }
    }
    if (attached) {
      // An attachment succeeding is also when an unanswered submission is read
      // again: the host kept the answer while the link was down, and the reader is
      // still owed it. Asking only on a snapshot would leave an action pending
      // forever across exactly the loss the sweep is for.
      void readOutstandingAnswers();
    }
    // Every applied frame publishes a new view model; without this the shell
    // would keep rendering the state it saw at mount.
    refresh();
    if (frame.type === "snapshot" || frame.type === "event") {
      void loadBodies();
      // Usage arrives as published references, so it is read on the same frames the
      // bodies are: a snapshot names the ones the run already produced, and an event
      // adds one as the run publishes it.
      void loadUsage();
    }
  }
})();

/**
 * The development surface, when this host exposes one.
 *
 * The client is created unconditionally; `describe` reports an absent surface as
 * undefined, so an ordinary host simply never shows the indicator. The token is
 * read at call time because it arrives after the first render.
 */
/**
 * The one HTTP transport both clients share.
 *
 * The token is read at call time because it arrives after the first render, and
 * a request made before it would be rejected as unauthenticated.
 */
const http: { request(path: string, init: { method: string; body?: string }): Promise<{ status: number; body: unknown }> } = {
  async request(path, init) {
    // Absolute against the host, through the same helper every other request in this file uses, so there is one
    // place that decides which origin a request leaves for.
    const response = await hostRequest(pageAddress(), path, {
      method: init.method,
      headers: {
        ...(sessionToken === undefined ? {} : { authorization: `Bearer ${sessionToken}` }),
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: init.body }),
    });
    return { status: response.status, body: await response.json().catch(() => undefined) };
  },
};

const development = new DevelopmentClient(http);
const controls = new ControlClient(http);

/**
 * Reads and writes the configuration document over the host's own route.
 *
 * `docs/views/app-configuration.md` §Host payload: the revision is what a save
 * names, and the host answers a stale one with a conflict rather than overwriting
 * it. The three non-throwing outcomes are translated here because they are results
 * the panel shows differently; anything else is a save that did not reach the host.
 */
const configurationOwner: ConfigurationOwner = {
  async read() {
    const response = await http.request("/api/configuration", { method: "GET" });
    if (response.status !== 200) throw new Error(`configuration_unavailable (${response.status})`);
    const body = response.body as Partial<ConfigurationDocument> | undefined;
    if (typeof body?.text !== "string" || typeof body.revision !== "string" || typeof body.path !== "string") {
      throw new Error("configuration_malformed");
    }
    return {
      path: body.path,
      revision: body.revision,
      text: body.text,
      parseErrors: Array.isArray(body.parseErrors) ? body.parseErrors : [],
    };
  },
  async save(request) {
    const response = await http.request("/api/configuration", {
      method: "PUT",
      body: JSON.stringify(request),
    });
    if (response.status === 200) {
      const body = response.body as { revision?: unknown } | undefined;
      if (typeof body?.revision !== "string") throw new Error("configuration_malformed");
      return { kind: "saved", revision: body.revision };
    }
    if (response.status === 409) {
      const body = response.body as { currentRevision?: unknown } | undefined;
      return {
        kind: "conflict",
        currentRevision: typeof body?.currentRevision === "string" ? body.currentRevision : "",
      };
    }
    if (response.status === 422) {
      const body = response.body as { parseErrors?: unknown } | undefined;
      return {
        kind: "invalid",
        parseErrors: Array.isArray(body?.parseErrors) ? body.parseErrors as ConfigurationParseError[] : [],
      };
    }
    throw new Error(`configuration_save_failed (${response.status})`);
  },
};

/**
 * One configuration session per view.
 *
 * Keyed by view identity rather than by host: two tabs may open the panel at
 * different sections, and each has its own draft and its own idea of which revision
 * it edited. Sharing one session would let one tab's Save write another's text.
 */
const configurationSessions = new Map<string, ConfigurationSession>();

/** The sections the panels chose, by view identity. */
const configurationSections = new Map<string, ConfigurationSectionId>();

/**
 * The section each Storage tab is on, by view identity.
 *
 * A section is a region of one page rather than a view identity, so it is not part of the
 * descriptor: it belongs to the tab's own choice, and two Storage tabs may sit on
 * different sections.
 */
const storageSections = new Map<string, StorageSectionId>();

/**
 * The storage page's state.
 *
 * The host serves no storage route in this build, so the state reports every section as
 * unavailable with the capability it lacks. It is derived once rather than per view: the
 * answer is the same for all of them, and recomputing it per render would suggest the
 * client were polling a source it does not have.
 */
const storageModel: StorageManagementViewModel = emptyStorageManagement();

/**
 * The tag filter each Probe tab showed.
 *
 * A UI mirror of the recorded descriptor, not a second source: it exists so a render does
 * not have to re-read the snapshot's `viewState`, and the write below updates both in one
 * step so they cannot disagree.
 */
const probeTagFilters = new Map<string, TagSelection>();

/**
 * The presentations this client read, by view identity.
 *
 * `docs/presentation-harness.md`: a published presentation is a record the recipient reads,
 * so this holds what was read rather than what the run announced. A reference that has not
 * resolved stays absent, and the view says why instead of rendering an empty report.
 */
const presentationReads = new Map<string, { model?: PresentationViewModel; reason?: string }>();

/** Reads the presentation one tab names, at the revision it recorded. */
async function readPresentationFor(viewId: string): Promise<void> {
  const view = workspace.views.find((candidate) => candidate.viewId === viewId && candidate.kind === "presentation");
  const recordRef = view?.target.recordRef;
  const revision = view?.target.revision;
  // Captured before the read starts, so a reset that lands while it is in flight is detectable:
  // reading the counter afterwards would compare the new value with itself.
  const generation = recordReadGeneration;
  if (recordRef === undefined) {
    presentationReads.set(viewId, { reason: "This tab names no presentation record to read." });
    refresh();
    return;
  }
  if (revision === undefined) {
    // A presentation is a published revision; reading without one would ask the host for a
    // revision the client never confirmed.
    presentationReads.set(viewId, { reason: "This tab names no revision, so there is no published payload to read." });
    refresh();
    return;
  }
  try {
    const body = await records.read({
      hostId: servingHost(), recordRef, revision, authorizationRevision: authorizationRevision(),
    });
    /**
     * A read started before an authority reset must not publish after it.
     *
     * `forgetReadBodies` clears this map, but a read already in flight would otherwise be written
     * when it finishes, showing a report body read under authority that no longer holds.
     * `docs/app-workspace.md` requires cached sensitive content to be cleared on an authorization
     * reset; clearing is not enough on its own if a pending read can repopulate it.
     */
    if (generation !== recordReadGeneration) return;
    const payload = JSON.parse(body) as {
      capabilityId?: unknown; payload?: unknown; actionIds?: unknown;
      superseded?: unknown; withdrawn?: unknown;
    };
    const capabilityId = typeof payload.capabilityId === "string" ? payload.capabilityId : undefined;
    if (capabilityId === undefined) {
      presentationReads.set(viewId, { reason: "The published record does not declare a presentation capability." });
    } else {
      const model = readPresentation({
        capabilityId, revision, payload: payload.payload,
        superseded: payload.superseded === true, withdrawn: payload.withdrawn === true,
        actionIds: Array.isArray(payload.actionIds)
          ? payload.actionIds.filter((id): id is string => typeof id === "string") : [],
      });
      presentationReads.set(viewId, model === undefined
        ? { reason: `This client has no renderer for the ${capabilityId} payload this record carries.` }
        : { model });
    }
  } catch {
    // A failure after a reset is not this tab's answer either: the read was made under authority
    // that has since changed, so the reason it failed describes the old state.
    if (generation !== recordReadGeneration) return;
    presentationReads.set(viewId, { reason: "The presentation could not be read from this host." });
  }
  refresh();
}

/** The last refusal a panel showed, by view identity, until the next attempt. */
const configurationErrors = new Map<string, { kind: "conflict" | "invalid" | "failed"; message: string }>();

/**
 * The current file text, kept for the panel to compare a conflicted draft against.
 *
 * `docs/views/app-configuration.md` §Raw file editing requires the diff to be offered rather than
 * the reader being told to reload: a panel that only says "reload to compare" has discarded the
 * comparison it promised. Cleared when the panel reloads or the draft is discarded, because at that
 * point there is no conflicting draft left to compare.
 */
const configurationConflictBases = new Map<string, string>();

/** The panels currently saving, so their Save button cannot be pressed twice. */
const configurationSaving = new Set<string>();

/** The section a configuration descriptor names, when it names one. */
function descriptorSection(viewId: string): ConfigurationSectionId | undefined {
  const view = workspace.views.find((candidate) => candidate.viewId === viewId && candidate.kind === "configuration");
  return readConfigurationSection(view?.viewState);
}

function publishConfiguration(): void {
  const views = new Map<string, ConfigurationPanelState>();
  for (const [viewId, session] of configurationSessions) {
    const state = session.state;
    views.set(viewId, {
      // A section chosen in the panel wins; otherwise the descriptor's own state is
      // read, so a link that opened this view at one section lands there.
      section: configurationSections.get(viewId) ?? descriptorSection(viewId) ?? "profiles",
      state: state.kind === "ready"
        ? {
            kind: "ready",
            // The parse errors a panel shows are the ones the host reported for the
            // text it last saw; a draft that has not been submitted has none.
            document: { ...state.document, parseErrors: state.document.parseErrors },
          }
        : state,
      text: session.text(),
      edited: session.edited(),
      ...(session.baseRevision() === undefined ? {} : { baseRevision: session.baseRevision() }),
      ...(configurationErrors.has(viewId) ? { lastError: configurationErrors.get(viewId)! } : {}),
      ...(configurationConflictBases.has(viewId) ? { conflictBase: configurationConflictBases.get(viewId)! } : {}),
      ...(configurationSaving.has(viewId) ? { saving: true } : {}),
    });
  }
  publishConfigurationViews(views);
}

/** Opens (or reuses) the panel session for one configuration view. */
async function configurationSessionFor(viewId: string): Promise<ConfigurationSession> {
  const existing = configurationSessions.get(viewId);
  if (existing !== undefined) return existing;
  const session = await openConfigurationSession(configurationOwner);
  configurationSessions.set(viewId, session);
  return session;
}

/**
 * The first-use path.
 *
 * `docs/user-guide.md` §First-use path: first use has an end — configure a model,
 * produce a first result, then let that result introduce history and forking — and it
 * is one path built on the capability rather than the capability's definition. Each
 * step declares the fact that completes it, so a reader who does the work does not
 * also have to tell the guide.
 */
const FIRST_USE_GUIDE: GuidePath = {
  guideId: "first-use",
  version: 1,
  steps: [
    {
      stepId: "configure-model",
      title: "Configure a model profile",
      body: "Edit the configuration document below. This panel holds nonsecret settings and a reference to the credential the host operator already installed.",
      completion: { kind: "durable_write", subjectRef: "ohara://configuration" },
    },
    {
      stepId: "inspect-record",
      title: "Inspect something real",
      body: "Open Search, choose a record and read it in its own tab. A development host serves a designed dataset, so exploring needs no provider account.",
      completion: { kind: "record_exists", subjectRef: "ohara://record/first" },
    },
    {
      stepId: "read-limits",
      title: "Read the recursion limits",
      body: "Depth, invocations and goal rounds bound what the agent may do. They are in the same document, and you can change them here.",
      completion: { kind: "acknowledged", by: "user" },
    },
  ],
};

const GUIDE_STORAGE_KEY = "ohara.guide";

/**
 * The guide progress this device recorded.
 *
 * Progress is device-local — `docs/user-guide.md` §Guidance capability — so it lives
 * in local storage rather than in the workspace snapshot: it is about what this
 * reader has been shown, not about how tabs are arranged, and clearing a layout must
 * not reset the guide.
 */
function readGuideProgress(): GuideProgress | undefined {
  try {
    const stored = localStorage.getItem(GUIDE_STORAGE_KEY);
    if (stored === null) return undefined;
    const parsed = JSON.parse(stored) as Partial<GuideProgress> | null;
    if (parsed === null || typeof parsed.guideId !== "string" || typeof parsed.version !== "number"
      || !Array.isArray(parsed.completedStepIds) || !Array.isArray(parsed.skippedStepIds)) return undefined;
    return {
      guideId: parsed.guideId,
      version: parsed.version,
      completedStepIds: parsed.completedStepIds.filter((id): id is string => typeof id === "string"),
      skippedStepIds: parsed.skippedStepIds.filter((id): id is string => typeof id === "string"),
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    // A damaged record is treated as absent rather than as an error: the guide is
    // guidance, and refusing to open the workspace over it would be the wrong trade.
    return undefined;
  }
}

let guideProgress: GuideProgress | undefined = readGuideProgress();
let guideAcknowledged = false;
/** Whether this session saw the host acknowledge a configuration save. */
let configurationSavedOnce = false;

function writeGuideProgress(next: GuideProgress): void {
  guideProgress = next;
  try {
    localStorage.setItem(GUIDE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // A device that cannot store progress still shows the path; its state then lasts
    // as long as the page, and nothing else depends on it.
  }
}

/**
 * The facts the first-use path completes on.
 *
 * Each is something this client actually established: a configuration save the host
 * acknowledged in this session, a record whose body was read, and the reader's own
 * acknowledgment. None is inferred from having visited a page.
 */
function guideFacts(): GuideFacts {
  return {
    ...EMPTY_GUIDE_FACTS,
    durableWrites: configurationSavedOnce ? new Set(["ohara://configuration"]) : new Set(),
    existingRecords: [...bodies.keys()].some((ref) => ref.includes("ohara://record/"))
      ? new Set(["ohara://record/first"]) : new Set(),
    acknowledged: guideAcknowledged,
  };
}

/** The reviewed first-use path, with the current facts recorded into progress. */
function firstUseGuide(): ReturnType<typeof reviewGuide> {
  const facts = guideFacts();
  if (guideProgress === undefined) {
    guideProgress = emptyGuideProgress(FIRST_USE_GUIDE, new Date().toISOString());
  }
  const recorded = recordCompletion(guideProgress, FIRST_USE_GUIDE, facts, new Date().toISOString());
  if (recorded !== guideProgress) writeGuideProgress(recorded);
  return reviewGuide(FIRST_USE_GUIDE, guideProgress, facts);
}

/**
 * Reads the configuration for one view and publishes what the panel shows.
 *
 * The read happens when the view is opened rather than on every render: the file
 * belongs to the host, and reading it on each paint would turn a panel into a poll.
 */
async function loadConfiguration(viewId: string): Promise<void> {
  await configurationSessionFor(viewId);
  // Only the panel cell changes: the projection did not move, so re-deriving the
  // view model here would be a second render of the same facts.
  publishConfiguration();
}

/**
 * Submits one panel's draft.
 *
 * The request identity is minted before the write leaves, so a save whose answer was
 * lost is read again by that identity rather than submitted as a second edit —
 * `docs/views/app-configuration.md` §Save and effect requires the reconciliation.
 * The three refusals the panel shows are kept apart because they ask different
 * things of the reader: a conflict wants a comparison, a parse error wants a fix,
 * and a transport failure wants another attempt.
 */
async function saveConfiguration(viewId: string): Promise<void> {
  const session = configurationSessions.get(viewId);
  if (session === undefined || configurationSaving.has(viewId)) return;
  configurationSaving.add(viewId);
  configurationErrors.delete(viewId);
  publishConfiguration();
  try {
    const outcome = await session.save(crypto.randomUUID());
    if (outcome.kind === "saved") {
      // The guide completes its configuration step on an acknowledged write, so the
      // fact is recorded here — where the host's answer arrived — rather than from the
      // panel having been open.
      configurationSavedOnce = true;
    } else if (outcome.kind === "conflict") {
      configurationErrors.set(viewId, {
        kind: "conflict",
        message: `The configuration changed since it was read (now ${outcome.currentRevision || "an unseen revision"}). Your draft is kept and shown against the current file.`,
      });
      /**
       * `docs/views/app-configuration.md` §Raw file editing: "the panel offers a diff between the
       * edited text and the current file rather than discarding either side." So the current file
       * is read here, on the conflict, and kept as the comparison base — the draft stays in the
       * session and neither side is thrown away.
       */
      try {
        const current = await configurationOwner?.read();
        if (current !== undefined) configurationConflictBases.set(viewId, current.text);
      } catch {
        // A conflict whose current file cannot be read is still a conflict: the message names the
        // revision and the draft is untouched, so the reader is not worse off than before the save.
      }
    } else if (outcome.kind === "invalid") {
      configurationErrors.set(viewId, {
        kind: "invalid",
        message: "The configuration did not parse, so the host did not write it. Fix the text and save again.",
      });
    } else if (outcome.kind === "failed") {
      configurationErrors.set(viewId, { kind: "failed", message: `The save did not reach the host: ${outcome.reason}` });
    }
  } finally {
    configurationSaving.delete(viewId);
    publishConfiguration();
    refresh();
  }
}

/**
 * States what this reader is reading, to the tracker and to the host.
 *
 * One function because both halves are one fact: the tracker decides which
 * frames the move produces, and the socket is the only thing that can send them.
 * Stating it in two places would let the two disagree about what the reader
 * reads.
 */
function stateSelection(executionId: string, attachedRunId: string): void {
  sendSelectionFrames(readerSelection.observe(executionId), attachedRunId);
}

/**
 * Sends the frames one statement produced.
 *
 * The frames are always sent together and always to the connection's current run,
 * so the loop is stated once: three copies is how one of them ends up sending a
 * frame against the run it was attached to yesterday.
 */
function sendSelectionFrames(frames: SelectionFrame[], attachedRunId: string): void {
  for (const frame of frames) socket.select(attachedRunId, frame.executionId, frame.presentationInterest);
}

/**
 * The checkpoint a Fork branches from when the caller names none.
 *
 * A Fork asks a question about the work as it stands, so it starts from the newest
 * resumable frame of the execution it is about — the last one the host reported,
 * because the projection keeps capture order. Only resume lets the reader pick,
 * because only resume restarts work from a chosen point. The execution is a
 * parameter rather than a lookup: a Fork branched from another execution's
 * checkpoint would continue the wrong work.
 */
function newestResumable(state: ProjectionState, executionId: string): string | undefined {
  return executionCheckpoints([...state.checkpoints.values()], executionId, (row) => row.resumable)
    .map((row) => row.id)
    .at(-1);
}

/** The revision the user is looking at, which a control submission must match. */
function selectedRevision(id: string): number | undefined {
  return store.state().executions.get(id)?.revision;
}

/**
 * The control a reader asked for, before it becomes a request.
 *
 * One field per thing the reader had to supply, and only the ones that action
 * needs: a stop names nothing else, a resume names the frame, a fork names the
 * frame and the question. Two optional same-typed positionals would let a fork be
 * submitted with its question in the checkpoint slot, which the type would not
 * catch because both are strings.
 */
type ControlRequest =
  | { action: "stop" }
  | { action: "resume"; checkpointId: string }
  | { action: "fork"; question: string }
  /**
   * A follow-up.
   *
   * It is a control rather than a document write: `docs/run-lifecycle.md` §Actions
   * makes `wake` the action that queues or activates work, so it goes through the same
   * submission path — recorded before it leaves, reconciled by its request identity —
   * as stop and resume.
   */
  | { action: "wake"; prompt: string };

/**
 * Submits one control action and reports a rejection rather than swallowing it.
 *
 * The checkpoint a resume continues from is the reader's choice; the one a Fork
 * branches at is the newest resumable frame of the same execution, because a Fork
 * asks about the work as it stands. Both are resolved here so the reference can be
 * recorded before the submission leaves.
 */
async function submitControl(request: ControlRequest): Promise<void> {
  const state = store.state();
  const active = viewState()?.activeView;
  if (active?.kind === "run" || active?.kind === "fork") {
    const descriptor = workspace.views.find((view) => view.viewId === active.viewId);
    const target = observedRunIdOfView(descriptor);
    if (target === undefined || target !== state.runId) return;
  }
  const id = controlledExecutionId(state, readerSelection);
  if (id === undefined) return;
  const revision = selectedRevision(id);
  if (revision === undefined) return;
  // The checkpoint a resume continues from, or the one a Fork branches at. Both
  // are chosen here so the reference can be recorded before the submission leaves:
  // a caller that has to await a response to learn the identity has nothing
  // recorded for the loss the reference exists to survive. A stop and a wake name
  // none: neither continues work from a recorded position.
  const needsCheckpoint = request.action === "resume" || request.action === "fork";
  const checkpointId = request.action === "resume" ? request.checkpointId
    : request.action === "fork" ? newestResumable(state, id) : undefined;
  if (needsCheckpoint && checkpointId === undefined) return;
  if (request.action === "wake" && request.prompt.trim().length === 0) {
    // The control is disabled without a prompt; reaching here means the caller asked
    // to send text it does not have.
    scenarioError = "a follow-up needs a message";
    refresh();
    return;
  }
  if (request.action === "fork" && request.question.trim().length === 0) {
    // The control is disabled without a question; reaching here means the caller
    // asked for a fork it cannot describe.
    scenarioError = "a fork needs a question";
    refresh();
    return;
  }

  // `docs/app-workspace.md`: "A submission is recorded before its acceptance is
  // presented, and its reference is dropped by the answer that settles it." The
  // identity is minted here rather than inside the client so it exists before the
  // request does, and both records — the journal's reference and this session's
  // pending row — are written while the outcome is still unknown. A rejection
  // then settles them like any other answer.
  const requestId = controls.newRequestId();
  const hostId = servingHost();
  if (!await dispatch({ kind: "request_submitted", hostId, requestId })) {
    void dispatch({ kind: "request_settled", hostId, requestId });
    scenarioError = "The request was not sent because it could not be saved locally.";
    refresh();
    return;
  }
  pendingRequests.submit({ hostId, requestId, executionId: id, answer: "submitted", answered: false });
  if (request.action === "wake") outstandingFollowUp = requestId;

  try {
    const target = { executionId: id, expectedRevision: revision, requestId };
    let outcome: ControlOutcome;
    if (request.action === "stop") {
      outcome = await controls.stop(target);
    } else if (request.action === "wake") {
      // A follow-up is a control action here, not a separate message route: the host
      // queues it behind a running execution or activates a waiting one, and the
      // reader is told acceptance rather than completion like every other action.
      outcome = await controls.wake({ ...target, prompt: request.prompt });
    } else if (checkpointId === undefined) {
      // Unreachable: a checkpoint-bearing action returns above when no frame was
      // found. It is stated as a return rather than an assertion so the types agree
      // without a `!` claiming what the code did not check.
      return;
    } else if (request.action === "resume") {
      outcome = await controls.resume({ ...target, checkpointId });
    } else {
      outcome = await controls.fork({ ...target, checkpointId, question: request.question });
    }
    // Acceptance is not completion, so the reference stays until the host reports
    // what became of it; this records the word the host used about it now.
    applyAnswer({ hostId, requestId }, outcome.state);
    scenarioError = undefined;
  } catch (error) {
    // Two failures, two outcomes. A refusal is an answer — the host read the
    // request and declined it — so the reference is dropped like any settled one,
    // and the reader is told why. A transport failure is the case the reference
    // exists for: the host may have recorded the request and acted, so it stays
    // pending and the next caught-up replay asks again.
    if (error instanceof ControlRefusal) {
      // A refusal is not an execution state, so the row is dropped rather than
      // recorded: the answer is that this submission will not happen.
      pendingRequests.settle({ hostId, requestId });
      if (requestId === outstandingFollowUp) outstandingFollowUp = undefined;
      dispatch({ kind: "request_settled", hostId, requestId });
    }
    scenarioError = error instanceof Error ? error.message : "control_failed";
  }
  refresh();
}

/**
 * Reads every submission this client still holds an answer for.
 *
 * `docs/views/run-workspace.md` §Controls and view forms: a control is visibly
 * pending until durable acceptance, and after a network loss it is reconciled by
 * the `(hostId, requestId)` pair. The loss is what makes this a sweep rather than
 * a follow-up: the answer that was lost is exactly the one no local callback will
 * ever see, so nothing else asks again.
 */
async function readOutstandingAnswers(): Promise<void> {
  const settled = await reconcileOutstanding(
    { entries: () => workspace.pendingRequestRefs },
    servingHost(),
    (requestId) => controls.reconcile(requestId),
  );
  for (const entry of settled) applyAnswer(entry.key, entry.outcome.state);
  // `docs/presentation-harness.md` §Controls: "A refusal ends pending and displays the
  // reason." The direct-submit path already surfaces this text; reconciliation is the same
  // answer arriving by the other route, and a refusal whose reason is dropped settles the row
  // while telling the reader nothing.
  const refusal = refusalReasonOf(settled);
  // The identity travels with the reason: an alert that says only what went wrong leaves the
  // reader unable to tell which action it was about. `refusedRequest` belongs to the
  // observation projection, which learns a refusal from its own frame, so this path reports
  // through the alert the shell already renders.
  if (refusal !== undefined) scenarioError = `Request ${refusal.requestId} was refused: ${refusal.message}`;
  refresh();
}

/**
 * Records one answer about one submission.
 *
 * A terminal answer ends the action, so the journal's copy is dropped with the
 * one this session holds. It is dropped whether or not this session remembered
 * the submission: the journal outlives the session, and an answer that arrived
 * after a reload is exactly the answer it is waiting for. Any other answer is
 * progress, and progress is not settlement.
 */
function applyAnswer(key: PendingRequestKey, state: string): void {
  // The follow-up's waiting state ends with any answer about it: a refusal settles it
  // too, and leaving the composer sending forever would describe a request the host
  // already declined.
  if (key.requestId === outstandingFollowUp) outstandingFollowUp = undefined;
  if (isSettled(state)) {
    pendingRequests.settle(key);
    dispatch({ kind: "request_settled", hostId: key.hostId, requestId: key.requestId });
  } else {
    pendingRequests.recordAnswer(key, state);
  }
}

/** Runs one development command and republishes what it produced. */
async function runScenario(command: ScenarioDevelopmentCommand): Promise<void> {
  const previousRunId = simulated?.runId;
  try {
    simulated = await development.execute(command);
    scenarioError = undefined;
    // A reset or load replaces the dataset and gives it a new run identity.
    // Keeping the old one would leave the socket attached to a run that no
    // longer exists, so the client reattaches to the one now being served. The
    // bodies read under the previous dataset are dropped first: a reference
    // from the replaced run does not name content in the new one.
    if (simulated.runId !== previousRunId) {
      forgetReadBodies();
      // The reader now reads a different run, so the selection it stated
      // against the old one does not apply: the next snapshot claims again.
      readerSelection.forget();
      // The views keep their identity and reading state; only the resource they
      // read moved. Going through the reducer keeps that operation in the record
      // the workspace already keeps, rather than rewriting the snapshot here,
      // and the attachment follows from the operation like every other move.
      const replacedViews = workspace.views.filter((view) => observedRunIdOfView(view) === previousRunId);
      const replacementRunId = simulated.runId;
      for (const view of replacedViews) {
        dispatch({ kind: "retarget", viewId: view.viewId, recordRef: `ohara://execution/${replacementRunId}` });
      }
    }
  } catch (error) {
    // A rejected command is shown, not swallowed: a control that silently does
    // nothing is indistinguishable from a broken one.
    scenarioError = error instanceof Error ? error.message : "scenario_control_failed";
  }
  refresh();
}

async function restoreWorkspace(): Promise<void> {
  try {
    const persistence = await openWorkspacePersistence(window.indexedDB);
    try {
      workspaceSession = await openWorkspaceSession(workspace, persistence);
      workspace = workspaceSession.snapshot;
    } catch (error) {
      persistence.close();
      throw error;
    }
    // The same handle the workspace uses: a draft and a layout that disagree about which revision they were
    // written against would each be a separate lie about the same store.
    inputEditing = await openInputEditing({
      profileId: workspace.profileId,
      persistence,
      host: inputOwner(),
      // The host a draft belongs to, and the same value the editor's `ViewDescriptor` carries: this build has no
      // enrollment record, so the serving origin is the identity it can state (`docs/app-workspace.md` §View
      // identity and navigation). Two hosts serving `ohara://input/about-me` are two documents, and a draft keyed
      // without the host would be restored above the wrong one.
      hostId: servingHost(),
      now: () => new Date().toISOString(),
    });
  } catch {
    markWorkspaceUnsaved();
  }
  /**
   * A restored tab's own content is read here, once, rather than left to the first intent.
   *
   * A Memory tab saved in the diff mode and a presentation tab both name a body their state does
   * not contain, so without this they would restore as an empty section above a state that says it
   * is showing something. Passing an empty previous list makes every restored view look new.
   */
  syncPresentationReads([]);
  syncMemoryComparisons([]);
  await syncInputReads([]);
}

/**
 * Reads the input every restored editor tab edits.
 *
 * A restored editor tab names a target and no text: the text is the host's, and a tab that never asks for
 * it draws as loading forever. The presentation and memory syncs exist for the same reason — a restored view
 * that says it is showing something has to be given it — and this is the third of them.
 */
async function syncInputReads(previousViews: readonly ViewDescriptor[]): Promise<void> {
  const before = new Set(previousViews.filter((view) => view.kind === "editor").map((view) => view.viewId));
  for (const view of workspace.views) {
    if (view.kind !== "editor") continue;
    if (before.has(view.viewId) && editorStates.has(view.viewId)) continue;
    const kind = inputKindOfView(view.viewId);
    // A view that names no input is not a reason to abandon the restore: the layout, the appearance and every
    // other tab have already been read, and throwing here left the window empty.
    if (kind === undefined) continue;
    await loadInput(view.viewId, kind);
  }
}

const app = restoreWorkspace().then(() => mount(App, {
  target: document.getElementById("app")!,
  props: {
    // The shell reads the reactive cell, so publishing a newly derived view model
    // is what re-renders it. Reading the projection directly here would be
    // invisible to Svelte: `store.state()` is a plain function, not a signal.
    view: () => viewState() ?? deriveViewModel(store.state(), viewInputs()),
    // The shell's own facts come from their own cell, which `refresh()` publishes beside the view
    // model. A prop holding a plain `let` is read once: `Mod+K` set the flag and the palette never
    // opened, because nothing Svelte observes had changed.
    shell: shellUiState,
    onOpenTrajectory: () => {
      trajectoryOpen = true;
      refresh();
    },
    onCloseTrajectory: () => {
      trajectoryOpen = false;
      refresh();
    },
    onOpenPalette: () => {
      paletteOpen = true;
      refresh();
    },
    onClosePalette: () => {
      paletteOpen = false;
      refresh();
    },
    onClearSelection: () => {
      // Clearing the selection ends the reader's interest in what it was
      // watching. The connection keeps its selection — there is no frame that
      // says "nothing is selected" — but `presentationInterest` is what says
      // whether this reader is observing it, so it is set to false on the
      // selection the reader held. Sending nothing would leave the host
      // addressing presentations to a reader that stopped reading.
      const attachedRunId = store.state().runId;
      if (attachedRunId !== undefined) sendSelectionFrames(readerSelection.withdraw(), attachedRunId);
      refresh();
    },
    onSelectExecution: (executionId: string) => {
      const attachedRunId = store.state().runId;
      // Stating one claim is what ends interest in the previous one: a
      // connection holds one selection, so naming the new execution moves it.
      if (attachedRunId !== undefined) stateSelection(executionId, attachedRunId);
      refresh();
    },
    onSelectView: (viewId: string) => dispatch({ kind: "activate", viewId }),
    searchHost: servingHost(),
    searchViewState: searchStateForView,
    onOpenSearch: () => void dispatch({ kind: "open", placement: "tab", viewId: "view-search",
      view: { kind: "search", hostId: servingHost(), target: {}, viewState: {} } }),
    onOpenProbes: () => void dispatch({ kind: "open", placement: "tab", viewId: "view-probes",
      // The declared state is written when the tab opens, not left empty: `viewState` is the
      // payload the kind declares, and a tab without one would fail its own restore check.
      view: { kind: "probe", hostId: servingHost(), target: {}, viewState: { ...initialViewState("probe") } } }),
    onSearchProbes: () => openScopedSearch("probe"),
    onOpenMemory: () => void dispatch({ kind: "open", placement: "tab", viewId: "view-memory",
      view: { kind: "memory", hostId: servingHost(), target: {}, viewState: { ...initialViewState("memory") } } }),
    onSearchMemory: () => openScopedSearch("memory"),
    onOpenToolset: () => void dispatch({ kind: "open", placement: "tab", viewId: "view-toolset",
      view: { kind: "toolset", hostId: servingHost(), target: {}, viewState: { ...initialViewState("toolset") } } }),
    onSearchToolset: () => openScopedSearch("toolset"),
    onSearch: (viewId: string, criteria: SearchCriteria) => void runSearch(viewId, criteria),
    onMoreSearch: (viewId: string) => void runSearch(viewId),
    onOpenAttachedRun: () => {
      const attached = store.state().runId;
      if (attached !== undefined) openRunView("tab", attached);
    },
    onOpenInputEditor: (input: "about-me" | "whither") => {
      void dispatch({ kind: "open", placement: "tab", viewId: `editor-${input}`,
        view: {
          kind: "editor", hostId: servingHost(), target: { recordRef: `ohara://input/${input}` },
          viewState: { ...initialViewState("editor"), target: input === "about-me" ? { kind: "about_me" } : { kind: "whither" } },
        } });
      // Read through the host rather than showing an empty document: the panel's `unsaved` and
      // `conflicted` states both depend on knowing the revision the text was loaded at.
      void loadInput(`editor-${input}`, input);
    },
    /**
     * The editor tab's panel state, derived from whatever the read has answered.
     *
     * A draft the reader has typed takes precedence over the loaded text: the editor shows their
     * work, not the file, and the published text stays beside it as the diff base.
     */
    inputEditorState: (viewId: string) => {
      // The store holds the draft, so the panel is a view of what is on disk rather than of a map that dies with
      // the window. A session that cannot be opened reports the host's reason instead of an empty document.
      const state = editorStates.get(viewId);
      if (state !== undefined) return state;
      const answer = inputAnswers.get(viewId);
      return answer === undefined ? undefined : editorPanelStateOf(answer);
    },
    onInputEdit: (viewId: string, text: string) => {
      if (inputEditing === undefined) return;
      void inputEditing.edit(viewId, text).then(() => refreshEditors(viewId));
    },
    onInputRetry: (viewId: string) => {
      const kind = inputKindOfView(viewId);
      if (kind === undefined) return;
      inputAnswers.delete(viewId);
      void loadInput(viewId, kind);
    },
    onInputDiscard: (viewId: string) => {
      // "Discarding a draft requires an explicit action" — the component asks before calling this,
      // and the published text is what the editor returns to afterwards.
      if (inputEditing === undefined) return;
      void inputEditing.discard(viewId).then(() => refreshEditors(viewId));
    },
    onInputSave: (viewId: string) => void saveInput(viewId),
    onOpenSearchHit: openSearchHit,
    /**
     * Opens a sidebar row's destination through the same intent a tab uses.
     *
     * The row names a target; whether that target already has a tab is the open
     * intent's reuse rule, so the sidebar cannot open a second tab for a view the
     * reader already has.
     */
    onOpenSidebarEntry: (view) => void dispatch({ kind: "open", placement: "tab", viewId: `view-${view.kind}`, view }),
    /**
     * The sidebar's per-window state.
     *
     * `docs/app-workspace.md` §Window controls keeps the mode, the filter and the expanded groups beside
     * `sidebarVisible`: device-local, owned by one window, saved through the journal. Each is journalled
     * as a layout change, which is what a restore reads back.
     */
    onSidebarModeChange: (mode) => {
      const window = workspace.windows[0];
      if (window === undefined) return;
      void dispatch({ kind: "set_sidebar_mode", windowId: window.windowId, mode });
      // A mode becomes the question it asks, so choosing it asks that question once. `SessionQueries`
      // drops a repeat of a question it already answers, so switching back does not reload.
      if (mode !== "recent") askSidebar();
    },
    onSessionFilterChange: (filter) => {
      const window = workspace.windows[0];
      if (window === undefined) return;
      void dispatch({ kind: "set_session_filter", windowId: window.windowId, filter });
      // "Changing search text, type or date restarts only Find a session" — the Index page is a
      // different query and its rows stay.
      if (servesSessionList) void ask(() => queries.first("session-search", filter));
    },
    onSessionGroupExpansionChange: (groupId, expanded) => {
      const window = workspace.windows[0];
      if (window === undefined) return;
      void dispatch({ kind: "set_session_group_expanded", windowId: window.windowId, groupId, expanded });
    },
    onSessionListChange: (list) => {
      sessionList = list;
      refresh();
    },
    onShowEarlier: () => void ask(() => queries.earlier(workspace.windows[0]?.sidebarMode === "session-search" ? "session-search" : "index")),
    /**
     * The workspace destinations the palette offers, and New Run.
     *
     * `docs/app-workspace.md` §Window controls closes the palette's set with one command per
     * destination plus New Run. They open through the ordinary open placement, so they are not a
     * second navigation mechanism.
     */
    onOpenStorage: () => void dispatch({ kind: "open", placement: "tab", viewId: "view-storage",
      view: { kind: "storage", hostId: servingHost(), target: {}, viewState: viewStateFor("storage") } }),
    onOpenConfiguration: () => void dispatch({ kind: "open", placement: "tab", viewId: "view-configuration",
      view: { kind: "configuration", hostId: servingHost(), target: {}, viewState: viewStateFor("configuration") } }),
    onNewRun: () => {
      newRunOpen = true;
      void loadNewRunReadiness();
      refresh();
    },
    onNewRunClose: () => {
      newRunOpen = false;
      refresh();
    },
    onNewRunPromptChange: (text) => {
      newRunPromptState = text;
      refresh();
    },
    onNewRunStart: () => void startRun(),
    onOpenConfigurationFromDialog: () => {
      // "A link opens app-configuration and preserves the unsubmitted prompt." The prompt lives in a
      // variable rather than in the dialog, so closing the dialog does not discard it.
      newRunOpen = false;
      void dispatch({ kind: "open", placement: "tab", viewId: "view-configuration",
        view: { kind: "configuration", hostId: servingHost(), target: {}, viewState: viewStateFor("configuration") } });
      refresh();
    },
    onSidebarVisibilityChange: (visible: boolean) => {
      const window = workspace.windows[0];
      if (window === undefined) return;
      void dispatch({ kind: "set_sidebar_visible", windowId: window.windowId, visible });
    },
    /**
     * Records the sidebar's list choice on the device.
     *
     * Archiving is local session organisation, so this writes the snapshot and
     * sends nothing to the host. The row it names is the host's execution identity,
     * not the label shown beside it.
     */
    onSessionArchiveChange: (sessionKey, archived: boolean) => void dispatch({
      kind: "session_archive", sessionKey, archived,
    }),
    storageViewState: () => storageModel,
    storageSection: (viewId: string) => storageSections.get(viewId) ?? readStorageSection(
      workspace.views.find((view) => view.viewId === viewId)?.viewState,
    ) ?? "usage",
    onStorageSection: (viewId: string, section: StorageSectionId) => {
      storageSections.set(viewId, section);
      refresh();
    },
    // No `onOpenStorageEntry`: a bundle's own page does not exist in this build, and
    // passing a handler that opens nothing would turn the row's identity into a control
    // that neither navigates nor explains. The component renders it as text instead.
    presentationViewState: (viewId: string) => presentationReads.get(viewId)?.model,
    presentationReason: (viewId: string) => presentationReads.get(viewId)?.reason,
    onReadPresentation: (viewId: string) => void readPresentationFor(viewId),
    onOpenSource: (recordRef: string, revision?: string) => {
      /**
       * Opens a reference in its own tab, preserving what the source could name.
       *
       * `docs/app-workspace.md:262`: "Open in Tab transfers its target, revision, selection and
       * reading position". A source can only hand over what it holds: a presentation reference is
       * a content-addressed payload path with no revision or reading position of its own, so those
       * stay absent rather than being invented here.
       *
       * The kind is not inferred from the reference when the reference is not an `ohara://` URL.
       * A published payload names a path like `objects/ab/<hash>`, which `recordKindOf` reads as no
       * kind at all; defaulting that to `memory` would open a presentation in a document view. Such
       * a reference opens as a presentation, which is what published payloads belong to.
       */
      const kind = recordKindOf(recordRef) ?? "presentation";
      void dispatch({
        kind: "open", placement: "tab", viewId: `view-source-${recordRef.replace(/[^a-z0-9]+/gi, "-")}`,
        view: {
          hostId: servingHost(), kind,
          target: revision === undefined ? { recordRef } : { recordRef, revision },
          viewState: viewStateFor(kind),
        },
      });
    },
    probeTagFilter: (viewId: string) => {
      // The page's `viewState` is the recorded selection — `docs/views/probe-workspace.md`
      // §Page contract puts it at `filters.{tags,tagMode}` — so a restored page reopens with the
      // same chips without a second store. `search_filters` is the Search view's intent and cannot
      // carry this one's keys.
      const recorded = workspace.views.find((view) => view.viewId === viewId && view.kind === "probe")?.viewState;
      const filters = (recorded as { filters?: unknown } | undefined)?.filters;
      const tags = (filters as { tags?: unknown } | undefined)?.tags;
      if (!Array.isArray(tags)) return { keys: [], mode: "all" };
      return {
        keys: tags.filter((tag): tag is string => typeof tag === "string"),
        mode: (filters as { tagMode?: unknown }).tagMode === "any" ? "any" : "all",
      };
    },
    probeTagQueryState: (viewId: string) => {
      const recorded = workspace.views.find((view) => view.viewId === viewId && view.kind === "probe")?.viewState;
      const state = recorded as { query?: unknown; open?: unknown } | undefined;
      return {
        query: typeof state?.query === "string" ? state.query : "",
        open: state?.open === true,
      };
    },
    onProbeTagQueryState: (viewId: string, next: { query: string; open: boolean }) => {
      // "Transient reading state, coalesced like any other typing; they are not journal entries":
      // so no operation is recorded, while the revision still has to advance for the write to land.
      // No `refresh()`: the control owns the text it is showing, and re-deriving the shell on every
      // keystroke would rebuild the field the reader is typing into.
      saveReadingState("probe", viewId, { query: next.query, open: next.open });
    },
    onProbeTagFilter: (viewId: string, next: TagSelection) => {
      /**
       * Written into the descriptor rather than a side map, so the committed selection survives a
       * reload with the rest of the page's reading state. It goes under `filters`, which is where
       * the page contract puts it and where the default state writes it — a second spelling at the
       * top level would have read back as an empty selection on the next load.
       *
       * The revision bumps because a committed selection is a meaningful filter change, unlike the
       * query text in `onProbeTagQueryState`.
       */
      probeTagFilters.set(viewId, next);
      workspace = {
        ...workspace,
        revision: workspace.revision + 1,
        views: workspace.views.map((view) => {
          if (view.viewId !== viewId || view.kind !== "probe") return view;
          const recorded = view.viewState as { filters?: Record<string, unknown> };
          return { ...view, viewState: { ...view.viewState, filters: { ...recorded.filters, tags: next.keys, tagMode: next.mode } } };
        }),
      };
      refresh();
    },
    probeCalendarState: (viewId: string) => {
      const recorded = workspace.views.find((view) => view.viewId === viewId && view.kind === "probe")?.viewState;
      const calendar = (recorded as { calendar?: unknown } | undefined)?.calendar;
      if (typeof calendar !== "object" || calendar === null) return undefined;
      return { calendar: calendar as { month: string; timeZone: string; metric: "published" | "read" | "adopted" } };
    },
    toolsetDetailTab: (viewId: string) => {
      // `docs/views/toolset-browser.md` §Page contract keeps `detailTab` in this view's
      // `viewState`, so a restored page reopens on the section the reader left.
      const recorded = workspace.views.find((view) => view.viewId === viewId && view.kind === "toolset")?.viewState;
      const tab = (recorded as { detailTab?: unknown } | undefined)?.detailTab;
      return tab === "traits" || tab === "binding" ? tab : tab === "description" ? "description" : undefined;
    },
    onToolsetDetailTab: (viewId: string, tab: "description" | "traits" | "binding") => {
      saveReadingState("toolset", viewId, { detailTab: tab });
      refresh();
    },
    memorySelection: (viewId: string) => {
      const view = workspace.views.find((candidate) => candidate.viewId === viewId && candidate.kind === "memory");
      const state = view?.viewState as { diffBase?: unknown; revision?: unknown } | undefined;
      // The committed pair is `diffBase` (the base) and `revision` (the target), which is how the
      // page contract spells a comparison. Absent `mode: "diff"` there is nothing selected.
      if ((view?.viewState as { mode?: unknown } | undefined)?.mode !== "diff") return undefined;
      const base = typeof state?.diffBase === "string" ? state.diffBase : undefined;
      const target = typeof state?.revision === "string" ? state.revision : undefined;
      return base === undefined || target === undefined ? undefined : [base, target];
    },
    onMemoryToggleRevision: (viewId: string, revision: string) => {
      /**
       * Keeps at most two picks, in the order chosen.
       *
       * `docs/views/memory-workspace.md` §Revisions and diff: "Selecting two revisions opens a
       * diff." A third pick replaces the oldest rather than being refused: the reader is narrowing a
       * comparison, and a control that stops responding after two is worse than one that slides.
       */
      const view = workspace.views.find((candidate) => candidate.viewId === viewId && candidate.kind === "memory");
      if (view === undefined) return;
      const state = view.viewState as { mode?: "read" | "diff" | "links"; diffBase?: string; revision?: string };
      const picked = state.mode === "diff"
        ? [state.diffBase, state.revision].filter((value): value is string => typeof value === "string")
        : [];
      const next = picked.includes(revision)
        ? picked.filter((value) => value !== revision)
        : [...picked, revision].slice(-2);
      workspace = {
        ...workspace,
        views: workspace.views.map((candidate) => candidate.viewId === viewId && candidate.kind === "memory"
          ? {
              ...candidate,
              viewState: {
                ...candidate.viewState,
                mode: next.length === 0 ? "read" : "diff",
                ...(next[0] === undefined ? { diffBase: undefined } : { diffBase: next[0] }),
                ...(next[1] === undefined ? { revision: undefined } : { revision: next[1] }),
              },
            }
          : candidate),
      };
      refresh();
      void loadMemoryComparison(viewId);
    },
    memoryComparison: (viewId: string) => memoryComparisons.get(viewId),
    onProbeCalendar: (viewId: string, calendar: { month: string; timeZone: string; metric: "published" | "read" | "adopted" }) => {
      saveReadingState("probe", viewId, { calendar });
      refresh();
    },
    configurationViewState: (viewId: string) => configurationViewState(viewId),
    firstUseGuide,
    onGuideSkip: (stepId: string) => {
      if (guideProgress === undefined) return;
      const next = skipStep(guideProgress, FIRST_USE_GUIDE, stepId, new Date().toISOString());
      if (next !== guideProgress) writeGuideProgress(next);
      refresh();
    },
    onGuideAcknowledge: () => {
      // The only completion a reader supplies by saying so, and it is recorded as the
      // fact it is — not as dwell time or a dismissal.
      guideAcknowledged = true;
      refresh();
    },
    onConfigurationSection: (viewId: string, section: ConfigurationSectionId) => {
      configurationSections.set(viewId, section);
      publishConfiguration();
    },
    onConfigurationEdit: (viewId: string, text: string) => {
      configurationSessions.get(viewId)?.edit(text);
      // A fresh edit is not the previous attempt's refusal, so the message about it
      // goes: leaving it would tell the reader their new text was already rejected.
      configurationErrors.delete(viewId);
      publishConfiguration();
    },
    onConfigurationRevert: (viewId: string) => {
      configurationSessions.get(viewId)?.revert();
      configurationErrors.delete(viewId);
      // No draft is left to compare, so the comparison base goes with it.
      configurationConflictBases.delete(viewId);
      publishConfiguration();
    },
    onConfigurationReload: (viewId: string) => {
      void (async () => {
        await configurationSessions.get(viewId)?.reload();
        configurationErrors.delete(viewId);
        configurationConflictBases.delete(viewId);
        publishConfiguration();
        refresh();
      })();
    },
    onConfigurationSave: (viewId: string) => void saveConfiguration(viewId),
    onNewTab: () => dispatch({
      kind: "open",
      viewId: `view-home-`,
      view: { hostId: null, kind: "home", target: {}, viewState: {} },
      placement: "tab",
    }),
    onCloseView: (viewId: string) => dispatch({ kind: "close", viewId }),
    onPinTab: (viewId: string, pinned: boolean) => dispatch({ kind: "pin_tab", viewId, pinned }),
    onDuplicateTab: (viewId: string) => {
      const view = workspace.views.find((candidate) => candidate.viewId === viewId);
      if (!view) return;
      dispatch({ kind: "open", viewId: `${viewId}-copy`, duplicateView: true, placement: "tab",
        view: { kind: view.kind, hostId: view.hostId, target: view.target, viewState: structuredClone(view.viewState) } });
    },
    onMoveTab: (viewId: string, destinationId: string, index: number) => dispatch({ kind: "move", viewId, destinationId, index }),
    onCloseTabs: (groupId: string, mode: "others" | "unpinned", keepViewId?: string) => dispatch({
      kind: "close_tabs", groupId, mode, ...(keepViewId === undefined ? {} : { keepViewId }),
    }),
    onReopenTab: () => dispatch({ kind: "restore_closed" }),
    /**
     * The three local clearing entries.
     *
     * `docs/app-workspace.md` §Clearing local state keeps them independent and says
     * each "lists the categories and counts it will delete before it runs". The scopes
     * are computed from the same snapshot the act applies to, so the preview a reader
     * confirms is the one that happens.
     */
    historyScope: () => historyClearScope(workspace),
    layoutScope: () => layoutResetScope(workspace),
    onClearHistory: () => {
      // The journal is the persistence layer's, so it is cleared there and then
      // reloaded: leaving the in-memory copy would show history the store no longer has.
      void (async () => {
        await dispatch({ kind: "clear_history" });
        await workspaceSession?.clearHistory?.();
        refresh();
      })();
    },
    onRestoreDefaultLayout: () => dispatch({ kind: "restore_default_layout" }),
    onClearDrafts: () => {
      void (async () => {
        // Draft bodies are the draft store's, not the snapshot's. Clearing them removes
        // unsaved editing text and no interface history, which is the separation the
        // contract's table names. The count is what the store actually removed.
        const cleared = await workspaceSession?.clearDrafts?.();
        draftsCleared = cleared ?? 0;
        refresh();
      })();
    },
    onApplyTheme: (theme: { themeId: string; name: string; tokens: Record<string, string> }) => {
      // A validated theme is a device-local preference, so it is stored with the appearance and
      // applied through the same path a preset takes: the palette is already resolved and
      // measured by the panel before this runs.
      appearance = { ...appearance, customTheme: theme };
      writeAppearance(appearance);
      applyAppearance(appearance);
      refresh();
    },
    onClearTheme: () => {
      const { customTheme: _dropped, ...rest } = appearance;
      // Returning to the preset is a real change, not an absence: the tokens the custom theme
      // set are removed so a colour it introduced cannot survive the switch.
      appearance = rest;
      writeAppearance(appearance);
      applyAppearance(appearance);
      refresh();
    },
    onNavigateView: (viewId: string, direction: "back" | "forward") => dispatch({ kind: "navigate", viewId, direction }),
    onSplit: (viewId: string, placement: "split-right" | "split-down") => {
      const view = workspace.views.find((candidate) => candidate.viewId === viewId);
      if (view === undefined) return;
      dispatch({
        kind: "open",
        viewId: `${view.viewId}-split`,
        view: { hostId: view.hostId, kind: view.kind, target: view.target, viewState: view.viewState },
        placement,
        duplicateView: true,
      });
    },
    /**
     * Retries resolving an unavailable view's saved target.
     *
     * The tab keeps its identity and target; what is retried is whether the target now
     * resolves, which is a read rather than an open. Nothing is opened in its place: a
     * failure here is still the same unavailable view, not a second one.
     */
    onRetryView: (viewId: string) => {      const descriptor = workspace.views.find((view) => view.viewId === viewId);
      if (descriptor === undefined) return;
      if (descriptor.kind === "configuration") {
        // The panel's content is its host document, so resolving it again means reading
        // it again rather than reloading the workspace.
        void configurationSessions.get(viewId)?.reload().then(() => {
          publishConfiguration();
          refresh();
        });
        return;
      }
      // For every other view the target is a record reference, and a retry is a read of
      // what it names at the revision it recorded.
      const recordRef = descriptor.target.recordRef;
      const revision = descriptor.target.revision;
      if (recordRef === undefined || revision === undefined) {
        // Nothing to resolve: the view records no addressable target, so the retry is a
        // re-derivation rather than a read.
        refresh();
        return;
      }
      // Same guard as every other read: a retry started before an authority reset must not write
      // its body into the cache the reset just cleared.
      const generation = recordReadGeneration;
      void records.read({
        hostId: servingHost(), recordRef, revision, authorizationRevision: authorizationRevision(),
      }).then((body) => {
        if (generation !== recordReadGeneration) return;
        bodies.set(recordRef, body);
        unreadable.delete(recordRef);
      }).catch(() => {
        if (generation !== recordReadGeneration) return;
        unreadable.add(recordRef);
      }).finally(() => refresh());
    },
    /**
     * Opens the resource an unavailable view's reference names.
     *
     * The saved reference is what the reader still has, so this is where "open source"
     * can go: the same logical reference, opened as its own tab. When the descriptor
     * carries no reference there is no source to open, and the layout does not offer the
     * control.
     */
    onOpenViewSource: (viewId: string) => {
      const descriptor = workspace.views.find((view) => view.viewId === viewId);
      const recordRef = descriptor?.target.recordRef;
      if (descriptor === undefined || recordRef === undefined) return;
      const kind = recordKindOf(recordRef) ?? descriptor.kind;
      void dispatch({
        kind: "open", placement: "tab", viewId: `${viewId}-source`,
        view: { hostId: descriptor.hostId, kind, target: { recordRef }, viewState: viewStateFor(kind) },
      });
    },
    onFocusGroup: (groupId: string) => {
      const window = workspace.windows[0];
      if (window === undefined || window.focusedGroupId === groupId) return;
      workspace = { ...workspace, windows: [{ ...window, focusedGroupId: groupId }] };
      refresh();
    },
    onStop: () => void submitControl({ action: "stop" }),
    /**
     * Sends one follow-up through the control path.
     *
     * A follow-up is a host action, not a local message: it is recorded before it
     * leaves and reconciled by its request identity like a stop, because the case a
     * reference exists for — the answer lost on the way back — is the same case.
     */
    onSendFollowUp: (prompt: string) => void submitControl({ action: "wake", prompt }),
    onResume: (checkpointId: string) => void submitControl({ action: "resume", checkpointId }),
    onFork: (question: string) => void submitControl({ action: "fork", question }),
    onAppearance: (next: Appearance) => {
      appearance = next;
      writeAppearance(next);
      applyAppearance(next);
      refresh();
    },
    onScenarioStep: () => void runScenario({ kind: "step" }),
    onScenarioRunUntil: (gate: string) => void runScenario({ kind: "run_until", gate }),
    onScenarioRelease: (gate: string) => void runScenario({ kind: "release", gate }),
    onScenarioReset: () => void runScenario({ kind: "reset" }),
    onScenarioLoad: (packId: string) => void runScenario({ kind: "load", packId, seed: simulated?.seed ?? "fixed" }),
    get workspaceUnsaved() { return workspaceUnsaved(); },
  },
}));

void app.then(async () => {
  // Two lanes, decided by whether a shell is present. `docs/desktop-app.md` §Credentials on ordinary
  // requests: the shell attaches the bearer to every request and the renderer "holds no credential",
  // because it takes the published host-only credential rather than a pairing token. The web build has
  // no shell and keeps its own session, exchanged from the link's fragment.
  const token = inShell() ? undefined : await exchangePairingToken();
  if (token !== undefined) sessionToken = token;
  // Both lanes connect. The web build's token travels in the socket's `authenticate` frame; under the
  // shell there is no token here and none is needed, because the shell attaches the bearer to the upgrade
  // request and the host states the identity it resolved. Skipping the connection under the shell left the
  // window with no live updates and no error — the one failure the connection indicator cannot name.
  const host = servingHost();
  if (host !== "null") socket.connect(host, token);
  // The sidebar's rows come from the host's own list rather than from the projection, so the identity
  // the query is scoped by and the capability that permits it are read before the first page is asked
  // for. Asking earlier would be an unauthenticated read whose refusal the sidebar would show as a
  // host that cannot list sessions.
  await readHostHello();
  // `docs/app-workspace.md` §Window controls enables `New Run` "when a host is configured and its
  // model profile resolves", and `New Run` is available with no tab open. That is a fact about the
  // launch target, not about the dialog being open, so it is read now: a command list derived before
  // this would offer the dialog as disabled until the reader opened it — the one action whose
  // enablement the reader cannot discover by opening it.
  void loadNewRunReadiness();
  askSidebar();
  for (const view of workspace.views) {
    const observedRun = observedRunIdOfView(view);
    if (observedRun !== undefined) applyObservationEffects(observationInterests.retain(view.viewId, observedRun));
  }
  if (runId !== undefined) openRunView("tab");
  void readOutstandingAnswers();
  // The development surface is read after authentication: it uses the same
  // bearer token as every other host call, so an unauthenticated read would
  // report an absent surface for a host that has one.
  simulated = await development.describe();
  refresh();
});

export default app;
