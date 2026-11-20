<script lang="ts">
  import { tick } from "svelte";
  import { catalogMatches, type ToolsetCatalogNode, type ToolsetCatalogViewModel } from "../../link/view-model.ts";
  import ToolsetNodeDetail from "./ToolsetNodeDetail.svelte";

  interface Props {
    reference?: string;
    revision?: string;
    catalog?: ToolsetCatalogViewModel;
    onSearchToolset: () => void;
    onRetry?: () => void;
    /**
     * The detail section this tab is on, and the two actions that change it.
     *
     * `docs/views/toolset-browser.md` §Page contract puts `detailTab` in the view's `viewState`, so
     * the page owns it rather than the detail component: a section kept inside the detail would be
     * lost every time the selection changed, which is the same restore the contract asks for.
     */
    detailTab?: "description" | "traits" | "binding";
    onDetailTab?: (tab: "description" | "traits" | "binding") => void;
  }
  let { reference, revision, catalog, onSearchToolset, onRetry, detailTab, onDetailTab }: Props = $props();
  let query = $state("");
  let selectedId = $state<string>();
  let expanded = $state<string[]>([]);
  let list: HTMLOListElement | undefined = $state();
  const filtering = $derived(query.trim().length > 0);
  type CatalogRow = { node: ToolsetCatalogNode; depth: number; match: string[] };
  const rows = $derived.by(() => {
    const result: CatalogRow[] = [];
    function visit(nodes: ToolsetCatalogNode[], depth: number): void {
      for (const node of nodes) {
        const match = filtering ? catalogMatches(node, query) : [];
        if (!filtering || match.length) result.push({ node, depth, match });
        if (node.children && (filtering || expanded.includes(node.nodeId))) visit(node.children, depth + 1);
      }
    }
    visit(catalog?.roots ?? [], 0);
    return result;
  });
  const selected = $derived(rows.find((row) => row.node.nodeId === selectedId)?.node);
  $effect(() => { if (selectedId && !selected) selectedId = undefined; });

  function toggle(node: ToolsetCatalogNode): void {
    selectedId = node.nodeId;
    if (!filtering && node.children?.length) expanded = expanded.includes(node.nodeId)
      ? expanded.filter((id) => id !== node.nodeId) : [...expanded, node.nodeId];
  }

  async function onNodeKeydown(event: KeyboardEvent, index: number): Promise<void> {
    const row = rows[index];
    if (!row) return;
    const delta = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!delta) {
      if (!filtering && row.node.children?.length && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
        event.preventDefault();
        if (expanded.includes(row.node.nodeId) !== (event.key === "ArrowRight")) toggle(row.node);
      }
      return;
    }
    event.preventDefault();
    const next = rows[index + delta];
    if (!next) return;
    selectedId = next.node.nodeId;
    await tick();
    list?.querySelectorAll<HTMLButtonElement>("button")[index + delta]?.focus();
  }
</script>

<article aria-label="Toolset browser">
  <header>
    <h2>Toolset</h2>
    <p>Browse registered command descriptions, declared effects, and Alias bindings. Browsing never runs a command.</p>
    <button type="button" onclick={onSearchToolset}>Search Toolset</button>
  </header>
  {#if catalog}
    <p>Catalog revision <bdi>{catalog.revision}</bdi></p>
    {#if catalog.readFailed}
      <p role="status">The refresh failed. Showing the last authorized catalog revision.</p>
      {#if onRetry}<button type="button" onclick={onRetry}>Retry catalog read</button>{/if}
    {/if}
    {#if catalog.roots.length === 0}
      <p>No managed CLI is registered in this catalog.</p>
    {:else}
      <label class="catalog-query">Filter authorized catalog
        <input type="search" bind:value={query} placeholder="Name, path, description, or trait" />
      </label>
      <ol aria-label="Catalog nodes" bind:this={list}>
        {#each rows as row, index (row.node.nodeId)}
          <li style:padding-inline-start={`calc(${Math.min(row.depth, 6)} * var(--space-2))`}>
            <button type="button" class="catalog-node" aria-pressed={selected?.nodeId === row.node.nodeId}
              aria-expanded={!filtering && row.node.children?.length ? expanded.includes(row.node.nodeId) : undefined}
              onclick={() => toggle(row.node)} onkeydown={(event) => void onNodeKeydown(event, index)}>
              <strong>{row.node.classificationPath.at(-1)}</strong>
              <span>{row.node.classificationPath.join(" / ")} · {row.node.availability}</span>
              {#if row.match.length}<span>Matched: {row.match.join(", ")}</span>{/if}
            </button>
          </li>
        {:else}<li>No nodes match this filter.</li>{/each}
      </ol>
      <div class="catalog-section">
        {#if selected}<ToolsetNodeDetail node={selected} tab={detailTab} onTab={onDetailTab} />
        {:else}<p>Choose a node to inspect its registered details.</p>{/if}
      </div>
    {/if}
  {:else}
    <div class="catalog-section">
      {#if reference}
        <h3>Catalog entry unavailable</h3>
        <p><bdi>{reference}</bdi>{#if revision} · revision <bdi>{revision}</bdi>{/if}</p>
      {/if}
      <p>The catalog tree and command details are unavailable. Search can find indexed Toolset entries.</p>
    </div>
  {/if}
</article>

<style>
  h2 { font-size: var(--text-xl); font-weight: 600; }
  h3 { font-size: var(--text-lg); font-weight: 600; }
  p, span { color: var(--color-text-muted); overflow-wrap: anywhere; }
  button, input { border: 1px solid var(--color-border-strong); border-radius: var(--radius-sm); padding-inline: var(--space-2); }
  header { margin-block-end: var(--space-3); }
  header button { margin-block-start: var(--space-2); }
  .catalog-section { border-block-start: 1px solid var(--color-border); padding-block: var(--space-3); }
  .catalog-query { display: flex; flex-direction: column; gap: var(--space-1); margin-block: var(--space-2); }
  .catalog-node { display: flex; flex-direction: column; align-items: flex-start; width: 100%; margin-block-end: var(--space-1); }
  .catalog-node span { font-size: var(--text-sm); text-align: start; }
  .catalog-node[aria-pressed="true"] { background: var(--color-surface-raised); border-color: var(--color-focus); }
</style>
