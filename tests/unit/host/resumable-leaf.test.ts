import { describe, expect, it } from "vitest";
import { resumableLeafIn } from "../../../src/host/resumable-leaf.js";

/**
 * `docs/run-lifecycle.md` §Checkpoints: "`resumeEntryId` is that entry or a preceding native
 * entry with coherent tool-use/result history… An entry with a tool call still awaiting a
 * result is not a resumable model-context leaf."
 *
 * The check existed as an option on `CheckpointService` with no production value, so the
 * service compared `isResumableLeaf !== undefined` and then skipped: a checkpoint taken
 * mid-tool-call was published as resumable, and a resume from it would start a generation
 * whose first model context contains a call with no result.
 */
describe("the resumable leaf", () => {
  it("accepts a completed assistant turn", () => {
    const entries = [
      { id: "e1", type: "message", message: { role: "user", content: "do it" } },
      { id: "e2", type: "message", message: { role: "assistant", content: [{ type: "text", text: "done" }] } },
    ];

    expect(resumableLeafIn(entries, "e2")).toBe(true);
  });

  it("refuses a position whose tool call has no result", () => {
    const entries = [
      { id: "e1", type: "message", message: { role: "user", content: "run it" } },
      {
        id: "e2",
        type: "message",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "call-1", name: "bash", arguments: {} }],
        },
      },
    ];

    // "Pi cannot resume an in-flight tool frame": the next context would carry a call whose
    // result never existed.
    expect(resumableLeafIn(entries, "e2")).toBe(false);
  });

  it("accepts the position once the result has landed", () => {
    const entries = [
      {
        id: "e1",
        type: "message",
        message: { role: "assistant", content: [{ type: "toolCall", id: "call-1", name: "bash", arguments: {} }] },
      },
      { id: "e2", type: "message", message: { role: "toolResult", toolCallId: "call-1", content: [] } },
    ];

    // The pair is coherent, so the position after it is a leaf the model can continue from.
    expect(resumableLeafIn(entries, "e2")).toBe(true);
  });

  it("refuses a position that does not exist", () => {
    expect(resumableLeafIn([{ id: "e1", type: "message", message: { role: "user", content: "x" } }], "missing")).toBe(false);
  });

  it("treats an entry carrying no message as resumable", () => {
    // A label, model change or compaction entry holds no conversation state: nothing about it
    // can leave a call unanswered.
    expect(resumableLeafIn([{ id: "e1", type: "model_change" }], "e1")).toBe(true);
  });
});
