<script lang="ts">
  /**
   * Renders one region of the saved arrangement.
   *
   * A split renders two regions; a tabs node renders its tab strip and the
   * active page. The component receives a resolved layout and emits intents; it
   * never reads a socket, a store or a cursor. Page content arrives as a snippet
   * so this component does not know what any page kind renders.
   */
  import type { LayoutViewModel, PageViewModel } from "../../link/view-model.ts";
  import type { Snippet } from "svelte";

  interface Props {
    layout: LayoutViewModel;
    content: Snippet<[PageViewModel | undefined]>;
    onSelectPage?: (pageId: string) => void;
    onClosePage?: (pageId: string) => void;
    onSplit?: (pageId: string, placement: "split-right" | "split-down") => void;
    onFocusGroup?: (groupId: string) => void;
  }

  let { layout, content, onSelectPage, onClosePage, onSplit, onFocusGroup }: Props = $props();

  function activeOf(pages: PageViewModel[], activePageId: string | undefined): PageViewModel | undefined {
    return pages.find((page) => page.pageId === activePageId) ?? pages[0];
  }
</script>

{#snippet region(node: LayoutViewModel)}
  {#if node.kind === "split"}
    <div class="flex min-h-0 min-w-0 flex-1 gap-2" class:flex-col={node.axis === "vertical"}>
      <div class="flex min-h-0 min-w-0" style={`flex:${node.ratio} 1 0`}>
        {@render region(node.first)}
      </div>
      <div class="flex min-h-0 min-w-0" style={`flex:${1 - node.ratio} 1 0`}>
        {@render region(node.second)}
      </div>
    </div>
  {:else}
    <section
      class="flex min-h-0 min-w-0 flex-1 flex-col rounded-md border"
      class:border-[var(--color-focus)]={node.focused}
      class:border-[var(--color-border)]={!node.focused}
      style="background: var(--color-surface)"
      aria-label={`Region ${node.id}`}
      onfocusin={() => onFocusGroup?.(node.id)}
    >
      <div class="flex items-center gap-1 border-b px-2 py-1" style="border-color: var(--color-border)">
        {#each node.pages as page (page.pageId)}
          <div class="flex items-center">
            <button
              type="button"
              class="rounded-t px-2 py-1 text-[length:var(--text-sm)]"
              style={page.pageId === node.activePageId
                ? "background: var(--color-surface-raised); color: var(--color-text)"
                : "color: var(--color-text-muted)"}
              aria-current={page.pageId === node.activePageId ? "page" : undefined}
              onclick={() => onSelectPage?.(page.pageId)}
            >
              {page.title}{#if page.unavailable}<span aria-hidden="true"> ·</span>{/if}
            </button>
            <button
              type="button"
              class="px-1 text-[length:var(--text-sm)]"
              style="color: var(--color-text-muted)"
              aria-label={`Close ${page.title}`}
              onclick={() => onClosePage?.(page.pageId)}
            >×</button>
          </div>
        {/each}
        <span class="ml-auto flex gap-1">
          <button
            type="button"
            class="px-1 text-[length:var(--text-sm)]"
            style="color: var(--color-text-muted)"
            aria-label="Split region to the right"
            onclick={() => onSplit?.(node.activePageId ?? node.pages[0]?.pageId ?? "", "split-right")}
          >⇥</button>
          <button
            type="button"
            class="px-1 text-[length:var(--text-sm)]"
            style="color: var(--color-text-muted)"
            aria-label="Split region downward"
            onclick={() => onSplit?.(node.activePageId ?? node.pages[0]?.pageId ?? "", "split-down")}
          >⇩</button>
        </span>
      </div>
      <div class="min-h-0 flex-1 overflow-auto p-3">
        {#if activeOf(node.pages, node.activePageId)?.unavailable}
          <p class="text-[length:var(--text-sm)]" style="color: var(--color-warning)">
            This page could not be restored. Its saved target is kept.
          </p>
        {:else}
          {@render content(activeOf(node.pages, node.activePageId))}
        {/if}
      </div>
    </section>
  {/if}
{/snippet}

{@render region(layout)}
