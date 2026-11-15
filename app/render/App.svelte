<script lang="ts">
  /**
   * The workspace shell.
   *
   * This component renders a `WorkspaceViewModel` and forwards intents. It holds
   * no projection, no socket and no cursor: everything it shows arrives as a
   * view model, and everything it does is an intent the caller handles.
   */
  import type { WorkspaceViewModel } from "../link/view-model.ts";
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
  }

  let {
    view, onStop, onResume, onFork,
    onSelectView, onCloseView, onSplit, onFocusGroup, onSelectExecution,
    onOpenTrajectory, onCloseTrajectory, trajectoryOpen,
    onScenarioStep, onScenarioRunUntil, onScenarioRelease, onScenarioReset, onScenarioLoad,
    scenarioError,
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
</script>

<main class="flex h-screen flex-col" style="background: var(--color-canvas); color: var(--color-text)">
  <header
    class="flex items-center justify-between border-b px-4 py-2"
    style="border-color: var(--color-border)"
  >
    <h1 class="text-[length:var(--text-lg)] font-medium tracking-wide">O'Hara</h1>
    <ConnectionBadge connection={current.connection} />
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
      class="w-64 shrink-0 overflow-auto rounded-md border p-3"
      style="border-color: var(--color-border); background: var(--color-surface)"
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
            <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
              The report body is read from its record revision.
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
    <ControlBar controls={current.controls} {onStop} {onResume} {onFork} />
  </footer>
</main>
