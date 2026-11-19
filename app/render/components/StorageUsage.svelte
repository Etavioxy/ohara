<script lang="ts">
  import { STORAGE_USAGE_CATEGORIES, type StorageUsageViewModel } from "../../link/view-model.ts";
  let { usage }: { usage?: StorageUsageViewModel } = $props();
  const bytes = new Intl.NumberFormat(undefined, { style: "unit", unit: "byte", unitDisplay: "short" });
  const readings = $derived(STORAGE_USAGE_CATEGORIES.map((category) => ({ ...category, sample: usage?.[category.id] })));
  const measured = $derived(readings.flatMap(({ sample }) => sample ? [sample.bytes] : []));
  const total = $derived(measured.reduce((sum, size) => sum + size, 0));
</script>

<section aria-label="Storage usage">
  <h3>Occupied storage</h3>
  {#if measured.length === 0}
    <p role="status">Usage measurements are unavailable. Unknown sizes are not counted as zero.</p>
  {:else}
    <p><strong>{bytes.format(total)}</strong> · {measured.length === readings.length ? "Total measured" : `Partial total · ${measured.length} of ${readings.length} categories measured`}</p>
  {/if}
  <dl>
    {#each readings as { id, label, sample } (id)}
      <div>
        <dt>{label}</dt>
        <dd>{sample ? bytes.format(sample.bytes) : "Unknown"}</dd>
        {#if sample}<dd class="measurement">Measured <time datetime={sample.measuredAt}>{sample.measuredAt}</time></dd>{/if}
      </div>
    {/each}
  </dl>
</section>

<style>
  h3 { font-size: var(--text-lg); font-weight: 600; }
  p, .measurement { color: var(--color-text-muted); }
  dl { margin-block-start: var(--space-2); }
  dl div { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--space-1) var(--space-3); border-block-start: 1px solid var(--color-border); padding-block: var(--space-2); }
  dd { font-variant-numeric: tabular-nums; }
  .measurement { flex-basis: 100%; font-size: var(--text-sm); }
</style>
