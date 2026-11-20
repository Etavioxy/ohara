/// <reference lib="dom" />

import type { WorkspaceOperation, WorkspaceSnapshot } from "./workspace.js";
import { hasRestorableWorkspace } from "./workspace-restore.js";

const DATABASE_NAME = "ohara-workspace";
const SNAPSHOTS = "snapshots";
const JOURNAL = "operations";
const DRAFTS = "drafts";

export interface DraftContent {
  draftRef: string;
  text: string;
  updatedAt: string;
  baseRevision?: string;
}

export interface StoredDraft extends DraftContent {
  revision: number;
}

interface DraftRow extends StoredDraft {
  profileId: string;
}

export interface SavedWorkspace {
  snapshot: WorkspaceSnapshot;
  operations: WorkspaceOperation[];
}

export interface WorkspacePersistence {
  load(profileId: string): Promise<SavedWorkspace | undefined>;
  save(snapshot: WorkspaceSnapshot, expectedRevision: number | null, operation?: WorkspaceOperation): Promise<"saved" | "conflict">;
  readDraft(profileId: string, draftRef: string): Promise<StoredDraft | undefined>;
  saveDraft(profileId: string, draft: DraftContent, expectedRevision: number | null): Promise<StoredDraft | undefined>;
  discardDraft(profileId: string, draftRef: string, expectedRevision: number): Promise<boolean>;
  /**
   * Removes this profile's interface-operation journal.
   *
   * The snapshot's own history (closed views, navigation) is the reducer's to clear; the
   * journal is the store's, and one entry owns both halves.
   */
  clearJournal?(profileId: string): Promise<void>;
  /**
   * Removes every draft this profile holds, returning how many existed.
   *
   * The count is what the entry reports afterwards, so it is measured from the same
   * transaction that deletes: counting first and deleting after would let a draft
   * written in between be reported as removed without being removed.
   */
  clearDrafts?(profileId: string): Promise<number>;
  close(): void;
}

interface WorkspaceSession {
  snapshot: WorkspaceSnapshot;
  save(snapshot: WorkspaceSnapshot, operation?: WorkspaceOperation): Promise<boolean>;
  /**
   * Drops the interface-operation journal for this profile.
   *
   * `docs/app-workspace.md` §Clearing local state: Clear history removes the
   * "interface-operation journal, closed views, window history, navigation records" and
   * does not remove drafts or host records. The journal lives here rather than in the
   * snapshot, so the entry has to reach it here; the rest of the scope is the reducer's.
   */
  clearHistory?(): Promise<void>;
  /**
   * Drops every unsaved draft for this profile.
   *
   * Returns how many it removed, because the contract requires the actual scope
   * afterwards and a count the caller can report is the difference between "cleared
   * drafts" and "cleared the drafts that existed".
   */
  clearDrafts?(): Promise<number>;
}

/** Serializes one window's writes without overwriting another window's revision. */
export async function openWorkspaceSession(initial: WorkspaceSnapshot, persistence: WorkspacePersistence): Promise<WorkspaceSession> {
  const saved = await persistence.load(initial.profileId);
  if (saved !== undefined) {
    if (saved.snapshot?.schemaVersion !== initial.schemaVersion) throw new Error("Unsupported workspace format");
    if (!hasRestorableWorkspace(saved.snapshot, initial.profileId)) throw new Error("Invalid workspace layout");
  }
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
    async clearHistory() {
      // Queued behind the pending snapshot write so the journal is not cleared while a
      // save that names a revision is still landing: the save would record an entry the
      // clear had already reported as gone.
      await previousWrite;
      await persistence.clearJournal?.(initial.profileId);
    },
    async clearDrafts() {
      await previousWrite;
      return await persistence.clearDrafts?.(initial.profileId) ?? 0;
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
    const request = factory.open(DATABASE_NAME, 2);
    request.onupgradeneeded = (event) => {
      const database = request.result;
      if (event.oldVersion < 1) {
        database.createObjectStore(SNAPSHOTS, { keyPath: "profileId" });
        database.createObjectStore(JOURNAL, { keyPath: ["profileId", "revision"] }).createIndex("profile", "profileId");
      }
      database.createObjectStore(DRAFTS, { keyPath: ["profileId", "draftRef"] });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      resolve(workspacePersistence(database));
    };
  });
}

function storedDraft(row: DraftRow): StoredDraft {
  return { draftRef: row.draftRef, text: row.text, updatedAt: row.updatedAt, revision: row.revision,
    ...(row.baseRevision === undefined ? {} : { baseRevision: row.baseRevision }) };
}

async function mutateDraft<Result>(
  database: IDBDatabase, profileId: string, draftRef: string, expectedRevision: number | null,
  mutate: (drafts: IDBObjectStore) => Result,
): Promise<Result | undefined> {
  const transaction = database.transaction(DRAFTS, "readwrite");
  const completed = transactionComplete(transaction);
  const drafts = transaction.objectStore(DRAFTS);
  const request = drafts.get([profileId, draftRef]);
  let result: Result | undefined;
  request.onsuccess = () => {
    const previous: DraftRow | undefined = request.result;
    if ((previous?.revision ?? null) !== expectedRevision) return;
    try {
      result = mutate(drafts);
    } catch {
      transaction.abort();
    }
  };
  await completed;
  return result;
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
    async readDraft(profileId, draftRef) {
      const transaction = database.transaction(DRAFTS, "readonly");
      const completed = transactionComplete(transaction);
      const request = transaction.objectStore(DRAFTS).get([profileId, draftRef]);
      await completed;
      const row: DraftRow | undefined = request.result;
      return row === undefined ? undefined : storedDraft(row);
    },
    saveDraft(profileId, draft, expectedRevision) {
      return mutateDraft(database, profileId, draft.draftRef, expectedRevision, (drafts) => {
        const { draftRef, text, updatedAt, baseRevision } = draft;
        const row: DraftRow = { profileId, draftRef, text, updatedAt, revision: (expectedRevision ?? 0) + 1,
          ...(baseRevision === undefined ? {} : { baseRevision }) };
        drafts.put(row);
        return storedDraft(row);
      });
    },
    async discardDraft(profileId, draftRef, expectedRevision) {
      const discarded = await mutateDraft(database, profileId, draftRef, expectedRevision, (drafts) => {
        drafts.delete([profileId, draftRef]);
        return true;
      });
      return discarded === true;
    },
    async clearJournal(profileId) {
      const transaction = database.transaction(JOURNAL, "readwrite");
      const completed = transactionComplete(transaction);
      const journal = transaction.objectStore(JOURNAL);
      // The index names the profile; the whole profile's rows go, because the journal is
      // one history rather than a set of entries a reader could keep half of.
      const request = journal.index("profile").openCursor(profileId);
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor === null) return;
        cursor.delete();
        cursor.continue();
      };
      await completed;
    },
    async clearDrafts(profileId) {
      const transaction = database.transaction(DRAFTS, "readwrite");
      const completed = transactionComplete(transaction);
      const drafts = transaction.objectStore(DRAFTS);
      let removed = 0;
      // The key path is `[profileId, draftRef]`, so the range is every draft whose first
      // component is this profile — including drafts for targets the reader has closed.
      const request = drafts.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor === null) return;
        const key = cursor.key;
        if (Array.isArray(key) && key[0] === profileId) {
          cursor.delete();
          removed += 1;
        }
        cursor.continue();
      };
      await completed;
      return removed;
    },
    close: () => database.close(),
  };
}
