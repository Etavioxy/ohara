<script lang="ts">
  import type { ProbeReuseViewModel } from "../../link/view-model.ts";

  interface Props { model?: ProbeReuseViewModel }
  let { model }: Props = $props();
  type Pair = ProbeReuseViewModel["pairs"][number];
  let transposed = $state(false);
  let selected = $state<{ probeKey: string; executionId: string }>();
  const probes = $derived(model?.probes.map((probe) => ({ id: probe.key, label: `${probe.label} · ${probe.revision}` })) ?? []);
  const executions = $derived(model?.executions ?? []);
  const rows = $derived(transposed ? executions : probes);
  const columns = $derived(transposed ? probes : executions);
  const byProbe = $derived.by(() => {
    const index = new Map<string, Map<string, Pair>>();
    for (const pair of model?.pairs ?? []) {
      const executions = index.get(pair.probeKey) ?? new Map<string, Pair>();
      executions.set(pair.executionId, pair);
      index.set(pair.probeKey, executions);
    }
    return index;
  });
  const selectedPair = $derived(selected && byProbe.get(selected.probeKey)?.get(selected.executionId));
  const adoptionsOf = (pair: Pair) => [...new Map(pair.adoptions.map((adoption) => [adoption.id, adoption])).values()];
</script>

<section aria-label="Reuse matrix">
  {#if !model}
    <p>Adoption relationships are unavailable. Search appearances do not count as reuse.</p>
  {:else if rows.length === 0 || columns.length === 0}
    <p>No readable Probe and consuming execution pairs.</p>
  {:else}
    <button type="button" onclick={() => transposed = !transposed}>Swap axes</button>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (The matrix needs a keyboard-scrollable overflow region even when it has no readable cells.) -->
    <div class="matrix-scroll" role="region" aria-label="Adoptions by Probe and execution" tabindex="0">
      <table>
        <caption>{transposed ? "Executions × Probe revisions" : "Probe revisions × executions"}</caption>
        <thead><tr><th scope="col">{transposed ? "Execution" : "Probe revision"}</th>
          {#each columns as column (column.id)}<th scope="col">{column.label}</th>{/each}
        </tr></thead>
        <tbody>
          {#each rows as row (row.id)}
            <tr><th scope="row">{row.label}</th>
            {#each columns as column (column.id)}
              {@const pair = byProbe.get(transposed ? column.id : row.id)?.get(transposed ? row.id : column.id)}
              <td>
                {#if pair}
                  {@const count = adoptionsOf(pair).length}
                  <button type="button" aria-label={`${row.label}, ${column.label}: ${count} adoptions`}
                    aria-pressed={selectedPair === pair} onclick={() => selected = { probeKey: pair.probeKey, executionId: pair.executionId }}>
                    {count}
                  </button>
                {/if}
              </td>
            {/each}</tr>
          {/each}
        </tbody>
      </table>
    </div>
    <p>Blank cells are not readable. Zero means a readable pair with no adoptions.</p>
    {#if selectedPair}
      <section class="pair-detail" aria-label="Selected adoption pair">
        <h4>{probes.find((probe) => probe.id === selectedPair.probeKey)?.label} · {executions.find((execution) => execution.id === selectedPair.executionId)?.label}</h4>
        {#each adoptionsOf(selectedPair) as adoption (adoption.id)}
          <div class="adoption">
            <p>{adoption.reason ?? "No reason was recorded."}</p>
            {#if adoption.findings.length > 0}
              <ul>{#each adoption.findings as finding}<li>{finding}</li>{/each}</ul>
            {/if}
            {#if adoption.outputRef}<p>Output: <bdi>{adoption.outputRef}</bdi></p>{/if}
          </div>
        {:else}
          <p>No adoptions recorded for this pair.</p>
        {/each}
      </section>
    {/if}
  {/if}
</section>

<style>
  p { color: var(--color-text-muted); overflow-wrap: anywhere; }
  button { padding-inline: var(--space-2); border: 1px solid var(--color-border-strong); border-radius: var(--radius-sm); }
  button[aria-pressed="true"] { background: var(--color-accent); color: var(--color-accent-contrast); }
  .matrix-scroll { overflow: auto; margin-block: var(--space-2); }
  table { border-collapse: collapse; font-size: var(--text-sm); }
  caption, th, td { padding: var(--space-1) var(--space-2); text-align: start; }
  caption { font-weight: 600; }
  th, td { border: 1px solid var(--color-border); }
  th { background: var(--color-surface-raised); }
  .pair-detail { margin-block-start: var(--space-3); }
  h4 { font-weight: 600; }
  .adoption { padding-block: var(--space-2); border-block-end: 1px solid var(--color-border); }
  .adoption ul { list-style: disc inside; }
</style>
