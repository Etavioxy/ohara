<script lang="ts">
  /**
   * The reusable tag selection control.
   *
   * `docs/views/probe-workspace.md` §Tag selection: "Tag selection is one reusable
   * component, not a control each view reimplements." Its interaction model is a combobox —
   * one field, a live-filtered list beneath it, committed values as chips above — and its
   * state is part of the page rather than a store of its own: "The page owns the state and
   * passes it in."
   *
   * It resolves candidates through the `search` seam rather than a preloaded array, and it
   * aborts the previous request when a newer keystroke arrives, so a slow answer cannot
   * overwrite a newer one.
   */
  import type { TagCandidate, TagSelection } from "../../link/view-model.ts";
  import { filterTagCandidates } from "../../link/view-model.ts";

  interface Props {
    value: TagSelection;
    /**
     * Resolves candidates for the current query text; the host authorizes.
     *
     * Required, because `docs/views/probe-workspace.md` §Tag selection makes it a query seam
     * rather than a preloaded array: "the component asks for candidates as the reader types, so a
     * large tag set is not loaded into every view." An optional seam with an empty-array fallback
     * is a component that silently offers no candidates, which is what it would look like if the
     * reader had no tags.
     */
    search: (query: string, signal: AbortSignal) => Promise<TagCandidate[]>;
    onChange: (next: TagSelection, options?: { commit: boolean }) => void;
    /** Offers a new key for a query that matches nothing. */
    allowCreation?: boolean;
    onCreate?: (key: string) => void;
    /** Restores the query text and open state a page saved. */
    initialQuery?: string;
    /** Restores whether the list was open, so a restored page reopens as it was left. */
    initialOpen?: boolean;
    /**
     * Reports the query and open state this control is showing.
     *
     * `docs/views/probe-workspace.md` §Tag selection state makes both part of the page's
     * `viewState`, so the page has to be able to read them back; without this they would be lost
     * on the next restore while the selection survived.
     */
    onQueryState?: (state: { query: string; open: boolean }) => void;
    disabled?: boolean;
  }

  let {
    value, search, onChange, allowCreation = false, onCreate, initialQuery, initialOpen = false,
    onQueryState, disabled = false,
  }: Props = $props();

  const listId = `tag-listbox-${Math.random().toString(36).slice(2)}`;
  // `initialQuery` and `initialOpen` seed the control once and are deliberately not tracked
  // afterwards: the caller restores a saved page by mounting this control, and following the
  // props later would overwrite what the reader is typing.
  // svelte-ignore state_referenced_locally
  let query = $state(initialQuery ?? "");
  // svelte-ignore state_referenced_locally
  let open = $state(initialOpen);
  let activeIndex = $state(0);
  let resolved = $state.raw<TagCandidate[]>([]);
  let field: HTMLInputElement | undefined = $state();

  const rows = $derived(filterTagCandidates(resolved, query));

  // The query drives one request at a time; a newer keystroke aborts the older ask so its
  // answer cannot overwrite the newer one.
  $effect(() => {
    const text = query;
    if (!open) return;
    const controller = new AbortController();
    void search(text, controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      resolved = next;
      activeIndex = 0;
    }).catch(() => {
      // A refused or failed lookup leaves the list as it was; it does not clear the chips
      // or close the field.
    });
    return () => controller.abort();
  });

  // The page owns this state, so it is reported whenever either half changes.
  $effect(() => {
    onQueryState?.({ query, open });
  });

  const activeOptionId = $derived(rows.length === 0 ? undefined : `${listId}-${activeIndex}`);

  /** Commits one key and clears the query, leaving the field focused for the next one. */
  function commit(key: string): void {
    onChange({ ...value, keys: value.keys.includes(key) ? value.keys : [...value.keys, key] }, { commit: true });
    query = "";
    activeIndex = 0;
    open = true;
    field?.focus();
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (rows.length === 0) return;
      // Wraps at either end, which is what the contract specifies.
      activeIndex = (activeIndex + 1) % rows.length;
      open = true;
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (rows.length === 0) return;
      activeIndex = (activeIndex - 1 + rows.length) % rows.length;
      open = true;
      return;
    }
    if (event.key === "Enter") {
      if (!open || rows.length === 0) return;
      event.preventDefault();
      const row = rows[activeIndex];
      if (row !== undefined) commit(row.key);
      return;
    }
    if (event.key === "Backspace" && query === "") {
      // Backspace removes the last chip only on an empty query: with text present it edits
      // the query, because the query is a filter rather than a representation of selection.
      if (value.keys.length === 0) return;
      event.preventDefault();
      onChange({ ...value, keys: value.keys.slice(0, -1) }, { commit: true });
      return;
    }
    if (event.key === "Escape") {
      // Closes the list and keeps the chips.
      event.preventDefault();
      open = false;
    }
  }
