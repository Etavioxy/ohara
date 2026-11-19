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
    onNavigateView?: (viewId: string, direction: "back" | "forward") => void;
  }

  let { layout, content, onSelectView, onCloseView, onSplit, onFocusGroup, onNavigateView }: Props = $props();

  function activeOf(views: ViewViewModel[], activeViewId: string | undefined): ViewViewModel | undefined {
    return views.find((view) => view.viewId === activeViewId) ?? views[0];
  }

  /**
   * Moves focus along the strip, which is how a reader reaches the other tabs.
   *
   * The region is one tab stop, so a reader who tabs into it lands on the active tab
   * and reaches the rest with the arrow keys the `tablist` pattern defines.
   */
  function moveFocus(node: HTMLElement, delta: number): void {
    const tabs = [...node.querySelectorAll<HTMLElement>('[role="tab"]')];
    if (tabs.length === 0) return;
    const current = tabs.findIndex((tab) => tab === document.activeElement);
    const next = tabs[(Math.max(current, 0) + delta + tabs.length) % tabs.length]!;
    next.focus();
  }
</script>

<!--
  `folds` is the product rule rather than a tree position: this branch is the one
  that disappears when the window is narrow, and it is the second branch of the
  window's own split because that is where the default composition puts the
  documents column.
-->
{#snippet region(node: LayoutViewModel, folds: boolean)}
  {#if node.kind === "split"}
    {#if node.axis === "horizontal"}
      <div class="flex min-h-0 min-w-0 flex-1 gap-2">
        <div class="flex min-h-0 min-w-0" style={`flex:${node.ratio} 1 0`}>
          {@render region(node.first, false)}
        </div>
        <!--
          The default composition's documents column is the one that folds away
          when the window narrows. That column is the second branch of the window's
          own split, and only that one: a column the reader creates with Split to
          the right is nested inside the focused region, so it never folds,
          and narrowing the window does not take away a column the reader asked
          for. `docs/app-experience.md` §Default composition names the side rather
          than the reader's focus for the same reason: focusing the documents
          column must not hide the execution column the contract keeps.
        -->
        <div
          class="flex min-h-0 min-w-0"
          class:max-lg:hidden={folds}
          style={`flex:${1 - node.ratio} 1 0`}
        >
          {@render region(node.second, false)}
        </div>
      </div>
    {:else}
      <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
        <div class="flex min-h-0 min-w-0" style={`flex:${node.ratio} 1 0`}>
          {@render region(node.first, false)}
        </div>
        <div class="flex min-h-0 min-w-0" style={`flex:${1 - node.ratio} 1 0`}>
          {@render region(node.second, false)}
        </div>
      </div>
    {/if}
  {:else}
    {@const activeView = activeOf(node.views, node.activeViewId)}
    <section
      class="flex min-h-0 min-w-0 flex-1 flex-col rounded-md border"
      class:border-[var(--color-focus)]={node.focused}
      class:border-[var(--color-border)]={!node.focused}
      style="background: var(--color-surface)"
      aria-label={node.views.length === 0 ? "Empty region" : `Region with ${node.views.length} views`}
      data-region
      onfocusin={() => onFocusGroup?.(node.id)}
    >
      <div
        class="flex items-center gap-1 border-b px-2 py-1"
        style="border-color: var(--color-border)"
        role="tablist"
        aria-label={`Tabs in ${node.id}`}
        // The strip is the region's single tab stop: focus lands on the active tab,
        // and the arrows move inside. `-1` keeps the container itself out of the order.
        tabindex={-1}
        onkeydown={(event) => {
          if (event.key === "ArrowRight") { event.preventDefault(); moveFocus(event.currentTarget, 1); }
          if (event.key === "ArrowLeft") { event.preventDefault(); moveFocus(event.currentTarget, -1); }
        }}
      >
        {#each node.views as view (view.viewId)}
          <div class="flex items-center">
            <button
              type="button"
              class="rounded-t px-2 py-1 text-[length:var(--text-sm)]"
              role="tab"
              aria-selected={view.viewId === node.activeViewId}
              aria-current={view.viewId === node.activeViewId ? "page" : undefined}
              tabindex={view.viewId === (node.activeViewId ?? node.views[0]?.viewId) ? 0 : -1}
              onclick={() => onSelectView?.(view.viewId)}
            >
              {view.title}{#if view.unavailable}<span aria-hidden="true"> ·</span>{/if}
            </button>
            <button
              type="button"
              class="px-1 text-[length:var(--text-sm)]"
              style="color: var(--color-text-muted)"
              aria-label={`Close ${view.title}`}
              tabindex={-1}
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
            data-action="split-right"
            tabindex={-1}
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
            data-action="split-down"
            tabindex={-1}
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
        {#if activeView?.navigation && onNavigateView}
          <nav aria-label="Tab history" class="mb-2 flex gap-2">
            <button type="button" class="rounded-md border px-2 py-1 text-[length:var(--text-sm)] disabled:opacity-50"
              disabled={!activeView.navigation.back} onclick={() => onNavigateView?.(activeView.viewId, "back")}>Back</button>
            <button type="button" class="rounded-md border px-2 py-1 text-[length:var(--text-sm)] disabled:opacity-50"
              disabled={!activeView.navigation.forward} onclick={() => onNavigateView?.(activeView.viewId, "forward")}>Forward</button>
          </nav>
        {/if}
        {#if activeView?.unavailable}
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

{@render region(layout, true)}
