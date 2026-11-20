<script lang="ts">
  /**
   * The window toolbar: the sidebar toggle, the host indicator and the theme and
   * density preferences.
   *
   * The toggle is mounted independently of the sidebar it controls, so it remains
   * reachable while the sidebar is closed — a reader who hides the sidebar must
   * still have the control that brings it back.
   */
  import type { Appearance, WorkspaceViewModel } from "../../link/view-model.ts";
  import ConnectionBadge from "./ConnectionBadge.svelte";

  interface Props {
    panelId: string;
    sidebarVisible: boolean;
    onSidebarVisibilityChange: (visible: boolean) => void;
    connection: WorkspaceViewModel["connection"];
    appearance?: Appearance;
    onAppearance?: (next: Appearance) => void;
    /**
     * The narrow-window switch between the primary and documents columns.
     *
     * `documents` is offered only when the folded column holds tabs, and the
     * switch is temporary: it moves which column is shown, never a tab.
     */
    narrowColumn?: "primary" | "documents";
    onNarrowColumnChange?: (column: "primary" | "documents") => void;
    documentsAvailable?: boolean;
  }

  let {
    panelId, sidebarVisible, onSidebarVisibilityChange, connection, appearance, onAppearance,
    narrowColumn = "primary", onNarrowColumnChange, documentsAvailable = false,
  }: Props = $props();

  const select = "rounded border px-1 py-0.5 text-[length:var(--text-sm)]";

  /**
   * Focus follows the toggle.
   *
   * Closing the sidebar unmounts the panel, which would otherwise drop focus to the
   * document body; returning it to the toggle keeps the next Tab press meaningful
   * and keeps a keyboard reader where they were.
   */
  function toggle(): void {
    onSidebarVisibilityChange(!sidebarVisible);
  }
</script>

<header class="flex items-center justify-between gap-2 border-b px-4 py-2" style="border-color: var(--color-border)">
  <div class="flex items-center gap-2">
    <button
      type="button"
      class="flex items-center gap-1 rounded-md border px-2 py-1 text-[length:var(--text-sm)]"
      style="border-color: var(--color-border)"
      aria-controls={panelId}
      aria-expanded={sidebarVisible}
      onclick={toggle}
    >
      <!-- Drawn rather than set as text, so the control's size does not follow the font. -->
      <svg aria-hidden="true" width="1em" height="1em" viewBox="0 0 16 16" fill="none"
        stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
        <rect x="2" y="3" width="12" height="10" rx="1" />
        <path d="M6 3v10" />
      </svg>
      Sidebar
    </button>
    {#if documentsAvailable}
      <!--
        Shown only while the folded documents column holds tabs. The switch is
        temporary: widening the window shows both columns again, and no tab moves
        between them.
      -->
      <button
        type="button"
        class="rounded-md border px-2 py-1 text-[length:var(--text-sm)]"
        style="border-color: var(--color-border)"
        aria-pressed={narrowColumn === "documents"}
        onclick={() => onNarrowColumnChange?.(narrowColumn === "documents" ? "primary" : "documents")}
      >{narrowColumn === "documents" ? "Back to Primary" : "Documents"}</button>
    {/if}
    <h1 class="text-[length:var(--text-lg)] font-medium tracking-wide">O'Hara</h1>
  </div>
  <div class="flex items-center gap-2">
    <!--
      Theme and density are device-local preferences. The control is here because
      the stylesheet declares the selectors; without a setter they are unreachable.
    -->
    <label class="flex items-center gap-1 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
      Theme
      <select class={select} style="border-color: var(--color-border); background: var(--color-surface); color: var(--color-text)"
        value={appearance?.theme ?? "system"}
        onchange={(event) => onAppearance?.({
          theme: (event.currentTarget as HTMLSelectElement).value as Appearance["theme"],
          density: appearance?.density ?? "comfortable",
          ...(appearance?.textScale === undefined ? {} : { textScale: appearance.textScale }),
          /*
            Choosing a preset drops the custom palette. Keeping it would apply a user theme's
            colours on top of a preset the reader just selected, which is neither of the two
            things the control offers.
          */
        })}>
        <option value="system">System</option>
        <option value="warm-paper">Warm paper</option>
        <option value="deep-charcoal">Deep charcoal</option>
      </select>
    </label>
    {#if appearance?.customTheme}
      <span class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
        Custom theme “{appearance.customTheme.name}”
      </span>
    {/if}
    <label class="flex items-center gap-1 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
      Density
      <select class={select} style="border-color: var(--color-border); background: var(--color-surface); color: var(--color-text)"
        value={appearance?.density ?? "comfortable"}
        onchange={(event) => onAppearance?.({
          theme: appearance?.theme ?? "system",
          density: (event.currentTarget as HTMLSelectElement).value as Appearance["density"],
          ...(appearance?.customTheme === undefined ? {} : { customTheme: appearance.customTheme }),
          ...(appearance?.textScale === undefined ? {} : { textScale: appearance.textScale }),
        })}>
        <option value="comfortable">Comfortable</option>
        <option value="compact">Compact</option>
      </select>
    </label>
    <!--
      Text size is a dimension of its own: it changes the type scale, while density changes
      spacing and control size. Offering it beside density rather than folding it in keeps the two
      from claiming to be one setting.
    -->
    <label class="flex items-center gap-1 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
      Text
      <select class={select} style="border-color: var(--color-border); background: var(--color-surface); color: var(--color-text)"
        value={String(appearance?.textScale?.baseRem ?? 0.9375)}
        onchange={(event) => onAppearance?.({
          theme: appearance?.theme ?? "system",
          density: appearance?.density ?? "comfortable",
          ...(appearance?.customTheme === undefined ? {} : { customTheme: appearance.customTheme }),
          textScale: {
            baseRem: Number((event.currentTarget as HTMLSelectElement).value),
            // The ratio is preserved: a reader enlarging the body text has not asked for a
            // flatter hierarchy.
            ratio: appearance?.textScale?.ratio ?? 1,
          },
        })}>
        <option value="0.8125">Small</option>
        <option value="0.9375">Default</option>
        <option value="1.125">Large</option>
        <option value="1.25">Larger</option>
      </select>
    </label>
    <ConnectionBadge {connection} />
  </div>
</header>