</script>

<section aria-label="Tag filter" class="space-y-1 text-[length:var(--text-sm)]">
  {#if value.keys.length > 0}
    <!-- A separate group, so a screen reader reads selection and candidates as two things. -->
    <ul aria-label="Selected tags" class="flex flex-wrap gap-1">
      {#each value.keys as key (key)}
        <li class="flex items-center gap-1 rounded border px-1" style="border-color: var(--color-border)">
          <span>{key}</span>
          <button type="button" aria-label={`Remove ${key}`} style="color: var(--color-text-muted)"
            disabled={disabled}
            onclick={() => onChange({ ...value, keys: value.keys.filter((existing) => existing !== key) }, { commit: true })}>
            <!-- Drawn rather than written, so the control's size does not follow the font. -->
            <svg aria-hidden="true" width="1em" height="1em" viewBox="0 0 16 16" fill="none"
              stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </li>
      {/each}
    </ul>
  {/if}

  <div class="flex items-center gap-2">
    <div class="relative min-w-0 flex-1">
      <input
        bind:this={field}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open ? activeOptionId : undefined}
        aria-label="Filter by tag"
        {disabled}
        class="w-full rounded border px-2 py-1"
        style="border-color: var(--color-border); background: var(--color-surface); color: var(--color-text)"
        value={query}
        oninput={(event) => { query = (event.currentTarget as HTMLInputElement).value; open = true; activeIndex = 0; }}
        onfocus={() => open = true}
        onkeydown={onKeydown}
      />
      {#if open}
        <ul id={listId} role="listbox" aria-label="Tag candidates"
          class="absolute z-10 mt-1 w-full overflow-auto rounded border"
          style="max-block-size: var(--overlay-body-block-max); border-color: var(--color-border); background: var(--color-surface)">
          {#if rows.length === 0}
            <li class="px-2 py-1" style="color: var(--color-text-muted)">No matching tag.</li>
          {:else}
            {#each rows as row, index (row.key)}
              <li id={`${listId}-${index}`} role="option" aria-selected={index === activeIndex}
                class="px-2 py-1"
                style={index === activeIndex ? "background: var(--color-surface-raised)" : ""}
                onclick={() => commit(row.key)}
                onkeydown={() => undefined}>
                <span>{row.key}</span>
                <!-- The count is what lets a reader choose between two similar keys. -->
                <span style="color: var(--color-text-muted)"> · {row.count} · last used {row.lastUsedAt}</span>
              </li>
            {/each}
          {/if}
        </ul>
      {/if}
    </div>

    <!-- The mode applies to the committed set, not to the query. -->
    <label class="flex items-center gap-1" style="color: var(--color-text-muted)">
      Mode
      <select
        class="rounded border px-1"
        style="border-color: var(--color-border); background: var(--color-surface); color: var(--color-text)"
        value={value.mode}
        {disabled}
        onchange={(event) => onChange({ ...value, mode: (event.currentTarget as HTMLSelectElement).value as TagSelection["mode"] }, { commit: true })}
      >
        <option value="all">all</option>
        <option value="any">any</option>
      </select>
    </label>
  </div>

  {#if allowCreation && onCreate && rows.length === 0 && query.trim().length > 0 && open}
    <!-- Offered only where the caller permits it, and only for a query that matches nothing. -->
    <button type="button" class="rounded border px-2 py-1" style="border-color: var(--color-border)"
      {disabled}
      onclick={() => { onCreate(query); query = ""; }}>Create “{query.trim()}”</button>
  {/if}
</section>

