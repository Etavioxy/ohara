/**
 * Derives the workspace view model from a projection state.
 *
 * `deriveViewModel` is pure and synchronous: the same `ProjectionState` yields
 * the same view model, with no I/O and no clock read. Rows are ordered by native
 * entry position, then stable entry identity. A child execution's rows nest
 * under its parent relation rather than forming a second list.
 *
 * This module is the only thing the render layer may import from `app/link/`.
 */

import { TERMINAL_EXECUTION_STATES } from "./projection-store.js";
import { groupSessions, sessionListOf, type ListedExecution, type SessionList, type SessionListRow } from "./session-list.js";
import { matchSpans } from "./session-match.js";
import type { SessionQueryState, SessionQueryStates } from "./session-query.js";
import type { NewRunReadiness } from "./new-run.js";
export type { NewRunReadiness, ResolvedProfile } from "./new-run.js";
import type { ExecutionRole, ExecutionRow, ExecutionState, ProjectionState } from "./projection-store.js";
import type { DevelopmentState } from "./development.js";
import {
  DEFAULT_DOCUMENTS_SPLIT_ID, EMPTY_SESSION_FILTER, executionTargetOf, readSessionFilter,
  type LayoutNode, type SessionFilter, type SidebarMode, type ViewDescriptor,
  type ViewTarget, type WorkspaceRecentEntry, type WorkspaceSnapshot,
} from "./workspace.js";
import type { PendingRequest } from "./pending-requests.js";
import type { ReaderSelection } from "./observation-interests.js";
import { deriveUsageMeter, type UsageMeterViewModel, type UsageReading } from "./usage-meter.js";
import type { TextScalePreference } from "./text-scale.js";
import type { ComparisonRefusal } from "./memory-diff.js";
import { declaresViewState, initialViewState, readViewState } from "./view-state.js";
export { deriveUsageMeter, readUsageReading, type MeterValue, type UsageMeterViewModel, type UsageReading } from "./usage-meter.js";
export { hitTestTimeline, layoutTimeline, moveTimelineMark, recordedTimelineRange, zoomTimelineRange, type TimelineRange, type TimelineZoom } from "./timeline-layout.js";
export type { SearchCriteria, SearchHit, SearchState } from "./search-session.js";
/**
 * The target a sidebar row opens.
 *
 * Re-exported because the render layer may import only this module from the data
 * link: a component that reached `workspace.ts` for the descriptor type would
 * take the reducer's whole surface with it.
 */
export type { ViewDescriptor, ViewKind, ViewTarget } from "./workspace.js";
/**
 * The configuration panel's shared vocabulary.
 *
 * Re-exported for the same reason the view descriptor is: the render layer may
 * import only this module from the data link, and the panel needs the section
 * identifier the contract declares.
 */
export { CONFIGURATION_SECTIONS, readConfigurationSection, type ConfigurationParseError, type ConfigurationSectionId } from "./configuration-view.js";
/**
 * The presentation view's shared vocabulary.
 *
 * Re-exported like the other view modules: the render layer imports one module from the
 * data link, and the presentation renderer needs the shape it is handed.
 */
export {
  readPresentation,
  type PresentationAction, type PresentationEvidence, type PresentationViewModel,
} from "./presentation-view.js";
/**
 * User theme validation.
 *
 * Re-exported because the panel that imports a theme has to refuse one and name the failing
 * pair, and the render layer may import only this module from the data link.
 */
export {
  THEME_TOKENS, acceptTheme, contrastRatio, readThemeDefinition, resolveTheme, themeContrastFailures,
  themeDeclarations, type ThemeDefinition, type ThemeFailure, type ThemeToken,
} from "./theme-definition.js";
/**
 * The device-local text size preference.
 *
 * Re-exported because the appearance control offers it and the renderer applies the tokens it
 * resolves to.
 */
export {
  DEFAULT_TEXT_SCALE, DEFAULT_TEXT_SCALE_BOUNDS, effectiveScaleFactor, readTextScale, typeScaleTokens,
  type TextScaleBounds, type TextScalePreference,
} from "./text-scale.js";
/**
 * The tag filter's shared vocabulary.
 *
 * Re-exported like the other view modules: the render layer imports one module from the
 * data link, and the selection control needs the selection and candidate shapes.
 */
export {
  DEFAULT_TAG_LENGTH_BOUND, deselectTag, filterTagCandidates, isAcceptableTag, matchesTagSelection,
  normalizeTag, offeredNewTag, selectTag, setTagMode,
  type TagCandidate, type TagSelection,
} from "./tag-selection.js";
/**
 * The Probe card projection.
 *
 * Re-exported because the list renders it: a card whose brief could not be read is a shape
 * the renderer has to distinguish from one that published no summary.
 */
export {
  filterProbeRows, readProbeRow,
  type ProbeCard, type ProbeRow, type UnavailableProbeCard,
} from "./probe-card.js";
/**
 * Memory's revision comparison.
 *
 * Re-exported because the page renders the result: a refusal is a shape the renderer has to
 * distinguish from an empty diff.
 */
export {
  compareRevisions, isRefusal,
  type Comparison, type ComparisonRefusal, type ComparisonSide,
} from "./memory-diff.js";
/**
 * The guidance capability's shared vocabulary.
 *
 * Re-exported like the configuration panel's: the render layer may import only this
 * module from the data link, and a guide presentation needs the reviewed path.
 */
export { reviewGuide, type GuidePath, type GuideStep, type GuideStepView, type GuideView } from "./guide-progress.js";
export { catalogMatches, type ToolsetCatalogNode, type ToolsetCatalogViewModel } from "./toolset-view.js";
// The render layer imports only this module by rule (`layer-separation.test.ts`), so anything a
// component needs from `app/link` is stated here rather than reached for directly. The editor
// panel's states are the shell's derivation from the host's answer, which is what the component
// draws — moving that mapping into the component would put a transport question in the view.
export { editorPanelStateOf, type EditorPanel, type InputAnswer } from "./input-editor.js";
export {
  STORAGE_SECTIONS, STORAGE_USAGE_CATEGORIES, emptyStorageManagement, readStorageSection, storageTotal,
  type ArchiveEntryView, type BackupEntryView, type IndexEntryView, type StorageManagementViewModel,
  type StorageSectionId, type StorageSectionState, type StorageUsageViewModel,
} from "./storage-view.js";
export { currentProbeMonth, probeMonthCells, shiftProbeMonth, type ProbeCalendarMetric } from "./probe-calendar.js";
import type { TimelineLane, TimelineWindow, TimelineMark, TimelineMarkState } from "./timeline-layout.js";

export interface TrajectoryRow {
  entryRef: string;
  depth: number;
  label: string;
  body: string;
  streaming: boolean;
}

/** One turn of the session surface; child executions are not turns. */
export interface SessionTurn {
  entryRef: string;
  role: "user" | "assistant" | "tool";
  label: string;
  body: string;
  streaming: boolean;
  /**
   * Why the body is not shown, when it is not.
   *
   * An unread body and an empty one both have no text, but they are not the
   * same fact: one has not been fetched, the other was fetched and is empty.
   */
  unavailable?: "unread" | "unreadable";
}

/** What the workspace is showing, not how it is rendered. */
export interface MainDisplay {
  kind: "progress" | "report" | "document" | "result" | "empty";
  recordRef?: string;
  revision?: string;
  title?: string;
}

