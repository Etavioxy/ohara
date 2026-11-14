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
  import TrajectoryList from "./components/TrajectoryList.svelte";
  import ConnectionBadge from "./components/ConnectionBadge.svelte";
  import ControlBar from "./components/ControlBar.svelte";
  import WorkspaceLayout from "./components/WorkspaceLayout.svelte";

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
    onFork?: () => void;
    onSelectPage?: (pageId: string) => void;
    onClosePage?: (pageId: string) => void;
    onSplit?: (pageId: string, placement: "split-right" | "split-down") => void;
    onFocusGroup?: (groupId: string) => void;
    onSelectExecution?: (executionId: string) => void;
  }

  let {
    view, onStop, onResume, onFork,
    onSelectPage, onClosePage, onSplit, onFocusGroup, onSelectExecution,
  }: Props = $props();
  const current = $derived(view());
</script>

<main class="flex h-screen flex-col" style="background: var(--color-canvas); color: var(--color-text)">
  <header
    class="flex items-center justify-between border-b px-4 py-2"
    style="border-color: var(--color-border)"
  >
    <h1 class="text-[length:var(--text-lg)] font-medium tracking-wide">O'Hara</h1>
    <ConnectionBadge connection={current.connection} />
  </header>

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
        {onSelectPage}
        {onClosePage}
        {onSplit}
        {onFocusGroup}
      >
        {#snippet content(page)}
          {#if page?.kind === "run" || page?.kind === "fork"}
            <TrajectoryList rows={current.trajectory} />
          {:else if page?.kind === "presentation"}
            <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
              The report body is read from its record revision.
            </p>
          {:else}
            <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
              {page?.title ?? "Home"} has no content module in this build.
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
