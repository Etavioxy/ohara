import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { authenticatedUser, inputEditorFor, INPUT_FILENAMES } from "../../../src/host/inputs.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-input-editor-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docs/views/workspace-editor.md` §Target routing: `about_me` and `whither` are "whole-file
 * replacement of a user-authored input", owned by [run-lifecycle](../docs/run-lifecycle.md).
 *
 * The editor component already has a `document` state and a `dirty`/`conflicted` vocabulary; what
 * was missing is this: a read that reports the revision the text was loaded at, and a save that
 * refuses when the file moved underneath it. Without the revision a save would overwrite an edit
 * the reader never saw, and the component's `conflicted` state could never be reached.
 */
describe("inputEditorFor", () => {
  const user = authenticatedUser("user-1");

  it("reads the text and the revision it was loaded at", async () => {
    const dir = await root();
    await writeFile(join(dir, INPUT_FILENAMES.aboutMe), "I work on parsers.", "utf8");
    const editor = inputEditorFor(dir);

    const loaded = editor.read("about-me", user);
    expect(loaded?.text).toBe("I work on parsers.");
    expect(loaded?.revision.length).toBeGreaterThan(0);
  });

  it("gives the same text the same revision, across separate reads", async () => {
    // The revision identifies the content, not the moment it was read: a reader who opens the
    // editor twice without editing has not changed anything, and a revision that moved on every
    // read would report a conflict against itself.
    const dir = await root();
    await writeFile(join(dir, INPUT_FILENAMES.whither), "Ship the parser.", "utf8");
    const editor = inputEditorFor(dir);

    expect(editor.read("whither", user)?.revision).toBe(editor.read("whither", user)?.revision);
  });

  it("gives different text a different revision", async () => {
    const dir = await root();
    const editor = inputEditorFor(dir);
    await writeFile(join(dir, INPUT_FILENAMES.whither), "one", "utf8");
    const first = editor.read("whither", user)?.revision;
    await writeFile(join(dir, INPUT_FILENAMES.whither), "two", "utf8");

    expect(editor.read("whither", user)?.revision).not.toBe(first);
  });

  it("saves when the file still holds the revision the caller loaded", async () => {
    const dir = await root();
    await writeFile(join(dir, INPUT_FILENAMES.aboutMe), "old", "utf8");
    const editor = inputEditorFor(dir);
    const loaded = editor.read("about-me", user)!;

    const result = editor.save("about-me", user, loaded.revision, "new");
    expect(result.kind).toBe("saved");
    expect(await readFile(join(dir, INPUT_FILENAMES.aboutMe), "utf8")).toBe("new");
  });

  it("refuses a save based on a revision the file no longer holds", async () => {
    // The whole reason the editor has a `conflicted` state: another writer reached the file first,
    // and the reader's text is based on a version that no longer exists. Overwriting it would
    // discard an edit the reader never saw.
    const dir = await root();
    await writeFile(join(dir, INPUT_FILENAMES.aboutMe), "first", "utf8");
    const editor = inputEditorFor(dir);
    const stale = editor.read("about-me", user)!;
    await writeFile(join(dir, INPUT_FILENAMES.aboutMe), "someone else's edit", "utf8");

    const result = editor.save("about-me", user, stale.revision, "mine");
    expect(result.kind).toBe("conflict");
    expect(await readFile(join(dir, INPUT_FILENAMES.aboutMe), "utf8")).toBe("someone else's edit");
  });

  it("reports the current text with a conflict, so the reader can compare", async () => {
    // `docs/views/workspace-editor.md`: the editor shows the revision it is based on and offers a
    // comparison. A refusal that did not carry the current text would leave the reader unable to
    // see what they are being asked to choose between.
    const dir = await root();
    await writeFile(join(dir, INPUT_FILENAMES.whither), "first", "utf8");
    const editor = inputEditorFor(dir);
    const stale = editor.read("whither", user)!;
    await writeFile(join(dir, INPUT_FILENAMES.whither), "theirs", "utf8");

    const result = editor.save("whither", user, stale.revision, "mine");
    expect(result.kind).toBe("conflict");
    if (result.kind !== "conflict") throw new Error("unreachable");
    expect(result.current?.text).toBe("theirs");
  });

  it("reads an input that does not exist yet as absent, not as empty text", async () => {
    // "Empty input can be saved with a visible missing-context warning" ([user-guide]) — so empty
    // and missing are different facts. Reporting `""` for a missing file would make the first save
    // look like an edit of a file the user had already emptied.
    const dir = await root();

    expect(inputEditorFor(dir).read("about-me", user)).toBeUndefined();
  });

  it("saves a first edit when the input does not exist yet", async () => {
    // The reader creates the file by saving it, so a conflict check that required a previous
    // revision would make the first save impossible.
    const dir = await root();
    const editor = inputEditorFor(dir);
    const loaded = editor.read("about-me", user);
    expect(loaded).toBeUndefined();

    const result = editor.save("about-me", user, "", "first words");
    expect(result.kind).toBe("saved");
    expect(await readFile(join(dir, INPUT_FILENAMES.aboutMe), "utf8")).toBe("first words");
  });

  it("writes the file readable only by the host user", async () => {
    // These are the reader's own words about themselves. `docs/run-lifecycle.md` §Inputs keeps
    // them host-user-only on the read path, and the write path is the same file.
    const dir = await root();
    const editor = inputEditorFor(dir);
    editor.save("about-me", user, "", "private");

    const { stat } = await import("node:fs/promises");
    const mode = (await stat(join(dir, INPUT_FILENAMES.aboutMe))).mode & 0o777;
    expect(mode & 0o077).toBe(0);
  });

  it("refuses an edit from a principal that is not the host user", async () => {
    // The host produces `host-user` only after authenticating the caller. Anything else reaching
    // this seam is a bug in the caller, and the file is not a place to discover that later.
    const dir = await root();
    const editor = inputEditorFor(dir);

    expect(() => editor.read("about-me", { kind: "agent", id: "execution-1" } as never)).toThrow();
  });
});