export interface WorkspaceViewModel {
  connection: { state: ProjectionState["connection"]; lastConfirmedRevision: number };
  /**
   * Why the run is not available to this principal, when the host refused it.
   *
   * A refusal is not an empty run: the workspace reports the refusal rather than
   * rendering an empty projection that reads as an execution producing nothing.
   */
  unavailable?: { code: string; message: string };
  executions: {
    id: string;
    role: ExecutionRole;
    state: ExecutionState;
    selected: boolean;
    stopReason?: string;
    /**
     * What a reader calls this execution.
     *
     * A role word alone is not a label: three children of one parent would all
     * read "child" and a reader could not say which one is waiting or which one
     * a selection would open. The main execution keeps its role; a child is
     * named by its position among its siblings.
     */
    label: string;
    /** Nesting depth under the recorded parent relation; 0 when it has none. */
    depth: number;
    parentId?: string;
    /**
     * The status colour this state consumes.
     *
     * A token name rather than a value, so the row cannot disagree with the
     * stylesheet's palette. It is never the only carrier: `stateLabel` and
     * `stateShape` say the same fact in text and in form, because colour alone
     * is not a distinction a reader can rely on.
     */
    stateToken: string;
    /** The state as words, for a reader who cannot use the colour. */
    stateLabel: string;
    /**
     * The state as a shape.
     *
     * A single geometric glyph rather than an icon font: it needs no asset, it
     * reads at the same size as the label beside it, and it is hidden from a
     * screen reader because the label already says the state in words.
     */
    stateShape: string;
  }[];
  /** The session surface: conversation turns and tool activity. */
  session: SessionTurn[];
  /** The main display: the current artifact or progress. */
  mainDisplay: MainDisplay;
  /** Whether the trajectory modal can be opened for the selected execution. */
  trajectoryAvailable: boolean;
  /**
   * The recursive structure the modal shows.
   *
   * This is not the session surface: the session carries the selected
   * execution's own turns, while the trajectory carries every execution's rows
   * nested by depth, so a parent waiting on children is visible as structure
   * rather than as a second copy of the conversation.
   */
  trajectory: TrajectoryRow[];
  timeline?: TimelineWindow;
  checkpoints: { id: string; executionId: string; resumable: boolean }[];
  /**
   * The checkpoints a resume may start from, in the order they were recorded.
   *
   * Named here rather than filtered by the control bar because which frames belong
   * to an execution is a selection rule: presenting another execution's checkpoint
   * would resume work from a frame recorded somewhere else. The order is capture
   * order, so the position the control bar prints is one a reader could have
   * observed.
   */
  resumeChoices: CheckpointChoice[];
  controls: {
    stop: boolean;
    resume: boolean;
    fork: boolean;
    /**
     * Whether a follow-up can be sent to the held execution.
     *
     * `docs/run-lifecycle.md` §Actions: "`wake` on a running execution queues a
     * follow-up at the next delivery boundary; on a waiting execution it activates
     * work… A stopped execution requires explicit resume, not an implicit wake.
     * Terminal executions reject wake." So the answer is its own condition rather
     * than any of the other three: a completed run offers no follow-up, while a
     * waiting one does even though it has nothing to stop.
     */
    wake: boolean;
  };
  /**
   * Actions that have been sent and have not been reported finished.
   *
   * Sending is not completion: a stop is shown as pending from the moment it
   * leaves until the host reports what became of it, and the row then says whether
   * its word came from the host. The host is part of the identity because two
   * hosts may answer to the same request id.
   */
  pending: PendingRequest[];
  /**
   * The last request the host refused, until the projection moves on.
   *
   * A refusal is a result: the reader asked for one thing and the host answered
   * that it will not happen. It is reported here rather than as an unavailable
   * run, because the run itself is still observable.
   */
  refusedRequest?: { requestId: string; code: string; message: string };
  /** The view arrangement, already resolved to what a region renders. */
  layout: LayoutViewModel;
  /**
   * The command list the shell handles and the palette lists.
   *
   * Enabled state is derived from the arrangement, so the palette never offers
   * an action the shell would refuse.
   */
  commands: ShellCommand[];
  /** The view the focused region is showing, when it has one. */
  activeView?: ViewViewModel;
  /**
   * The window's sidebar.
   *
   * Derived here rather than assembled in the shell, so the rows, the mode and the visibility have
   * one answer. It is not part of `layout`: the sidebar sits beside the tiling tree and hiding it
   * closes no tab.
   */
  sidebar: WorkspaceSidebarData;
  /**
   * What a follow-up sent now would do.
   *
   * `docs/run-lifecycle.md` §Actions: "`wake` on a running execution queues a
   * follow-up at the next delivery boundary; on a waiting execution it activates
   * work." The distinction belongs in the view model because it is read from the
   * execution's state, and the composer has to say which will happen before the
   * reader presses Send rather than after.
   */
  input: {
    available: boolean;
    effect: "queue" | "activate";
    /** Why it is unavailable, when it is. A reader needs the reason, not just a grey button. */
    reason?: string;
  };
  /**
   * What **New Run** would start, and what stands in its way.
   *
   * `docs/app-experience.md` §New Run gives the dialog the configured launch host, the resolved model
   * profile and the two input references, and requires each refusal to carry its own reason and next
   * step. Derived here rather than in the dialog so the palette's enabled state and the dialog's text
   * cannot disagree about whether a start is possible.
   */
  newRun: NewRunReadiness;
  /**
   * What the run consumed, as far as this client read it.
   *
   * Three separate answers — observed, estimated and billed — that never substitute
   * for one another. Derived here rather than in the meter component so the rule lives
   * with the other derivations, and so a reader of the view model cannot get a number
   * the client did not read.
   */
  usage: UsageMeterViewModel;
  /**
   * The simulated source, when the host exposes a development surface.
   *
   * Absent for an ordinary host. It describes where the data came from, so it is
   * never folded into an execution fact: a reader must be able to tell that the
   * work is designed without mistaking the indicator for a second state.
   */
  simulated?: SimulatedSource;
}

/**
 * The device-local appearance preference.
 *
 * Declared here because the render layer may import only this module from the
 * data link; the storage and application live in `appearance.ts`.
 */
export type ThemeSelection = "system" | "warm-paper" | "deep-charcoal";
/**
 * A user theme's identifier.
 *
 * `docs/app-design-system.md` §Themes: selection "is one of: `system`, a preset id, or a user
 * theme id". The user id is not folded into `ThemeSelection` because a preset and a user theme
 * resolve differently — one is a stylesheet preset the client ships, the other is a palette the
 * user's own definition produced — and a union that could not tell them apart would let a saved
 * preference name a theme that no longer exists without saying so.
 */
export interface ThemeChoice {
  /** The preset, or `system`, that is selected. */
  selection: ThemeSelection;
  /** The user theme applied on top, when one is selected. */
  customThemeId?: string;
}
export type DensitySelection = "comfortable" | "compact";
export interface Appearance {
  theme: ThemeSelection;
  density: DensitySelection;
  /** The user theme in effect, when the selection names one. */
  customTheme?: { themeId: string; name: string; tokens: Record<string, string> };
  /**
   * The device-local text size.
   *
   * Independent of density: `docs/app-design-system.md` §Type scale says density changes spacing
   * and control size while text size changes the type scale, and neither overrides the other.
   */
  textScale?: TextScalePreference;
}

/**
 * The development surface as the render layer sees it.
 *
 * Derived from the client's own state rather than restated, so a field added
 * there cannot silently fail to reach the view model. The two fields left out
 * are the ones the renderer must not act on: `source` is the client's check
 * that the data is simulated, and `runId` is what the composition root uses to
 * reattach the socket. A component that read either would be reaching past the
 * view model into the data link.
 */
export type SimulatedSource = Omit<DevelopmentState, "source" | "runId">;

export type ProbeReportViewModel = { kind: "loading" } | { kind: "ready"; body: string } | { kind: "unavailable" };

export interface ProbeReuseViewModel {
  probes: { key: string; label: string; revision: string }[];
  executions: { id: string; label: string }[];
  /** Absent pairs are not readable; a present empty pair has zero adoptions. */
  pairs: { probeKey: string; executionId: string; adoptions: {
    id: string; reason?: string; findings: string[]; outputRef?: string;
  }[] }[];
}

export interface MemoryDocumentViewModel {
  title: string;
  revision: string;
  markdown: string;
  revisions?: { revision: string; recordedAt: string }[];
  links?: { label: string; direction: "outgoing" | "incoming"; target?: ViewTarget }[];
}

/**
 * What a Memory comparison shows.
 *
 * `docs/views/memory-workspace.md` §Revisions and diff refuses a pairing across two documents and
 * reports an unreadable side as unavailable, so a refusal is a rendered state rather than an
 * absence: `kind` keeps the two apart at the type level, which a `Comparison | undefined` would not.
 */
export type MemoryComparisonViewModel =
  | { kind: "compared"; base: { documentId: string; revision: string; text: string };
      target: { documentId: string; revision: string; text: string } }
  | { kind: "refused"; reason: ComparisonRefusal["reason"]; detail: string };

