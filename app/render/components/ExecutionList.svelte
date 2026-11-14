<script lang="ts">
  import type { WorkspaceViewModel } from "../../link/view-model.ts";

  interface Props {
    executions: WorkspaceViewModel["executions"];
    checkpoints: WorkspaceViewModel["checkpoints"];
    onSelectExecution?: (executionId: string) => void;
  }

  let { executions, checkpoints, onSelectExecution }: Props = $props();

  /** A state is never carried by colour alone: the label is always present. */
  const stateLabels: Record<WorkspaceViewModel["executions"][number]["state"], string> = {
    ready: "ready",
    running: "running",
    waiting: "waiting",
    stopping: "stopping",
    stopped: "stopped",
    completed: "completed",
    failed: "failed",
    interrupted: "interrupted",
  };
</script>

<nav class="space-y-4 text-[length:var(--text-sm)]">
  <section>
    <h2 class="mb-1 text-[length:var(--text-sm)] uppercase tracking-wide" style="color: var(--color-text-muted)">
      Executions
    </h2>
    <ul class="space-y-1">
      {#each executions as execution (execution.id)}
        <li>
          <button
            type="button"
            class="flex w-full items-center justify-between rounded px-2 py-1 text-left"
            style={`${execution.selected
              ? "background: var(--color-surface-raised); color: var(--color-text)"
              : "color: var(--color-text)"}; padding-left: calc(var(--space-2) + ${execution.depth} * var(--space-3))`}
            aria-current={execution.selected ? "true" : undefined}
            onclick={() => onSelectExecution?.(execution.id)}
          >
            <span class="truncate">{execution.label}</span>
            <span class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
              {stateLabels[execution.state]}
            </span>
          </button>
        </li>
      {/each}
    </ul>
  </section>

  <section>
    <h2 class="mb-1 text-[length:var(--text-sm)] uppercase tracking-wide" style="color: var(--color-text-muted)">
      Checkpoints
    </h2>
    {#if checkpoints.length === 0}
      <p class="px-2 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">none yet</p>
    {:else}
      <ul class="space-y-1">
        {#each checkpoints as checkpoint (checkpoint.id)}
          <li class="rounded px-2 py-1 text-[length:var(--text-sm)]">
            {checkpoint.resumable ? "resumable" : "unavailable"}
          </li>
        {/each}
      </ul>
    {/if}
  </section>
</nav>
