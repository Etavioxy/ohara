<script lang="ts">
  import { probeMonthCells, type ProbeCalendarMetric } from "../../link/view-model.ts";

  interface Props {
    month: string;
    timeZone: string;
    metric: ProbeCalendarMetric;
    counts?: Readonly<Record<string, number>>;
    selectedDay?: string;
    onMonth: (delta: -1 | 1) => void;
    onMetric: (metric: ProbeCalendarMetric) => void;
    onDay: (day: string) => void;
  }

  let { month, timeZone, metric, counts, selectedDay, onMonth, onMetric, onDay }: Props = $props();
  const cells = $derived(probeMonthCells(month));
  const monthName = $derived(new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${month}-01T00:00:00Z`)));
  const dayLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeZone: "UTC" });
  const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const metrics = ["published", "read", "adopted"] as const;
  const maxCount = $derived(Object.values(counts ?? {}).reduce((max, count) => Math.max(max, count), 0));
</script>

<section aria-label="Probe activity calendar">
  <div class="calendar-toolbar">
    <div role="group" aria-label="Calendar month" class="calendar-toolbar">
      <button type="button" aria-label="Previous month" onclick={() => onMonth(-1)}>‹</button>
      <h3 aria-live="polite">{monthName}</h3>
      <button type="button" aria-label="Next month" onclick={() => onMonth(1)}>›</button>
    </div>
    <label>Metric <select value={metric} onchange={(event) => onMetric(metrics[event.currentTarget.selectedIndex] ?? "published")}>
      <option value="published">Published</option><option value="read">Read</option><option value="adopted">Adopted</option>
    </select></label>
  </div>
  <div class="calendar-grid">
    {#each weekdays as weekday (weekday)}<span class="weekday" aria-hidden="true">{weekday}</span>{/each}
    {#each cells as day, index (day ?? index)}
      {#if day}
        {@const count = counts === undefined ? undefined : (counts[day] ?? 0)}
        <button type="button" class="calendar-cell" class:unknown={count === undefined}
          aria-label={`${dayLabel.format(new Date(`${day}T00:00:00Z`))}: ${count === undefined ? "count unavailable" : `${count} ${metric}`}`}
          aria-pressed={selectedDay === day}
          style:--cell-intensity={count !== undefined && maxCount > 0 ? `${count / maxCount * 34}%` : "0%"}
          onclick={() => onDay(day)}>
          <time datetime={day}>{Number(day.slice(-2))}</time><span>{count ?? "—"}</span>
        </button>
      {:else}
        <span aria-hidden="true"></span>
      {/if}
    {/each}
  </div>
  <p class="calendar-note">{timeZone} · {counts === undefined ? "— Count unavailable" : maxCount === 0 ? "No recorded events this month" : `Displayed counts: 0–${maxCount}`}</p>
</section>

<style>
  section { min-inline-size: 0; }
  .calendar-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
  h3 { font-size: var(--text-lg); font-weight: 600; }
  button, select { border: 1px solid var(--color-border-strong); border-radius: var(--radius-sm); }
  select { padding-inline: var(--space-2); background: var(--color-surface); color: var(--color-text); }
  .calendar-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: var(--space-1); margin-block: var(--space-2); }
  .weekday, .calendar-note { color: var(--color-text-muted); font-size: var(--text-sm); }
  .weekday { text-align: center; overflow-wrap: anywhere; }
  .calendar-cell {
    min-inline-size: 0;
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: baseline;
    gap: var(--space-1);
    padding: var(--space-1);
    font-variant-numeric: tabular-nums;
    background: color-mix(in srgb, var(--color-accent) var(--cell-intensity), var(--color-surface));
  }
  .calendar-cell.unknown { border-style: dashed; }
  .calendar-cell[aria-pressed="true"] { outline: 2px solid var(--color-focus); outline-offset: -2px; font-weight: 700; }
</style>
