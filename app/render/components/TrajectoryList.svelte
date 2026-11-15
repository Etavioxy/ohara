<script lang="ts">
  /**
   * Renders trajectory rows.
   *
   * The same list serves the session surface and the trajectory modal, but the
   * rows differ: a session row is one turn of the selected execution, while a
   * trajectory row carries the depth of the execution it belongs to. Indenting
   * by that depth is what makes recursion readable; without it the modal would
   * be a second copy of the conversation.
   */
  import type { WorkspaceViewModel } from "../../link/view-model.ts";

  interface Props {
    rows: WorkspaceViewModel["session"] | WorkspaceViewModel["trajectory"];
  }

  let { rows }: Props = $props();

  /** A trajectory row carries a depth; a session row does not. */
  function depthOf(row: WorkspaceViewModel["session"][number] | WorkspaceViewModel["trajectory"][number]): number {
    return "depth" in row ? row.depth : 0;
  }
</script>

{#if rows.length === 0}
  <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">No entries yet.</p>
{:else}
  <ol class="space-y-1 text-[length:var(--text-sm)]">
    {#each rows as row (row.entryRef)}
      <li
        class="rounded px-2 py-1"
        style={`padding-left: calc(var(--space-2) + ${depthOf(row)} * var(--space-3))`}
      >
        <span class="text-[length:var(--text-sm)] uppercase tracking-wide" style="color: var(--color-text-muted)">
          {row.label}
        </span>
        {#if row.streaming}
          <span class="ml-2 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">streaming</span>
        {/if}
        {#if row.body}
          <!--
            A body is long-form prose, so it is set in the reading stack at the
            reading measure: the UI stack at that width is a wall of small type,
            which is what the two tokens exist to prevent.
          -->
          <p
            class="whitespace-pre-wrap"
            style="max-width: var(--measure-reading); font-family: var(--font-reading)"
          >{row.body}</p>
        {:else if "unavailable" in row && row.unavailable}
          <!--
            An unread body is not an empty one. Saying which it is keeps the
            row from reading as an empty turn the agent produced.
          -->
          <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
            {row.unavailable === "unread" ? "Not read yet." : "This entry could not be read."}
          </p>
        {/if}
      </li>
    {/each}
  </ol>
{/if}
