<script lang="ts">
  import type { ProbeReportViewModel } from "../../link/view-model.ts";

  interface Props {
    revision: string;
    model?: ProbeReportViewModel;
    onRead?: (() => void) | undefined;
  }
  let { revision, model, onRead }: Props = $props();
</script>

<section aria-label="Selected Probe revision">
  <header>
    <h3>Probe report</h3>
    <p>Revision <bdi>{revision}</bdi></p>
  </header>
  {#if model?.kind === "ready"}
    {#if model.body.length > 0}
      <p class="report-body">{model.body}</p>
    {:else}
      <p>The published report contains no text.</p>
    {/if}
  {:else if model?.kind === "loading"}
    <p role="status">Reading the selected revision…</p>
  {:else}
    {#if model?.kind === "unavailable"}<p role="status">The selected revision could not be read.</p>{/if}
    {#if onRead}
      <button type="button" onclick={onRead}>{model?.kind === "unavailable" ? "Retry revision" : "Read report"}</button>
    {:else}
      <p>Report reading is unavailable in this view.</p>
    {/if}
  {/if}
  <dl class="report-metadata">
    <div><dt>Applicability and sources</dt><dd>Not available from the report body.</dd></div>
    <div><dt>Reuse</dt><dd>Adoption relationships are unavailable.</dd></div>
    <div><dt>Revision history</dt><dd>Earlier revisions are unavailable in this view.</dd></div>
  </dl>
</section>

<style>
  h3 { font-size: var(--text-lg); font-weight: 600; }
  p, dd { color: var(--color-text-muted); overflow-wrap: anywhere; }
  button { border: 1px solid var(--color-border-strong); border-radius: var(--radius-sm); padding-inline: var(--space-2); }
  .report-body {
    margin-block: var(--space-3);
    color: var(--color-text);
    font-family: var(--font-reading); max-inline-size: var(--measure-reading);
    white-space: pre-wrap;
  }
  .report-metadata { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-4); margin-block-start: var(--space-3); }
  dt { font-weight: 600; }
</style>
