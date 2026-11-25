import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { openInputEditing } from "../../../app/link/input-editing.js";
import { openWorkspacePersistence } from "../../../app/link/workspace-persistence.js";

/**
 * An editor's draft survives the window that typed it.
 *
 * `docs/views/workspace-editor.md` §Drafts: "A draft is written locally as the reader types, keyed by target
 * identity and base revision." `docs/app-workspace.md` §State and meaningful operations puts the bodies in a
 * private revisioned draft store under the page's own origin, so the store is the thing that has to hold them —
 * an in-memory map dies with the window and a restart shows the published text as if nothing had been typed.
 *
 * Two views of one target are one draft, because the key is the target: `workspace-editor` §Drafts keys by target
 * identity, and the shell can open the same editor in two regions.
 *
 * The store is a real `IDBFactory` and a real persistence module; only the host, which is another process
 * entirely, is scripted.
 */
describe("input editing", () => {
  it("restores what was typed after the window is reopened", async () => {
    const factory = new IDBFactory();
    const host = scriptedHost({ revision: "1", text: "published" });

    const first = await openInputEditing({ ...(await options(factory, host)) });
    await first.open("editor-about-me");
    await first.edit("editor-about-me", "typed but not saved");

    // A second window: new persistence handle, same underlying store, as a restart has.
    const second = await openInputEditing({ ...(await options(factory, host)) });
    const reopened = await second.open("editor-about-me");

    expect(reopened.text).toBe("typed but not saved");
    expect(reopened.status).toBe("dirty");
  });

  it("is one draft for two views of the same target", async () => {
    const factory = new IDBFactory();
    const host = scriptedHost({ revision: "1", text: "published" });
    const editing = await openInputEditing({ ...(await options(factory, host)) });

    // The two ids the shell opens for one target: a tab and the split beside it.
    await editing.open("editor-about-me");
    await editing.open("editor-about-me-split");
    await editing.edit("editor-about-me", "typed in the left column");

    expect((await editing.open("editor-about-me-split")).text).toBe("typed in the left column");
  });

  it("is the same draft for the third split of one target", async () => {
    // The shell keeps splitting: `editor-about-me-split-2` is a real view id, and an exact-match table both missed
    // it and threw, which took the whole workspace restore with it.
    const factory = new IDBFactory();
    const editing = await openInputEditing({ ...(await options(factory, scriptedHost({ revision: "1", text: "published" }))) });
    await editing.open("editor-about-me");
    await editing.edit("editor-about-me", "typed once");

    expect((await editing.open("editor-about-me-split-2")).text).toBe("typed once");
  });

  it("publishes the draft and leaves nothing behind", async () => {
    const factory = new IDBFactory();
    const host = scriptedHost({ revision: "1", text: "published" });
    const editing = await openInputEditing({ ...(await options(factory, host)) });
    await editing.open("editor-about-me");
    await editing.edit("editor-about-me", "to be published");

    expect(await editing.publish("editor-about-me")).toBe(true);

    const persistence = await openWorkspacePersistence(factory);
    expect(await persistence.readDraft("profile", draftRefOf("ohara://input/about-me"))).toBeUndefined();
  });
});

/** The inputs the module takes besides the shell's own wiring. */
async function options(factory: IDBFactory, host: ScriptedHost) {
  return {
    profileId: "profile",
    persistence: await openWorkspacePersistence(factory),
    host,
    now: () => "2026-01-02T09:00:00Z",
  };
}

/** The key a draft is stored under: target identity, as `workspace-editor` §Drafts requires. */
function draftRefOf(recordRef: string): string {
  return JSON.stringify(["http://127.0.0.1:4511", recordRef]);
}

interface ScriptedHost {
  read(recordRef: string): Promise<{ revision: string; text: string }>;
  save(request: { recordRef: string; text: string; expectedRevision: string }): Promise<{ revision: string; text: string }>;
}

/** The host, scripted: it holds the published text and advances its revision on a save. */
function scriptedHost(published: { revision: string; text: string }): ScriptedHost {
  let current = published;
  return {
    read: async () => current,
    save: async (request) => {
      current = { revision: String(Number(current.revision) + 1), text: request.text };
      return current;
    },
  };
}
