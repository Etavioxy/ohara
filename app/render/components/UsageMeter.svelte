<script lang="ts">
  /**
   * The Usage Meter.
   *
   * `docs/views/run-workspace.md` §Usage Meter keeps three things apart, and the
   * component's job is to keep them apart on screen: what the provider observed, what a
   * price configuration makes of it, and what a provider actually billed. An unknown
   * quantity renders as unknown — never as zero, and never as a blank that reads as
   * nothing was used.
   */
  import type { UsageMeterViewModel } from "../../link/view-model.ts";

  interface Props {
    meter: UsageMeterViewModel;
  }

  let { meter }: Props = $props();

  const rows = [
    { id: "inputTokens", label: "Input tokens" },
    { id: "outputTokens", label: "Output tokens" },
    { id: "cacheReadTokens", label: "Cache read tokens" },
    { id: "cacheWriteTokens", label: "Cache write tokens" },
  ] as const;

  const count = new Intl.NumberFormat();

  /**
   * Writes one observed quantity.
   *
   * A known zero is printed as zero: the provider did report that category and it was
   * empty. An unknown one names why, because "no number" and "zero" are different
   * answers and the reader has to be able to tell which they have.
   */
  function observed(id: (typeof rows)[number]["id"]): string {
    const value = meter.observed[id];
    return value.kind === "known" ? count.format(value.value) : `Unknown — ${value.reason}`;
  }

  function currency(value: { currency: string; amount: number }): string {
    // The currency is printed beside the number rather than as a locale symbol: the
    // amounts are in a currency the host stated, and a locale's symbol could be a
    // different one for the same three-letter code.
    return `${count.format(value.amount)} ${value.currency}`;
  }
</script>

<section aria-label="Usage" class="space-y-2 text-[length:var(--text-sm)]">
  <h3 class="text-[length:var(--text-sm)] uppercase tracking-wide" style="color: var(--color-text-muted)">Usage</h3>

  {#if meter.unavailableReason}
    <!--
      Not an empty table with zeroes in it: the host published no usage, which is a
      different answer from usage that came back as nothing.
    -->
    <p role="status" style="color: var(--color-text-muted)">{meter.unavailableReason}</p>
  {:else}
    <dl class="grid grid-cols-2 gap-x-3 gap-y-1">
      {#each rows as row (row.id)}
        <dt style="color: var(--color-text-muted)">{row.label}</dt>
        <dd>{observed(row.id)}</dd>
      {/each}
    </dl>
  {/if}

  <div>
    <h4 style="color: var(--color-text-muted)">Estimated cost</h4>
    {#if meter.estimated.length === 0}
      <p style="color: var(--color-text-muted)">No estimate: this run reported no prices this client can apply.</p>
    {:else}
      <ul>
        {#each meter.estimated as entry (`${entry.currency}:${entry.profileId}`)}
          <li>{currency(entry)} <span style="color: var(--color-text-muted)">· profile {entry.profileId}</span></li>
        {/each}
      </ul>
    {/if}
  </div>

  <div>
    <h4 style="color: var(--color-text-muted)">Billed</h4>
    {#if meter.billed.length === 0}
      <!--
        Absent billing evidence stays absent. The estimate above is not copied here:
        an estimate in the billed column would present a client's arithmetic as the
        provider's charge.
      -->
      <p style="color: var(--color-text-muted)">Unavailable — no provider billing statement has arrived.</p>
    {:else}
      <ul>
        {#each meter.billed as entry (entry.currency)}
          <li>{currency(entry)}</li>
        {/each}
      </ul>
    {/if}
  </div>
</section>
