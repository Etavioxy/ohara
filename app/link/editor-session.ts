import type { StoredDraft, WorkspacePersistence } from "./workspace-persistence.js";

interface EditorDocument {
  hostId: string;
  recordRef: string;
}

interface PublishedRevision {
  revision: string;
  text: string;
}

export class EditorRevisionConflict extends Error {
  constructor(readonly current: PublishedRevision) {
    super("The published revision has changed");
  }
}

interface EditorOwner {
  read(document: EditorDocument): Promise<PublishedRevision>;
  save(request: { document: EditorDocument; text: string; expectedRevision: string }): Promise<PublishedRevision>;
}

interface EditorSessionOptions {
  document: EditorDocument;
  profileId: string;
  owner: EditorOwner;
  persistence: Pick<WorkspacePersistence, "readDraft" | "saveDraft" | "discardDraft">;
  now(): string;
}

/** Local editing and explicit owner writes are separate operations. */
export async function openEditorSession({ document, profileId, owner, persistence, now }: EditorSessionOptions) {
  const draftRef = JSON.stringify([document.hostId, document.recordRef]);
  let published = await owner.read(document);
  let draft = await persistence.readDraft(profileId, draftRef);
  let text = draft?.text ?? published.text;
  let baseRevision = draft === undefined ? published.revision : draft.baseRevision;
  let unsaved = false;
  let queue = Promise.resolve();

  function serial<Result>(action: () => Promise<Result>): Promise<Result> {
    const result = queue.then(action);
    queue = result.then(() => {}, () => {});
    return result;
  }

  async function saveDraft(next: string, base: string | undefined): Promise<boolean> {
    let saved: StoredDraft | undefined;
    try {
      saved = await persistence.saveDraft(profileId, { draftRef, text: next, updatedAt: now(),
        ...(base === undefined ? {} : { baseRevision: base }) }, draft?.revision ?? null);
    } catch {
      // Keep the working text available even if the local transaction fails.
    }
    unsaved = saved === undefined;
    if (saved !== undefined) draft = saved;
    return saved !== undefined;
  }

  async function removeDraft(): Promise<boolean> {
    if (draft === undefined) return true;
    try {
      if (!await persistence.discardDraft(profileId, draftRef, draft.revision)) return false;
      draft = undefined;
      return true;
    } catch {
      return false;
    }
  }

  return {
    state() {
      const status = unsaved ? "unsaved" : draft === undefined ? "clean"
        : baseRevision !== published.revision ? "conflicted" : "dirty";
      return { text, status, published, draftRef } as const;
    },
    edit(next: string) {
      return serial(async () => {
        text = next;
        return saveDraft(next, baseRevision);
      });
    },
    keepDraftOnCurrentRevision() {
      return serial(async () => {
        if (draft === undefined || !await saveDraft(text, published.revision)) return false;
        baseRevision = published.revision;
        return true;
      });
    },
    discardDraft() {
      return serial(async () => {
        if (!await removeDraft()) return false;
        text = published.text;
        baseRevision = published.revision;
        unsaved = false;
        return true;
      });
    },
    publish() {
      return serial(async () => {
        if (unsaved || draft === undefined || baseRevision !== published.revision) return false;
        try {
          published = await owner.save({ document, text, expectedRevision: baseRevision });
        } catch (error) {
          if (!(error instanceof EditorRevisionConflict)) throw error;
          published = error.current;
          return false;
        }
        text = published.text;
        baseRevision = published.revision;
        unsaved = !await removeDraft();
        return true;
      });
    },
  };
}
