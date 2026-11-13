<script lang="ts">
  import type { WorkspaceViewModel } from "../../link/view-model.ts";

  interface Props {
    executions: WorkspaceViewModel["executions"];
    checkpoints: WorkspaceViewModel["checkpoints"];
  }

  let { executions, checkpoints }: Props = $props();
</script>

<nav class="space-y-4 text-sm">
  <section>
    <h2 class="mb-1 text-xs uppercase tracking-wide text-neutral-500">Executions</h2>
    <ul class="space-y-1">
      {#each executions as execution (execution.id)}
        <li
          class="flex items-center justify-between rounded px-2 py-1"
          class:bg-neutral-800={execution.selected}
        >
          <span class="truncate">{execution.role}</span>
          <span class="text-xs text-neutral-400">{execution.state}</span>
        </li>
      {/each}
    </ul>
  </section>

  <section>
    <h2 class="mb-1 text-xs uppercase tracking-wide text-neutral-500">Checkpoints</h2>
    {#if checkpoints.length === 0}
      <p class="px-2 text-xs text-neutral-500">none yet</p>
    {:else}
      <ul class="space-y-1">
        {#each checkpoints as checkpoint (checkpoint.id)}
          <li class="rounded px-2 py-1 text-xs text-neutral-300">
            {checkpoint.resumable ? "resumable" : "unavailable"}
          </li>
        {/each}
      </ul>
    {/if}
  </section>
</nav>
