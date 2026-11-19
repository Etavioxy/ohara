import { IDBFactory } from "fake-indexeddb";
import { expect, it } from "vitest";
import { EditorRevisionConflict, openEditorSession } from "../../../app/link/editor-session.js";
import { openWorkspacePersistence } from "../../../app/link/workspace-persistence.js";

it("restores the private draft without saving to the host and requires a decision on base conflict", async () => {
  const persistence = await openWorkspacePersistence(new IDBFactory());
  const document = { hostId: "host", recordRef: "ohara://memory/notes" };
  let published = { revision: "1", text: "published" };
  const writes: Array<{ document: typeof document; text: string; expectedRevision: string }> = [];
  const owner = {
    read: async () => published,
    save: async (request: (typeof writes)[number]) => {
      writes.push(request);
      if (request.expectedRevision !== published.revision) throw new EditorRevisionConflict(published);
      return { revision: "3", text: request.text };
    },
  };
  const open = () => openEditorSession({ document, profileId: "profile", owner, persistence, now: () => "2026-01-02T09:00:00Z" });
  try {
    const original = await open();
    await original.edit("private draft");
    expect(writes).toEqual([]);
    published = { revision: "2", text: "someone else's revision" };
    const reopened = await open();
    expect(reopened.state()).toMatchObject({ text: "private draft", status: "conflicted", published });
    expect(await reopened.publish()).toBe(false);
    expect(writes).toEqual([]);
    await reopened.keepDraftOnCurrentRevision();
    published = { revision: "external", text: "a newer edit" };
    expect(await reopened.publish()).toBe(false);
    expect(reopened.state()).toMatchObject({ text: "private draft", status: "conflicted", published });
    await reopened.keepDraftOnCurrentRevision();
    expect(await reopened.publish()).toBe(true);
    expect(writes.map(({ expectedRevision }) => expectedRevision)).toEqual(["2", "external"]);
    expect(reopened.state()).toMatchObject({ status: "clean", published: { revision: "3", text: "private draft" } });
    expect(await persistence.readDraft("profile", reopened.state().draftRef)).toBeUndefined();
  } finally {
    persistence.close();
  }
});