export interface ViewViewModel {
  viewId: string;
  kind: ViewDescriptor["kind"];
  title: string;
  pinned?: true;
  targetRevision?: string;
  targetReference?: string;
  navigation?: { back: boolean; forward: boolean };
  awaitingRun?: true;
  /** A view whose target could not be resolved stays visible as unavailable. */
  unavailable?: string;
}

/** An overlay the shell is showing over the arrangement. */
export type Overlay = "trajectory" | "palette";

/**
 * One row of the sidebar.
 *
 * The row carries a label and the target it opens, not a view identity: a row is a request to open a
 * destination, and whether that destination already has a tab is the layout engine's decision.
 * `docs/app-workspace.md` §Workspace sidebar names the target `open`.
 */
export interface WorkspaceSidebarEntry {
  id: string;
  label: string;
  detail?: string;
  open: Omit<ViewDescriptor, "viewId">;
}

/** One session the sidebar lists, keyed by the host that issued it. */
export interface WorkspaceSessionEntry extends WorkspaceSidebarEntry {
  sessionKey: { hostId: string; executionId: string };
  /** Whether this device keeps the session out of the default list. */
  archived: boolean;
}

/** A source Run in Index and the Forks and Chats that nest under it. */
export interface WorkspaceSessionGroup {
  id: string;
  source: WorkspaceSessionEntry | { label: string };
  forks: readonly WorkspaceSessionEntry[];
  expanded: boolean;
}

/** Where a row matched, in the string the row shows for that field. */
export interface WorkspaceMatchSpan {
  field: "label" | "detail";
  start: number;
  end: number;
}

/**
 * The sidebar's display state.
 *
 * `docs/app-workspace.md` §Workspace sidebar types this as the data half of `WorkspaceSidebarProps`:
 * the shell owns `panelId` and the handlers, and this is what the derivation can state.
 *
 * The three modes do not share a row. `sessions` is grouped and only Index uses it, `matches` is flat
 * and only Find a session uses it, `recent` is flat and only Recent uses it — so a component cannot
 * render one mode's rows in another's arrangement.
 */
export interface WorkspaceSidebarData {
  /** Whether the owning window shows the sidebar; absent means it does. */
  visible: boolean;
  mode: SidebarMode;
  sessions: readonly (WorkspaceSessionEntry | WorkspaceSessionGroup)[];
  matches: readonly (WorkspaceSessionEntry & { marks: readonly WorkspaceMatchSpan[] })[];
  recent: readonly WorkspaceSidebarEntry[];
  sessionState: "loading" | "ready" | "partial" | "unavailable";
  earlier: "available" | "loading" | "failed" | "exhausted";
  sessionList: "default" | "archived";
  sessionFilter: SessionFilter;
}

/**
 * The sidebar as one window shows it.
 *
 * The rows come from the host's session query, not from the projection: `docs/app-experience.md`
 * §Sidebar has the list cover "sessions beyond the pages loaded in Index", which only the host can
 * answer. What the projection still supplies is the attached Run's own executions, which the Run
 * view reads.
 */
function deriveSidebar(inputs: ViewInputs): WorkspaceSidebarData {
  const window = inputs.workspace?.windows[0];
  const mode = window?.sidebarMode ?? "index";
  const sessionFilter = readSessionFilter(window?.sessionFilter) ?? EMPTY_SESSION_FILTER;
  const expanded = new Set(window?.expandedSessionGroups ?? []);
  const state = inputs.sessionQueries[mode === "recent" ? "index" : mode];

  const rows = sessionRowsOf(state, inputs);
  const shown = inputs.sessionList === "archived" ? [...rows.archived] : [...rows.default];

  return {
    visible: window?.sidebarVisible ?? true,
    mode,
    sessions: mode === "index" ? sessionsOf(shown, inputs, expanded) : [],
    matches: mode === "session-search" ? matchesOf(shown, sessionFilter, inputs) : [],
    recent: mode === "recent" ? recentOf(inputs) : [],
    sessionState: sessionStateOf(state),
    earlier: earlierOf(state),
    sessionList: inputs.sessionList,
    sessionFilter,
  };
}

/** The sidebar's rows, from the page the host answered for that mode. */
function sessionRowsOf(state: SessionQueryState, inputs: ViewInputs): SessionList {
  // A page in flight carries the rows it is adding to, so they are the list: `docs/app-experience.md`
  // §Sidebar has **Show earlier** append "in place, preserving visible rows, expansion, focus and the
  // active tab". Reading a loading state as empty would replace them with the placeholder.
  const rows = state.kind === "unavailable" || state.kind === "idle" ? [] : state.rows;
  return sessionListOf({
    hostId: inputs.hostId,
    executions: rows.map((row) => ({
      id: row.executionId,
      role: row.role,
      // The query row carries no execution state: `docs/run-lifecycle.md` §Session listing lists a
      // start, a summary, a role, a parent and a direction, and state is the Run view's to report.
      state: "listed",
      ...(row.parentId === undefined ? {} : { parentId: row.parentId }),
      ...(row.direction === undefined ? {} : { direction: row.direction }),
      ...(row.startedAt === undefined ? {} : { startedAt: row.startedAt }),
      ...(row.firstTaskSummary === undefined ? {} : { firstTaskSummary: row.firstTaskSummary }),
    })),
    archive: inputs.workspace?.sessionArchive ?? [],
  });
}

/** Index: grouped rows, with the expansion this window has recorded. */
function sessionsOf(
  rows: readonly SessionListRow[],
  inputs: ViewInputs,
  expanded: ReadonlySet<string>,
): (WorkspaceSessionEntry | WorkspaceSessionGroup)[] {
  return groupSessions(rows).map((group): WorkspaceSessionGroup => ({
    id: group.id,
    source: "label" in group.source && group.source.label !== undefined && !("executionId" in group.source)
      ? { label: group.source.label }
      : entryOf(group.source as SessionListRow, inputs),
    forks: group.forks.map((fork) => entryOf(fork, inputs)),
    // The window records the groups that *are* expanded, and `set_session_group_expanded` adds the
    // identity when `expanded` is true — so reading its membership is the whole rule. A window that
    // has recorded nothing has "nothing expanded" (`docs/app-workspace.md` §Window controls), which
    // is why the absence is read as closed rather than as "the reader has not folded this yet".
    expanded: expanded.has(group.id),
  }));
}

/**
 * Find a session: flat rows, carrying where each one matched.
 *
 * `docs/app-experience.md` §Find a session: "Text, date and type filters combine; choose **Chat only**
 * or browse by date without entering text", and "A row is never listed with no visible reason for
 * matching." Two rules follow, and they pull in different directions:
 *
 * - With no text, the type and date filters alone decide, and every row that passes is listed with no
 *   marks. Matching only on text would make the mode ignore its own selector.
 * - With text, a row is listed only if the text is visible in it — in its label, or in the `detail`
 *   the flat modes show beside it — and the marks say where. A row that matched nothing visible is not
 *   listed, because a listed row with no visible reason says nothing about why it is there.
 *
 * The text is matched against the label and the stored summary, not against message bodies or tool
 * output: neither is in a session row, so nothing here can reach them.
 */
function matchesOf(
  rows: readonly SessionListRow[],
  filter: SessionFilter,
  inputs: ViewInputs,
): (WorkspaceSessionEntry & { marks: readonly WorkspaceMatchSpan[] })[] {
  const names = new Map(rows.map((row) => [row.executionId, row.name]));
  const matched: (WorkspaceSessionEntry & { marks: readonly WorkspaceMatchSpan[] })[] = [];
  for (const row of rows) {
    if (filter.kind !== "any" && row.kind !== filter.kind) continue;
    const entry = entryOf(row, inputs, names);
    if (filter.text.length === 0) {
      matched.push({ ...entry, marks: [] });
      continue;
    }
    const labelMarks: WorkspaceMatchSpan[] = matchSpans(entry.label, filter.text)
      .map((span) => ({ field: "label" as const, ...span }));
    if (labelMarks.length > 0) {
      matched.push({ ...entry, marks: labelMarks });
      continue;
    }
    const detailMarks: WorkspaceMatchSpan[] = matchSpans(entry.detail ?? "", filter.text)
      .map((span) => ({ field: "detail" as const, ...span }));
    if (detailMarks.length > 0) {
      matched.push({ ...entry, marks: detailMarks });
      continue;
    }
    // The summary is searched but is not on screen under that name: the label of an unnamed session
    // already contains it, and a named one shows only its name. So a match there is reported in the
    // detail, which is where a field the row does not otherwise show is shown.
    const summary = row.firstTaskSummary?.trim();
    if (summary === undefined || summary.length === 0) continue;
    const summaryMarks = matchSpans(summary, filter.text);
    if (summaryMarks.length === 0) continue;
    matched.push({
      ...entry,
      detail: summary,
      marks: summaryMarks.map((span) => ({ field: "detail" as const, ...span })),
    });
  }
  return matched;
}

