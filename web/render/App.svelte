<script lang="ts">
  /**
   * The workspace shell.
   *
   * This component renders a `WorkspaceViewModel` and forwards events. It holds
   * no projection, no socket and no cursor: everything it shows arrives as a
   * view model, and everything it does is an event the caller handles.
   */
  import type { WorkspaceViewModel } from "../link/view-model.ts";
  import ExecutionList from "./components/ExecutionList.svelte";
  import TrajectoryList from "./components/TrajectoryList.svelte";
  import ConnectionBadge from "./components/ConnectionBadge.svelte";
  import ControlBar from "./components/ControlBar.svelte";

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
  }

  let { view, onStop, onResume, onFork }: Props = $props();
  const current = $derived(view());
</script>

<main class="flex h-screen flex-col bg-neutral-950 text-neutral-100">
  <header class="flex items-center justify-between border-b border-neutral-800 px-4 py-2">
    <h1 class="text-sm font-medium tracking-wide">O'Hara</h1>
    <ConnectionBadge connection={current.connection} />
  </header>

  <div class="flex min-h-0 flex-1">
    <aside class="w-64 shrink-0 border-r border-neutral-800 p-3">
      <ExecutionList executions={current.executions} checkpoints={current.checkpoints} />
    </aside>
    <section class="min-w-0 flex-1 overflow-auto p-3">
      <TrajectoryList rows={current.trajectory} />
    </section>
  </div>

  <footer class="border-t border-neutral-800 px-4 py-2">
    <ControlBar controls={current.controls} {onStop} {onResume} {onFork} />
  </footer>
</main>
