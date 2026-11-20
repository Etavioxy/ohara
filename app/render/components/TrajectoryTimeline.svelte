<script lang="ts">
  import { tick } from "svelte";
  import { hitTestTimeline, layoutTimeline, moveTimelineMark, recordedTimelineRange, zoomTimelineRange, type TimelineRange, type TimelineZoom, type WorkspaceViewModel } from "../../link/view-model.ts";

  interface Props {
    recorded: NonNullable<WorkspaceViewModel["timeline"]>;
    entries: WorkspaceViewModel["trajectory"];
  }

  let { recorded, entries }: Props = $props();
  let selectedMarkId: string | undefined = $state();
  let zoom = $state<{ unit: TimelineZoom; range: TimelineRange }>();
  const recordedRange = $derived(recordedTimelineRange(recorded));
  const range = $derived(zoom?.range ?? recordedRange);
  let rowHeight = $state(0);
  let viewportHeight = $state(0);
  let scrollTop = $state(0);
  let scroller: HTMLDivElement | undefined = $state();
  const frame = $derived(layoutTimeline({ window: recorded, laneOrder: "start", viewport: {
    ...range, widthPx: 100, topPx: scrollTop, heightPx: rowHeight > 0 ? viewportHeight : 0, rowHeightPx: rowHeight || 1,
  } }));
  const zoomOptions = ["day", "hour", "minute"] as const;
  const timeLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
  const validTime = (value: string | undefined): value is string => value !== undefined && Number.isFinite(Date.parse(value));

  function setZoom(unit: TimelineZoom): void {
    if (!range) return;
    const mark = selected;
    zoom = { unit, range: zoomTimelineRange(range, unit, mark?.at ?? mark?.interval?.start ?? mark?.interval?.end) };
  }
  const selected = $derived.by(() => {
    if (selectedMarkId === undefined) return undefined;
    for (const lane of recorded.lanes) {
      const mark = lane.marks.find((entry) => entry.markId === selectedMarkId);
      if (!mark) continue;
      const selectionFrame = layoutTimeline({ window: { lanes: [{ ...lane, marks: [mark] }], truncated: false },
        laneOrder: "start", viewport: { ...range, widthPx: 100, topPx: 0, heightPx: 1, rowHeightPx: 1 } });
      return selectionFrame.rows[0]?.marks[0]?.mark;
    }
  });
  $effect(() => { if (selectedMarkId !== undefined && !selected) selectedMarkId = undefined; });
  const selectedEntry = $derived(entries.find((entry) => entry.entryRef === selected?.recordRef));
  let textOnly = $state(false);
  const arrowDirections = new Map<string, "left" | "right" | "up" | "down">([
    ["ArrowLeft", "left"], ["ArrowRight", "right"], ["ArrowUp", "up"], ["ArrowDown", "down"],
  ]);

  function selectTrackMark(event: MouseEvent & { currentTarget: SVGSVGElement }, rowTop: number): void {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0) return;
    const scale = frame.viewport.widthPx / bounds.width;
    const hit = hitTestTimeline(frame, {
      x: (event.clientX - bounds.left) * scale,
      y: Math.max(frame.viewport.topPx, rowTop),
      radius: bounds.height * scale / 2,
    });
    if (hit?.kind === "mark") selectedMarkId = hit.markId;
  }

  async function onMarkKeydown(event: KeyboardEvent, markId: string): Promise<void> {
    const direction = arrowDirections.get(event.key);
    if (direction === undefined || !scroller || rowHeight === 0) return;
    const navigationFrame = layoutTimeline({ window: recorded, laneOrder: "start", viewport: {
      ...range, widthPx: 100, topPx: 0, heightPx: recorded.lanes.length * rowHeight, rowHeightPx: rowHeight,
    } });
    const next = moveTimelineMark(navigationFrame, markId, direction);
    const row = navigationFrame.rows.find((candidate) => candidate.marks.some(({ mark }) => mark.markId === next));
    if (next === undefined || row === undefined) return;
    event.preventDefault();
    selectedMarkId = next;
    const edge = row.topPx + rowHeight;
    if (row.topPx < scroller.scrollTop) scroller.scrollTop = row.topPx;
    else if (edge > scroller.scrollTop + viewportHeight) scroller.scrollTop = edge - viewportHeight;
    scrollTop = Math.max(0, scroller.scrollTop);
    await tick();
    for (const button of scroller?.querySelectorAll<HTMLButtonElement>("button[data-timeline-mark]") ?? []) {
      if (button.dataset.timelineMark !== next) continue;
      button.focus();
      break;
    }
  }
</script>

