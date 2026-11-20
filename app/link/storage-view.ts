/**
 * The Storage Management surface's state.
 *
 * `docs/views/storage-management.md` §Page contract makes the interface below the
 * `viewState` payload of the `storage` view kind, and §Empty, failure and waiting states
 * requires each situation to be distinguishable. This module owns that distinction: what
 * the host has not exposed is reported as unavailable with a reason, never as an empty
 * list or a zero.
 *
 * Storage operations are not implemented in this build — the host serves no route for
 * archives, backups, restore or index rebuild — so the sections report that honestly
 * rather than offering controls that would do nothing.
 */

export const STORAGE_USAGE_CATEGORIES = [
  { id: "database", label: "Database" },
  { id: "sessions", label: "Native sessions" },
  { id: "objects", label: "Objects" },
  { id: "memory", label: "Memory repository" },
  { id: "archives", label: "Archives" },
  { id: "backups", label: "Backups" },
] as const;

export type StorageUsageViewModel = Partial<Record<(typeof STORAGE_USAGE_CATEGORIES)[number]["id"], {
  bytes: number; measuredAt: string;
}>>;

/** The sections the page offers, in the order the contract lists them. */
export const STORAGE_SECTIONS = [
  { id: "usage", label: "Usage" },
  { id: "archive", label: "Archive" },
  { id: "backup", label: "Backup" },
  { id: "restore", label: "Restore" },
  { id: "index", label: "Index" },
] as const;

export type StorageSectionId = (typeof STORAGE_SECTIONS)[number]["id"];

/** Reads the section a view state names, when it names a declared one. */
export function readStorageSection(value: unknown): StorageSectionId | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const section = (value as Record<string, unknown>)["section"];
  return STORAGE_SECTIONS.find((candidate) => candidate.id === section)?.id;
}

/** One archived bundle, as the contract declares it. */
export interface ArchiveEntryView {
  archiveId: string;
  manifestRef: string;
  memberCount: number;
  bytes: number;
  state: "verified" | "incomplete" | "failed";
  createdAt: string;
}

/** One export bundle, as the contract declares it. */
export interface BackupEntryView {
  backupId: string;
  manifestRef: string;
  cutSequence: number;
  bytes: number;
  destination: { kind: "local_directory"; path: string } | { kind: "remote"; remoteName: string };
  state: "complete" | "failed" | "in_progress";
  failureReason?: string;
}

/** One derived index, as the index section reports it. */
export interface IndexEntryView {
  indexId: string;
  label: string;
  state: "current" | "rebuilding" | "failed";
  /** What the previous index is doing while a rebuild runs, or what failed. */
  detail?: string;
}

/**
 * What one storage section currently knows.
 *
 * `unavailable` is the state this build is in for every section: the host exposes no
 * storage route yet. It is modelled rather than special-cased so a section that gains a
 * source later fills a different arm instead of the page changing shape.
 */
export type StorageSectionState<Entry> =
  | { kind: "unavailable"; reason: string }
  | { kind: "loading" }
  | { kind: "ready"; entries: Entry[] };

/**
 * The page's whole state, as the renderer receives it.
 *
 * Usage is separate from the list sections because its unknowns are per category: one
 * category can be measured while another cannot, and the contract requires a partial
 * total to say so rather than presenting itself as complete.
 */
export interface StorageManagementViewModel {
  usage: StorageUsageViewModel;
  /** Why usage is entirely unknown, when no category has a measurement. */
  usageUnavailableReason?: string;
  archives: StorageSectionState<ArchiveEntryView>;
  backups: StorageSectionState<BackupEntryView>;
  indexes: StorageSectionState<IndexEntryView>;
  /** Whether a restore destination check can be made at all. */
  restore: { kind: "unavailable"; reason: string } | { kind: "available"; activeRoots: string[] };
}

/**
 * The state this build can report.
 *
 * Every section names the same missing capability rather than inventing entries: the
 * host has no storage endpoint, so a list here would be a list of nothing the client
 * read. The reason says which capability is absent, because "unavailable" alone does not
 * tell a reader whether to wait, fix a connection, or do without.
 */
export function emptyStorageManagement(): StorageManagementViewModel {
  const reason = "This host does not expose a storage route yet, so nothing can be listed or measured here.";
  return {
    usage: {},
    usageUnavailableReason: "No storage measurement is available from this host.",
    archives: { kind: "unavailable", reason },
    backups: { kind: "unavailable", reason },
    indexes: { kind: "unavailable", reason },
    restore: {
      kind: "unavailable",
      reason: "Restoring requires a bundle to verify and a destination check this host cannot perform yet.",
    },
  };
}

/**
 * The total of the categories that were measured.
 *
 * `docs/views/storage-management.md` §Usage: "A category whose size cannot be
 * determined shows unknown rather than zero. Totals exclude unknown categories and
 * state that they are partial, so a partial total is never presented as complete."
 */
export function storageTotal(usage: StorageUsageViewModel): { bytes: number; measured: number; partial: boolean } {
  const measured = STORAGE_USAGE_CATEGORIES
    .map((category) => usage[category.id]?.bytes)
    .filter((bytes): bytes is number => typeof bytes === "number");
  return {
    bytes: measured.reduce((sum, bytes) => sum + bytes, 0),
    measured: measured.length,
    // Partial is about the categories, not the total: a total over some categories is a
    // real number, and calling it complete is the mistake.
    partial: measured.length < STORAGE_USAGE_CATEGORIES.length,
  };
}
