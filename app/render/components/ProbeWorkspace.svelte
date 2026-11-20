<script lang="ts">
  import { currentProbeMonth, shiftProbeMonth, type ProbeCalendarMetric } from "../../link/view-model.ts";
  import type { TagSelection } from "../../link/view-model.ts";
  import ProbeCalendar from "./ProbeCalendar.svelte";
  import ProbeReport from "./ProbeReport.svelte";
  import ProbeReuseMatrix from "./ProbeReuseMatrix.svelte";
  import TagSelectionControl from "./TagSelection.svelte";
  import ProbeCardList from "./ProbeCardList.svelte";

  interface Props {
    revision?: string;
    onSearchProbes: () => void;
    /**
     * The live tag filter of this page.
     *
     * Passed in because `docs/views/probe-workspace.md` §Tag selection state makes the
     * component's state part of the page's `viewState` rather than a store of its own: the
     * page owns it, and a restored page reopens with the same selection.
     */
    tagFilter?: TagSelection;
    onTagFilter?: (next: TagSelection) => void;
    /**
     * The query text and open state the page saved.
     *
     * `docs/views/probe-workspace.md` §Tag selection state makes these part of the page's
     * `viewState` too, so a restored page reopens with the same query and the same open list —
     * restoring only the chips would lose half of what the section says is kept.
     */
    tagQueryState?: { query: string; open: boolean };
    onTagQueryState?: (state: { query: string; open: boolean }) => void;
    /**
     * The rest of the page's saved state: the calendar and the selection.
     *
     * Read once when the page mounts, which is what "a restored page shows the same days it showed
     * before" means — following it afterwards would fight the reader's own navigation.
     */
    viewState?: { calendar?: { month: string; timeZone: string; metric: ProbeCalendarMetric } };
    /** Reports a calendar change so the page can record it. */
    onCalendar?: (calendar: { month: string; timeZone: string; metric: ProbeCalendarMetric }) => void;
  }
  let { revision, onSearchProbes, tagFilter, onTagFilter, tagQueryState, onTagQueryState, viewState, onCalendar }: Props = $props();
  /**
   * The calendar's state, seeded from the page's saved one.
   *
   * `docs/views/probe-workspace.md` §Page contract puts `calendar.{month,timeZone,metric}` and
   * `selectedProbe` in `viewState`, and says the time zone "is recorded explicitly rather than
   * inferred at render time, so a restored page shows the same days it showed before." A resolved
   * zone would re-bucket every event on the next load for a reader who travelled.
   */
  // svelte-ignore state_referenced_locally
  const savedCalendar = viewState?.calendar;
  const timeZone = savedCalendar?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  // svelte-ignore state_referenced_locally
  let month = $state(savedCalendar?.month ?? currentProbeMonth(new Date(), timeZone));
  // svelte-ignore state_referenced_locally
  let metric = $state<ProbeCalendarMetric>(savedCalendar?.metric ?? "published");
  let day = $state<string>();
  const dayLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeZone: "UTC" });
</script>

<article class="probe-view" aria-label="Probe workspace">
  <header>
    <h2>Probes</h2>
    <p>Browse retained analysis by publication, reading, or adoption.</p>
  </header>
  {#if revision !== undefined}
    <div class="probe-section"><ProbeReport {revision} /></div>
  {/if}
  {#if tagFilter && onTagFilter}
    <!--
      Above the calendar, because the filter narrows what the calendar and the list count:
      a reader who filters expects the counts below to follow, and a control placed after
      them would look like a search over results already shown.
    -->
    <div class="probe-section">
      <!--
        The candidate seam is required by the contract, so it is passed rather than left to a
        fallback. The host in this build serves no tag query, so the resolver reports that as an
        empty candidate list — the same answer as "no readable tag carries this text", and the
        control still lets the reader commit a key they type. A resolver that threw would clear the
        list on every keystroke instead.
      -->
      <TagSelectionControl
        value={tagFilter}
        search={() => Promise.resolve([])}
        onChange={(next) => onTagFilter(next)}
        initialQuery={tagQueryState?.query ?? ""}
        initialOpen={tagQueryState?.open ?? false}
        onQueryState={(state) => onTagQueryState?.(state)}
      />
    </div>
  {/if}
  <div class="probe-section">
    <ProbeCalendar {month} {timeZone} {metric} selectedDay={day}
      onMonth={(delta) => {
        month = shiftProbeMonth(month, delta);
        day = undefined;
        // `docs/views/probe-workspace.md` §Page contract keeps the month in `viewState`, so a
        // month the reader moved to has to be written back or reopening resets it.
        onCalendar?.({ month, timeZone, metric });
      }}
      onMetric={(next) => {
        metric = next;
        onCalendar?.({ month, timeZone, metric });
      }}
      onDay={(next) => day = next === day ? undefined : next} />
  </div>
  <section class="probe-section" aria-label="Probe revisions">
    <h3>{day ? dayLabel.format(new Date(`${day}T00:00:00Z`)) : "Probe revisions"}</h3>
    <!--
      The list reports why it has no rows. This host serves no feed of retained Probes, so the
      reason names that capability rather than showing an empty list, which would read as a
      corpus with nothing in it.
    -->
    <ProbeCardList
      rows={undefined}
      unavailableReason="This host does not list retained Probes yet. Search can still find indexed Probe records separately from this calendar."
      {tagFilter}
    />
    <button class="search-probes" type="button" onclick={onSearchProbes}>Search Probes</button>
  </section>
  <details class="probe-section">
    <summary>Reuse matrix</summary>
    <ProbeReuseMatrix />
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
