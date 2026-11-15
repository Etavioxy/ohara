<script lang="ts">
  /**
   * The workspace shell.
   *
   * This component renders a `WorkspaceViewModel` and forwards intents. It holds
   * no projection, no socket and no cursor: everything it shows arrives as a
   * view model, and everything it does is an intent the caller handles.
   */
  import type { Appearance, WorkspaceViewModel } from "../link/view-model.ts";
  import ExecutionList from "./components/ExecutionList.svelte";
  import RunWorkspace from "./components/RunWorkspace.svelte";
  import ConnectionBadge from "./components/ConnectionBadge.svelte";
  import ControlBar from "./components/ControlBar.svelte";
  import WorkspaceLayout from "./components/WorkspaceLayout.svelte";
  import SimulatedSourceBar from "./components/SimulatedSourceBar.svelte";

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
    onResume?: () => void;
    onFork?: (question: string) => void;
    onSelectView?: (viewId: string) => void;
    onNewTab?: () => void;
    onCloseView?: (viewId: string) => void;
    onSplit?: (viewId: string, placement: "split-right" | "split-down") => void;
    onFocusGroup?: (groupId: string) => void;
    onSelectExecution?: (executionId: string) => void;
    onOpenTrajectory?: () => void;
    onCloseTrajectory?: () => void;
    trajectoryOpen?: boolean;
    onScenarioStep?: () => void;
    onScenarioRunUntil?: (gate: string) => void;
    onScenarioRelease?: (gate: string) => void;
    onScenarioReset?: () => void;
    onScenarioLoad?: (packId: string) => void;
    scenarioError?: string;
    appearance?: Appearance;
    onAppearance?: (next: Appearance) => void;
  }

  let {
    view, onStop, onResume, onFork,
    onSelectView, onCloseView, onSplit, onFocusGroup, onSelectExecution, onNewTab,
    onOpenTrajectory, onCloseTrajectory, trajectoryOpen,
    onScenarioStep, onScenarioRunUntil, onScenarioRelease, onScenarioReset, onScenarioLoad,
    scenarioError, appearance, onAppearance,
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

  /** The region the keyboard acts on: the focused one, or the first. */
  function focusedRegion(): Extract<WorkspaceViewModel["layout"], { kind: "tabs" }> | undefined {
    const find = (node: WorkspaceViewModel["layout"]): Extract<WorkspaceViewModel["layout"], { kind: "tabs" }> | undefined =>
      node.kind === "tabs" ? (node.focused ? node : undefined) : find(node.first) ?? find(node.second);
    return find(current.layout);
  }

  /**
   * The keyboard map the design system declares.
   *
   * Every shortcut forwards the same intent the pointer action does, so the two
   * paths cannot diverge: a shortcut that did something else would be a second
   * implementation of the same action.
   */
  function onKeydown(event: KeyboardEvent): void {
    const region = focusedRegion();
    const active = region?.activeViewId ?? region?.views[0]?.viewId;
    const mod = event.metaKey || event.ctrlKey;

    if (mod && event.key === "t") {
      // A new tab opens the home view in the focused region, which is what the
      // pointer action does when no target is named.
      event.preventDefault();
      onNewTab?.();
      return;
    }
    if (mod && event.key === "w") {
      if (active === undefined) return;
      event.preventDefault();
      onCloseView?.(active);
      return;
    }
    if (mod && event.key === "\\") {
      if (active === undefined) return;
      event.preventDefault();
      onSplit?.(active, "split-right");
      return;
    }
    if (mod && (event.key === "]" || event.key === "[")) {
      event.preventDefault();
      const groups = regionsOf(current.layout);
      if (groups.length < 2) return;
      const index = groups.findIndex((group) => group.focused);
      const next = event.key === "]" ? (index + 1) % groups.length : (index - 1 + groups.length) % groups.length;
      onFocusGroup?.(groups[next]!.id);
      return;
    }
    if (mod && /^[1-9]$/.test(event.key)) {
      const view = region?.views[Number(event.key) - 1];
      if (view === undefined) return;
      event.preventDefault();
      onSelectView?.(view.viewId);
      return;
    }
    if (event.key === "Escape") {
      if (trajectoryOpen) {
        event.preventDefault();
        onCloseTrajectory?.();
      }
    }
  }

  // The shortcut map is global: it applies wherever focus is in the shell, so
  // it is bound to the document rather than to one element.
  $effect(() => {
    document.addEventListener("keydown", onKeydown);
    return () => document.removeEventListener("keydown", onKeydown);
  });

  /** Every tab region in the arrangement, in visual order. */
  function regionsOf(node: WorkspaceViewModel["layout"]): Extract<WorkspaceViewModel["layout"], { kind: "tabs" }>[] {
    return node.kind === "tabs" ? [node] : [...regionsOf(node.first), ...regionsOf(node.second)];
  }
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
        {onSplit}
        {onFocusGroup}
      >
        {#snippet content(view)}
          {#if view?.kind === "run" || view?.kind === "fork"}
            <RunWorkspace
              session={current.session}
              mainDisplay={current.mainDisplay}
              executionState={selectedExecution?.state ?? "ready"}
              stopReason={selectedExecution?.stopReason}
              trajectoryAvailable={current.trajectoryAvailable}
              trajectory={() => current.trajectory}
              {onOpenTrajectory}
              {onCloseTrajectory}
              {trajectoryOpen}
            />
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
    <ControlBar controls={current.controls} pending={current.pending} {onStop} {onResume} {onFork} />
  </footer>
</div>
