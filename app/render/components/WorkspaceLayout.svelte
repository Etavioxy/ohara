<script lang="ts">
  /**
   * Renders one region of the saved arrangement.
   *
   * A split renders two regions; a tabs node renders its tab strip and the
   * active view. The component receives a resolved layout and emits intents; it
   * never reads a socket, a store or a cursor. View content arrives as a snippet
   * so this component does not know what any view kind renders.
   */
  import { tabRegions, type LayoutViewModel, type ViewViewModel } from "../../link/view-model.ts";
  import { tick, type Snippet } from "svelte";

  interface Props {
    layout: LayoutViewModel;
    content: Snippet<[ViewViewModel | undefined]>;
    onSelectView?: (viewId: string) => void;
    onCloseView?: (viewId: string) => void;
    onSplit?: (viewId: string, placement: "split-right" | "split-down") => void;
    onFocusGroup?: (groupId: string) => void;
    onNavigateView?: (viewId: string, direction: "back" | "forward") => void;
    onPinTab: (viewId: string, pinned: boolean) => void;
    onDuplicateTab: (viewId: string) => void;
    onMoveTab: (viewId: string, groupId: string, index: number) => void;
    onCloseTabs: (groupId: string, mode: "others" | "unpinned", keepViewId?: string) => void;
    onReopenTab: () => void;
    /**
     * Tries to resolve an unavailable view's target again.
     *
     * Separate from opening it: the view identity and its saved target stay, and only the
     * resolution is retried, so a success shows the content in the tab the reader
     * already has rather than in a second one.
     */
    onRetryView?: (viewId: string) => void;
    /**
     * Goes to whatever the unavailable view's reference names that is still reachable.
     *
     * Absent when the caller cannot name one, so the control is not offered where it
     * would do nothing.
     */
    onOpenViewSource?: (viewId: string) => void;
    /**
     * Which column a narrow window is showing.
     *
     * `documents` shows the folded default column in place of the primary one.
     * It moves no tab: widening the window shows both again with their reading
     * state intact.
     */
    narrowColumn?: "primary" | "documents";
  }

  let {
    layout, content, onSelectView, onCloseView, onSplit, onFocusGroup, onNavigateView,
    onPinTab, onDuplicateTab, onMoveTab, onCloseTabs, onReopenTab, narrowColumn = "primary",
    onRetryView, onOpenViewSource,
  }: Props = $props();

  const regions = $derived(tabRegions(layout));
  /**
   * The groups a narrow window is not currently showing.
   *
   * The layout decides which column a narrow window is on, so the hidden set is
   * read from that one state rather than from a CSS breakpoint: a menu that
   * offered a hidden column as a destination would move a tab somewhere the
   * reader cannot see it, and the breakpoint and the switch could disagree.
   */
  const foldedRegions = $derived(new Set(layout.kind === "split" && layout.foldSecondOnNarrow
    ? tabRegions(narrowColumn === "documents" ? layout.first : layout.second).map((group) => group.id) : []));
  type TabRegion = Extract<LayoutViewModel, { kind: "tabs" }>;
  type TabDropPreview = { groupId: string; index: number; anchor?: string; side: "before" | "after" | "end"; label: string };
  let maximizedGroupId = $state<string>();
  const maximizedGroup = $derived(regions.find((group) => group.id === maximizedGroupId && group.focused));

  // A command can target a different region. Show that region again rather than
  // leaving the keyboard or a newly opened view in a hidden branch.
  $effect(() => {
    if (maximizedGroupId !== undefined && maximizedGroup === undefined) maximizedGroupId = undefined;
  });

  function hiddenByMaximize(branch: LayoutViewModel): boolean {
    return maximizedGroup !== undefined && !tabRegions(branch).some((group) => group.id === maximizedGroup.id);
  }

  let draggedTab = $state<string>();
  let dropPreview = $state<TabDropPreview>();

  function startTabDrag(event: DragEvent, viewId: string): void {
    if (!event.dataTransfer) return;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-ohara-workspace-tab", viewId);
    draggedTab = viewId;
  }

  function clearTabDrag(): void {
    draggedTab = undefined;
    dropPreview = undefined;
  }

  function previewTabDrop(event: DragEvent, region: TabRegion): TabDropPreview | undefined {
    if (!draggedTab || !event.dataTransfer) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const item = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-tab-item]") : null;
    const anchorIndex = region.views.findIndex((view) => view.viewId === item?.dataset.tabItem);
    const bounds = item?.getBoundingClientRect();
    const side = anchorIndex < 0 || !bounds ? "end" : event.clientX < (bounds.left + bounds.right) / 2 ? "before" : "after";
    const anchor = region.views[anchorIndex];
    const insertion = side === "end" ? region.views.length : anchorIndex + (side === "after" ? 1 : 0);
    const sourceIndex = region.views.findIndex((view) => view.viewId === draggedTab);
    const index = insertion - (sourceIndex >= 0 && sourceIndex < insertion ? 1 : 0);
    const regionName = `Region ${regions.findIndex((candidate) => candidate.id === region.id) + 1}`;
    const label = side === "end" ? `${regionName} · End of tabs` : `${regionName} · ${side === "before" ? "Before" : "After"} ${anchor?.title}`;
    return { groupId: region.id, index, ...(anchor ? { anchor: anchor.viewId } : {}), side, label };
  }

  function dropTab(event: DragEvent, region: TabRegion): void {
    const destination = previewTabDrop(event, region);
    const viewId = draggedTab;
    clearTabDrag();
    if (destination && viewId && region.views.findIndex((view) => view.viewId === viewId) !== destination.index) {
      void moveTab(viewId, destination.groupId, destination.index);
    }
  }

  async function moveTab(viewId: string, groupId: string, index: number): Promise<void> {
    onMoveTab(viewId, groupId, index);
    await tick();
    const movedTab = [...document.querySelectorAll<HTMLButtonElement>("[data-workspace-tab]")]
      .find((tab) => tab.dataset.workspaceTab === viewId);
    if (movedTab?.getClientRects().length) movedTab.focus();
  }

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

