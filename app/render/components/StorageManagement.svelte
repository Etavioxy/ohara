<script lang="ts">
  /**
   * Storage Management.
   *
   * `docs/views/storage-management.md` §Page contract makes this the `storage` view
   * kind's content. The page is one view with five sections, and a section is a region of
   * the same document rather than a separate view identity: switching changes what is
   * shown, not which view is open.
   *
   * Every section reports what it actually knows. The host in this build serves no
   * storage route, so the lists say that and the page offers no action it cannot perform —
   * a disabled button with no explanation is indistinguishable from a broken one.
   */
  import {
    STORAGE_SECTIONS, STORAGE_USAGE_CATEGORIES, emptyStorageManagement, storageTotal,
    type StorageManagementViewModel, type StorageSectionId,
  } from "../../link/view-model.ts";

  interface Props {
    section: StorageSectionId;
    onSectionChange: (section: StorageSectionId) => void;
    model?: StorageManagementViewModel;
    onOpenArchive?: (archiveId: string) => void;
    onOpenBackup?: (backupId: string) => void;
  }

  let { section, onSectionChange, model, onOpenArchive, onOpenBackup }: Props = $props();

  const button = "rounded-md border px-2 py-1 text-[length:var(--text-sm)]";
  const current = $derived(model ?? emptyStorageManagement());

  const bytes = new Intl.NumberFormat(undefined, { style: "unit", unit: "byte", unitDisplay: "short" });
  const total = $derived(storageTotal(current.usage));

  const rows = $derived(STORAGE_USAGE_CATEGORIES.map((category) => ({
    ...category,
    sample: current.usage[category.id],
  })));

  /** Writes one archive's size, or unknown when the bundle's size was not reported. */
  function sizeOf(entry: { bytes: number }): string {
    return typeof entry.bytes === "number" ? bytes.format(entry.bytes) : "Unknown";
  }
</script>

