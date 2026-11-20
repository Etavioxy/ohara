<script lang="ts">
  import type { MemoryComparisonViewModel, MemoryDocumentViewModel } from "../../link/view-model.ts";
  import MarkdownReader from "./MarkdownReader.svelte";

  interface Props {
    viewId: string;
    reference?: string;
    revision?: string;
    document?: MemoryDocumentViewModel;
    onSearchMemory: () => void;
    onOpenLink?: (target: NonNullable<NonNullable<MemoryDocumentViewModel["links"]>[number]["target"]>) => void;
    /**
     * The revisions the reader picked, in the order they picked them.
     *
     * Held by the page because `docs/views/memory-workspace.md` §Page contract puts `mode` and
     * `diffBase` in `viewState`: a comparison is what the view is showing, not a transient widget
     * state, so a restored page has to reopen on it.
     */
    selectedRevisions?: readonly string[];
    onToggleRevision?: (revision: string) => void;
    /** The comparison the page computed, or why it could not. */
    comparison?: MemoryComparisonViewModel;
  }
  let {
    viewId, reference, revision, document, onSearchMemory, onOpenLink, onToggleRevision,
    selectedRevisions = [], comparison,
  }: Props = $props();
  let direction = $state<"outgoing" | "incoming">("outgoing");
  const visibleLinks = $derived(document?.links?.filter((link) => link.direction === direction));
</script>

<article aria-label="Memory workspace">
  <header>
    <h2>Memory</h2>
    <p>Read published documents and inspect their links and revision history.</p>
    <button type="button" onclick={onSearchMemory}>Search Memory</button>
  </header>
  {#if document}
    <section class="memory-section" aria-label="Published document">
      <h3>{document.title}</h3>
      <p>Revision <bdi>{document.revision}</bdi></p>
      {#if document.markdown.length > 0}<MarkdownReader idPrefix={viewId} text={document.markdown} />
      {:else}<p>The published document contains no text.</p>{/if}
    </section>
    <section class="memory-section" aria-label="Document links">
      <h3>Links</h3>
      <button type="button" aria-pressed={direction === "outgoing"} onclick={() => direction = "outgoing"}>Outgoing</button>
      <button type="button" aria-pressed={direction === "incoming"} onclick={() => direction = "incoming"}>Incoming</button>
      {#if visibleLinks === undefined}<p>Links are unavailable.</p>
      {:else if visibleLinks.length === 0}<p>No readable {direction} links.</p>
      {:else}
        <ul>{#each visibleLinks as link}
          <li>{#if link.target && onOpenLink}
            <button type="button" onclick={() => link.target && onOpenLink?.(link.target)}>{link.label}</button>
          {:else}{link.label}{#if !link.target} · Unavailable{/if}{/if}</li>
        {/each}</ul>
      {/if}
    </section>
    <section class="memory-section" aria-label="Document history">
      <h3>Published revisions</h3>
      {#if document.revisions === undefined}<p>Revision history is unavailable.</p>
      {:else}
        <!--
          `docs/views/memory-workspace.md` §Revisions and diff: "Selecting two revisions opens a
          diff." Two selections are kept in the order the reader picked them, so the first is the
          base and the second the target: a comparison has a direction, and guessing it from the
          revision order would make "before" and "after" mean the list order rather than the
          reader's choice.
        -->
        <p class="hint">
          {#if selectedRevisions.length === 0}Select two revisions to compare them.
          {:else if selectedRevisions.length === 1}One revision selected; choose a second.
          {:else}Comparing {selectedRevisions[0]} → {selectedRevisions[1]}.{/if}
        </p>
        <ul>{#each document.revisions as entry (entry.revision)}
          <li>
            <!-- A pressed toggle is the selection; the list item carries no state of its own. -->
            <button type="button" aria-pressed={selectedRevisions.includes(entry.revision)}
              onclick={() => onToggleRevision?.(entry.revision)}>
              {entry.revision}
            </button>
            · <time datetime={entry.recordedAt}>{entry.recordedAt}</time>
          </li>
        {:else}<li>No readable revisions.</li>{/each}</ul>
      {/if}
    </section>
    {#if comparison}
      <section class="memory-section" aria-label="Revision comparison">
        <h3>Comparison</h3>
        {#if comparison.kind === "refused"}
          <!--
            A refusal is not an empty diff: the three reasons ask different things of the reader, so
            the message names which one it is rather than saying the comparison found nothing.
          -->
          <p role="status">{comparison.detail}</p>
        {:else}
          <p class="hint">{comparison.base.revision} → {comparison.target.revision}</p>
          <ol class="diff">
            {#each comparison.lines as line, index (index)}
              <li class:added={line.kind === "added"} class:removed={line.kind === "removed"}>
                <span class="diff-position">
                  {#if line.kind !== "added"}{line.before}{/if}
                  {#if line.kind === "unchanged"}·{/if}
                  {#if line.kind !== "removed"}{line.after}{/if}
                </span>
                <span class="diff-marker" aria-hidden="true">{line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " "}</span>
                <span class="diff-text">{line.text}</span>
                <span class="visually-hidden">{line.kind}</span>
              </li>
            {/each}
          </ol>
        {/if}
      </section>
    {/if}
  {:else if reference}
    <section class="memory-section" aria-label="Unavailable document">
      <h3>Document unavailable</h3>
      <p><bdi>{reference}</bdi>{#if revision} · revision <bdi>{revision}</bdi>{/if}</p>
      <p role="status">This view cannot read the selected publication.</p>
    </section>
  {:else}
    <section class="memory-section" aria-label="Published documents">
      <h3>Published documents</h3>
      <p>The document list is unavailable. Use search to find indexed Memory documents.</p>
    </section>
  {/if}
</article>

<style>
  h2 { font-size: var(--text-xl); font-weight: 600; }
  h3 { font-size: var(--text-lg); font-weight: 600; }
  p { color: var(--color-text-muted); overflow-wrap: anywhere; }
  button { border: 1px solid var(--color-border-strong); border-radius: var(--radius-sm); padding-inline: var(--space-2); margin-block: var(--space-1); }
  button[aria-pressed="true"] { background: var(--color-accent); color: var(--color-accent-contrast); }
  .memory-section { border-block-start: 1px solid var(--color-border); padding-block: var(--space-3); margin-block-start: var(--space-2); }
  ul { padding-block-start: var(--space-2); }
  li { overflow-wrap: anywhere; }
  .hint { font-size: var(--text-sm); }
  .diff {
    display: grid;
    gap: var(--space-1);
    padding-block-start: var(--space-2);
    font-family: var(--font-mono);
    font-size: var(--text-sm);
  }
  .diff li { display: grid; grid-template-columns: auto 1ch 1fr; gap: var(--space-2); align-items: baseline; }
  /*
    Added and removed are distinguished by the marker and by the hidden word, not by colour alone:
    `docs/app-design-system.md` §Status requires a label and a shape beside the colour.
  */
  .diff .added { background: color-mix(in srgb, var(--color-success) 12%, transparent); }
  .diff .removed { background: color-mix(in srgb, var(--color-danger) 12%, transparent); }
  .diff-position { color: var(--color-text-muted); font-variant-numeric: tabular-nums; }
  .diff-marker { color: var(--color-text-muted); }
  .diff-text { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