/**
 * Recent: flat, newest explicit open first.
 *
 * Three rules from the two documents are applied here rather than in the renderer, because a row the
 * reader may not read must not reach the list at all.
 *
 * `docs/app-experience.md` §Recent omits archived sessions: the archive is the reader putting a
 * session out of the default list, and a Recent row would put it back by another door. Probe, Memory
 * and report entries are not session rows and are unaffected.
 *
 * `docs/app-workspace.md` §Workspace sidebar has "revalidate entries against current access before
 * exposing or opening them; remove affected labels and targets on revocation". The evidence this
 * client actually holds is `unreadable`, the set of references whose read was refused — so an entry
 * whose target is in it is dropped rather than shown. That is the same evidence the record rows use,
 * and dropping at derivation means a revoked target is gone from the list rather than rendered as a
 * row that fails when pressed.
 *
 * The stored order is "most recent write last", so the list is that order reversed. Relying on a
 * timestamp sort instead would put two opens in the same millisecond in an order the append order did
 * not choose.
 */
function recentOf(inputs: ViewInputs): WorkspaceSidebarEntry[] {
  const archived = new Set(
    (inputs.workspace?.sessionArchive ?? [])
      .filter((entry) => entry.archived)
      .map((entry) => `${entry.hostId}\u0000${entry.executionId}`),
  );
  const entries = inputs.workspace?.recent ?? [];
  return [...entries]
    .reverse()
    .filter((entry) => entry.kind !== "session" || !archived.has(`${entry.hostId}\u0000${entry.targetId}`))
    .filter((entry) => entry.open.target.recordRef === undefined || !inputs.unreadable.has(entry.open.target.recordRef))
    .map((entry) => ({
      id: `recent-${entry.kind}-${entry.targetId}`,
      label: labelOfRecent(entry),
      open: entry.open,
    }));
}

/**
 * What a Recent row says.
 *
 * The entry holds a target and an open intent, not a label: `docs/app-workspace.md` §Workspace
 * sidebar keeps Recent free of "record bodies or excerpts", so no title is stored with it. The row
 * therefore names what it is and which target it opens, rather than showing a stale title that would
 * disagree with the object it points at.
 */
function labelOfRecent(entry: WorkspaceRecentEntry): string {
  switch (entry.kind) {
    case "session": return `Session ${entry.targetId}`;
    case "probe": return `Probe ${entry.targetId}`;
    case "memory": return `Memory ${entry.targetId}`;
    case "report": return `Report ${entry.targetId}`;
  }
}

/**
 * One display row: what it says and what opening it does.
 *
 * `names` is the page's own identities and labels, which is how a flat row can carry its source as a
 * secondary detail: `docs/app-experience.md` §Find a session has "a Fork or Chat row therefore carries
 * its source as a secondary detail beside the title rather than under a group heading", and the source
 * is named only when this page can name it.
 */
function entryOf(
  row: SessionListRow,
  inputs: ViewInputs,
  names: ReadonlyMap<string, string> = new Map(),
): WorkspaceSessionEntry {
  const source = row.parentId === undefined ? undefined : names.get(row.parentId);
  return {
    id: `session-${row.executionId}`,
    label: row.name,
    ...(source === undefined ? {} : { detail: source }),
    sessionKey: { hostId: row.hostId, executionId: row.executionId },
    archived: row.archived,
    open: {
      hostId: row.hostId,
      kind: "run",
      target: { recordRef: `ohara://execution/${encodeURIComponent(row.executionId)}` },
      viewState: {},
    },
  };
}

/** The four state cases the three modes share. */
function sessionStateOf(state: SessionQueryState): WorkspaceSidebarData["sessionState"] {
  switch (state.kind) {
    case "idle": return "loading";
    // Rows on screen during a continuation are a partial list being extended, not a list being read
    // for the first time: `docs/app-experience.md` §Sidebar asks to "distinguish partial coverage from
    // a complete empty list", and a placeholder over existing rows distinguishes neither.
    case "loading": return state.rows.length === 0 ? "loading" : "partial";
    case "ready": return "ready";
    case "partial": return "partial";
    case "failed": return "partial";
    case "unavailable": return "unavailable";
  }
}

/** Whether another page can be asked for, is being asked for, or has failed. */
function earlierOf(state: SessionQueryState): WorkspaceSidebarData["earlier"] {
  switch (state.kind) {
    case "loading": return state.rows.length === 0 ? "available" : "loading";
    case "failed": return "failed";
    case "partial": return "available";
    case "ready": return "exhausted";
    case "idle": return "available";
    case "unavailable": return "exhausted";
  }
}

/**
 * One entry in the shell's command list.
 *
 * `docs/app-design-system.md` §Keyboard declares the shortcuts and requires every
 * one of them to be discoverable in the command palette, so the list is derived
 * here rather than written into the shell: a shortcut that the derivation does
 * not produce cannot be handled, and one it produces without a label could not be
 * shown.
 */
export interface ShellCommand {
  id: string;
  /** The shortest text that names what the command does. */
  label: string;
  /**
   * The shortcut as the design system spells it, e.g. `Mod+T`.
   *
   * Absent on a command the palette offers without a chord — the workspace destinations are
   * reached from the palette or from Home, and `docs/app-design-system.md` §Keyboard declares only
   * the chords this shell has.
   */
  shortcut?: string;
  /** Whether the command can act on the current arrangement. */
  enabled: boolean;
}

export type LayoutViewModel =
  | { kind: "tabs"; id: string; views: ViewViewModel[]; activeViewId?: string; focused: boolean; canReopenTab?: true }
  | { kind: "split"; id: string; axis: "horizontal" | "vertical"; ratio: number; first: LayoutViewModel; second: LayoutViewModel; foldSecondOnNarrow?: true };

const VIEW_TITLES: Record<ViewDescriptor["kind"], string> = {
  home: "Home", run: "Run", fork: "Conversation", probe: "Probe", memory: "Memory",
  search: "Search", toolset: "Tools", storage: "Storage", configuration: "Configuration",
  presentation: "Report", editor: "Editor",
};

/**
 * How one execution state is carried.
 *
 * `docs/app-design-system.md` §Status colours names five of them and requires a
 * label and a shape beside the colour. It does not name the other three the store
 * can record — `ready` before a launch, `stopping` during a stop, and
 * `interrupted` when a generation was replaced — so they are given a carrier too
 * rather than rendered as an unknown state whose text is empty.
 */
const STATE_CARRIER: Readonly<Record<ExecutionState, { token: string; label: string; shape: string }>> = {
  ready: { token: "var(--color-exec-stopped)", label: "ready", shape: "○" },
  running: { token: "var(--color-exec-running)", label: "running", shape: "▶" },
  waiting: { token: "var(--color-exec-waiting)", label: "waiting", shape: "⏸" },
  stopping: { token: "var(--color-exec-waiting)", label: "stopping", shape: "⊘" },
  stopped: { token: "var(--color-exec-stopped)", label: "stopped", shape: "■" },
  completed: { token: "var(--color-exec-completed)", label: "completed", shape: "●" },
  failed: { token: "var(--color-exec-failed)", label: "failed", shape: "✕" },
  interrupted: { token: "var(--color-exec-stopped)", label: "interrupted", shape: "◌" },
};

/**
 * Inputs the projection does not hold.
 *
 * Record bodies and the view's own selection are not projection facts: a body is
 * read at a concrete revision, and a selection belongs to the view. Passing them
 * in keeps this function pure and keeps the projection from pretending to know
 * content it never read.
 *
 * Every field is required. A caller that forgets one would otherwise get a view
 * model that silently omits it — a body that reads as unread, a pending action
 * that reads as finished — and nothing would report the omission. Requiring the
 * field turns that into a compile error at the one place that derives.
 */
