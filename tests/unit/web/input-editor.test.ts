import { describe, expect, it } from "vitest";
import { editorPanelStateOf } from "../../../app/link/input-editor.js";

/**
 * `docs/views/workspace-editor.md` §Save and conflict: "A save submits the target's expected
 * revision together with the text. A stale expected revision returns a conflict; the editor keeps
 * the draft, shows the current revision and offers a diff between the draft and the current
 * content."
 *
 * `WorkspaceEditor` has had a `document` state with `clean`/`dirty`/`conflicted`/`unsaved` status
 * since before this work, and `App.svelte` never built one: the editor tab rendered
 * `{ kind: "unavailable" }` unconditionally. This is the derivation that turns the route's answer
 * into the model the component already knows how to draw.
 *
 * The states are not interchangeable. `unavailable` says the host cannot serve this input at all;
 * `loading` says the answer has not arrived; a `document` with `conflicted` says the reader's text
 * is based on a revision that has since moved. Collapsing any two of them would report a different
 * fact from the one that is true.
 */
describe("editorPanelStateOf", () => {
  const route = "http://127.0.0.1:49221";

  it("reports loading before the host has answered", () => {
    expect(editorPanelStateOf({ kind: "pending" })).toEqual({ kind: "loading" });
  });

  it("draws the text the host returned with the revision it was loaded at", () => {
    const state = editorPanelStateOf({
      kind: "loaded",
      text: "I work on parsers.",
      revision: "abc123",
    });

    expect(state).toMatchObject({ kind: "document", text: "I work on parsers.", revision: "abc123", status: "clean" });
  });

  it("shows an input that does not exist yet as an empty document, not as unavailable", () => {
    // The reader creates the file by saving it, so a first-run editor with no file is the ordinary
    // case. Reporting `unavailable` would tell them the host cannot do something it can.
    const state = editorPanelStateOf({ kind: "loaded", text: null, revision: null });

    expect(state).toMatchObject({ kind: "document", text: "", status: "clean" });
    // No revision means nothing to compare against: the first save is not a conflict.
    expect((state as { revision?: string }).revision).toBeUndefined();
  });

  it("reports a host without the route as unavailable, with the host's own reason", () => {
    // 503 is a capability the host does not have, and the editor says so rather than showing an
    // empty document the reader would edit and then fail to save.
    const state = editorPanelStateOf({ kind: "unavailable", reason: "This host does not serve its inputs for editing." });

    expect(state).toEqual({ kind: "unavailable", reason: "This host does not serve its inputs for editing." });
  });

  it("keeps the reader's text and marks it conflicted when the revision moved", () => {
    // §Save and conflict: "the editor keeps the draft, shows the current revision and offers a diff
    // between the draft and the current content". Both texts are carried for that diff.
    const state = editorPanelStateOf({
      kind: "conflict",
      draft: "my words",
      current: { text: "their words", revision: "def456" },
    });

    expect(state).toMatchObject({
      kind: "document",
      text: "my words",
      publishedText: "their words",
      revision: "def456",
      status: "conflicted",
    });
  });

  it("keeps the reader's text when the file was deleted underneath them", () => {
    // A conflict with no current text is a deletion, not an empty file. The draft is still the
    // reader's, and discarding it for them would lose work they never chose to lose.
    const state = editorPanelStateOf({ kind: "conflict", draft: "my words", current: null });

    expect(state).toMatchObject({ kind: "document", text: "my words", status: "conflicted" });
    expect((state as { publishedText?: string }).publishedText).toBeUndefined();
  });

  it("shows a failed save as unsaved rather than as clean", () => {
    // "A failed save leaves the draft intact and reports the owner's error code." A document that
    // still reads `clean` after a refusal would tell the reader their words are stored.
    const state = editorPanelStateOf({
      kind: "save-failed",
      draft: "my words",
      revision: "abc123",
      error: "The input could not be written.",
    });

    expect(state).toMatchObject({ kind: "document", text: "my words", status: "unsaved", error: "The input could not be written." });
  });

  it("shows a successful save as clean at the new revision", () => {
    const state = editorPanelStateOf({
      kind: "saved",
      text: "my words",
      revision: "ghi789",
    });

    expect(state).toMatchObject({ kind: "document", text: "my words", revision: "ghi789", status: "clean" });
  });

  it("marks an edited document dirty without touching the published text", () => {
    // The published text stays what the host last returned, so the diff has a base. Replacing it
    // with the draft would make a comparison of the draft against itself.
    const state = editorPanelStateOf({
      kind: "edited",
      text: "my words so far",
      publishedText: "I work on parsers.",
      revision: "abc123",
    });

    expect(state).toMatchObject({ kind: "document", text: "my words so far", publishedText: "I work on parsers.", status: "dirty" });
  });
});

/**
 * The route's answers, as the derivation reads them.
 *
 * These are the shapes `GET`/`PUT /api/inputs/:kind` produce. Stating them here rather than
 * importing the server keeps the derivation testable without a host; the route test asserts the
 * server side separately, and a change to either has to keep this pair honest.
 */
describe("the route answers this derivation understands", () => {
  const route = "http://127.0.0.1:49221";

  it("reads a null revision as an absent file", () => {
    expect(editorPanelStateOf({ kind: "loaded", text: null, revision: null })).toMatchObject({ status: "clean", text: "" });
  });

  it("carries a conflict's current text when there is one", () => {
    expect(
      editorPanelStateOf({ kind: "conflict", draft: "mine", current: { text: "theirs", revision: "r2" } }),
    ).toMatchObject({ publishedText: "theirs" });
  });

  it("says which route answered, so a reader is not sent to another host", () => {
    // `docs/desktop-app.md` §Remote hosts treats a page under a remote origin as data. The state
    // names the origin it was loaded from so a tab cannot silently show one host's input as
    // another's.
    const state = editorPanelStateOf({ kind: "loaded", text: "x", revision: "r1", origin: route });

    expect((state as { origin?: string }).origin).toBe(route);
  });
});
