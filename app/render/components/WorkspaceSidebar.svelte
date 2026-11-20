<script lang="ts">
  /**
   * The window's navigation surface.
   *
   * The sidebar is shell furniture beside the tiling tree, so this component
   * receives display-ready rows and emits an open intent; it reads no host, holds
   * no list and never closes a tab. Which list a session belongs to is a saved
   * fact the caller owns, so the component asks and reports rather than deciding.
   */
  import type { ViewDescriptor, WorkspaceShellSidebar } from "../../link/view-model.ts";

  interface Props {
    panelId: string;
    visible: boolean;
    sidebar: WorkspaceShellSidebar;
    sessionList: "default" | "archived";
    onSessionListChange: (list: "default" | "archived") => void;
    onSessionArchiveChange: (sessionKey: { hostId: string; executionId: string }, archived: boolean) => void;
    onOpen: (view: Omit<ViewDescriptor, "viewId">, label: string) => void;
  }

  let {
    panelId, visible, sidebar, sessionList, onSessionListChange, onSessionArchiveChange, onOpen,
  }: Props = $props();

  const row = "flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-[length:var(--text-sm)]";
  const button = "rounded-md border border-[var(--color-border)] px-2 py-1 text-[length:var(--text-sm)]";

  // The rows the current list shows. An archived session leaves the default list
  // without losing its tabs, its records or its name, so the filter is about the
  // list and not about the session.
  const sessions = $derived(sidebar.sessions.kind === "ready"
    ? sidebar.sessions.sessions.filter((session) => session.archived === (sessionList === "archived"))
    : []);
</script>

<aside
  id={panelId}
  hidden={!visible}
  aria-label="Workspace navigation"
  class="flex shrink-0 flex-col overflow-auto rounded-md border p-3"
  style="inline-size: var(--measure-rail); border-color: var(--color-border); background: var(--color-surface)"
>
  <nav aria-label="Applications" class="mb-3">
    <ul class="space-y-1">
      {#each sidebar.navigation as entry (entry.id)}
        <li>
          <button type="button" class={row} onclick={() => onOpen(entry.view, entry.label)}>
            <span class="truncate">{entry.label}</span>
            {#if entry.detail}<span style="color: var(--color-text-muted)">{entry.detail}</span>{/if}
          </button>
        </li>
      {/each}
    </ul>
  </nav>

  <section aria-label="Sessions" class="min-h-0">
    <div class="mb-1 flex items-center justify-between gap-2">
      <h2 class="text-[length:var(--text-sm)] uppercase tracking-wide" style="color: var(--color-text-muted)">Sessions</h2>
      <button type="button" class={button}
        aria-pressed={sessionList === "archived"}
        onclick={() => onSessionListChange(sessionList === "archived" ? "default" : "archived")}>
        {sessionList === "archived" ? "Default list" : "Archived"}
      </button>
    </div>
    {#if sidebar.sessions.kind === "unavailable"}
      <!--
        Not a list with no rows: this client has no host feed that lists past
        sessions. Saying "none" would claim a history it never read.
      -->
      <p role="status" class="px-2 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
        {sidebar.sessions.reason}
      </p>
    {:else if sessions.length === 0}
      <p role="status" class="px-2 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
        {sessionList === "archived" ? "No archived sessions." : "No sessions yet."}
      </p>
    {:else}
      <ul class="space-y-1">
        {#each sessions as session (session.id)}
          <li class="flex items-center gap-1">
            <button type="button" class={`${row} min-w-0`} onclick={() => onOpen(session.view, session.label)}>
              <span class="truncate">{session.label}</span>
              {#if session.detail}<span style="color: var(--color-text-muted)">{session.detail}</span>{/if}
            </button>
            <button type="button" class={button} aria-label={`${session.archived ? "Restore" : "Archive"} ${session.label}`}
              onclick={() => onSessionArchiveChange(session.sessionKey, !session.archived)}>
              {session.archived ? "Restore" : "Archive"}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
</aside>
