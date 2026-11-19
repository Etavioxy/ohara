<script lang="ts">
  import { currentProbeMonth, shiftProbeMonth, type ProbeCalendarMetric } from "../../link/view-model.ts";
  import ProbeCalendar from "./ProbeCalendar.svelte";

  interface Props {
    revision?: string;
    onSearchProbes: () => void;
  }
  let { revision, onSearchProbes }: Props = $props();
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let month = $state(currentProbeMonth(new Date(), timeZone));
  let metric = $state<ProbeCalendarMetric>("published");
  let day = $state<string>();
  const dayLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeZone: "UTC" });
</script>

<article class="probe-view" aria-label="Probe workspace">
  <header>
    <h2>Probes</h2>
    <p>Browse retained analysis by publication, reading, or adoption.</p>
  </header>
  {#if revision !== undefined}
    <section class="probe-section" aria-label="Selected Probe revision">
      <h3>Selected Probe</h3>
      <p>Revision <bdi>{revision}</bdi></p>
      <p>The report, applicability, and revision history are not available in this view yet.</p>
    </section>
  {/if}
  <div class="probe-section">
    <ProbeCalendar {month} {timeZone} {metric} selectedDay={day}
      onMonth={(delta) => { month = shiftProbeMonth(month, delta); day = undefined; }}
      onMetric={(next) => metric = next}
      onDay={(next) => day = next === day ? undefined : next} />
  </div>
  <section class="probe-section" aria-label="Probe revisions">
    <h3>{day ? dayLabel.format(new Date(`${day}T00:00:00Z`)) : "Probe revisions"}</h3>
    <p>The activity feed is unavailable. Search can still find indexed Probe records separately from this calendar.</p>
    <button class="search-probes" type="button" onclick={onSearchProbes}>Search Probes</button>
  </section>
  <details class="probe-section">
    <summary>Reuse matrix</summary>
    <p>Adoption relationships are unavailable. Search appearances do not count as reuse.</p>
  </details>
</article>

<style>
  .probe-view { min-inline-size: 0; }
  header { margin-block-end: var(--space-3); }
  h2 { font-size: var(--text-xl); font-weight: 600; }
  h3 { font-size: var(--text-lg); font-weight: 600; }
  p { color: var(--color-text-muted); overflow-wrap: anywhere; }
  .probe-section { padding-block: var(--space-3); border-block-start: 1px solid var(--color-border); }
  .search-probes {
    margin-block-start: var(--space-2);
    padding-inline: var(--space-3);
    border-radius: var(--radius-sm);
    background: var(--color-accent);
    color: var(--color-accent-contrast);
  }
</style>