export interface ViewInputs {
  /**
   * The executions the connection has projected, when anything has been.
   *
   * The sidebar's session list is built from these; `undefined` is "no snapshot yet", which is not
   * the same as "no sessions", and the two read differently to a user.
   */
  executions: readonly ListedExecution[] | undefined;
  /**
   * The pages the host has answered for the sidebar.
   *
   * Two states rather than one, because `docs/app-workspace.md` §Workspace sidebar keeps "separate
   * pagination, which is per query" for Index and Find a session.
   */
  sessionQueries: SessionQueryStates;
  /** Which archive list the reader is showing. */
  sessionList: "default" | "archived";
  /** What a start would do, as the composition root resolved it from the host and the device. */
  newRun: NewRunReadiness;
  /** Confirmed bodies by entry reference; an absent entry is unread, not empty. */
  bodies: ReadonlyMap<string, string>;
  /** Entries whose read failed, which is not the same as not yet read. */
  unreadable: ReadonlySet<string>;
  /** The execution the view selected; an unknown identity falls back to main. */
  selectedExecutionId: string | undefined;
  /**
   * The execution the connection holds, whether or not the reader is watching it.
   *
   * Separate from `selectedExecutionId` because the two answer different
   * questions. The display shows what is being read; a control acts on what is
   * held, and `docs/run-observation-attachment.md` keeps the held selection after
   * the reader stops observing. Deriving control availability from the reading
   * selection would offer a stop for one execution and submit it against another.
   */
  heldExecutionId: string | undefined;
  /** The saved arrangement; without it the shell renders a single home region. */
  workspace: WorkspaceSnapshot | undefined;
  /**
   * The host this document was served from.
   *
   * Needed to pair a session's execution identity with the host that issued it:
   * an execution id alone is not a session key, because two hosts may issue the
   * same one. The caller states it rather than this module reading an origin, so
   * the derivation stays free of the browser's location.
   */
  hostId: string;
  /** The development surface's state, when the host exposes one. */
  simulated: SimulatedSource | undefined;
  /** Actions that have been sent and have not been reported finished. */
  pending: PendingRequest[];
  /** The overlay the shell is showing, when it is showing one. */
  overlay: Overlay | undefined;
  /**
   * The usage records this client read for this run.
   *
   * Passed in rather than derived from the projection because the projection holds the
   * references and a read holds the numbers: `docs/views/run-workspace.md` §Usage Meter
   * makes the provider's observed quantities distinct from any client estimate, and a
   * reference this client has not read is not a reading of zero.
   */
  usage: readonly UsageReading[];
}

/** One of an execution's checkpoints that a control may start from. */
export interface CheckpointChoice {
  id: string;
  executionId: string;
  resumable: boolean;
}

/**
 * One execution's checkpoints that satisfy `usable`.
 *
 * A checkpoint belongs to the execution it was captured from, so a control that
 * took another execution's frame would restart the wrong work. The filter is stated
 * once because three callers ask it — the two controls and the composition root
 * choosing where a Fork branches — and it lives here rather than beside the control
 * bar because a selection rule is not styling.
 */
export function executionCheckpoints<T extends CheckpointChoice>(
  checkpoints: readonly T[],
  executionId: string,
  usable: (checkpoint: T) => boolean,
): T[] {
  return checkpoints.filter((checkpoint) => checkpoint.executionId === executionId && usable(checkpoint));
}

/**
 * The execution a control acts on.
 *
 * `docs/run-observation-attachment.md`: "A reader that stops observing keeps the
 * selection it holds and states it again with `presentationInterest: false`."
 * The held selection therefore answers control while `selected()` answers the
 * display, and a reader that pressed Escape is not asking the next Stop to act on
 * a different execution.
 *
 * Falling back to the main execution is what a reader that never selected gets,
 * because opening a run is looking at it.
 */
export function controlledExecutionId(state: ProjectionState, reader: ReaderSelection): string | undefined {
  return heldExecutionIdOf(state, reader.heldSelection());
}

/**
 * The execution a control acts on given what the reader holds.
 *
 * One function for the two callers — the composition root supplying a control, and
 * the derivation deciding whether to offer one — because a second copy of the
 * fallback is how the bar and the submission end up naming different executions.
 */
export function heldExecutionIdOf(state: ProjectionState, held: string | undefined): string | undefined {
  if (held !== undefined && state.executions.has(held)) return held;
  return [...state.executions.values()].find((row) => row.role === "main")?.id;
}

/**
 * Derives the view model.
 *
 * `controls` reports availability only; it never constructs an action payload.
 */
