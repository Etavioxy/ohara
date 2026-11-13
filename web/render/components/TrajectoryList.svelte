<script lang="ts">
  import type { WorkspaceViewModel } from "../../link/view-model.ts";

  interface Props {
    rows: WorkspaceViewModel["trajectory"];
  }

  let { rows }: Props = $props();
</script>

{#if rows.length === 0}
  <p class="text-sm text-neutral-500">No entries yet.</p>
{:else}
  <ol class="space-y-1 text-sm">
    {#each rows as row (row.entryRef)}
      <li class="rounded px-2 py-1" style="margin-left: {row.depth * 1.25}rem">
        <span class="text-xs uppercase tracking-wide text-neutral-500">{row.label}</span>
        {#if row.streaming}
          <span class="ml-2 text-xs text-neutral-400">streaming</span>
        {/if}
        {#if row.body}
          <p class="whitespace-pre-wrap text-neutral-200">{row.body}</p>
        {/if}
      </li>
    {/each}
  </ol>
{/if}
