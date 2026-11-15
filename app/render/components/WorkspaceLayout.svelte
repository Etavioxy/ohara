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

  /**
   * Whether a subtree holds the focused region.
   *
   * The narrow-window composition shows one column, and which column that is
   * follows the reader's focus. The saved arrangement is untouched — the
   * collapse is a rendering rule, so widening the window brings the other column
   * back rather than making the reader restore it.
   */
  function holdsFocus(node: LayoutViewModel): boolean {
    return node.kind === "tabs" ? node.focused : holdsFocus(node.first) || holdsFocus(node.second);
  }
</script>

{#snippet region(node: LayoutViewModel)}
  {#if node.kind === "split"}
    {#if node.axis === "horizontal"}
      <div class="flex min-h-0 min-w-0 flex-1 gap-2">
        <div
          class="workspace-column flex min-h-0 min-w-0"
          class:hidden-narrow={!holdsFocus(node.first)}
          style={`flex:${node.ratio} 1 0`}
        >
          {@render region(node.first)}
        </div>
        <div
          class="workspace-column flex min-h-0 min-w-0"
          class:hidden-narrow={!holdsFocus(node.second)}
          style={`flex:${1 - node.ratio} 1 0`}
        >
          {@render region(node.second)}
        </div>
      </div>
    {:else}
      <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
        <div class="flex min-h-0 min-w-0" style={`flex:${node.ratio} 1 0`}>
          {@render region(node.first)}
        </div>
        <div class="flex min-h-0 min-w-0" style={`flex:${1 - node.ratio} 1 0`}>
          {@render region(node.second)}
        </div>
      </div>
    {/if}
  {:else}
    <section
      class="flex min-h-0 min-w-0 flex-1 flex-col rounded-md border"
      class:border-[var(--color-focus)]={node.focused}
      class:border-[var(--color-border)]={!node.focused}
      style="background: var(--color-surface)"
      aria-label={node.views.length === 0 ? "Empty region" : `Region with ${node.views.length} views`}
      onfocusin={() => onFocusGroup?.(node.id)}
    >
      <div class="flex items-center gap-1 border-b px-2 py-1" style="border-color: var(--color-border)">
        {#each node.views as view (view.viewId)}
          <div class="flex items-center">
            <button
              type="button"
              class="rounded-t px-2 py-1 text-[length:var(--text-sm)]"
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
            >
              <!--
                Drawn rather than written: a `×` set as text takes the body font's
                weight and baseline, so the control's size and alignment shift with
                the reader's font settings. The stroke is the icon.
              -->
              <svg aria-hidden="true" width="1em" height="1em" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>
          </div>
        {/each}
        <span class="ml-auto flex gap-1">
          <button
            type="button"
            class="px-1 text-[length:var(--text-sm)]"
            style="color: var(--color-text-muted)"
            aria-label="Split region to the right"
            onclick={() => onSplit?.(node.activeViewId ?? node.views[0]?.viewId ?? "", "split-right")}
          >
            <svg aria-hidden="true" width="1em" height="1em" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
              <rect x="2" y="3" width="12" height="10" rx="1" />
              <path d="M9 3v10" />
            </svg>
          </button>
          <button
            type="button"
            class="px-1 text-[length:var(--text-sm)]"
            style="color: var(--color-text-muted)"
            aria-label="Split region downward"
            onclick={() => onSplit?.(node.activeViewId ?? node.views[0]?.viewId ?? "", "split-down")}
          >
            <svg aria-hidden="true" width="1em" height="1em" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
              <rect x="2" y="3" width="12" height="10" rx="1" />
              <path d="M2 9h12" />
            </svg>
          </button>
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
