<script lang="ts">
  import type { MemoryDocumentViewModel } from "../../link/view-model.ts";
  import MarkdownReader from "./MarkdownReader.svelte";

  interface Props {
    viewId: string;
    reference?: string;
    revision?: string;
    document?: MemoryDocumentViewModel;
    onSearchMemory: () => void;
    onOpenLink?: (target: NonNullable<NonNullable<MemoryDocumentViewModel["links"]>[number]["target"]>) => void;
    onOpenRevision?: (revision: string) => void;
  }
  let { viewId, reference, revision, document, onSearchMemory, onOpenLink, onOpenRevision }: Props = $props();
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
        <ul>{#each document.revisions as entry (entry.revision)}
          <li>{#if onOpenRevision}
            <button type="button" onclick={() => onOpenRevision?.(entry.revision)}>{entry.revision}</button>
          {:else}<bdi>{entry.revision}</bdi>{/if}
          · <time datetime={entry.recordedAt}>{entry.recordedAt}</time></li>
        {:else}<li>No readable revisions.</li>{/each}</ul>
      {/if}
    </section>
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
</style>
