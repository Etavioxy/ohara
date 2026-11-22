import { describe, expect, it } from "vitest";
import { openExternal } from "../../../desktop/src/external-open.js";

/**
 * `docs/desktop-app.md` §Preload capabilities: "`external.open` accepts `http` and `https` only
 * and rejects other schemes."
 *
 * The shell hands this to the operating system, which resolves the scheme against whatever is
 * registered for it. A `file:` URL opens the local filesystem and a custom scheme can launch an
 * installed application with arguments the page chose, so the check has to happen before the
 * request leaves the process — the renderer is the untrusted side of the boundary.
 */
describe("external.open", () => {
  const opened: string[] = [];
  const shell = { openExternal: async (url: string): Promise<void> => void opened.push(url) };

  it("opens an https URL", async () => {
    opened.length = 0;
    await openExternal(shell, "https://example.test/run");
    expect(opened).toEqual(["https://example.test/run"]);
  });

  it("opens an http URL", async () => {
    opened.length = 0;
    await openExternal(shell, "http://127.0.0.1:8787/workspace");
    expect(opened).toEqual(["http://127.0.0.1:8787/workspace"]);
  });

  it("refuses a file URL", async () => {
    // The local filesystem is the one thing the renderer must never reach: it runs sandboxed
    // with no Node access, and routing through the OS shell would hand back what the sandbox
    // took away.
    opened.length = 0;
    await expect(openExternal(shell, "file:///etc/passwd")).rejects.toThrow();
    expect(opened).toEqual([]);
  });

  it("refuses a custom scheme that could launch an application", async () => {
    opened.length = 0;
    await expect(openExternal(shell, "vscode://file/etc/passwd")).rejects.toThrow();
    expect(opened).toEqual([]);
  });

  it("refuses a scheme that only looks like one of the allowed two", async () => {
    // Rejecting on a prefix match would let `httpsomething:` through: the separator is part of
    // the scheme, not decoration after it.
    opened.length = 0;
    await expect(openExternal(shell, "httpsx://example.test")).rejects.toThrow();
    expect(opened).toEqual([]);
  });

  it("refuses a string that does not parse as a URL", async () => {
    opened.length = 0;
    await expect(openExternal(shell, "not a url")).rejects.toThrow();
    expect(opened).toEqual([]);
  });
});
