/**
 * Turns the host's answer about an input into the model the editor already draws.
 *
 * `docs/views/workspace-editor.md` §Save and conflict owns the states: a save submits the expected
 * revision with the text, a stale revision returns a conflict, and "the editor keeps the draft,
 * shows the current revision and offers a diff between the draft and the current content".
 * `WorkspaceEditor` has had that vocabulary — `loading`, `unavailable`, and a `document` whose
 * status is one of `clean`/`dirty`/`conflicted`/`unsaved` — since before there was anything to put
 * in it. `App.svelte` rendered `unavailable` unconditionally, which was true while the host served
 * no route and would become a lie once it did.
 *
 * This module is the middle: it names what the route answered, and it decides which of those
 * states that answer is. It holds no state and fetches nothing, so the mapping is testable without
 * a host and the transport stays a separate concern.
 */

/** What the host said about one input, as the route reports it. */
export type InputAnswer =
  /** Nothing has come back yet. */
  | { kind: "pending" }
  /** The file, its text and the revision it was read at. `null` means the file does not exist. */
  | { kind: "loaded"; text: string | null; revision: string | null; origin?: string }
  /** The host has no store for its inputs, so this tab cannot edit them. */
  | { kind: "unavailable"; reason: string }
  /** The save was refused because the file moved. `current` is `null` when it was deleted. */
  | { kind: "conflict"; draft: string; current: { text: string; revision: string } | null }
  /** The save was refused for another reason; the draft is intact. */
  | { kind: "save-failed"; draft: string; revision?: string; error: string }
  /** The save succeeded at a new revision. */
  | { kind: "saved"; text: string; revision: string }
  /** The reader is typing; nothing has been sent. */
  | { kind: "edited"; text: string; publishedText: string; revision?: string };

/** The `EditorPanelState` the component draws, restated here so the two cannot drift apart. */
export type EditorPanel = {
  kind: "loading";
} | {
  kind: "unavailable";
  reason: string;
} | {
  kind: "document";
  text: string;
  revision?: string;
  publishedText?: string;
  status: "clean" | "dirty" | "conflicted" | "unsaved";
  error?: string;
  origin?: string;
};

/**
 * Maps an answer to the panel state.
 *
 * Absent and empty stay distinct in the answer and become the same empty text here, because the
 * editor shows an empty document either way — but the revision differs, and that is what a save
 * depends on: no revision means the first save, and a revision means the file existed when it was
 * read.
 */
export function editorPanelStateOf(answer: InputAnswer): EditorPanel {
  switch (answer.kind) {
    case "pending":
      return { kind: "loading" };

    case "unavailable":
      return { kind: "unavailable", reason: answer.reason };

    case "loaded": {
      return {
        kind: "document",
        text: answer.text ?? "",
        // Absent rather than `""`: an input the reader has not created yet has no revision to
        // compare against, and a save sends an empty expectation for exactly that case.
        ...(answer.revision === null ? {} : { revision: answer.revision }),
        status: "clean",
        ...(answer.origin === undefined ? {} : { origin: answer.origin }),
      };
    }

    case "conflict": {
      // The draft is the reader's, so it is what the editor shows; the published text goes beside
      // it for the diff. A deletion carries no published text rather than an empty one — "the file
      // is gone" and "the file is empty" are different choices to offer.
      return {
        kind: "document",
        text: answer.draft,
        publishedText: answer.current?.text,
        ...(answer.current === null ? {} : { revision: answer.current.revision }),
        status: "conflicted",
      };
    }

    case "save-failed":
      // `unsaved`, not `clean`: the reader's words are not stored, and a document that read `clean`
      // after a refusal would say they were.
      return {
        kind: "document",
        text: answer.draft,
        ...(answer.revision === undefined ? {} : { revision: answer.revision }),
        status: "unsaved",
        error: answer.error,
      };

    case "saved":
      return { kind: "document", text: answer.text, revision: answer.revision, status: "clean" };

    case "edited":
      // The published text stays what the host last returned so a diff has a base. Replacing it
      // with the draft would compare the draft against itself.
      return {
        kind: "document",
        text: answer.text,
        publishedText: answer.publishedText,
        ...(answer.revision === undefined ? {} : { revision: answer.revision }),
        status: "dirty",
      };
  }
}
