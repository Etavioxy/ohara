<script lang="ts">
  /**
   * The sidebar: one row of three modes, and one region below it.
   *
   * `docs/app-experience.md` §Sidebar: "The sidebar holds the session list and nothing else. Its header is
   * one row of three mutually exclusive icon buttons — **Index**, **Find a session**, **Recent** — each
   * with an accessible name and a tooltip, with the selected one visibly distinct... Below that row is
   * one region the three modes share: choosing a button changes how its rows are organised and where
   * they come from, not where the region sits, its scroll container or its row height."
   *
   * So the row is outside the region, the region is written once, and only the list inside it changes.
   * The three modes do not share a row: `sessions` is the grouped shape, `matches` the flat marked one,
   * `recent` the flat list of what this device opened — a component able to render one in another's
   * arrangement would be the defect the contract names.
   *
   * The component reads no host, holds no list and closes no tab. It receives display-ready rows and
   * emits what the reader asked for.
   */
  import type {
    WorkspaceMatchSpan, WorkspaceSessionEntry, WorkspaceSessionGroup, WorkspaceSidebarData,
  } from "../../link/view-model.ts";
  import { splitMarks } from "../marks.ts";

  interface Props {
    panelId: string;
    sidebar: WorkspaceSidebarData;
    onModeChange: (mode: WorkspaceSidebarData["mode"]) => void;
    onSessionFilterChange: (filter: WorkspaceSidebarData["sessionFilter"]) => void;
    onGroupExpansionChange: (groupId: string, expanded: boolean) => void;
    onShowEarlier: () => void;
    onSessionListChange: (list: "default" | "archived") => void;
    onSessionArchiveChange: (sessionKey: { hostId: string; executionId: string }, archived: boolean) => void;
    onOpen: (view: Extract<WorkspaceSessionEntry["open"], unknown>) => void;
  }

  let {
    panelId, sidebar, onModeChange, onSessionFilterChange, onGroupExpansionChange, onShowEarlier,
    onSessionListChange, onSessionArchiveChange, onOpen,
  }: Props = $props();

  const row = "flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-[length:var(--text-sm)]";
  const button = "rounded-md border border-[var(--color-border)] px-2 py-1 text-[length:var(--text-sm)]";
  const modeButton = "flex items-center justify-center rounded-md border px-2 py-1";

  /**
   * The three modes, in the order the header lists them.
   *
   * Each carries an accessible name and a tooltip: the buttons show icons, so the name is what a
   * screen reader announces and the tooltip is what a pointer reader sees.
   */
  const MODES: readonly { mode: WorkspaceSidebarData["mode"]; label: string; hint: string; path: string }[] = [
    { mode: "index", label: "Index", hint: "Sessions grouped by the run they came from", path: "M3 5h14M3 10h14M3 15h9" },
    { mode: "session-search", label: "Find a session", hint: "Search sessions by name, type or date", path: "M7 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm3 7 4 4" },
    { mode: "recent", label: "Recent", hint: "What you opened last, in the order you opened it", path: "M10 5v5l3 2M10 2a8 8 0 1 0 0 16 8 8 0 0 0 0-16z" },
  ];

  /** The type options, which are the closed set the filter declares. */
  const KINDS: readonly { value: WorkspaceSidebarData["sessionFilter"]["kind"]; label: string }[] = [
    { value: "any", label: "Any type" },
    { value: "run", label: "Runs" },
    { value: "fork", label: "Forks" },
    { value: "chat", label: "Chats" },
  ];

  const showsArchive = $derived(sidebar.mode !== "recent");
  const showsFilter = $derived(sidebar.mode === "session-search");

  /** The marks of one field, split into runs the renderer can mark. */
  function runsOf(text: string, marks: readonly WorkspaceMatchSpan[], field: WorkspaceMatchSpan["field"]) {
    return splitMarks(text, marks.filter((mark) => mark.field === field));
  }

  /**
   * Sets one part of the filter, keeping the rest.
   *
   * The three controls write one value rather than three, because a query is the combination: a
   * separate path per control is how a type change drops the date the reader just chose.
   */
  function withFilter(patch: Partial<WorkspaceSidebarData["sessionFilter"]>): void {
    onSessionFilterChange({ ...sidebar.sessionFilter, ...patch });
  }

  /**
   * Sets one end of the date range.
   *
   * The two inputs are one range, so neither is set alone: a reader who picks **Last day** first means
   * that day, not "any date", and clearing the range there would answer a question they did not ask.
   * Which end came first is not part of the range — `selectionOf` reads the pair as the span between the
   * days, so the order the reader typed them in does not change the query.
   */
  function withDate(firstDay: string, lastDay: string): void {
    if (firstDay.length === 0 && lastDay.length === 0) {
      const { startDateRange: _cleared, ...rest } = sidebar.sessionFilter;
      onSessionFilterChange(rest);
      return;
    }
    withFilter({ startDateRange: { firstDay: firstDay.length === 0 ? lastDay : firstDay, lastDay: lastDay.length === 0 ? firstDay : lastDay } });
  }