<section aria-label="Storage" class="space-y-3">
  <header class="border-b pb-2" style="border-color: var(--color-border)">
    <h2 class="text-[length:var(--text-lg)] font-medium">Storage</h2>
    <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
      Occupied space, archived bundles, exports, restore and derived indexes for this host.
    </p>
  </header>

  <nav aria-label="Storage sections" class="flex flex-wrap gap-1">
    {#each STORAGE_SECTIONS as candidate (candidate.id)}
      <button type="button" class={button} style="border-color: var(--color-border)"
        aria-current={candidate.id === section ? "true" : undefined}
        onclick={() => onSectionChange(candidate.id)}>{candidate.label}</button>
    {/each}
  </nav>

  {#if section === "usage"}
    <section aria-label="Occupied storage" class="space-y-2">
      {#if total.measured === 0}
        <!-- Unknown is not zero: this host measured nothing, which is a different answer. -->
        <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
          {current.usageUnavailableReason ?? "No measurement is available."}
        </p>
      {:else}
        <p class="text-[length:var(--text-sm)]">
          <strong>{bytes.format(total.bytes)}</strong>
          {#if total.partial}
            <!-- A partial total says so; presenting it as complete is the error. -->
            <span style="color: var(--color-text-muted)">· partial total, {total.measured} of {rows.length} categories measured</span>
          {:else}
            <span style="color: var(--color-text-muted)">· all categories measured</span>
          {/if}
        </p>
      {/if}
      <dl class="text-[length:var(--text-sm)]">
        {#each rows as row (row.id)}
          <div class="flex flex-wrap justify-between gap-2 border-t py-1" style="border-color: var(--color-border)">
            <dt>{row.label}</dt>
            <dd style="font-variant-numeric: tabular-nums">
              {#if row.sample}
                {bytes.format(row.sample.bytes)}
                <span style="color: var(--color-text-muted)">· measured {row.sample.measuredAt}</span>
              {:else}
                Unknown
              {/if}
            </dd>
          </div>
        {/each}
      </dl>
    </section>
  {:else if section === "archive"}
    {#if current.archives.kind === "unavailable"}
      <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">{current.archives.reason}</p>
    {:else if current.archives.kind === "loading"}
      <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">Reading archived bundles…</p>
    {:else if current.archives.entries.length === 0}
      <!-- An empty list is a fact: nothing has been archived on this host. -->
      <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
        Nothing has been archived yet. Archiving moves inactive payloads into a bundle; the records stay resolvable by identity and their access policy is unchanged.
      </p>
    {:else}
      <ul class="space-y-1 text-[length:var(--text-sm)]">
        {#each current.archives.entries as entry (entry.archiveId)}
          <li class="rounded border p-2" style="border-color: var(--color-border)">
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              {#if onOpenArchive}
                <button type="button" class="text-start underline" onclick={() => onOpenArchive?.(entry.archiveId)}>{entry.archiveId}</button>
              {:else}
                <!-- A bundle page does not exist in this build, so the identity is text rather than a dead control. -->
                <span>{entry.archiveId}</span>
              {/if}
              <span style="color: var(--color-text-muted)">{entry.memberCount} members · {sizeOf(entry)} · {entry.state}</span>
            </div>
            <p style="color: var(--color-text-muted)">Created {entry.createdAt}</p>
            {#if entry.state !== "verified"}
              <!--
                An incomplete or failed bundle is not offered as a restore source: it has not
                verified, so offering it would promise a restore that cannot complete.
              -->
              <p style="color: var(--color-warning)">Not verifiable as a restore source yet.</p>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  {:else if section === "backup"}
    {#if current.backups.kind === "unavailable"}
      <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">{current.backups.reason}</p>
    {:else if current.backups.kind === "loading"}
      <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">Reading export bundles…</p>
    {:else if current.backups.entries.length === 0}
      <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
        No backups yet. A backup is a read-only export: its destination is not an active host, and a failed remote export leaves the local bundle in place.
      </p>
    {:else}
      <ul class="space-y-1 text-[length:var(--text-sm)]">
        {#each current.backups.entries as entry (entry.backupId)}
          <li class="rounded border p-2" style="border-color: var(--color-border)">
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              {#if onOpenBackup}
                <button type="button" class="text-start underline" onclick={() => onOpenBackup?.(entry.backupId)}>{entry.backupId}</button>
              {:else}
                <span>{entry.backupId}</span>
              {/if}
              <span style="color: var(--color-text-muted)">
                {entry.destination.kind === "remote" ? `remote ${entry.destination.remoteName}` : entry.destination.path}
                · cut {entry.cutSequence} · {sizeOf(entry)} · {entry.state}
              </span>
            </div>
            {#if entry.failureReason}
              <p style="color: var(--color-danger)">{entry.failureReason}</p>
            {/if}
            {#if entry.state === "in_progress"}
              <p style="color: var(--color-warning)">Mutations are paused for this cut until it completes or the export fails.</p>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  {:else if section === "restore"}
    {#if current.restore.kind === "unavailable"}
      <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">{current.restore.reason}</p>
    {:else}
      <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
        Active data roots, which a restore destination must not be:
        {#each current.restore.activeRoots as root (root)}<code>{root}</code>{/each}
      </p>
    {/if}
    <!--
      The three boundaries are stated even while the section is unavailable: they are
      facts about what a restore means, and a reader who later gains the action should not
      first learn them from a failure.
    -->
    <ul class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
      <li>The destination must not be an active data root.</li>
      <li>Restored material is not activated automatically; activation is a separate explicit action.</li>
      <li>Runtime locks, browser sessions and provider credentials are not restored as live authority.</li>
    </ul>
  {:else if section === "index"}
    {#if current.indexes.kind === "unavailable"}
      <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">{current.indexes.reason}</p>
    {:else if current.indexes.kind === "loading"}
      <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">Reading derived indexes…</p>
    {:else if current.indexes.entries.length === 0}
      <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
        No derived indexes are reported. A rebuild reads published source revisions and preserves record identities.
      </p>
    {:else}
      <ul class="space-y-1 text-[length:var(--text-sm)]">
        {#each current.indexes.entries as entry (entry.indexId)}
          <li class="rounded border p-2" style="border-color: var(--color-border)">
            <span>{entry.label}</span>
            <span style="color: var(--color-text-muted)"> · {entry.state}</span>
            {#if entry.detail}<p style="color: var(--color-text-muted)">{entry.detail}</p>{/if}
            {#if entry.state === "failed"}
              <!-- A failed rebuild leaves the previous index serving reads, so the page says so. -->
              <p style="color: var(--color-warning)">The previous index is still serving reads.</p>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</section>