{#if frame.truncated}
  <p role="status">Only part of the recorded timeline is shown.</p>
{/if}
{#if recorded.lanes.length === 0}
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
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (The overflow region must be keyboard-scrollable even when visible lanes have no controls.) -->
  <div class="timeline-scroller" role="region" aria-label="Execution lanes" tabindex="0"
    bind:this={scroller} bind:clientHeight={viewportHeight}
    onscroll={(event) => scrollTop = Math.max(0, event.currentTarget.scrollTop)}>
  <div class="timeline-lane-ruler" aria-hidden="true" bind:clientHeight={rowHeight}></div>
  <ol class="timeline-lanes" style:block-size={`${frame.totalHeightPx}px`}>
    {#each frame.rows as row (row.lane.executionId)}
      <li class="timeline-lane min-w-0 rounded-md border p-2" aria-posinset={row.topPx / rowHeight + 1} aria-setsize={recorded.lanes.length}
        style:inset-block-start={`${row.topPx}px`} style:block-size={`${rowHeight}px`}
        style="border-color: var(--color-border); padding-inline-start: calc(var(--space-2) + min({row.lane.depth}, 6) * var(--space-2))">
        <h3 class="text-[length:var(--text-base)] font-medium">
          {row.lane.role} <span style="color: var(--color-text-muted)">· {row.lane.state}</span>
        </h3>
        {#if row.marks.length === 0}
          <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">No recorded activity in this range.</p>
        {:else}
          {#if !textOnly && row.marks.some(({ position }) => position.kind !== "unknown")}
            <svg aria-hidden="true" role="presentation" class="timeline-track block w-full" viewBox="0 0 100 12" preserveAspectRatio="none"
              onclick={(event) => selectTrackMark(event, row.topPx)}>
              <path d="M0 6H100" stroke="currentColor" vector-effect="non-scaling-stroke" />
              {#each row.marks as { mark, position } (mark.markId)}
                {#if position.kind === "point"}
                  <line class:track-selected={selectedMarkId === mark.markId} x1={position.x} x2={position.x} y1="2" y2="10"
                    stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" />
                {:else if position.kind === "interval"}
                  <line class:track-selected={selectedMarkId === mark.markId} x1={position.left} x2={position.right} y1="6" y2="6"
                    stroke="currentColor" stroke-width="4" stroke-dasharray={position.openStart || position.openEnd ? "4 2" : undefined}
                    vector-effect="non-scaling-stroke" />
                {/if}
              {/each}
            </svg>
          {/if}
          <ul class="timeline-marks flex gap-1" aria-label="Recorded events">
            {#each row.marks as { mark, position }, index (mark.markId)}
              {#if !textOnly && position.kind === "unknown" && row.marks[index - 1]?.position.kind !== "unknown"}
                <li class="timeline-unknown-label" aria-hidden="true">Unrecorded time</li>
              {/if}
              <li>
                <button type="button" class="timeline-mark rounded-md border px-2 py-1 text-[length:var(--text-sm)]"
                  class:unknown-mark={position.kind === "unknown"}
                  aria-pressed={selectedMarkId === mark.markId}
                  data-timeline-mark={mark.markId}
                  onkeydown={(event) => onMarkKeydown(event, mark.markId)}
                  onclick={() => selectedMarkId = mark.markId}>
                  {mark.label} · {mark.state}{#if textOnly} · {mark.kind.replaceAll("_", " ")}{/if}{#if position.kind === "unknown"} · Unrecorded time{/if}
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      </li>
    {/each}
  </ol>
  </div>
{/if}
{#if selected}
  <section aria-label="Selected timeline mark" class="mt-2 rounded-md border p-2" style="border-color: var(--color-border)">
    <h3 class="font-medium">{selected.label}</h3>
    <p class="text-[length:var(--text-sm)]">{selected.kind.replaceAll("_", " ")} · {selected.state}</p>
    {#if selected.interval}
      <dl class="text-[length:var(--text-sm)]">
        <div><dt class="inline font-medium">Start:</dt> <dd class="inline">{#if validTime(selected.interval.start)}<time datetime={selected.interval.start}>{timeLabel.format(new Date(selected.interval.start))}</time>{:else}Unrecorded{/if}</dd></div>
        <div><dt class="inline font-medium">End:</dt> <dd class="inline">{#if validTime(selected.interval.end)}<time datetime={selected.interval.end}>{timeLabel.format(new Date(selected.interval.end))}</time>{:else}Unrecorded{/if}</dd></div>
      </dl>
    {:else if validTime(selected.at)}
      <time datetime={selected.at}>{timeLabel.format(new Date(selected.at))}</time>
    {:else}
      <p class="text-[length:var(--text-sm)]">No time was recorded for this event.</p>
    {/if}
    {#if selectedEntry?.body}
      <p class="whitespace-pre-wrap break-words" style="max-inline-size: var(--measure-reading); font-family: var(--font-reading)">{selectedEntry.body}</p>
    {/if}
    <button type="button" class="rounded-md border px-2 py-1 text-[length:var(--text-sm)]" style="border-color: var(--color-border)"
      onclick={() => selectedMarkId = undefined}>Clear selection</button>
  </section>
{/if}

<style>
  .timeline-scroller {
    --timeline-lane-height: calc(3lh + var(--control-target) + var(--space-5));
    position: relative;
    max-block-size: calc(4 * var(--timeline-lane-height));
    overflow-y: auto;
  }

  .timeline-lane-ruler {
    position: absolute;
    visibility: hidden;
    block-size: var(--timeline-lane-height);
  }

  .timeline-lanes { position: relative; }

  .timeline-lane {
    position: absolute;
    inset-inline: 0;
  }

  .timeline-marks {
    overflow-x: auto;
    padding: var(--space-1);
  }

  .timeline-marks li { flex: none; }

  .timeline-unknown-label {
    align-self: center;
    border-inline-start: 1px dashed var(--color-border-strong);
    padding-inline: var(--space-2);
    color: var(--color-text-muted);
    font-size: var(--text-sm);
  }

  .timeline-mark { border-color: var(--color-border-strong); }
  .timeline-mark.unknown-mark { border-style: dashed; }
  .timeline-mark[aria-pressed="true"] {
    background: var(--color-accent);
    color: var(--color-accent-contrast);
    border-color: var(--color-accent);
  }

  .timeline-track {
    block-size: var(--space-4);
    color: var(--color-text-muted);
    background: var(--color-surface-raised);
  }

  .timeline-track .track-selected {
    color: var(--color-accent);
    /* A selected mark's stroke is a size like any other: named once with the other tokens so
       density and scale can move it, rather than a literal here. */
    stroke-width: var(--stroke-emphasis);
  }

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
