import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openViewStateStore } from "../../../desktop/src/view-state-store.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function store() {
  const root = await mkdtemp(join(tmpdir(), "ohara-viewstate-"));
  roots.push(root);
  return openViewStateStore(root);
}

/**
 * `docs/desktop-app.md` §Windows and layout: "each restores its own tab groups, view state and
 * sidebar visibility." §Preload capabilities names the bridge operations `viewState.read` and
 * `viewState.write` — so a renderer writes a scope's state and reads it back on the next launch.
 *
 * The store is a file per scope rather than one document: two windows writing at once must not
 * overwrite each other's scopes, and a corrupt scope must not cost the others.
 */
describe("openViewStateStore", () => {
  it("returns what was written for a scope", async () => {
    const viewState = await store();
    await viewState.write("window-1", { tabs: [{ viewId: "a" }] });

    expect(await viewState.read("window-1")).toEqual({ tabs: [{ viewId: "a" }] });
  });

  it("keeps scopes apart", async () => {
    // "each restores its own": two windows share the store, not the state.
    const viewState = await store();
    await viewState.write("window-1", { sidebar: true });
    await viewState.write("window-2", { sidebar: false });

    expect(await viewState.read("window-1")).toEqual({ sidebar: true });
    expect(await viewState.read("window-2")).toEqual({ sidebar: false });
  });

  it("returns nothing for a scope that was never written", async () => {
    // A first launch, not an error: the window opens on its default layout.
    expect(await (await store()).read("window-1")).toBeUndefined();
  });

  it("keeps the last write, not every write", async () => {
    // The store is a snapshot, not a log: layout state is a value, and a history of values is a
    // second source of truth the renderer never asked for.
    const viewState = await store();
    await viewState.write("window-1", { tabs: 1 });
    await viewState.write("window-1", { tabs: 2 });

    expect(await viewState.read("window-1")).toEqual({ tabs: 2 });
  });

  it("survives a reopened store, which is what a restart is", async () => {
    const root = await mkdtemp(join(tmpdir(), "ohara-viewstate-"));
    roots.push(root);
    const first = await openViewStateStore(root);
    await first.write("window-1", { tabs: [1, 2] });

    const second = await openViewStateStore(root);
    expect(await second.read("window-1")).toEqual({ tabs: [1, 2] });
  });

  it("reports an unreadable scope as absent rather than failing the launch", async () => {
    // A truncated file is a crash during a previous write. Failing startup would leave the user
    // unable to open the application because of a layout they did not ask to keep.
    const root = await mkdtemp(join(tmpdir(), "ohara-viewstate-"));
    roots.push(root);
    const viewState = await openViewStateStore(root);
    await viewState.write("window-1", { tabs: [] });
    const { writeFile } = await import("node:fs/promises");
    await writeFile(join(root, "window-1.json"), '{"tabs": [');

    expect(await viewState.read("window-1")).toBeUndefined();
  });

  it("carries the shell's surface entries to the window", async () => {
    // §System tray: when no tray exists the entries "remain reachable in the main window". The
    // shell writes them into a scope the renderer reads; writing them to stdout satisfied nothing,
    // because no surface held them and nothing could read them back.
    const root = await mkdtemp(join(tmpdir(), "ohara-viewstate-"));
    roots.push(root);
    const viewState = await openViewStateStore(root);
    const entries = [{ kind: "open" }, { kind: "new-run" }];
    await viewState.write("shell-surfaces", { trayFallback: entries });

    // Read through a fresh store, which is what the renderer does on the next launch.
    const reopened = await openViewStateStore(root);
    expect(await reopened.read("shell-surfaces")).toEqual({ trayFallback: entries });
  });

  it("refuses a value carrying a credential or secret field", async () => {
    // `docs/app-workspace.md` §Restore and concurrent windows: "Credentials and secret-field input
    // are never placed in either store." The renderer writes through `viewState.write`, so this is
    // the last place that can refuse — and the only place that sees every scope.
    const viewState = await store();

    await expect(viewState.write("window-1", { token: "bearer-1" })).rejects.toThrow(/secret|credential/);
    await expect(viewState.write("window-1", { tabs: [{ credential: "x" }] })).rejects.toThrow();
    await expect(viewState.write("window-1", { nested: { password: "x" } })).rejects.toThrow();
  });

  it("refuses a secret even when it is buried in an array", async () => {
    // A check that only looked at top-level keys would pass a layout whose tab list carried one.
    const viewState = await store();

    await expect(viewState.write("window-1", { tabs: [{ id: "a" }, { apiKey: "sk-1" }] })).rejects.toThrow();
  });

  it("stores an ordinary layout without complaint", async () => {
    // The refusal must not be so broad that a normal layout cannot be saved.
    const viewState = await store();
    await viewState.write("window-1", { tabs: [{ viewId: "run-1" }], sidebar: true, scroll: 40 });

    expect(await viewState.read("window-1")).toEqual({
      tabs: [{ viewId: "run-1" }],
      sidebar: true,
      scroll: 40,
    });
  });

  it("refuses a scope name that would escape the store", async () => {
    // The scope arrives from the renderer. A name with a path separator would let it read or write
    // outside the store, which is the filesystem access the preload's narrow bridge exists to deny.
    const viewState = await store();

    await expect(viewState.write("../escape", {})).rejects.toThrow();
    await expect(viewState.read("../../etc/passwd")).rejects.toThrow();
  });
});
