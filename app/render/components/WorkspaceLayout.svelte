<script lang="ts">
  /**
   * Renders one region of the saved arrangement.
   *
   * A split renders two regions; a tabs node renders its tab strip and the
   * active view. The component receives a resolved layout and emits intents; it
   * never reads a socket, a store or a cursor. View content arrives as a snippet
   * so this component does not know what any view kind renders.
   */
  import type { LayoutViewModel, ViewViewModel } from "../../link/view-model.ts";
  import type { Snippet } from "svelte";

  interface Props {
    layout: LayoutViewModel;
    content: Snippet<[ViewViewModel | undefined]>;
    onSelectView?: (viewId: string) => void;
    onCloseView?: (viewId: string) => void;
    onSplit?: (viewId: string, placement: "split-right" | "split-down") => void;
    onFocusGroup?: (groupId: string) => void;
  }

  let { layout, content, onSelectView, onCloseView, onSplit, onFocusGroup }: Props = $props();

  function activeOf(views: ViewViewModel[], activeViewId: string | undefined): ViewViewModel | undefined {
    return views.find((view) => view.viewId === activeViewId) ?? views[0];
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
        {#each node.views as view (view.viewId)}
          <div class="flex items-center">
            <button
              type="button"
              class="rounded-t px-2 py-1 text-[length:var(--text-sm)]"
              style={view.viewId === node.activeViewId
                ? "background: var(--color-surface-raised); color: var(--color-text)"
                : "color: var(--color-text-muted)"}
              aria-current={view.viewId === node.activeViewId ? "page" : undefined}
              onclick={() => onSelectView?.(view.viewId)}
            >
              {view.title}{#if view.unavailable}<span aria-hidden="true"> ·</span>{/if}
            </button>
            <button
              type="button"
              class="px-1 text-[length:var(--text-sm)]"
              style="color: var(--color-text-muted)"
              aria-label={`Close ${view.title}`}
              onclick={() => onCloseView?.(view.viewId)}
            >×</button>
          </div>
        {/each}
        <span class="ml-auto flex gap-1">
          <button
            type="button"
            class="px-1 text-[length:var(--text-sm)]"
            style="color: var(--color-text-muted)"
            aria-label="Split region to the right"
            onclick={() => onSplit?.(node.activeViewId ?? node.views[0]?.viewId ?? "", "split-right")}
          >⇥</button>
          <button
            type="button"
            class="px-1 text-[length:var(--text-sm)]"
            style="color: var(--color-text-muted)"
            aria-label="Split region downward"
            onclick={() => onSplit?.(node.activeViewId ?? node.views[0]?.viewId ?? "", "split-down")}
          >⇩</button>
        </span>
      </div>
      <div class="min-h-0 flex-1 overflow-auto p-3">
        {#if activeOf(node.views, node.activeViewId)?.unavailable}
          <p class="text-[length:var(--text-sm)]" style="color: var(--color-warning)">
            This view could not be restored. Its saved target is kept.
          </p>
        {:else}
          {@render content(activeOf(node.views, node.activeViewId))}
        {/if}
      </div>
    </section>
  {/if}
{/snippet}

{@render region(layout)}