export function deriveViewModel(state: ProjectionState, inputs: ViewInputs): WorkspaceViewModel {
  const executions = [...state.executions.values()].sort((left, right) => left.id.localeCompare(right.id));
  const main = executions.find((execution) => execution.role === "main");

  const entries = [...state.entries.values()].sort((left, right) => {
    if (left.position !== right.position) return left.position - right.position;
    return left.entryRef.localeCompare(right.entryRef);
  });

  // A delta is keyed by execution and stream, not by entry, so the projection
  // cannot say which entry is streaming. Marking every entry of the session
  // would claim more than is known; the flag is set only when the session has
  // exactly one entry, where the stream can only belong to it.
  const streamingOf = (sessionId: string, entryCount: number): boolean =>
    entryCount === 1 && [...state.deltas.keys()].some((key) => key.startsWith(`${sessionId}:`));

  const depthOf = (executionId: string): number => {
    let depth = 0;
    let current = state.executions.get(executionId);
    const seen = new Set<string>();
    while (current?.parentId !== undefined) {
      // A parent the projection does not hold is not a recorded nesting: the
      // row is shown at the top rather than indented under an absent parent.
      const parent = state.executions.get(current.parentId);
      if (parent === undefined) break;
      // A cycle would otherwise loop forever; the recorded relation is data, and
      // a malformed one must not hang the derivation.
      if (seen.has(current.id)) break;
      seen.add(current.id);
      depth += 1;
      current = parent;
    }
    return depth;
  };

  // A parent is listed before its children so the nesting reads top to bottom.
  // Siblings keep their identity order, which is stable across reads.
  const ordered = [...executions].sort((left, right) => {
    const leftDepth = depthOf(left.id);
    const rightDepth = depthOf(right.id);
    if (leftDepth !== rightDepth) return leftDepth - rightDepth;
    return left.id.localeCompare(right.id);
  });

  const requested = inputs.selectedExecutionId === undefined
    ? undefined
    : executions.find((execution) => execution.id === inputs.selectedExecutionId);
  const selected = requested ?? main ?? executions[0];

  // The session surface carries the selected execution's own turns. A child
  // execution's entries are structure, not conversation, so they stay out of the
  // session and are reached through the trajectory modal instead.
  //
  // A body is the published `session_entry` record, which holds the whole native
  // entry rather than its text. Reading the text out of it here keeps the
  // renderer from knowing the record's shape, and keeps a body that has not been
  // read distinguishable from one that is empty.
  const sessionEntries = entries.filter((entry) => entry.sessionId === selected?.id);
  const session: SessionTurn[] = sessionEntries
    .map((entry) => {
      const turn = turnOf(inputs.bodies.get(entry.entryRef), inputs.unreadable.has(entry.entryRef));
      return {
        entryRef: entry.entryRef,
        role: turn.role,
        label: turn.label,
        body: turn.body,
        streaming: streamingOf(entry.sessionId, sessionEntries.length),
        ...(turn.unavailable === undefined ? {} : { unavailable: turn.unavailable }),
      };
    });

  // The trajectory nests every execution's rows by depth, so the modal shows
  // recursive structure rather than repeating the session surface.
  const lanes: TimelineLane[] = [];
  const trajectory: TrajectoryRow[] = ordered.flatMap((execution) => {
    const depth = depthOf(execution.id);
    const own = entries.filter((entry) => entry.sessionId === execution.id);
    const marks: TimelineMark[] = [];
    const rows = own.map((entry) => {
      const turn = turnOf(inputs.bodies.get(entry.entryRef), inputs.unreadable.has(entry.entryRef));
      const streaming = streamingOf(entry.sessionId, own.length);
      marks.push({
        markId: entry.entryRef, executionId: execution.id, kind: turn.markKind ?? "message",
        state: streaming ? "running" : "settled", label: turn.label, recordRef: entry.entryRef,
        ...(turn.at === undefined ? {} : { at: turn.at }),
      });
      return {
        entryRef: entry.entryRef, depth, label: `${labelOf(execution, ordered)} · ${turn.label}`,
        body: turn.body, streaming,
      };
    });
    for (const checkpoint of state.checkpoints.values()) {
      if (checkpoint.executionId !== execution.id) continue;
      marks.push({ markId: `checkpoint:${checkpoint.id}`, executionId: execution.id, kind: "checkpoint",
        state: "settled", label: "Checkpoint", recordRef: checkpoint.positionRef });
    }
    lanes.push({
      executionId: execution.id, role: execution.role, depth, state: TIMELINE_STATE[execution.state], marks,
      ...(execution.parentId === undefined ? {} : { parentExecutionId: execution.parentId }),
    });
    return rows;
  });

  // The main display names what the workspace shows. The snapshot names the
  // published presentations so the display can show one without a second query,
  // and the newest is what the run is showing now. A presentation event carries
  // a reference but no entry, because the projection's entries are native session
  // entries; a run still working shows progress, and one with nothing recorded
  // shows nothing.
  const presentationRef = state.presentationRefs.at(-1);
  const mainDisplay: MainDisplay = presentationRef === undefined
    ? session.length === 0
      ? { kind: "empty" }
      : { kind: "progress" }
    : { kind: "report", recordRef: presentationRef };

  // The inspector opens for the selected execution whenever it has recorded
  // structure of its own; requiring another execution's entries would deny the
  // modal to a run that never recursed.
  const trajectoryAvailable = selected !== undefined && entries.some((entry) => entry.sessionId === selected.id);

  // Capture order, not identifier order. A checkpoint id is a random UUID, so
  // sorting by it produces a sequence with no relation to when the frames were
  // taken — and a reader choosing "the third one" would be reading a position the
  // sort invented. The projection inserts in the order the host reports, which is
  // the order they were captured, and a Map keeps it.
  const checkpoints = [...state.checkpoints.values()].map((checkpoint) => ({
      id: checkpoint.id,
      executionId: checkpoint.executionId,
      resumable: checkpoint.resumable,
    }));

  // Derived once: the arrangement is both part of the view model and what the
  // command list reads to decide which commands can act.
  const layout = layoutOf(inputs.workspace, state.runId);

  // Offline means the last confirmed position is all we have: mutating controls
  // are disabled, and the execution state is not implied to have changed.
  const online = state.connection === "live" && layout.activeView?.awaitingRun !== true;
  // Controls act on what the connection holds, which outlives the reader's
  // interest in watching it: reading the display's selection here would offer a
  // stop for the execution being shown while submitting against another. The
  // fallback is `controlledExecutionId`' own, so the bar and the submission cannot
  // disagree about which execution they mean.
  const held = executions.find((execution) => execution.id === heldExecutionIdOf(state, inputs.heldExecutionId));
  // A refused run is not observable, so no control is offered for it: a stop
  // submitted here would name a run the principal cannot see.
  const canControl = online && state.unavailable === undefined && held !== undefined && !TERMINAL_EXECUTION_STATES.has(held.state);

  // A checkpoint belongs to the execution it was captured from, so resume and fork
  // are available only when the held execution has a resumable one. The candidates
  // are the offer and the condition is theirs, stated once: a control that is
  // enabled with no candidate, or a candidate with the control disabled, would be
  // two answers to the same question.
  const resumeChoices = online && state.unavailable === undefined && held !== undefined
    ? executionCheckpoints(checkpoints, held.id, (checkpoint) => checkpoint.resumable)
    : [];
  const resumableHere = resumeChoices.length > 0;

  return {
    connection: { state: state.connection, lastConfirmedRevision: state.confirmedRevision },
    ...(state.unavailable === undefined ? {} : { unavailable: state.unavailable }),
    executions: ordered.map((execution) => ({
      id: execution.id,
      role: execution.role,
      state: execution.state,
      selected: execution.id === selected?.id,
      label: labelOf(execution, ordered),
      depth: depthOf(execution.id),
      stateToken: STATE_CARRIER[execution.state].token,
      stateLabel: STATE_CARRIER[execution.state].label,
      stateShape: STATE_CARRIER[execution.state].shape,
      ...(execution.parentId === undefined ? {} : { parentId: execution.parentId }),
      ...(execution.stopReason === undefined ? {} : { stopReason: execution.stopReason }),
    })),
    session,
    mainDisplay,
    trajectoryAvailable,
    trajectory,
    ...(trajectoryAvailable ? { timeline: { lanes, truncated: false } } : {}),
    checkpoints,
    resumeChoices,
    controls: {
      // Stop applies to work that is still running. Resume and fork apply to
      // work that has a checkpoint to continue from, which is a different
      // condition: a running execution can hold one, and gating all three on
      // the same condition would make resume and fork unreachable.
      stop: canControl,
      resume: resumableHere,
      fork: resumableHere,
      // A follow-up needs an execution that can still receive one. `stopping` is
      // included in the refusal: the host is settling that execution, and a prompt
      // queued behind a stop would either be dropped or resurrect work the reader
      // asked to end.
      wake: canControl && held !== undefined && held.state !== "stopping" && held.state !== "stopped",
    },
    ...(inputs.simulated === undefined ? {} : { simulated: inputs.simulated }),
    pending: inputs.pending,
    ...(state.refusedRequest === undefined ? {} : { refusedRequest: state.refusedRequest }),
    ...layout,
    sidebar: deriveSidebar(inputs),
    usage: deriveUsageMeter(inputs.usage),
    input: (() => {
      const wake = canControl && held !== undefined && held.state !== "stopping" && held.state !== "stopped";
      if (!wake) {
        return {
          available: false,
          effect: "activate" as const,
          reason: state.connection !== "live"
            ? "The connection is not live, so nothing can be sent to this execution."
            : held === undefined
              ? "No execution is held by this connection."
              : held.state === "stopped" || held.state === "stopping"
                ? "A stopped execution needs an explicit resume, not a follow-up."
                : "This execution has finished; it does not accept follow-ups.",
        };
      }
      // A running execution queues at the next delivery boundary; anything else that
      // accepts a follow-up is not currently working, so the wake activates it.
      return { available: true, effect: held.state === "running" ? "queue" as const : "activate" as const };
    })(),
    // A stated selection is something Escape can clear; the run's default
    // execution is not, because the reader never chose it.
    newRun: inputs.newRun,
    commands: shellCommands(
      layout.layout, inputs.overlay,
      inputs.selectedExecutionId !== undefined && requested !== undefined,
      inputs.newRun.kind === "ready",
    ),
  };
}

/**
 * The keyboard facts a shortcut is matched against.
 *
 * Declared structurally so the matcher does not depend on a DOM type: the shell
 * passes the event, and a unit check passes the same shape.
 */
