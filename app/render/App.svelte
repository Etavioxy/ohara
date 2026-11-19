<script lang="ts">
  /**
   * The workspace shell.
   *
   * This component renders a `WorkspaceViewModel` and forwards intents. It holds
   * no projection, no socket and no cursor: everything it shows arrives as a
   * view model, and everything it does is an intent the caller handles.
   */
  import type { Appearance, SearchHit, SearchState, WorkspaceViewModel } from "../link/view-model.ts";
  import { matchShellCommand } from "../link/view-model.ts";
  // The two arrangement questions the shell asks are answered where the command
  // list asks them too: one walker, so the keys and the enabled state cannot
  // disagree about which region is current.
  import { focusedRegion as focusedRegionOf, tabRegions as tabRegionsOf } from "../link/view-model.ts";
  import ExecutionList from "./components/ExecutionList.svelte";
  import RunWorkspace from "./components/RunWorkspace.svelte";
  import ConnectionBadge from "./components/ConnectionBadge.svelte";
  import ControlBar from "./components/ControlBar.svelte";
  import WorkspaceLayout from "./components/WorkspaceLayout.svelte";
  import SimulatedSourceBar from "./components/SimulatedSourceBar.svelte";
  import CommandPalette from "./components/CommandPalette.svelte";
  import UnifiedSearch from "./components/UnifiedSearch.svelte";
  import WorkspaceEditor from "./components/WorkspaceEditor.svelte";
  import WorkspaceHome from "./components/WorkspaceHome.svelte";
  import ProbeWorkspace from "./components/ProbeWorkspace.svelte";
  import MemoryWorkspace from "./components/MemoryWorkspace.svelte";
  import ToolsetBrowser from "./components/ToolsetBrowser.svelte";

  interface Props {
    /**
     * The view model to render.
     *
     * A getter rather than a value: the composition root derives it from the
     * projection, and reading it inside the template makes the shell re-render
     * when the projection changes without the root having to push a new value.
     */
    view: () => WorkspaceViewModel;
    onStop?: () => void;
    onResume?: (checkpointId: string) => void;
    onFork?: (question: string) => void;
    onSelectView?: (viewId: string) => void;
    onNewTab?: () => void;
    onCloseView?: (viewId: string) => void;
    onNavigateView?: (viewId: string, direction: "back" | "forward") => void;
    onSplit?: (viewId: string, placement: "split-right" | "split-down") => void;
    onFocusGroup?: (groupId: string) => void;
    onPinTab: (viewId: string, pinned: boolean) => void;
    onDuplicateTab: (viewId: string) => void;
    onMoveTab: (viewId: string, groupId: string, index: number) => void;
    onCloseTabs: (groupId: string, mode: "others" | "unpinned", keepViewId?: string) => void;
    onReopenTab: () => void;
    onSelectExecution?: (executionId: string) => void;
    searchHost: string;
    searchViewState: (viewId: string) => SearchState | undefined;
    onOpenSearch: () => void;
    onOpenProbes: () => void;
    onSearchProbes: () => void;
    onOpenMemory: () => void;
    onSearchMemory: () => void;
    onOpenToolset: () => void;
    onSearchToolset: () => void;
    onOpenAttachedRun: () => void;
    onOpenInputEditor: (input: "about-me" | "whither") => void;
    onSearch: (viewId: string, text: string, kind?: SearchHit["kind"]) => void;
    onMoreSearch: (viewId: string) => void;
    onOpenSearchHit: (hit: SearchHit) => void;
    onOpenTrajectory?: () => void;
    onCloseTrajectory?: () => void;
    trajectoryOpen?: boolean;
    onOpenPalette?: () => void;
    onClosePalette?: () => void;
    paletteOpen?: boolean;
    onClearSelection?: () => void;
    onScenarioStep?: () => void;
    onScenarioRunUntil?: (gate: string) => void;
    onScenarioRelease?: (gate: string) => void;
    onScenarioReset?: () => void;
    onScenarioLoad?: (packId: string) => void;
    scenarioError?: string;
    workspaceUnsaved?: boolean;
    appearance?: Appearance;
    onAppearance?: (next: Appearance) => void;
  }

  let {
    view, onStop, onResume, onFork,
    onSelectView, onCloseView, onNavigateView, onSplit, onFocusGroup, onSelectExecution, onNewTab,
    onPinTab, onDuplicateTab, onMoveTab, onCloseTabs, onReopenTab,
    onOpenTrajectory, onCloseTrajectory, trajectoryOpen,
    onOpenPalette, onClosePalette, paletteOpen, onClearSelection,
    onScenarioStep, onScenarioRunUntil, onScenarioRelease, onScenarioReset, onScenarioLoad,
    scenarioError, workspaceUnsaved, appearance, onAppearance,
    searchHost, searchViewState, onOpenSearch, onOpenProbes, onSearchProbes, onOpenMemory, onSearchMemory, onOpenToolset, onSearchToolset,
    onOpenAttachedRun, onOpenInputEditor, onSearch, onMoreSearch, onOpenSearchHit,
  }: Props = $props();
  const current = $derived(view());
  /** The execution the workspace is showing, which the display describes. */
  const selectedExecution = $derived(current.executions.find((execution) => execution.selected));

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
  <header
    class="flex items-center justify-between border-b px-4 py-2"
    style="border-color: var(--color-border)"
  >
    <h1 class="text-[length:var(--text-lg)] font-medium tracking-wide">O'Hara</h1>
    <div class="flex items-center gap-2">
      <!--
        Theme and density are device-local preferences. The control is here
        because the stylesheet declares the selectors; without a setter they
        would be unreachable.
      -->
      <label class="flex items-center gap-1 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
        Theme
        <select
          class="rounded border px-1 py-0.5 text-[length:var(--text-sm)]"
          style="border-color: var(--color-border); background: var(--color-surface); color: var(--color-text)"
          value={appearance?.theme ?? "system"}
          onchange={(event) => onAppearance?.({
            theme: (event.currentTarget as HTMLSelectElement).value as Appearance["theme"],
            density: appearance?.density ?? "comfortable",
          })}
        >
          <option value="system">System</option>
          <option value="warm-paper">Warm paper</option>
          <option value="deep-charcoal">Deep charcoal</option>
        </select>
      </label>
      <label class="flex items-center gap-1 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
        Density
        <select
          class="rounded border px-1 py-0.5 text-[length:var(--text-sm)]"
          style="border-color: var(--color-border); background: var(--color-surface); color: var(--color-text)"
          value={appearance?.density ?? "comfortable"}
          onchange={(event) => onAppearance?.({
            theme: appearance?.theme ?? "system",
            density: (event.currentTarget as HTMLSelectElement).value as Appearance["density"],
          })}
        >
          <option value="comfortable">Comfortable</option>
          <option value="compact">Compact</option>
        </select>
      </label>
      <ConnectionBadge connection={current.connection} />
    </div>
  </header>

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

  {#if scenarioError}
    <p
      role="alert"
      class="border-b px-4 py-1 text-[length:var(--text-sm)]"
      style="border-color: var(--color-border); color: var(--color-danger)"
    >{scenarioError}</p>
  {/if}

  <div class="flex min-h-0 flex-1 gap-2 p-2">
    <aside
      class="shrink-0 overflow-auto rounded-md border p-3"
      style="inline-size: var(--measure-rail); border-color: var(--color-border); background: var(--color-surface)"
    >
      <nav aria-label="Workspace navigation" class="mb-2">
        <button type="button" class="rounded-md border px-3 py-1" style="border-color: var(--color-border)"
          onclick={onOpenSearch}>Search</button>
        <button type="button" class="rounded-md border px-3 py-1" style="border-color: var(--color-border)"
          onclick={onOpenProbes}>Probes</button>
        <button type="button" class="rounded-md border px-3 py-1" style="border-color: var(--color-border)"
          onclick={onOpenMemory}>Memory</button>
        <button type="button" class="rounded-md border px-3 py-1" style="border-color: var(--color-border)"
          onclick={onOpenToolset}>Toolset</button>
        <div class="mt-2 flex flex-wrap gap-1" role="group" aria-label="Run inputs">
          <button type="button" class="rounded-md border border-[var(--color-border)] px-3 py-1"
            onclick={() => onOpenInputEditor("about-me")}>About Me</button>
          <button type="button" class="rounded-md border border-[var(--color-border)] px-3 py-1"
            onclick={() => onOpenInputEditor("whither")}>Whither</button>
        </div>
      </nav>
      <ExecutionList
        executions={current.executions}
        checkpoints={current.checkpoints}
        {onSelectExecution}
      />
    </aside>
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
              {onOpenTrajectory}
              {onCloseTrajectory}
              {trajectoryOpen}
            />
          {:else if view?.kind === "editor"}
            {#key view.viewId}
              <WorkspaceEditor title={view.title} model={{ kind: "unavailable",
                reason: "Reading and saving this input are not available on this host yet." }} />
            {/key}
          {:else if view?.kind === "probe"}
            {#key view.viewId}
              <ProbeWorkspace revision={view.targetRevision} {onSearchProbes} />
            {/key}
          {:else if view?.kind === "memory"}
            {#key view.viewId}
              <MemoryWorkspace viewId={view.viewId} reference={view.targetReference} revision={view.targetRevision} {onSearchMemory} />
            {/key}
          {:else if view?.kind === "toolset"}
            {#key view.viewId}
              <ToolsetBrowser reference={view.targetReference} revision={view.targetRevision} {onSearchToolset} />
            {/key}
          {:else if view?.kind === "search"}
            {#key view.viewId}
              <UnifiedSearch state={searchViewState(view.viewId)} host={searchHost}
                onSearch={(text, kind) => onSearch(view.viewId, text, kind)} onMore={() => onMoreSearch(view.viewId)}
                onOpen={onOpenSearchHit} />
            {/key}
          {:else if view?.kind === "presentation"}
            <!--
              An unavailable view never reaches here: the layout renders its own
              "could not be restored" state before calling this snippet, so a
              branch on `view.unavailable` would be unreachable code claiming a
              behaviour the shell does not have.
            -->
            <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
              A report was published for this run. Its body is not read yet.
            </p>
          {:else}
            <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
              {view?.title ?? "Home"} has no content module in this build.
            </p>
          {/if}
        {/snippet}
      </WorkspaceLayout>
    </div>
  </div>

  <footer class="border-t px-4 py-2" style="border-color: var(--color-border)">
    <ControlBar
      controls={current.controls}
      resumeChoices={current.resumeChoices}
      executions={current.executions}
      pending={current.pending}
      {onStop}
      {onResume}
      {onFork}
    />
  </footer>
</div>

<!--
  The palette is mounted once for the whole shell. It lists the same command
  entries the key handler dispatches from, so a shortcut cannot be listed
  without being handled or handled without being discoverable.
-->
<CommandPalette
  commands={current.commands}
  open={paletteOpen ?? false}
  onClose={onClosePalette}
  onRun={(commandId) => runCommand(commandId)}
/>