</script>

<aside
  id={panelId}
  hidden={!sidebar.visible}
  aria-label="Session list"
  class="flex shrink-0 flex-col overflow-auto rounded-md border p-3"
  style="inline-size: var(--measure-rail); border-color: var(--color-border); background: var(--color-surface)"
>
  <!--
    One row of three mutually exclusive modes. `aria-pressed` is the selected state rather than a
    radio group: these are buttons, and `docs/component-library.md` names `aria-pressed` as how a
    mutually exclusive choice is expressed here.
  -->
  <div role="group" aria-label="Session list mode" class="mb-3 flex items-center gap-1">
    {#each MODES as option (option.mode)}
      <button
        type="button"
        class={modeButton}
        aria-pressed={sidebar.mode === option.mode}
        aria-label={option.label}
        title={option.hint}
        style={`border-color: ${sidebar.mode === option.mode ? "var(--color-focus)" : "var(--color-border)"}; ${sidebar.mode === option.mode ? "background: var(--color-accent); color: var(--color-accent-contrast)" : "background: transparent"}`}
        onclick={() => onModeChange(option.mode)}
      >
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none"
          stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
          <path d={option.path} />
        </svg>
      </button>
    {/each}
  </div>

  <!--
    One region for all three modes. It is written once so a mode change cannot move it, resize it or
    replace its scroll container — the contract's "not where the region sits, its scroll container or
    its row height". Only the list inside changes.
  -->
  <section aria-label={MODES.find((option) => option.mode === sidebar.mode)?.label ?? "Sessions"}
    class="flex min-h-0 flex-1 flex-col">
    {#if showsFilter}
      <div class="mb-2 space-y-1">
        <input
          type="search"
          aria-label="Filter sessions"
          placeholder="Name, title or summary"
          class="w-full rounded border px-2 py-1 text-[length:var(--text-sm)]"
          style="border-color: var(--color-border); background: var(--color-canvas); color: var(--color-text)"
          value={sidebar.sessionFilter.text}
          oninput={(event) => withFilter({ text: event.currentTarget.value })}
        />
        <div class="flex gap-1">
          <select
            aria-label="Session type"
            class="rounded border px-1 py-0.5 text-[length:var(--text-sm)]"
            style="border-color: var(--color-border); background: var(--color-canvas); color: var(--color-text)"
            value={sidebar.sessionFilter.kind}
            onchange={(event) => withFilter({ kind: event.currentTarget.value as WorkspaceSidebarData["sessionFilter"]["kind"] })}
          >
            {#each KINDS as kind (kind.value)}
              <option value={kind.value}>{kind.label}</option>
            {/each}
          </select>
          <!--
            The date control is always visible and has no "today" default: `docs/app-experience.md`
            §Find a session gives it **Any date** until the reader chooses one, and a pre-filled day
            would silently narrow a search the reader did not narrow.
          -->
          <input
            type="date"
            aria-label="First day"
            class="rounded border px-1 py-0.5 text-[length:var(--text-sm)]"
            style="border-color: var(--color-border); background: var(--color-canvas); color: var(--color-text)"
            value={sidebar.sessionFilter.startDateRange?.firstDay ?? ""}
            onchange={(event) => withDate(event.currentTarget.value, sidebar.sessionFilter.startDateRange?.lastDay ?? "")}
          />
          <input
            type="date"
            aria-label="Last day"
            class="rounded border px-1 py-0.5 text-[length:var(--text-sm)]"
            style="border-color: var(--color-border); background: var(--color-canvas); color: var(--color-text)"
            value={sidebar.sessionFilter.startDateRange?.lastDay ?? ""}
            onchange={(event) => withDate(sidebar.sessionFilter.startDateRange?.firstDay ?? "", event.currentTarget.value)}
          />
        </div>
      </div>
    {/if}

    {#if showsArchive}
      <div class="mb-1 flex items-center justify-between gap-2">
        <span class="text-[length:var(--text-sm)] uppercase tracking-wide" style="color: var(--color-text-muted)">
          {sidebar.sessionList === "archived" ? "Archived" : "Sessions"}
        </span>
        <button type="button" class={button}
          aria-pressed={sidebar.sessionList === "archived"}
          onclick={() => onSessionListChange(sidebar.sessionList === "archived" ? "default" : "archived")}>
          {sidebar.sessionList === "archived" ? "Default list" : "Archived"}
        </button>
      </div>
    {/if}

    {#if sidebar.sessionState === "unavailable"}
      <!--
        Not a list with no rows: the host could not answer, and saying "none" would claim a history
        this client never read.
      -->
      <p role="status" class="px-2 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
        This host cannot list sessions. Nothing is missing from what it holds; it did not answer the list.
      </p>
    {:else if sidebar.sessionState === "loading"}
      <p role="status" class="px-2 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">Reading sessions…</p>
    {:else if sidebar.mode === "index"}
      {#if sidebar.sessions.length === 0}
        <p role="status" class="px-2 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
          {sidebar.sessionList === "archived" ? "No archived sessions." : "No sessions yet."}
        </p>
      {:else}
        <ul class="space-y-2">
          {#each sidebar.sessions as entry (entry.id)}
            {#if "forks" in entry}
              <!--
                The group's own row, when its source Run has one in this page. `sessionKey` is what
                tells a real entry from the `{ label }` heading, so the heading is the row that
                opens nothing.
              -->
              {@const source = "sessionKey" in entry.source ? entry.source : undefined}
              <li>
                {#if source === undefined}
                  <!--
                    "If the source is readable but outside the current list, show a non-opening
                    source heading without restoring a closed or archived session."

                    The discriminator is `sessionKey`, not `label`: a real entry carries a label too,
                    so testing for the label would always take this branch and the opening row would
                    be unreachable.
                  -->
                  <p class="px-2 py-1 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">{entry.source.label}</p>
                {:else}
                  <div class="flex items-center gap-1">
                    <button type="button" class={`${row} min-w-0`} aria-expanded={entry.expanded}
                      onclick={() => onGroupExpansionChange(entry.id, !entry.expanded)}>
                      <!--
                        The disclosure marker is an icon rather than a character, so the button's own
                        text is the session's label: a reader addressing the row by its name, and a
                        check reading the row's text, both see the name and nothing else.
                      -->
                      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none"
                        stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"
                        style="color: var(--color-text-muted); transform: rotate({entry.expanded ? 90 : 0}deg)">
                        <path d="M4 2l4 4-4 4" />
                      </svg>
                      <span class="truncate">{source.label}</span>
                    </button>
                    <!--
                      The source Run's own row offers the opposite of the list it is in, like every
                      other session row: Archived Sessions holds rows that restore, and the default
                      list holds rows that archive.
                    -->
                    {#if source.archived}
                      <button type="button" class={button} aria-label={`Restore ${source.label}`}
                        onclick={() => onSessionArchiveChange(source.sessionKey, false)}>Restore</button>
                    {:else}
                      <button type="button" class={button} aria-label={`Archive ${source.label}`}
                        onclick={() => onSessionArchiveChange(source.sessionKey, true)}>Archive</button>
                    {/if}
                  </div>
                {/if}
                {#if entry.expanded}
                  <ul class="ms-3 space-y-1">
                    {#each entry.forks as fork (fork.id)}
                      <li class="flex items-center gap-1">
                        <button type="button" class={`${row} min-w-0`} onclick={() => onOpen(fork.open)}>
                          <span class="truncate">{fork.label}</span>
                        </button>
                        {#if fork.archived}
                          <button type="button" class={button} aria-label={`Restore ${fork.label}`}
                            onclick={() => onSessionArchiveChange(fork.sessionKey, false)}>Restore</button>
                        {:else}
                          <button type="button" class={button} aria-label={`Archive ${fork.label}`}
                            onclick={() => onSessionArchiveChange(fork.sessionKey, true)}>Archive</button>
                        {/if}
                      </li>
                    {/each}
                  </ul>
                {/if}
              </li>
            {:else}
              <li class="flex items-center gap-1">
                <button type="button" class={`${row} min-w-0`} onclick={() => onOpen(entry.open)}>
                  <span class="truncate">{entry.label}</span>
                </button>
                {#if entry.archived}
                  <button type="button" class={button} aria-label={`Restore ${entry.label}`}
                    onclick={() => onSessionArchiveChange(entry.sessionKey, false)}>Restore</button>
                {:else}
                  <button type="button" class={button} aria-label={`Archive ${entry.label}`}
                    onclick={() => onSessionArchiveChange(entry.sessionKey, true)}>Archive</button>
                {/if}
              </li>
            {/if}
          {/each}
        </ul>
      {/if}
    {:else if sidebar.mode === "session-search"}
      {#if sidebar.matches.length === 0}
        <p role="status" class="px-2 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
          No session matches this search.
        </p>
      {:else}
        <ul class="space-y-1">
          {#each sidebar.matches as match (match.id)}
            <li class="flex items-center gap-1">
              <button type="button" class={`${row} min-w-0`} onclick={() => onOpen(match.open)}>
                <span class="truncate">
                  {#each runsOf(match.label, match.marks, "label") as run}
                    {#if run.marked}<mark style="background: var(--color-mark); color: var(--color-text)">{run.text}</mark>{:else}{run.text}{/if}
                  {/each}
                </span>
                {#if match.detail}<span class="truncate" style="color: var(--color-text-muted)">
                  {#each runsOf(match.detail, match.marks, "detail") as run}
                    {#if run.marked}<mark style="background: var(--color-mark); color: var(--color-text)">{run.text}</mark>{:else}{run.text}{/if}
                  {/each}
                </span>{/if}
              </button>
              <!--
                The archive control offers the opposite of the list the row is in. Index and Find a
                session therefore archive from the default list and restore from Archived Sessions,
                which is what `docs/app-experience.md` §Session archive asks of every session row.
              -->
              {#if match.archived}
                <button type="button" class={button} aria-label={`Restore ${match.label}`}
                  onclick={() => onSessionArchiveChange(match.sessionKey, false)}>Restore</button>
              {:else}
                <button type="button" class={button} aria-label={`Archive ${match.label}`}
                  onclick={() => onSessionArchiveChange(match.sessionKey, true)}>Archive</button>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    {:else}
      <!--
        Recent is flat and offers nothing else: "It is not filtered, grouped or marked, and offers no
        archive action: it answers what this reader touched, not what a session is."
      -->
      {#if sidebar.recent.length === 0}
        <p role="status" class="px-2 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
          Nothing opened yet. Opening something records it here.
        </p>
      {:else}
        <ul class="space-y-1">
          {#each sidebar.recent as entry (entry.id)}
            <li>
              <button type="button" class={row} onclick={() => onOpen(entry.open)}>
                <span class="truncate">{entry.label}</span>
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    {/if}

    {#if showsArchive}
      <!--
        **Show earlier** appends an older page in place. A failed continuation keeps the rows already
        shown and offers the retry: "Keep existing rows on a continuation failure and offer retry."
      -->
      {#if sidebar.sessionState === "partial" && sidebar.earlier === "available"}
        <button type="button" class={`${button} mt-2`} onclick={onShowEarlier}>Show earlier</button>
      {:else if sidebar.earlier === "loading"}
        <p role="status" class="mt-2 px-2 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">Reading earlier sessions…</p>
      {:else if sidebar.earlier === "failed"}
        <p role="status" class="mt-2 px-2 text-[length:var(--text-sm)]" style="color: var(--color-warning)">
          Earlier sessions did not load. The sessions above are still here.
          <button type="button" class={`${button} ms-1`} onclick={onShowEarlier}>Retry</button>
        </p>
      {:else if sidebar.sessionState === "partial"}
        <!--
          Rows arrived, and the list is known to be incomplete for a reason that is not another page:
          `docs/app-experience.md` §Sidebar asks to "distinguish partial coverage from a complete
          empty list", so this says so rather than looking like the end.
        -->
        <p class="mt-2 px-2 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
          These are not every session this host holds.
        </p>
      {/if}
    {/if}
  </section>
</aside>
