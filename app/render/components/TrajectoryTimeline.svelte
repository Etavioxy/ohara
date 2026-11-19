<script lang="ts">
  import { layoutTimeline, moveTimelineMark, recordedTimelineRange, zoomTimelineRange, type TimelineRange, type TimelineZoom, type WorkspaceViewModel } from "../../link/view-model.ts";

  interface Props {
    recorded: NonNullable<WorkspaceViewModel["timeline"]>;
    entries: WorkspaceViewModel["trajectory"];
  }

  let { recorded, entries }: Props = $props();
  let selectedMarkId: string | undefined = $state();
  let zoom = $state<{ unit: TimelineZoom; range: TimelineRange }>();
  const recordedRange = $derived(recordedTimelineRange(recorded));
  const range = $derived(zoom?.range ?? recordedRange);
  const frame = $derived(layoutTimeline({ window: recorded, laneOrder: "start", viewport: {
    ...range, widthPx: 100, topPx: 0, heightPx: recorded.lanes.length, rowHeightPx: 1,
  } }));
  const zoomOptions = ["day", "hour", "minute"] as const;
  const timeLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

  function setZoom(unit: TimelineZoom): void {
    if (!range) return;
    const mark = selected?.mark;
    zoom = { unit, range: zoomTimelineRange(range, unit, mark?.at ?? mark?.interval?.start ?? mark?.interval?.end) };
  }
  const marks = $derived(frame.rows.flatMap(({ marks }) => marks));
  const selected = $derived(marks.find(({ mark }) => mark.markId === selectedMarkId));
  const selectedEntry = $derived(entries.find((entry) => entry.entryRef === selected?.mark.recordRef));
  let textOnly = $state(false);
  let timeline: HTMLOListElement | undefined = $state();
  const arrowDirections = new Map<string, "left" | "right" | "up" | "down">([
    ["ArrowLeft", "left"], ["ArrowRight", "right"], ["ArrowUp", "up"], ["ArrowDown", "down"],
  ]);

  function onMarkKeydown(event: KeyboardEvent, markId: string): void {
    const direction = arrowDirections.get(event.key);
    if (direction === undefined) return;
    const next = moveTimelineMark(frame, markId, direction);
    if (next === undefined) return;
    event.preventDefault();
    selectedMarkId = next;
    for (const button of timeline?.querySelectorAll<HTMLButtonElement>("button[data-timeline-mark]") ?? []) {
      if (button.dataset.timelineMark !== next) continue;
      button.focus();
      break;
    }
  }
</script>

{#if frame.truncated}
  <p role="status">Only part of the recorded timeline is shown.</p>
{/if}
{#if frame.rows.length === 0}
  <p>No executions in this range.</p>
{:else}
  <div class="timeline-toolbar mb-2 flex flex-wrap items-center gap-2" role="group" aria-label="Timeline display">
    {#if recordedRange}
      <button type="button" aria-pressed={zoom === undefined} onclick={() => zoom = undefined}>Recorded range</button>
      {#each zoomOptions as unit (unit)}
        <button type="button" aria-pressed={zoom?.unit === unit} onclick={() => setZoom(unit)}>1 {unit}</button>
      {/each}
    {/if}
    <button type="button" aria-pressed={textOnly} onclick={() => textOnly = !textOnly}>Text only</button>
  </div>
  {#if range}
    <p class="mb-2 text-[length:var(--text-sm)]">
      <time datetime={range.from}>{timeLabel.format(new Date(range.from))}</time>
      {#if range.from !== range.to} – <time datetime={range.to}>{timeLabel.format(new Date(range.to))}</time>{/if}
    </p>
  {:else}
    <p class="mb-2 text-[length:var(--text-sm)]">No recorded event times.</p>
  {/if}
  <ol class="space-y-2" bind:this={timeline}>
    {#each frame.rows as row (row.lane.executionId)}
      <li class="min-w-0 rounded-md border p-2" style="border-color: var(--color-border); padding-inline-start: calc(var(--space-2) + {row.lane.depth} * var(--space-2))">
        <h3 class="text-[length:var(--text-base)] font-medium">
          {row.lane.role} <span style="color: var(--color-text-muted)">· {row.lane.state}</span>
        </h3>
        {#if row.marks.length === 0}
          <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">No recorded activity in this range.</p>
        {:else}
          {#if !textOnly && row.marks.some(({ position }) => position.kind !== "unknown")}
            <svg aria-hidden="true" class="block w-full" viewBox="0 0 100 12" preserveAspectRatio="none" style="block-size: var(--space-4); color: var(--color-text-muted)">
              <path d="M0 6H100" stroke="currentColor" vector-effect="non-scaling-stroke" />
              {#each row.marks as { mark, position } (mark.markId)}
                {#if position.kind === "point"}
                  <line x1={position.x} x2={position.x} y1="2" y2="10" stroke="currentColor" vector-effect="non-scaling-stroke" />
                {:else if position.kind === "interval"}
                  <line x1={position.left} x2={position.right} y1="6" y2="6" stroke="currentColor" stroke-width="4" vector-effect="non-scaling-stroke" />
                {/if}
              {/each}
            </svg>
          {/if}
          <ul class="flex flex-wrap gap-1">
            {#each row.marks as { mark, position } (mark.markId)}
              <li>
                <button type="button" class="rounded-md border px-2 py-1 text-[length:var(--text-sm)]"
                  style="border-color: var(--color-border)" aria-pressed={selected?.mark.markId === mark.markId}
                  data-timeline-mark={mark.markId}
                  onkeydown={(event) => onMarkKeydown(event, mark.markId)}
                  onclick={() => selectedMarkId = mark.markId}>
                  {mark.label} · {mark.state}{#if position.kind === "unknown"} · Unrecorded time{/if}
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      </li>
    {/each}
  </ol>
{/if}
{#if selected}
  <section aria-label="Selected timeline mark" class="mt-2 rounded-md border p-2" style="border-color: var(--color-border)">
    <h3 class="font-medium">{selected.mark.label}</h3>
    <p class="text-[length:var(--text-sm)]">{selected.mark.kind} · {selected.mark.state}</p>
    {#if selected.mark.at}<time datetime={selected.mark.at}>{selected.mark.at}</time>{/if}
    {#if selectedEntry?.body}
      <p class="whitespace-pre-wrap" style="max-inline-size: var(--measure-reading); font-family: var(--font-reading)">{selectedEntry.body}</p>
    {/if}
    <button type="button" class="rounded-md border px-2 py-1 text-[length:var(--text-sm)]" style="border-color: var(--color-border)"
      onclick={() => selectedMarkId = undefined}>Clear selection</button>
  </section>
{/if}

<style>
  .timeline-toolbar button {
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius-sm);
    padding-inline: var(--space-2);
    font-size: var(--text-sm);
  }

  .timeline-toolbar button[aria-pressed="true"] {
    background: var(--color-accent);
    color: var(--color-accent-contrast);
  }
</style>
