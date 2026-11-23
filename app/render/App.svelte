<script lang="ts">
  /**
   * The workspace shell.
   *
   * This component renders a `WorkspaceViewModel` and forwards intents. It holds
   * no projection, no socket and no cursor: everything it shows arrives as a
   * view model, and everything it does is an intent the caller handles.
   */
  import type { Appearance, EditorPanel, GuideView, SearchCriteria, SearchHit, SearchState, ViewDescriptor, WorkspaceViewModel } from "../link/view-model.ts";
  import { matchShellCommand, readStorageSection } from "../link/view-model.ts";
  import type { StorageManagementViewModel, StorageSectionId } from "../link/view-model.ts";
  import type { PresentationViewModel } from "../link/view-model.ts";
  import type { MemoryComparisonViewModel } from "../link/view-model.ts";
  import type { TagSelection } from "../link/view-model.ts";
  import type { ConfigurationPanelState, ShellUiState } from "../app-state.svelte.ts";
  import type { ConfigurationSectionId } from "../link/view-model.ts";
  // The two arrangement questions the shell asks are answered where the command
  // list asks them too: one walker, so the keys and the enabled state cannot
  // disagree about which region is current.
  import { focusedRegion as focusedRegionOf, foldedDocumentsGroup, tabRegions as tabRegionsOf } from "../link/view-model.ts";
  import RunWorkspace from "./components/RunWorkspace.svelte";
  import WorkspaceSidebar from "./components/WorkspaceSidebar.svelte";
  import WorkspaceToolbar from "./components/WorkspaceToolbar.svelte";
  import WorkspaceLayout from "./components/WorkspaceLayout.svelte";
  import SimulatedSourceBar from "./components/SimulatedSourceBar.svelte";
  import CommandPalette from "./components/CommandPalette.svelte";
  import NewRunDialog from "./components/NewRunDialog.svelte";
  import UnifiedSearch from "./components/UnifiedSearch.svelte";
  import WorkspaceEditor from "./components/WorkspaceEditor.svelte";
  import WorkspaceHome from "./components/WorkspaceHome.svelte";
  import ProbeWorkspace from "./components/ProbeWorkspace.svelte";
  import MemoryWorkspace from "./components/MemoryWorkspace.svelte";
  import ToolsetBrowser from "./components/ToolsetBrowser.svelte";
  import ConfigurationPanel from "./components/ConfigurationPanel.svelte";
  import StorageManagement from "./components/StorageManagement.svelte";
  import PresentationWorkspace from "./components/PresentationWorkspace.svelte";

  interface Props {
    /**
     * The view model to render.
     *
     * A getter rather than a value: the composition root derives it from the
     * projection, and reading it inside the template makes the shell re-render
     * when the projection changes without the root having to push a new value.
     */
    view: () => WorkspaceViewModel;
    /**
     * The shell's own state, which no page's view model carries.
     *
     * A getter for the same reason `view` is one, and a separate one because these facts belong to
     * no page: an overlay, a dialog's draft and the device's appearance are the shell's, while
     * `WorkspaceViewModel` is a run's contract. Reading it through a cell is what makes `Mod+K`
     * show the palette — a plain value in the root is invisible to Svelte, so the flag changed and
     * nothing re-rendered.
     */
    shell: () => ShellUiState;
    onStop?: () => void;
    onResume?: (checkpointId: string) => void;
    onFork?: (question: string) => void;
    /** Sends a follow-up to the execution this tab controls. */
    onSendFollowUp?: (prompt: string) => void;
    onSelectView?: (viewId: string) => void;
    onNewTab?: () => void;
    onCloseView?: (viewId: string) => void;
    onNavigateView?: (viewId: string, direction: "back" | "forward") => void;
    onSplit?: (viewId: string, placement: "split-right" | "split-down") => void;
    onFocusGroup?: (groupId: string) => void;
    /** Retries resolving an unavailable view's target, keeping its tab. */
    onRetryView?: (viewId: string) => void;
    /** Opens the resource an unavailable view's reference names. */
    onOpenViewSource?: (viewId: string) => void;
    onPinTab: (viewId: string, pinned: boolean) => void;
    onDuplicateTab: (viewId: string) => void;
    onMoveTab: (viewId: string, groupId: string, index: number) => void;
    onCloseTabs: (groupId: string, mode: "others" | "unpinned", keepViewId?: string) => void;
    onReopenTab: () => void;
    /** Shows or hides this window's sidebar; it closes no tab. */
    onSidebarVisibilityChange?: (visible: boolean) => void;
    /** Organises one session in or out of the default list; writes nothing to the host. */
    onSessionArchiveChange?: (sessionKey: { hostId: string; executionId: string }, archived: boolean) => void;
    /** Opens a sidebar row's destination through the shared open intent. */
    onOpenSidebarEntry?: (view: Omit<ViewDescriptor, "viewId">) => void;
    onSelectExecution?: (executionId: string) => void;
    searchHost: string;
    searchViewState: (viewId: string) => SearchState | undefined;
    /**
     * What one configuration panel shows.
     *
     * Read by view identity because two panels may be open at different sections
     * with their own drafts; a single panel-state prop would let one tab's draft
     * appear in the other.
     */
    configurationViewState?: (viewId: string) => ConfigurationPanelState | undefined;
    onConfigurationSection?: (viewId: string, section: ConfigurationSectionId) => void;
    onConfigurationEdit?: (viewId: string, text: string) => void;
    onConfigurationRevert?: (viewId: string) => void;
    onConfigurationReload?: (viewId: string) => void;
    onConfigurationSave?: (viewId: string) => void;
    /**
     * The storage page's state and section.
     *
     * Read by view identity for the same reason the configuration panel is: two Storage
     * tabs can sit on different sections, and a single value would show one tab the
     * other's choice.
     */
    storageViewState?: (viewId: string) => StorageManagementViewModel | undefined;
    storageSection?: (viewId: string) => StorageSectionId;
    onStorageSection?: (viewId: string, section: StorageSectionId) => void;
    /**
     * The presentation a tab reads.
     *
     * Read by view identity because two report tabs may show different revisions, and the
     * model is a read of one published payload rather than a projection fact.
     */
    presentationViewState?: (viewId: string) => PresentationViewModel | undefined;
    /** Why a presentation is not readable, when it is not. */
    presentationReason?: (viewId: string) => string | undefined;
    onReadPresentation?: (viewId: string) => void;
    /** Opens one cited source as its own destination. */
    onOpenSource?: (recordRef: string, revision?: string) => void;
    /**
     * The Probe page's tag filter, by view identity.
     *
     * A committed selection is a meaningful filter change, so the page owns it and a
     * restored page reopens with the same chips; the query text and open state are
     * transient and stay in the control.
     */
    probeTagFilter?: (viewId: string) => TagSelection | undefined;
    onProbeTagFilter?: (viewId: string, next: TagSelection) => void;
    /** The saved query text and open state of a Probe page's tag control. */
    probeTagQueryState?: (viewId: string) => { query: string; open: boolean } | undefined;
    onProbeTagQueryState?: (viewId: string, state: { query: string; open: boolean }) => void;
    /** The Probe page's saved calendar, read once when the page mounts. */
    probeCalendarState?: (viewId: string) => {
      calendar?: { month: string; timeZone: string; metric: "published" | "read" | "adopted" };
    } | undefined;
    onProbeCalendar?: (viewId: string, calendar: { month: string; timeZone: string; metric: "published" | "read" | "adopted" }) => void;
    /** The Toolset detail section a tab is on. */
    toolsetDetailTab?: (viewId: string) => "description" | "traits" | "binding" | undefined;
    onToolsetDetailTab?: (viewId: string, tab: "description" | "traits" | "binding") => void;
    /**
     * The revisions a Memory page has picked, and the comparison they produced.
     *
     * `docs/views/memory-workspace.md` §Page contract puts the comparison in `viewState` as
     * `mode` and `diffBase`, so both are read by view identity rather than held in the page.
     */
    memorySelection?: (viewId: string) => readonly string[] | undefined;
    onMemoryToggleRevision?: (viewId: string, revision: string) => void;
    memoryComparison?: (viewId: string) => MemoryComparisonViewModel | undefined;
    /**
     * The first-use path, when this session has one to show.
     *
     * A function rather than a value: the guide is reviewed against facts that change
     * as the reader works, and reading it inside the template keeps the panel's copy
     * current without the root pushing a new one.
     */
    firstUseGuide?: () => GuideView;
    onGuideSkip?: (stepId: string) => void;
    onGuideAcknowledge?: () => void;
    /** The scope clearing history would remove, listed before it runs. */
    historyScope?: () => { categories: { label: string; count: number }[] };
    layoutScope?: () => { categories: { label: string; count: number }[] };
    onClearHistory?: () => void;
    onClearDrafts?: () => void;
    onRestoreDefaultLayout?: () => void;
    /**
     * The two actions that change the user theme.
     *
     * The theme in effect is read from `shell`, beside the appearance it is stored with: one
     * preference, one place to read it.
     */
    onApplyTheme?: (theme: { themeId: string; name: string; tokens: Record<string, string> }) => void;
    onClearTheme?: () => void;
    onOpenSearch: () => void;
    onOpenProbes: () => void;
    /** Opens the workspace destinations the palette offers. */
    onOpenStorage?: () => void;
    onOpenConfiguration?: () => void;
    /** Opens the New Run dialog. */
    onNewRun?: () => void;
    onNewRunClose?: () => void;
    onNewRunPromptChange?: (text: string) => void;
    onNewRunStart?: () => void;
    onOpenConfigurationFromDialog?: () => void;
    /** The sidebar's per-window state, and the page each mode has reached. */
    onSidebarModeChange?: (mode: WorkspaceViewModel["sidebar"]["mode"]) => void;
    onSessionFilterChange?: (filter: WorkspaceViewModel["sidebar"]["sessionFilter"]) => void;
    onSessionGroupExpansionChange?: (groupId: string, expanded: boolean) => void;
    onSessionListChange?: (list: "default" | "archived") => void;
    onShowEarlier?: () => void;
    onSearchProbes: () => void;
    onOpenMemory: () => void;
    onSearchMemory: () => void;
    onOpenToolset: () => void;
    onSearchToolset: () => void;
    onOpenAttachedRun: () => void;
    onOpenInputEditor: (input: "about-me" | "whither") => void;
    /**
     * The panel state for one editor tab, or nothing while it is still being read.
     *
     * `docs/views/workspace-editor.md` §Save and conflict owns the states, and the shell derives
     * them from the host's answer rather than the component guessing: `undefined` means the read
     * has not returned, which is `loading`, not `unavailable`.
     */
    inputEditorState?: (viewId: string) => EditorPanel | undefined;
    onInputEdit?: (viewId: string, text: string) => void;
    onInputSave?: (viewId: string) => void;
    onInputRetry?: (viewId: string) => void;
    onInputDiscard?: (viewId: string) => void;
    onSearch: (viewId: string, criteria: SearchCriteria) => void;
    onMoreSearch: (viewId: string) => void;
    onOpenSearchHit: (hit: SearchHit) => void;
    onOpenTrajectory?: () => void;
    onCloseTrajectory?: () => void;
    onOpenPalette?: () => void;
    onClosePalette?: () => void;
    onClearSelection?: () => void;
    onScenarioStep?: () => void;
    onScenarioRunUntil?: (gate: string) => void;
    onScenarioRelease?: (gate: string) => void;
    onScenarioReset?: () => void;
    onScenarioLoad?: (packId: string) => void;
    workspaceUnsaved?: boolean;
    onAppearance?: (next: Appearance) => void;
  }

  let {
    view, shell, onStop, onResume, onFork, onSendFollowUp,
    onSelectView, onCloseView, onNavigateView, onSplit, onFocusGroup, onSelectExecution, onNewTab,
    onRetryView, onOpenViewSource,
    onPinTab, onDuplicateTab, onMoveTab, onCloseTabs, onReopenTab,
    onSidebarVisibilityChange, onSessionArchiveChange, onOpenSidebarEntry,
    onOpenTrajectory, onCloseTrajectory,
    onOpenPalette, onClosePalette, onClearSelection,
    onScenarioStep, onScenarioRunUntil, onScenarioRelease, onScenarioReset, onScenarioLoad,
    workspaceUnsaved, onAppearance,
    searchHost, searchViewState, onOpenSearch, onOpenProbes, onSearchProbes, onOpenMemory, onSearchMemory, onOpenToolset, onSearchToolset,
    configurationViewState: configurationViewStateOf, onConfigurationSection, onConfigurationEdit, onConfigurationRevert, onConfigurationReload, onConfigurationSave,
    storageViewState, storageSection, onStorageSection,
    presentationViewState, presentationReason, onReadPresentation, onOpenSource,
    probeTagFilter, onProbeTagFilter, probeTagQueryState, onProbeTagQueryState, probeCalendarState, onProbeCalendar,
    toolsetDetailTab, onToolsetDetailTab,
    memorySelection, onMemoryToggleRevision, memoryComparison,
    firstUseGuide, onGuideSkip, onGuideAcknowledge,
    historyScope, layoutScope, onClearHistory, onClearDrafts, onRestoreDefaultLayout,
    onApplyTheme, onClearTheme,
    onOpenAttachedRun, onOpenInputEditor, inputEditorState, onInputEdit, onInputSave, onInputRetry, onInputDiscard,
    onSearch, onMoreSearch, onOpenSearchHit,
    onSidebarModeChange, onSessionFilterChange, onSessionGroupExpansionChange, onSessionListChange,
    onShowEarlier,
    onOpenStorage, onOpenConfiguration, onNewRun,
    onNewRunClose, onNewRunPromptChange, onNewRunStart,
    onOpenConfigurationFromDialog,
  }: Props = $props();

  /**
   * The shell's own facts, read through the cell the composition root publishes to.
   *
   * Derived rather than read at each use, so every reader sees the same value within one render:
   * two reads of the cell would be two chances for the overlay to close between them.
   */
  const shellState = $derived(shell());
  const paletteOpen = $derived(shellState.overlay === "palette");
  const trajectoryOpen = $derived(shellState.overlay === "trajectory");
  const appearance = $derived(shellState.appearance);

  /**
   * Reads one panel's published state.
   *
   * Stated once rather than at each prop: the call site reads five fields of the
   * same value, and repeating the lookup would both spell it five times and leave
   * five places where an absent publisher is handled differently.
   */
  function configurationViewState(viewId: string): ConfigurationPanelState | undefined {
    return configurationViewStateOf?.(viewId);
  }
  const current = $derived(view());
  /** The execution the workspace is showing, which the display describes. */
  const selectedExecution = $derived(current.executions.find((execution) => execution.selected));

  /**
   * The sidebar's panel identity and the list it is showing.
   *
   * The ID is fixed rather than generated: the toggle names it with `aria-controls`
   * before the panel exists, and a generated id would be a different string on each
   * mount. The list is shell state, because it decides which saved rows the panel
   * renders and belongs to no view.
   */
  const SIDEBAR_PANEL_ID = "workspace-sidebar";

  /**
   * The sidebar as the shell passes it to its component.
   *
   * The derivation owns every row and the mode; the shell supplies the handlers, because an intent
   * belongs to the composition root rather than to the component that reported it.
   */
  function sidebarFor(sidebar: typeof current.sidebar) {
    return { panelId: SIDEBAR_PANEL_ID, sidebar };
  }

  /**
   * Which column a narrow window shows.
   *
   * Temporary presentation state, so it lives in the shell rather than in the
   * saved layout: widening the window shows both columns again and no tab moved.
   */
  let narrowColumn = $state<"primary" | "documents">("primary");
  const documentsGroup = $derived(foldedDocumentsGroup(current.layout));

  /**
   * A successful open makes its destination visible.
   *
   * If the destination is a tab in the folded documents column, showing that
   * column is part of the open: opening something the reader cannot see is an
   * open that did not happen. The switch is presentation only — no tab moves —
   * and it is driven here rather than in the layout because only the shell knows
   * what the open was for.
   */
  $effect(() => {
    const active = current.activeView;
    if (active === undefined) return;
    const folded = documentsGroup;
    if (folded !== undefined && folded.views.some((view) => view.viewId === active.viewId)) {
      narrowColumn = "documents";
    }
  });

  /** Opens one sidebar row, which is the same intent a tab does. */
  function openSidebarEntry(view: Omit<ViewDescriptor, "viewId">): void {
    onOpenSidebarEntry?.(view);
  }

  /**
   * Runs a workspace-destination command.
   *
   * `docs/app-workspace.md` §Window controls: the palette's set is closed and adds one command per
   * destination plus New Run. Each handler is supplied by the composition root, which owns the host
   * and the workspace state; the shell only decides which one the chosen command means.
   */
  function runDestination(commandId: string): boolean {
    switch (commandId) {
      case "open-search": onOpenSearch(); return true;
      case "open-probe": onOpenProbes(); return true;
      case "open-memory": onOpenMemory(); return true;
      case "open-storage": onOpenStorage?.(); return true;
      case "open-toolset": onOpenToolset(); return true;
      case "open-configuration": onOpenConfiguration?.(); return true;
      case "new-run": onNewRun?.(); return true;
      default: return false;
    }
  }

  /**
   * What a panel shows before its session has read anything.
   *
   * A view whose session is still opening is loading, not unavailable: the read is
   * in flight, and reporting a failure would send the reader to fix a host that has
   * not answered yet.
   */
  function configurationPanel(viewId: string): ConfigurationPanelState["state"] {
    return configurationViewState(viewId)?.state ?? { kind: "loading" };
  }

  /**
   * The section a Storage tab is on.
   *
   * The caller owns it: a section is a region of one document rather than a separate view
   * identity, so it is not part of the derived view model, and the composition root is
   * where the recorded choice lives.
   */
  function storageSectionOf(viewId: string): StorageSectionId {
    return storageSection?.(viewId) ?? "usage";
  }

  /**
   * What a screen reader is told when the connection or the execution changes.
   *
   * The text names both facts, because they are separate scales: an offline
   * view does not mean the execution stopped, and the announcement must not
   * imply that it did.
   */
  const announcement = $derived(
    `Connection ${current.connection.state}. ` +
    (selectedExecution === undefined
      ? "No execution selected."
      : `Execution ${selectedExecution.label} is ${selectedExecution.state}.`),
  );

  /**
   * The region the keyboard acts on.
   *
   * The view model answers this, because its command list decides which commands
   * are enabled and the two must not disagree about which region is current.
   */
  const focusedRegion = $derived(focusedRegionOf(current.layout));

  /**
   * The keyboard map the design system declares.
   *
   * The map is not written here: the view model derives the command list, and
   * this handler dispatches through it. A shortcut the list does not name has no
   * handler, and one the list names is listed in the palette by the same entry,
   * so the two cannot disagree about which keys exist.
   */
  function onKeydown(event: KeyboardEvent): void {
    const matched = matchShellCommand(current.commands, event);
    if (matched === undefined || !matched.enabled) return;
    runCommand(matched.id);
    event.preventDefault();
  }

  /**
   * Runs one command by identity.
   *
   * The keyboard and the palette both call this, so an action reachable one way
   * is the same action reachable the other. `onKeydown` refuses a disabled
   * command, and the palette does not offer one, so a disabled command has no
   * caller — which is why the list's `enabled` state has to match what this
   * function can actually do. It carries the `split-down` case for exactly that
   * reason: the pointer offers the action, so a key has to reach it.
   */
  function runCommand(commandId: string): void {
    const region = focusedRegion;
    const active = region?.activeViewId ?? region?.views[0]?.viewId;

    switch (commandId) {
      case "command-palette":
        onOpenPalette?.();
        return;
      case "new-tab":
        // A new tab opens the home view in the focused region, which is what the
        // pointer action does when no target is named.
        onNewTab?.();
        return;
      case "close-view":
        if (active === undefined) return;
        onCloseView?.(active);
        return;
      case "split-right":
        if (active === undefined) return;
        onSplit?.(active, "split-right");
        return;
      case "split-down":
        // The pointer offers a downward split too, and every pointer action has
        // a keyboard equivalent. The command list carries it; this is the case
        // that runs it.
        if (active === undefined) return;
        onSplit?.(active, "split-down");
        return;
      case "next-region":
      case "previous-region": {
        const groups = tabRegionsOf(current.layout);
        const index = groups.findIndex((group) => group.focused);
        const step = commandId === "next-region" ? 1 : -1;
        const next = (index + step + groups.length) % groups.length;
        onFocusGroup?.(groups[next]!.id);
        return;
      }
      case "dismiss":
        // An overlay is dismissed before a selection is cleared: closing the
        // modal the reader is looking at is the smaller action, and clearing the
        // selection underneath it would act on what it is covering.
        if (paletteOpen) onClosePalette?.();
        else if (trajectoryOpen) onCloseTrajectory?.();
        else onClearSelection?.();
        return;
      default: {
        // A palette-only destination opens its view. These carry no chord, so they arrive here from
        // the palette rather than from a key.
        if (runDestination(commandId)) return;
        // `Mod+1` … `Mod+9` select a tab by position. The command list enables
        // only the positions the focused region holds, so reaching a missing
        // position here means the list and the handler disagree.
        const position = /^select-tab-([1-9])$/.exec(commandId);
        if (position === null) return;
        const view = region?.views[Number(position[1]) - 1];
        if (view === undefined) return;
        onSelectView?.(view.viewId);
        return;
      }
    }
  }

  // The shortcut map is global: it applies wherever focus is in the shell, so
  // it is bound to the document rather than to one element.
  $effect(() => {
    document.addEventListener("keydown", onKeydown);
    return () => document.removeEventListener("keydown", onKeydown);
  });