export interface ShellKeyEvent {
  key: string;
  /**
   * The physical key, when the caller has one.
   *
   * A shifted punctuation key reports the shifted character: `Shift+\` arrives as
   * `key === "|"`, so matching the declaration's `\` against `key` alone would make
   * the shortcut unreachable while a check that built the event from the
   * declaration's own spelling passed. `code` is the layout-independent name of the
   * key the reader pressed, which is what a punctuation shortcut is about.
   */
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/**
 * Finds the command a key event invokes, if any.
 *
 * One matcher for the whole map: the shell dispatches through it and the palette
 * renders the list it reads, so a shortcut cannot be handled by one and listed by
 * the other. Spelling is the design system's — `Mod` is either platform modifier,
 * and the comparison is case-insensitive because a held shift reports a capital
 * letter.
 */
export function matchShellCommand(commands: readonly ShellCommand[], event: ShellKeyEvent): ShellCommand | undefined {
  return commands.find((command) => command.shortcut !== undefined && matchesShortcut(command.shortcut, event));
}

/** The physical key a declared punctuation shortcut names. */
const KEY_CODES: Readonly<Record<string, string>> = {
  "\\": "Backslash",
  "/": "Slash",
  "[": "BracketLeft",
  "]": "BracketRight",
  ",": "Comma",
  ".": "Period",
};

function matchesShortcut(shortcut: string, event: ShellKeyEvent): boolean {
  const parts = shortcut.split("+");
  const key = parts.pop();
  if (key === undefined || key.length === 0) return false;
  const wants = new Set(parts);
  if (wants.has("Mod") && !(event.metaKey || event.ctrlKey)) return false;
  if (!wants.has("Mod") && (event.metaKey || event.ctrlKey)) return false;
  if (wants.has("Alt") !== event.altKey) return false;

  // A letter shortcut is about the letter, not about shift: holding shift is
  // what makes the browser report a capital, so gating on it would make
  // `Mod+K` fire only in the state where the reader is not pressing it. No
  // declared shortcut is a shift-plus-letter combination, so nothing is lost by
  // folding shift into the letter's case here.
  if (key.length === 1 && /[a-z]/i.test(key)) return event.key.toLowerCase() === key.toLowerCase();

  if (wants.has("Shift") !== event.shiftKey) return false;
  // Punctuation is matched by its physical key when the caller reports one, because
  // holding shift changes the character and not the key.
  const code = KEY_CODES[key];
  if (code !== undefined && event.code !== undefined) return event.code === code;
  return event.key === key;
}

/**
 * The shortcuts `docs/app-design-system.md` §Keyboard declares, in the order it
 * lists them.
 *
 * The table is the one home for the mapping: the shell dispatches from this list
 * and the palette renders it, so a shortcut the table does not name has no
 * handler rather than one written somewhere else.
 */
/**
 * The commands the shell declares that are not the tab-position family.
 *
 * Spelled as a union rather than left as `string` so the enabled-state table below
 * can be a `Record` over it: adding a command to the table without saying when it
 * is enabled is then a compile error, not a silently disabled entry.
 */
type FixedCommandId =
  | "command-palette" | "new-tab" | "close-view"
  | "split-right" | "split-down" | "next-region" | "previous-region" | "dismiss"
  | "open-search" | "open-probe" | "open-memory" | "open-storage" | "open-toolset"
  | "open-configuration" | "new-run";

/** A tab-position command, `Mod+1` through `Mod+9`. */
type SelectTabId = `select-tab-${number}`;

const SHORTCUTS: readonly { id: FixedCommandId | SelectTabId; label: string; shortcut?: string }[] = [
  { id: "command-palette", label: "Open command palette", shortcut: "Mod+K" },
  { id: "new-tab", label: "New tab", shortcut: "Mod+T" },
  { id: "close-view", label: "Close tab", shortcut: "Mod+W" },
  { id: "split-right", label: "Split region to the right", shortcut: "Mod+\\" },
  { id: "split-down", label: "Split region downward", shortcut: "Mod+Shift+\\" },
  { id: "next-region", label: "Focus next region", shortcut: "Mod+]" },
  { id: "previous-region", label: "Focus previous region", shortcut: "Mod+[" },
  ...Array.from({ length: 9 }, (_, index): { id: SelectTabId; label: string; shortcut: string } => ({
    id: `select-tab-${index + 1}`,
    label: `Select tab ${index + 1}`,
    shortcut: `Mod+${index + 1}`,
  })),
  { id: "dismiss", label: "Dismiss overlay, then clear selection", shortcut: "Escape" },
  /**
   * The workspace destinations, and New Run.
   *
   * `docs/app-workspace.md` §Window controls: "The palette's command set is closed. Besides the
   * layout and tab commands it already carries, it offers one command per workspace destination and
   * one for starting work." They carry no chord: `docs/app-design-system.md` §Keyboard declares the
   * chords this shell has, and a destination is reached from the palette or from Home rather than
   * from a key nobody documented.
   */
  { id: "open-search", label: "Search" },
  { id: "open-probe", label: "Probe" },
  { id: "open-memory", label: "Memory" },
  { id: "open-storage", label: "Storage" },
  { id: "open-toolset", label: "Toolset" },
  { id: "open-configuration", label: "Configuration" },
  { id: "new-run", label: "New Run" },
];

/**
 * Derives the command list against the arrangement the shell renders.
 *
 * Enabled state follows the same facts the handler would find: the commands that
 * act on the focused region need a view there, the region commands need two
 * regions to move between, and dismissing needs something to dismiss — an open
 * overlay, or a selection the reader stated and can now clear. Leaving them all
 * enabled would offer actions that silently do nothing; leaving `dismiss` off
 * whenever no overlay is open would leave the handler's clear-selection branch
 * unreachable, which is the same defect seen from the other side.
 *
 * The arrangement is the resolved one, not the saved snapshot, because that is
 * what the shell shows: a workspace with no saved state still renders a home
 * view, and a command list read off the empty snapshot would disable an action
 * the reader can see.
 */
function shellCommands(
  layout: LayoutViewModel,
  overlay: Overlay | undefined,
  hasSelection: boolean,
  newRunReady: boolean,
): ShellCommand[] {
  const groups = tabRegions(layout);
  const focused = groups.find((group) => group.focused) ?? groups[0];
  const hasActiveView = focused !== undefined && (focused.activeViewId ?? focused.views[0]?.viewId) !== undefined;
  const tabCount = focused?.views.length ?? 0;

  const enabled: Record<FixedCommandId, boolean> = {
    // The palette is how the other shortcuts are discovered, so it stays
    // available even when the arrangement has no active view to act on.
    "command-palette": true,
    "new-tab": true,
    "close-view": hasActiveView,
    "split-right": hasActiveView,
    "split-down": hasActiveView,
    "next-region": groups.length > 1,
    "previous-region": groups.length > 1,
    dismiss: overlay !== undefined || hasSelection,
    // `docs/app-workspace.md` §Window controls: "A destination command is enabled by whether its view
    // can be opened, not by whether the host can fill it" — every destination view can be opened, and
    // it states its own unavailable reason. So these are always offered.
    "open-search": true,
    "open-probe": true,
    "open-memory": true,
    "open-storage": true,
    "open-toolset": true,
    "open-configuration": true,
    // New Run is the exception: "a dialog that cannot start a run has nothing to do", so it stays
    // listed with its reason and is offered only when a start is possible.
    "new-run": newRunReady,
  };

  /** A position shortcut acts on a tab the focused region actually holds. */
  const enabledPosition = (id: string): boolean => {
    const position = /^select-tab-([1-9])$/.exec(id);
    return position !== null && tabCount >= Number(position[1]);
  };

  return SHORTCUTS.map((command) => ({
    ...command,
    enabled: isFixedCommandId(command.id) ? enabled[command.id] : enabledPosition(command.id),
  }));
}

function isFixedCommandId(id: FixedCommandId | SelectTabId): id is FixedCommandId {
  return !id.startsWith("select-tab-");
}

/**
 * Names one execution so no two rows read the same.
 *
 * The main execution is the run, so its role is its name. Every other execution
 * is named by its path from the root: the ordinal among its siblings, then the
 * parent's own path. Counting siblings alone is not enough — two parents that
 * each have one child would give both children the same name — so the path is
 * what makes the label unique by construction rather than by luck of the tree
 * shape. The path is derived from the recorded order, so it is stable across
 * reads.
 */
function labelOf(execution: ExecutionRow, ordered: readonly ExecutionRow[]): string {
  if (execution.role === "main") return "main";
  const path: string[] = [];
  let current: ExecutionRow | undefined = execution;
  const seen = new Set<string>();
  while (current !== undefined && current.role !== "main") {
    if (seen.has(current.id)) break;
    seen.add(current.id);
    const siblings = ordered.filter((candidate) =>
      candidate.role === current!.role && candidate.parentId === current!.parentId);
    const ordinal = siblings.findIndex((candidate) => candidate.id === current!.id) + 1;
    path.unshift(`${current.role} ${ordinal}`);
    current = current.parentId === undefined ? undefined : ordered.find((candidate) => candidate.id === current!.parentId);
  }
  return path.join(" / ");
}

/**
 * Reads one turn out of a published `session_entry` body.
 *
 * The record holds the whole native entry, so the text and the role both come
 * from the recorded message rather than from the entry kind: every native entry
 * is a `message` entry, and only the message says whether the user or the agent
 * spoke. A body that is absent, unparseable or carries no text yields a turn
 * that says so, rather than one that claims a speaker it never read.
 */
function turnOf(body: string | undefined, failed: boolean): {
  role: SessionTurn["role"];
  label: string;
  body: string;
  unavailable?: SessionTurn["unavailable"];
  at?: string;
  markKind?: TimelineMark["kind"];
} {
  // An unread body is not an empty one: the first has not been fetched, the
  // second was fetched and carries no text. Neither is given a speaker, because
  // the record that would name one has not been read.
  if (body === undefined) {
    return { role: "assistant", label: "message", body: "", unavailable: failed ? "unreadable" : "unread" };
  }
  const empty = { role: "assistant" as const, label: "message", body: "", unavailable: "unreadable" as const };
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return empty;
  }
  if (typeof parsed !== "object" || parsed === null) return empty;
  const { message, timestamp } = parsed as { message?: unknown; timestamp?: unknown };
  const milliseconds = typeof timestamp === "string" ? Date.parse(timestamp) : NaN;
  const timing = Number.isFinite(milliseconds) ? { at: new Date(milliseconds).toISOString() } : {};
  if (typeof message !== "object" || message === null) return { ...empty, ...timing };
  const record = message as { role?: unknown; content?: unknown };
  const parts = Array.isArray(record.content) ? record.content : [];
  const text = parts.flatMap((part) => {
    if (typeof part !== "object" || part === null) return [];
    const candidate = part as { type?: unknown; text?: unknown; name?: unknown };
    return candidate.type === "text" && typeof candidate.text === "string" ? [candidate.text] : [];
  }).join("");
  const tool = parts.find((part): part is { type: "toolCall"; name: string } => {
    if (typeof part !== "object" || part === null) return false;
    const candidate = part as { type?: unknown; name?: unknown };
    return candidate.type === "toolCall" && typeof candidate.name === "string";
  });
  if (tool !== undefined) return { role: "tool", label: tool.name, body: text, markKind: "tool_call", ...timing };
  return {
    role: record.role === "user" ? "user" : "assistant",
    label: typeof record.role === "string" ? record.role : "message",
    body: text,
    ...(record.role === "toolResult" ? { markKind: "tool_result" as const } : {}),
    ...timing,
  };
}

