/// <reference lib="dom" />

import type { WorkspaceOperation, WorkspaceSnapshot } from "./workspace.js";

const DATABASE_NAME = "ohara-workspace";
const SNAPSHOTS = "snapshots";
const JOURNAL = "operations";

export interface SavedWorkspace {
  snapshot: WorkspaceSnapshot;
  operations: WorkspaceOperation[];
}

export interface WorkspacePersistence {
  load(profileId: string): Promise<SavedWorkspace | undefined>;
  save(snapshot: WorkspaceSnapshot, expectedRevision: number | null, operation?: WorkspaceOperation): Promise<"saved" | "conflict">;
  close(): void;
}

interface WorkspaceSession {
  snapshot: WorkspaceSnapshot;
  save(snapshot: WorkspaceSnapshot, operation?: WorkspaceOperation): Promise<boolean>;
}

/** Serializes one window's writes without overwriting another window's revision. */
export async function openWorkspaceSession(initial: WorkspaceSnapshot, persistence: WorkspacePersistence): Promise<WorkspaceSession> {
  const saved = await persistence.load(initial.profileId);
  if (saved !== undefined && saved.snapshot.schemaVersion !== initial.schemaVersion) throw new Error("Unsupported workspace format");
  let revision = saved?.snapshot.revision ?? null;
  let previousWrite = Promise.resolve(true);
  return {
    snapshot: saved?.snapshot ?? initial,
    save(snapshot, operation) {
      previousWrite = previousWrite.then(async (canWrite) => {
        if (!canWrite || snapshot.profileId !== initial.profileId) return false;
        try {
          if (await persistence.save(snapshot, revision, operation) !== "saved") return false;
          revision = snapshot.revision;
          return true;
        } catch {
          return false;
        }
      });
      return previousWrite;
    },
  };
}

interface JournalEntry {
  profileId: string;
  revision: number;
  operation: WorkspaceOperation;
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Workspace transaction aborted"));
  });
}

export function openWorkspacePersistence(factory: IDBFactory): Promise<WorkspacePersistence> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      database.createObjectStore(SNAPSHOTS, { keyPath: "profileId" });
      database.createObjectStore(JOURNAL, { keyPath: ["profileId", "revision"] }).createIndex("profile", "profileId");
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      resolve(workspacePersistence(database));
    };
  });
}

function workspacePersistence(database: IDBDatabase): WorkspacePersistence {
  return {
    async load(profileId) {
      const transaction = database.transaction([SNAPSHOTS, JOURNAL], "readonly");
      const completed = transactionComplete(transaction);
      const snapshotRequest = transaction.objectStore(SNAPSHOTS).get(profileId);
      const journalRequest = transaction.objectStore(JOURNAL).index("profile").getAll(profileId);
      await completed;
      const snapshot: WorkspaceSnapshot | undefined = snapshotRequest.result;
      if (snapshot === undefined) return undefined;
      const entries: JournalEntry[] = journalRequest.result;
      return { snapshot, operations: entries.map(({ operation }) => operation) };
    },
    async save(snapshot, expectedRevision, operation) {
      const transaction = database.transaction([SNAPSHOTS, JOURNAL], "readwrite");
      const completed = transactionComplete(transaction);
      const snapshots = transaction.objectStore(SNAPSHOTS);
      const request = snapshots.get(snapshot.profileId);
      let outcome: "saved" | "conflict" = "conflict";
      request.onsuccess = () => {
        const previous: WorkspaceSnapshot | undefined = request.result;
        if ((previous?.revision ?? null) !== expectedRevision || (previous !== undefined && snapshot.revision <= previous.revision)) return;
        try {
          snapshots.put(snapshot);
          if (operation !== undefined) {
            const entry: JournalEntry = { profileId: snapshot.profileId, revision: snapshot.revision, operation };
            transaction.objectStore(JOURNAL).add(entry);
          }
          outcome = "saved";
        } catch {
          transaction.abort();
        }
      };
      await completed;
      return outcome;
    },
    close: () => database.close(),
  };
}