</script>

<div class="flex flex-col" style="block-size: var(--viewport-block); background: var(--color-canvas); color: var(--color-text)">
  <WorkspaceToolbar
    panelId={SIDEBAR_PANEL_ID}
    sidebarVisible={current.sidebar.visible}
    onSidebarVisibilityChange={(visible) => onSidebarVisibilityChange?.(visible)}
    connection={current.connection}
    {appearance}
    {onAppearance}
    {narrowColumn}
    onNarrowColumnChange={(column) => narrowColumn = column}
    documentsAvailable={documentsGroup !== undefined}
  />

  <!--
    Connection and execution changes are announced politely. The region is
    always present so a screen reader has something to announce into; it is
    visually hidden because the same facts are already on screen.
  -->
  <p class="sr-only" aria-live="polite" aria-atomic="true">
    {announcement}
  </p>

  {#if current.simulated}
    <SimulatedSourceBar
      simulated={current.simulated}
      onStep={onScenarioStep}
      onRunUntil={onScenarioRunUntil}
      onRelease={onScenarioRelease}
      onReset={onScenarioReset}
      onLoad={onScenarioLoad}
    />
  {/if}

  {#if current.unavailable}
    <!--
      A refusal is a result the host reported, not a connection failure: the run
      is unavailable to this principal, so it is said here rather than left as an
      empty workspace that reads as an execution that produced nothing. The host's
      own wording is shown beside the code, because the code alone does not say
      which identity was refused or why.
    -->
    <p
      role="alert"
      class="border-b px-4 py-1 text-[length:var(--text-sm)]"
      style="border-color: var(--color-border); color: var(--color-danger)"
    >This run is unavailable ({current.unavailable.code}): {current.unavailable.message}</p>
  {/if}

  {#if current.refusedRequest}
    <!--
      A refused request answers one action, not the attachment: the run is still
      observable, so this is reported as the action's result rather than as the
      run going away.
    -->
    <p
      role="alert"
      class="border-b px-4 py-1 text-[length:var(--text-sm)]"
      style="border-color: var(--color-border); color: var(--color-danger)"
    >Request {current.refusedRequest.requestId} was refused ({current.refusedRequest.code}): {current.refusedRequest.message}</p>
  {/if}

  <!--
    A rejected command is shown wherever it happened. The simulated-source bar
    only exists on a development host, so an error rendered there would be
    invisible on a real one.
  -->
  {#if workspaceUnsaved}
    <p role="status" class="border-b px-4 py-1 text-[length:var(--text-sm)]"
      style="border-color: var(--color-border); color: var(--color-warning)">Workspace changes are not being saved on this device.</p>
  {/if}

  {#if shellState.scenarioError}
    <p
      role="alert"
      class="border-b px-4 py-1 text-[length:var(--text-sm)]"
      style="border-color: var(--color-border); color: var(--color-danger)"
    >{shellState.scenarioError}</p>
  {/if}

  <div class="flex min-h-0 flex-1 gap-2 p-2">
    <WorkspaceSidebar
      {...sidebarFor(current.sidebar)}
      onModeChange={(mode) => onSidebarModeChange?.(mode)}
      onSessionFilterChange={(filter) => onSessionFilterChange?.(filter)}
      onGroupExpansionChange={(groupId, expanded) => onSessionGroupExpansionChange?.(groupId, expanded)}
      onShowEarlier={() => onShowEarlier?.()}
      onSessionListChange={(list) => onSessionListChange?.(list)}
      onSessionArchiveChange={(sessionKey, archived) => onSessionArchiveChange?.(sessionKey, archived)}
      onOpen={openSidebarEntry}
    />
    <div class="flex min-h-0 min-w-0 flex-1">
      <WorkspaceLayout
        layout={current.layout}
        {onSelectView}
        {onCloseView}
        {onNavigateView}
        {onSplit}
        {onFocusGroup}
        {onPinTab}
        {onDuplicateTab}
        {onMoveTab}
        {onCloseTabs}
        {onReopenTab}
        {narrowColumn}
        {onRetryView}
        {onOpenViewSource}
      >
        {#snippet content(view)}
          {#if view?.kind === "home"}
            <WorkspaceHome run={current.executions.find((execution) => execution.role === "main")}
              connection={current.connection.state} refused={current.unavailable !== undefined}
              onOpenRun={onOpenAttachedRun} {onOpenSearch} {onOpenInputEditor} />
          {:else if view?.awaitingRun}
            <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
              No observation is attached for this view's execution.
            </p>
          {:else if view?.kind === "run" || view?.kind === "fork"}
            <RunWorkspace
              session={current.session}
              mainDisplay={current.mainDisplay}
              executionState={selectedExecution?.state ?? "ready"}
              stopReason={selectedExecution?.stopReason}
              trajectoryAvailable={current.trajectoryAvailable}
              trajectory={() => current.trajectory}
              timeline={current.timeline}
              controls={current.controls}
              input={current.input}
              usage={current.usage}
              resumeChoices={current.resumeChoices}
              executions={current.executions}
              checkpoints={current.checkpoints}
              pending={current.pending}
              {onSendFollowUp}
              followUpPending={shellState.followUpPending}
              {onSelectExecution}
              {onStop}
              {onResume}
              {onFork}
              {onOpenTrajectory}
              onOpenReport={onOpenSource ? (recordRef, revision) => onOpenSource(recordRef, revision) : undefined}
              {onCloseTrajectory}
              {trajectoryOpen}
            />
          {:else if view?.kind === "editor"}
            {#key view.viewId}
              <WorkspaceEditor
                title={view.title}
                model={inputEditorState?.(view.viewId) ?? { kind: "loading" }}
                onEdit={onInputEdit ? (text) => onInputEdit(view.viewId, text) : undefined}
                onSave={onInputSave ? () => onInputSave(view.viewId) : undefined}
                onRetry={onInputRetry ? () => onInputRetry(view.viewId) : undefined}
                onDiscard={onInputDiscard ? () => onInputDiscard(view.viewId) : undefined}
              />
            {/key}
          {:else if view?.kind === "probe"}
            {#key view.viewId}
              <ProbeWorkspace revision={view.targetRevision} {onSearchProbes}
                tagFilter={probeTagFilter?.(view.viewId)}
                onTagFilter={probeTagFilter ? (next) => onProbeTagFilter?.(view.viewId, next) : undefined}
                tagQueryState={probeTagQueryState?.(view.viewId)}
                onTagQueryState={probeTagQueryState ? (state) => onProbeTagQueryState?.(view.viewId, state) : undefined}
                viewState={probeCalendarState?.(view.viewId)}
                onCalendar={probeCalendarState ? (calendar) => onProbeCalendar?.(view.viewId, calendar) : undefined} />
            {/key}
          {:else if view?.kind === "memory"}
            {#key view.viewId}
              <MemoryWorkspace viewId={view.viewId} reference={view.targetReference} revision={view.targetRevision} {onSearchMemory}
                selectedRevisions={memorySelection?.(view.viewId)}
                onToggleRevision={memorySelection ? (next) => onMemoryToggleRevision?.(view.viewId, next) : undefined}
                comparison={memoryComparison?.(view.viewId)} />
            {/key}
          {:else if view?.kind === "toolset"}
            {#key view.viewId}
              <ToolsetBrowser reference={view.targetReference} revision={view.targetRevision} {onSearchToolset}
                detailTab={toolsetDetailTab?.(view.viewId)}
                onDetailTab={toolsetDetailTab ? (tab) => onToolsetDetailTab?.(view.viewId, tab) : undefined} />
            {/key}
          {:else if view?.kind === "search"}
            {#key view.viewId}
              <UnifiedSearch state={searchViewState(view.viewId)} host={searchHost}
                onSubmit={(criteria) => onSearch(view.viewId, criteria)} onMore={() => onMoreSearch(view.viewId)}
                onOpen={onOpenSearchHit} />
            {/key}
          {:else if view?.kind === "storage"}
            {#key view.viewId}
              <StorageManagement
                section={storageSectionOf(view.viewId)}
                onSectionChange={(section) => onStorageSection?.(view.viewId, section)}
                model={storageViewState?.(view.viewId)}
              />
            {/key}
          {:else if view?.kind === "configuration"}
            {#key view.viewId}
              <ConfigurationPanel
                hostId={searchHost}
                state={configurationPanel(view.viewId)}
                section={configurationViewState(view.viewId)?.section ?? "profiles"}
                text={configurationViewState(view.viewId)?.text ?? ""}
                edited={configurationViewState(view.viewId)?.edited ?? false}
                baseRevision={configurationViewState(view.viewId)?.baseRevision}
                lastError={configurationViewState(view.viewId)?.lastError}
                conflictBase={configurationViewState(view.viewId)?.conflictBase}
                saving={configurationViewState(view.viewId)?.saving ?? false}
                onSectionChange={(section: ConfigurationSectionId) => onConfigurationSection?.(view.viewId, section)}
                onEdit={(text: string) => onConfigurationEdit?.(view.viewId, text)}
                onRevert={() => onConfigurationRevert?.(view.viewId)}
                onReload={() => onConfigurationReload?.(view.viewId)}
                onSave={() => onConfigurationSave?.(view.viewId)}
                guide={firstUseGuide?.()}
                onGuideSkip={onGuideSkip}
                onGuideAcknowledge={onGuideAcknowledge}
                historyScope={historyScope?.()}
                layoutScope={layoutScope?.()}
                {onClearHistory}
                {onClearDrafts}
                {onRestoreDefaultLayout}
                draftsCleared={shellState.draftsCleared}
                customTheme={shellState.appearance?.customTheme}
                {onApplyTheme}
                {onClearTheme}
              />
            {/key}
          {:else if view?.kind === "presentation"}
            {#key view.viewId}
              <PresentationWorkspace
                model={presentationViewState?.(view.viewId)}
                reason={presentationReason?.(view.viewId)}
                onRetry={() => onReadPresentation?.(view.viewId)}
                onOpenSource={onOpenSource}
              />
            {/key}
          {:else}
            <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
              {view?.title ?? "Home"} has no content module in this build.
            </p>
          {/if}
        {/snippet}
      </WorkspaceLayout>
    </div>
  </div>
</div>

<!--
  The New Run dialog, mounted once for the whole shell.

  `docs/app-experience.md` §New Run has Home and the command palette open *the same* dialog, so it
  lives here rather than inside either: two instances would be two prompt drafts and two readiness
  reads that could disagree.
-->
<NewRunDialog
  open={shellState.newRun.open}
  readiness={current.newRun}
  prompt={shellState.newRun.prompt}
  onPromptChange={(text) => onNewRunPromptChange?.(text)}
  onStart={() => onNewRunStart?.()}
  onClose={() => onNewRunClose?.()}
  onOpenConfiguration={() => onOpenConfigurationFromDialog?.()}
  refusal={shellState.newRun.refusal}
  pending={shellState.newRun.pending}
/>

<!--
  The palette is mounted once for the whole shell. It lists the same command
  entries the key handler dispatches from, so a shortcut cannot be listed
  without being handled or handled without being discoverable.
-->
<CommandPalette
  commands={current.commands}
  open={paletteOpen}
  onClose={onClosePalette}
  onRun={(commandId) => runCommand(commandId)}
/>