{#snippet region(node: LayoutViewModel)}
  {#if node.kind === "split"}
    {@const folds = node.foldSecondOnNarrow === true}
    {@const foldHiddenSecond = folds && narrowColumn !== "documents"}
    {@const foldHiddenFirst = folds && narrowColumn === "documents"}
    <div class="flex min-h-0 min-w-0 flex-1 gap-2" class:flex-col={node.axis === "vertical"}>
      <div class={["flex min-h-0 min-w-0", foldHiddenFirst ? "max-lg:hidden" : ""]}
        class:layout-hidden={hiddenByMaximize(node.first)}
        style={`flex:${node.ratio} 1 0`}>
        {@render region(node.first)}
      </div>
      <div
        class={["flex min-h-0 min-w-0", foldHiddenSecond ? "max-lg:hidden" : ""]}
        class:layout-hidden={hiddenByMaximize(node.second)}
        style={`flex:${1 - node.ratio} 1 0`}
      >
        {@render region(node.second)}
      </div>
    </div>
  {:else}
    {@const activeView = activeOf(node.views, node.activeViewId)}
    {@const activeIndex = node.views.findIndex((view) => view === activeView)}
    {@const regionLabel = `Region ${regions.findIndex((region) => region.id === node.id) + 1}`}
    <section
      class="flex min-h-0 min-w-0 flex-1 flex-col rounded-md border"
      class:border-[var(--color-focus)]={node.focused}
      class:border-[var(--color-border)]={!node.focused}
      style="background: var(--color-surface)"
      aria-label={node.views.length === 0 ? `${regionLabel}, empty` : regionLabel}
      data-region
      onfocusin={() => onFocusGroup?.(node.id)}
    >
      <div
        class="flex shrink-0 items-center gap-1 overflow-x-auto border-b px-2 py-1"
        style="border-color: var(--color-border)"
        role="tablist"
        aria-label={`Tabs in ${node.id}`}
        // The strip is the region's single tab stop: focus lands on the active tab,
        // and the arrows move inside. `-1` keeps the container itself out of the order.
        tabindex={-1}
        class:tab-drop-end={dropPreview?.groupId === node.id && dropPreview.side === "end"}
        ondragover={(event) => { dropPreview = previewTabDrop(event, node); }}
        ondragleave={(event) => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
            if (dropPreview?.groupId === node.id) dropPreview = undefined;
          }
        }}
        ondrop={(event) => dropTab(event, node)}
        onkeydown={(event) => {
          if (event.key === "ArrowRight") { event.preventDefault(); moveFocus(event.currentTarget, 1); }
          if (event.key === "ArrowLeft") { event.preventDefault(); moveFocus(event.currentTarget, -1); }
        }}
      >
        {#each node.views as view (view.viewId)}
          <div class="flex shrink-0 items-center" data-tab-item={view.viewId}
            data-drop-side={dropPreview?.groupId === node.id && dropPreview.anchor === view.viewId ? dropPreview.side : undefined}>
            <button
              type="button"
              class="rounded-t px-2 py-1 text-[length:var(--text-sm)]"
              role="tab"
              draggable="true"
              ondragstart={(event) => startTabDrag(event, view.viewId)}
              ondragend={clearTabDrag}
              data-workspace-tab={view.viewId}
              aria-selected={view.viewId === node.activeViewId}
              aria-current={view.viewId === node.activeViewId ? "page" : undefined}
              tabindex={view.viewId === (node.activeViewId ?? node.views[0]?.viewId) ? 0 : -1}
              onclick={() => onSelectView?.(view.viewId)}
            >
              {view.title}{#if view.pinned} <span class="tab-pin">Pinned</span>{/if}{#if view.unavailable}<span aria-hidden="true"> ·</span>{/if}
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
      {#if dropPreview?.groupId === node.id}
        <p class="tab-drop-label">{dropPreview.label}</p>
      {/if}
      <details class="tab-actions">
        <summary aria-label={`${regionLabel} tab actions for ${activeView?.title ?? "empty region"}`}>Tab actions <span class="tab-pin">· {regionLabel}</span></summary>
        <div class="tab-action-list">
          {#if regions.length > 1}
            <button type="button" onclick={() => {
              onFocusGroup?.(node.id);
              maximizedGroupId = maximizedGroup?.id === node.id ? undefined : node.id;
            }}>{maximizedGroup?.id === node.id ? "Restore split layout" : "Maximize region"}</button>
          {/if}
          {#if activeView}
            <button type="button" onclick={() => onPinTab(activeView.viewId, !activeView.pinned)}>{activeView.pinned ? "Unpin tab" : "Pin tab"}</button>
            <button type="button" onclick={() => onDuplicateTab(activeView.viewId)}>Duplicate tab</button>
            <button type="button" disabled={activeIndex <= 0} onclick={() => void moveTab(activeView.viewId, node.id, activeIndex - 1)}>Move earlier</button>
            <button type="button" disabled={activeIndex >= node.views.length - 1} onclick={() => void moveTab(activeView.viewId, node.id, activeIndex + 1)}>Move later</button>
            {#each regions as destination, regionIndex (destination.id)}
              {#if destination.id !== node.id}
                <button type="button" class:layout-hidden={foldedRegions.has(destination.id)} onclick={() => void moveTab(activeView.viewId, destination.id, destination.views.length)}>
                  Move to region {regionIndex + 1}{destination.views.length === 0 ? " (empty)" : ""}
                </button>
              {/if}
            {/each}
            <button type="button" disabled={!node.views.some((tab) => tab !== activeView && !tab.pinned)} onclick={() => onCloseTabs(node.id, "others", activeView.viewId)}>Close other unpinned tabs</button>
            <button type="button" disabled={!node.views.some((tab) => !tab.pinned)} onclick={() => onCloseTabs(node.id, "unpinned")}>Close unpinned tabs</button>
          {/if}
          <button type="button" disabled={!node.canReopenTab} onclick={onReopenTab}>Reopen closed tab</button>
        </div>
      </details>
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
          <!--
            `docs/app-workspace.md` §Restore and concurrent windows: "Unresolved
            references render unavailable views with retry, remove and open-source
            actions." The three are separate because they are different decisions: try
            resolving the target again, forget the tab, or go to whatever the reference
            names that is still reachable.
          -->
          <div role="group" aria-label="Unavailable view" class="space-y-2">
            <p class="text-[length:var(--text-sm)]" style="color: var(--color-warning)">
              This view could not be restored. Its saved target is kept.
            </p>
            <div class="flex flex-wrap gap-2">
              <button type="button" class="rounded border px-2 py-1 text-[length:var(--text-sm)]"
                style="border-color: var(--color-border); color: var(--color-text)"
                onclick={() => onRetryView?.(activeView!.viewId)}>Retry</button>
              <button type="button" class="rounded border px-2 py-1 text-[length:var(--text-sm)]"
                style="border-color: var(--color-border); color: var(--color-text)"
                onclick={() => onCloseView?.(activeView!.viewId)}>Remove</button>
              {#if onOpenViewSource}
                <!--
                  Offered only when the caller can name a source. A button that opens
                  nothing would be a fourth unavailable thing on a page about one.
                -->
                <button type="button" class="rounded border px-2 py-1 text-[length:var(--text-sm)]"
                  style="border-color: var(--color-border); color: var(--color-text)"
                  onclick={() => onOpenViewSource?.(activeView!.viewId)}>Open source</button>
              {/if}
            </div>
          </div>
        {:else}
          {@render content(activeOf(node.views, node.activeViewId))}
        {/if}
      </div>
    </section>
  {/if}
{/snippet}

{@render region(layout)}

<style>
  .layout-hidden { display: none; }



  [data-drop-side="before"], [data-drop-side="after"], .tab-drop-end {
    position: relative;
  }

  [data-drop-side="before"]::after, [data-drop-side="after"]::after {
    content: "";
    position: absolute;
    inset-block: var(--space-1);
    border-inline-start: 2px solid var(--color-focus);
    pointer-events: none;
  }

  [data-drop-side="before"]::after { inset-inline-start: 0; }
  [data-drop-side="after"]::after { inset-inline-end: 0; }
  .tab-drop-end { box-shadow: inset 0 -2px var(--color-focus); }

  .tab-drop-label {
    padding: var(--space-1) var(--space-3);
    color: var(--color-text);
    background: var(--color-surface-raised);
    font-size: var(--text-sm);
  }

  .tab-pin {
    color: var(--color-text-muted);
  }

  .tab-actions {
    border-bottom: 1px solid var(--color-border);
    padding-inline: var(--space-2);
    font-size: var(--text-sm);
  }

  .tab-actions summary {
    width: fit-content;
    padding: var(--space-2);
  }

  .tab-action-list {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
    padding-block-end: var(--space-2);
  }

  .tab-action-list button {
    padding-inline: var(--space-2);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius-sm);
  }

  .tab-action-list button:hover:not(:disabled) {
    background: var(--color-surface-raised);
  }

  .tab-action-list button:disabled {
    color: var(--color-text-muted);
    border-color: var(--color-border);
  }
</style>
