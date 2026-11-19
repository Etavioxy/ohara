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
