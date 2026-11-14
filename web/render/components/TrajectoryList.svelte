<script lang="ts">
  import type { WorkspaceViewModel } from "../../link/view-model.ts";

  interface Props {
    rows: WorkspaceViewModel["trajectory"];
  }

  let { rows }: Props = $props();
</script>

{#if rows.length === 0}
  <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">No entries yet.</p>
{:else}
  <ol class="space-y-1 text-[length:var(--text-sm)]">
    {#each rows as row (row.entryRef)}
      <li class="rounded px-2 py-1" style="margin-left: calc({row.depth} * var(--space-5))">
        <span class="text-[length:var(--text-sm)] uppercase tracking-wide" style="color: var(--color-text-muted)">
          {row.label}
        </span>
        {#if row.streaming}
          <span class="ml-2 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">streaming</span>
        {/if}
        {#if row.body}
          <p class="whitespace-pre-wrap" style="max-width: var(--measure-reading)">{row.body}</p>
        {/if}
      </li>
    {/each}
  </ol>
{/if}
