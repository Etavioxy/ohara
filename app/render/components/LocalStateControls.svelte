<script lang="ts">
  /**
   * The three local clearing entries.
   *
   * `docs/app-workspace.md` §Clearing local state keeps Clear history, Clear drafts and
   * Restore default layout independent, and requires each to "list the categories and
   * counts it will delete before it runs, and report the actual scope afterwards". So
   * this panel shows the scope first and asks for confirmation, and it never offers a
   * fourth combined entry: combining them would delete draft text under a name that
   * promised only history.
   */
  interface Props {
    historyScope: { categories: { label: string; count: number }[] };
    layoutScope: { categories: { label: string; count: number }[] };
    onClearHistory: () => void;
    onClearDrafts: () => void;
    onRestoreDefaultLayout: () => void;
    /** How many drafts the last Clear drafts removed, once it has run. */
    draftsCleared?: number;
  }

  let { historyScope, layoutScope, onClearHistory, onClearDrafts, onRestoreDefaultLayout, draftsCleared }: Props = $props();

  const button = "rounded-md border px-2 py-1 text-[length:var(--text-sm)]";

  /** The entry a reader asked for, shown with its scope until they confirm it. */
  let confirming = $state<"history" | "drafts" | "layout">();

  const scopeOf = $derived(confirming === "history" ? historyScope
    : confirming === "layout" ? layoutScope : undefined);

  function confirm(): void {
    if (confirming === "history") onClearHistory();
    else if (confirming === "drafts") onClearDrafts();
    else if (confirming === "layout") onRestoreDefaultLayout();
    confirming = undefined;
  }
</script>

<section aria-label="Clear local state" class="space-y-2 text-[length:var(--text-sm)]">
  <h3 class="text-[length:var(--text-sm)] uppercase tracking-wide" style="color: var(--color-text-muted)">This device</h3>

  <div class="flex flex-wrap gap-2">
    <button type="button" class={button} style="border-color: var(--color-border)"
      onclick={() => confirming = "history"}>Clear history…</button>
    <button type="button" class={button} style="border-color: var(--color-border)"
      onclick={() => confirming = "drafts"}>Clear drafts…</button>
    <button type="button" class={button} style="border-color: var(--color-border)"
      onclick={() => confirming = "layout"}>Restore default layout…</button>
  </div>

  {#if confirming}
    <div role="group" aria-label={`Scope of ${confirming}`} class="rounded border p-2"
      style="border-color: var(--color-border); background: var(--color-surface)">
      <p class="font-medium">
        {confirming === "history" ? "Clear history" : confirming === "drafts" ? "Clear drafts" : "Restore default layout"}
      </p>
      {#if confirming === "drafts"}
        <p style="color: var(--color-text-muted)">
          Removes every unsaved editing draft on this device. Saved revisions and interface history stay.
        </p>
      {:else if scopeOf}
        <ul>
          {#each scopeOf.categories as category (category.label)}
            <li>{category.count} {category.label.toLowerCase()}</li>
          {/each}
        </ul>
        <p style="color: var(--color-text-muted)">
          {#if confirming === "history"}
            Drafts and host records stay.
          {:else}
            The views you have open stay, with their reading state; only their arrangement resets.
          {/if}
        </p>
      {/if}
      <div class="mt-1 flex gap-2">
        <button type="button" class={button} style="border-color: var(--color-danger); color: var(--color-danger)"
          onclick={confirm}>
          {confirming === "history" ? "Clear history" : confirming === "drafts" ? "Clear drafts" : "Restore layout"}
        </button>
        <button type="button" class={button} style="border-color: var(--color-border)"
          onclick={() => confirming = undefined}>Cancel</button>
      </div>
    </div>
  {/if}

  {#if draftsCleared !== undefined}
    <!-- The actual scope afterwards, not the prediction: the count comes from what the store removed. -->
    <p role="status" style="color: var(--color-text-muted)">
      Removed {draftsCleared} draft{draftsCleared === 1 ? "" : "s"}.
    </p>
  {/if}
</section>
