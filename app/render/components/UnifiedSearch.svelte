<script lang="ts">
  import type { SearchHit, SearchState } from "../../link/view-model.ts";

  interface Props {
    state?: SearchState;
    host: string;
    onSearch: (text: string, kind?: SearchHit["kind"]) => void;
    onMore: () => void;
    onOpen: (hit: SearchHit) => void;
  }
  let { state: results, host, onSearch, onMore, onOpen }: Props = $props();
  let query = $state("");
  let kind = $state<SearchHit["kind"] | undefined>();
  $effect(() => { query = results?.text ?? ""; kind = results?.kind; });
</script>

<section aria-label="Unified search" class="space-y-2">
  <h2 class="text-[length:var(--text-xl)] font-medium">Search</h2>
  <p style="color: var(--color-text-muted)">Host: {host}</p>
  <form class="flex flex-wrap items-end gap-2" onsubmit={(event) => { event.preventDefault(); onSearch(query, kind); }}>
    <label class="flex min-w-0 flex-1 flex-col gap-1">Search records
      <input type="search" bind:value={query} class="rounded-md border px-2 py-1" style="border-color: var(--color-border)" />
    </label>
    <label class="flex flex-col gap-1">Object type
      <select bind:value={kind} class="rounded-md border px-2 py-1" style="border-color: var(--color-border)">
        <option value={undefined}>All objects</option>
        <option value="run">Runs</option>
        <option value="fork">Forks</option>
        <option value="probe">Probes</option>
        <option value="memory">Memory</option>
        <option value="presentation">Reports</option>
        <option value="toolset">Toolsets</option>
      </select>
    </label>
    <button type="submit" class="rounded-md border px-3 py-1" style="border-color: var(--color-border)">Search</button>
  </form>
  {#if results?.status === "loading"}
    <p role="status">Searching…</p>
  {:else if results?.status === "error"}
    <p role="status">Search is unavailable on this host.</p>
  {:else if results?.status === "restart"}
    <p role="status">The search snapshot has changed. Search again to continue.</p>
  {:else if results?.page?.completeness === "partial"}
    <p role="status">Only part of the search has completed.</p>
  {:else if results?.status === "ready" && results.page?.hits.length === 0}
    <p role="status">No matching records.</p>
  {/if}
  {#if results?.page && results.status !== "restart" && results.status !== "error"}
    <ol class="space-y-2">
      {#each results.page.hits as hit}
        <li class="border-b pb-2" style="border-color: var(--color-border)">
          <button type="button" class="text-start font-medium underline" onclick={() => onOpen(hit)}>{hit.title || hit.kind}</button>
          <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">{hit.kind} · {hit.recordedAt}</p>
          <p class="break-words">{hit.excerpt}</p>
        </li>
      {/each}
    </ol>
    {#if results.page.nextCursor}
      <button type="button" class="rounded-md border px-3 py-1" style="border-color: var(--color-border)"
        disabled={results.status !== "ready"} onclick={onMore}>Load more</button>
    {/if}
  {/if}
</section>