const TIMELINE_STATE: Record<ExecutionState, TimelineMarkState> = {
  ready: "pending", running: "running", waiting: "waiting", stopping: "running",
  stopped: "cancelled", completed: "settled", failed: "failed", interrupted: "cancelled",
};

function layoutOf(workspace: WorkspaceSnapshot | undefined, attachedRunId: string | undefined): { layout: LayoutViewModel; activeView?: ViewViewModel } {
  if (workspace === undefined) {
    const home: ViewViewModel = { viewId: "view-home", kind: "home", title: VIEW_TITLES.home };
    return { layout: { kind: "tabs", id: "group-1", views: [home], activeViewId: home.viewId, focused: true }, activeView: home };
  }
  const window = workspace.windows[0];
  if (window === undefined) {
    const home: ViewViewModel = { viewId: "view-home", kind: "home", title: VIEW_TITLES.home };
    return { layout: { kind: "tabs", id: "group-1", views: [home], activeViewId: home.viewId, focused: true }, activeView: home };
  }
  const byId = new Map(workspace.views.map((view) => [view.viewId, view]));
  const historyById = new Map(workspace.navigation?.map((history) => [history.viewId, history]));
  const resolve = (node: LayoutNode): LayoutViewModel => {
    if (node.kind === "split") {
      return {
        kind: "split", id: node.id, axis: node.axis, ratio: node.ratio, first: resolve(node.first), second: resolve(node.second),
        ...(node.id === DEFAULT_DOCUMENTS_SPLIT_ID && node.axis === "horizontal" ? { foldSecondOnNarrow: true as const } : {}),
      };
    }
    const views = node.viewIds.map((viewId): ViewViewModel => {
      const view = byId.get(viewId);
      if (view === undefined || !Object.hasOwn(VIEW_TITLES, view.kind)) {
        return { viewId, kind: "home", title: "Unavailable", unavailable: "unknown_view" };
      }
      /**
       * A kind that declares a `viewState` must carry one that validates.
       *
       * `docs/app-workspace.md` §Restore and concurrent windows: "Restore loads the last committed
       * snapshot… validates view/layout references" and unresolved references "render unavailable
       * views with retry, remove and open-source actions". So a malformed payload makes the view
       * unavailable rather than being carried into a renderer that would show a half-restored
       * state — and the layout keeps its other tabs, which a whole-snapshot refusal would discard.
       */
      if (declaresViewState(view.kind) && readViewState(view.kind, view.viewState).kind === "invalid") {
        return { viewId, kind: view.kind, title: VIEW_TITLES[view.kind], unavailable: "invalid_view_state" };
      }
      const history = historyById.get(viewId);
      const runTarget = executionTargetOf(view);
      const awaitingRun = (view.kind === "run" || view.kind === "fork") && (runTarget === undefined || runTarget !== attachedRunId);
      return {
        viewId, kind: view.kind, title: view.kind === "editor" && view.target.recordRef === "ohara://input/about-me" ? "About Me"
          : view.kind === "editor" && view.target.recordRef === "ohara://input/whither" ? "Whither" : VIEW_TITLES[view.kind],
        ...(awaitingRun ? { awaitingRun: true as const } : {}),
        ...(view.target.revision === undefined ? {} : { targetRevision: view.target.revision }),
        ...((view.kind === "memory" || view.kind === "toolset") && view.target.recordRef !== undefined ? { targetReference: view.target.recordRef } : {}),
        ...(workspace.pinnedTabIds?.includes(viewId) ? { pinned: true as const } : {}),
        ...(history === undefined ? {} : { navigation: { back: history.back.length > 0, forward: history.forward.length > 0 } }),
      };
    });
    return {
      kind: "tabs", id: node.id, views,
      ...(node.activeViewId === undefined ? {} : { activeViewId: node.activeViewId }),
      focused: node.id === window.focusedGroupId,
      ...(workspace.closedViews.length > 0 ? { canReopenTab: true as const } : {}),
    };
  };
  const layout = resolve(window.root);
  const focused = findFocused(layout);
  const activeView = focused?.views.find((view) => view.viewId === focused.activeViewId) ?? focused?.views[0];
  return { layout, ...(activeView === undefined ? {} : { activeView }) };
}

function findFocused(layout: LayoutViewModel): Extract<LayoutViewModel, { kind: "tabs" }> | undefined {
  if (layout.kind === "tabs") return layout.focused ? layout : undefined;
  return findFocused(layout.first) ?? findFocused(layout.second);
}

/**
 * The tab regions of the rendered arrangement, in visual order.
 *
 * Read off the resolved layout because the command list answers questions about
 * what the shell shows, and the shell renders the resolved layout. Exported
 * because the shell walks the same tree to find the region a command acts on; a
 * second walker in the render layer would be a second answer to the same
 * question, and the two could disagree about which region "next" means.
 */
export function tabRegions(layout: LayoutViewModel): Extract<LayoutViewModel, { kind: "tabs" }>[] {
  return layout.kind === "tabs" ? [layout] : [...tabRegions(layout.first), ...tabRegions(layout.second)];
}

/**
 * The region a command acts on.
 *
 * The focused region when there is one, and the first otherwise: a workspace
 * whose focus has not landed anywhere still has a region a reader can see, and
 * reporting no region would disable actions that would work.
 */
export function focusedRegion(layout: LayoutViewModel): Extract<LayoutViewModel, { kind: "tabs" }> | undefined {
  const groups = tabRegions(layout);
  return groups.find((group) => group.focused) ?? groups[0];
}

/**
 * The default documents column of a narrow window, when there is one to show.
 *
 * `docs/app-experience.md` §Shared shell: in a narrow window the default
 * documents column folds without rewriting the saved arrangement, and a
 * **Documents** control shows it in place of the primary group when it holds
 * tabs. The column is identified by the split the snapshot reserves for the
 * default composition, so a split the reader created is never treated as it.
 *
 * An empty folded column has no destination, so it is not offered: switching to
 * it would move the reader to a blank region.
 */
export function foldedDocumentsGroup(layout: LayoutViewModel): Extract<LayoutViewModel, { kind: "tabs" }> | undefined {
  if (layout.kind !== "split" || layout.foldSecondOnNarrow !== true) return undefined;
  return tabRegions(layout.second).find((group) => group.views.length > 0);
}
