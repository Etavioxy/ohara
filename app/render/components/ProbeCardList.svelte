<script lang="ts">
  /**
   * The Probe list.
   *
   * `docs/views/probe-workspace.md` §Probe list: each row is a card, the brief is the
   * primary text and the tags are the filter affordance. A card whose brief could not be
   * read is shown as unavailable rather than filled with an excerpt — a keyword hit is not a
   * brief — so this component renders both shapes and never substitutes one for the other.
   */
  import type { ProbeRow, TagSelection } from "../../link/view-model.ts";

  interface Props {
    rows: readonly ProbeRow[] | undefined;
    /** Why the list could not be read, when the host returned nothing. */
    unavailableReason?: string;
    tagFilter?: TagSelection;
    onSelect?: (row: { probeId: string; revision: string }) => void;
    onOpenTags?: () => void;
  }

  let { rows, unavailableReason, tagFilter, onSelect, onOpenTags }: Props = $props();

  const card = "rounded border p-2 text-[length:var(--text-sm)]";
  const filtered = $derived(tagFilter !== undefined && tagFilter.keys.length > 0 && rows !== undefined);
</script>

<section aria-label="Probe list" class="space-y-2">
  <header class="flex items-baseline justify-between gap-2">
    <h3 class="text-[length:var(--text-sm)] uppercase tracking-wide" style="color: var(--color-text-muted)">Probes</h3>
    {#if filtered}
      <span class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
        filtered by {tagFilter?.keys.join(", ")} · {tagFilter?.mode}
      </span>
    {/if}
  </header>

  {#if rows === undefined}
    <!--
      Not an empty list: the reader cannot tell "no Probes" from "no feed" if both render as
      nothing, and the two ask different things of them.
    -->
    <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
      {unavailableReason ?? "The Probe list is unavailable from this host."}
    </p>
  {:else if rows.length === 0}
    <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
      {#if filtered}
        No readable Probe carries this selection.
      {:else}
        No retained analysis is available yet.
      {/if}
    </p>
    {#if onOpenTags}
      <button type="button" class="rounded border px-2 py-1 text-[length:var(--text-sm)]"
        style="border-color: var(--color-border)" onclick={onOpenTags}>Change the tag filter</button>
    {/if}
  {:else}
    <ul class="space-y-2">
      {#each rows as row, index (row.kind === "card" ? row.card.probeId + row.card.revision : row.row.probeId + row.row.revision + index)}
        <li class={card} style="border-color: var(--color-border)">
          {#if row.kind === "card"}
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              {#if onSelect}
                <button type="button" class="text-start font-medium underline"
                  onclick={() => onSelect?.({ probeId: row.card.probeId, revision: row.card.revision })}>{row.card.brief}</button>
              {:else}
                <span class="font-medium">{row.card.brief}</span>
              {/if}
              <span style="color: var(--color-text-muted)">rev {row.card.revision}</span>
            </div>
            {#if row.card.tags.length > 0}
              <ul aria-label="Tags" class="mt-1 flex flex-wrap gap-1">
                {#each row.card.tags as tag (tag)}
                  <li class="rounded border px-1" style="border-color: var(--color-border); color: var(--color-text-muted)">{tag}</li>
                {/each}
              </ul>
            {/if}
            <p class="mt-1" style="color: var(--color-text-muted)">
              {row.card.producerExecutionId} · {row.card.recordedAt}
              {#if row.card.lastAdoptedAt}· last adopted {row.card.lastAdoptedAt}{:else}· never adopted{/if}
            </p>
            {#if row.card.applicability.premises.length > 0 || row.card.applicability.coverage.length > 0}
              <dl class="mt-1 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
                {#if row.card.applicability.premises.length > 0}
                  <div class="flex gap-1"><dt>Premises</dt><dd>{row.card.applicability.premises.join("; ")}</dd></div>
                {/if}
                {#if row.card.applicability.coverage.length > 0}
                  <div class="flex gap-1"><dt>Coverage</dt><dd>{row.card.applicability.coverage.join("; ")}</dd></div>
                {/if}
              </dl>
            {/if}
          {:else}
            <!--
              The brief is missing or invalid, so the card says so. Filling it with an excerpt
              would present a search hit as a summary the Probe published.
            -->
            <p style="color: var(--color-warning)">
              {row.row.unavailable === "brief_missing"
                ? "This revision has no brief, so it is not summarised here."
                : "This revision's brief is not readable, so it is not summarised here."}
            </p>
            <p style="color: var(--color-text-muted)">{row.row.probeId} · rev {row.row.revision}</p>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</section>
