import { describe, expect, it } from "vitest";
import { handOffPage } from "../../../desktop/src/page-handoff.js";

/**
 * `docs/desktop-app.md` §Windows and layout: "A page moved between windows is handed off
 * atomically: the destination receives the page state before the source removes it, and the move
 * does not re-send a control action."
 *
 * Both halves are about what a user loses if the order is wrong. Removing before delivering
 * leaves the page in neither window; re-sending a control action runs it twice, so a window move
 * would submit a request the user typed once.
 */
describe("handOffPage", () => {
  const page = { pageId: "page-1", kind: "run" as const, viewState: { tab: 2, scroll: 40 } };
  const order: string[] = [];
  const source = {
    remove: async (pageId: string): Promise<void> => void order.push(`remove:${pageId}`),
  };
  const destination = {
    receive: async (received: typeof page): Promise<void> => void order.push(`receive:${received.pageId}`),
  };

  it("delivers to the destination before removing from the source", async () => {
    order.length = 0;
    await handOffPage({ page, source, destination });

    expect(order).toEqual(["receive:page-1", "remove:page-1"]);
  });

  it("carries the page state, not a reference to the source window", async () => {
    // The destination may be in a different renderer process, so a state it has to reach back
    // for is a state it may not be able to reach.
    let received: { viewState: unknown } | undefined;
    await handOffPage({
      page,
      source,
      destination: { receive: async (value) => void (received = value) },
    });

    expect(received?.viewState).toEqual({ tab: 2, scroll: 40 });
  });

  it("leaves the page in the source when delivery fails", async () => {
    // The source still holds it, so the user keeps a page they can see rather than one that
    // vanished from both windows.
    order.length = 0;
    await expect(
      handOffPage({
        page,
        source,
        destination: {
          receive: async () => {
            throw new Error("destination closed");
          },
        },
      }),
    ).rejects.toThrow("destination closed");
    expect(order).toEqual([]);
  });

  it("does not re-send a control action", async () => {
    // "the move does not re-send a control action": a page whose state records a submitted
    // request must not submit it again from the other window.
    const sent: string[] = [];
    await handOffPage({
      page,
      source,
      destination: { receive: async () => undefined },
      resendAction: async (action: string) => void sent.push(action),
    });

    expect(sent).toEqual([]);
  });

  it("reports a source that cannot let go, after the destination already has it", async () => {
    // The page exists twice rather than nowhere. Reporting it is what lets the caller close the
    // window the user asked to close, instead of leaving two windows with one page and no
    // explanation.
    await expect(
      handOffPage({
        page,
        source: {
          remove: async () => {
            throw new Error("source window is gone");
          },
        },
        destination,
      }),
    ).rejects.toThrow("source window is gone");
  });
});
