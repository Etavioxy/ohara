import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  HOST_ORIGIN_PLACEHOLDER,
  MIME_TYPES,
  WORKSPACE_ORIGIN,
  WORKSPACE_SCHEME,
  contentTypeOf,
  readWithin,
  registerWorkspaceProtocol,
  assetPathOf,
} from "../../../desktop/src/protocol.js";

/**
 * The workspace's fixed origin and the handler that serves it.
 *
 * `docs/desktop-app.md` §Workspace origin: "The shell loads the workspace from a fixed application
 * origin, not from the host origin... The scheme is registered as `standard` and `secure` before any
 * window is created. These are not optional decorations: web storage is unavailable to the render
 * layer under a non-standard scheme in Electron, and registering after a window exists is equally
 * ineffective."
 *
 * Assets come from the resource directory inside the bundle, whose level
 * `docs/build-and-distribution.md` §Desktop bundle fixes: `Resources/ohara/app/dist/`.
 */
describe("the workspace scheme", () => {
  it("registers the scheme synchronously, as the only form the rule allows", () => {
    // What this checks is that the registration is a call, not a promise: `registerWorkspaceProtocol` returns
    // nothing, so no caller can `await` it after creating a window. The ordering itself — registration before
    // any window — is a fact about `desktop/src/main.ts`, which that entry point's own check reads; asserting
    // it here would need a window this module never creates.
    const registered: string[] = [];
    const protocol = {
      registerSchemesAsPrivileged(schemes: { scheme: string }[]) {
        for (const entry of schemes) registered.push(entry.scheme);
      },
      handle: () => undefined,
    };

    expect(registerWorkspaceProtocol({ protocol, assetsDirectory: "/bundle/app/dist" })).toBeUndefined();
    expect(registered).toEqual([WORKSPACE_SCHEME]);
  });

  it("declares the privileges web storage needs", () => {
    // "web storage is unavailable to the render layer under a non-standard scheme": `standard` is what
    // makes IndexedDB and localStorage available at all, and `secure` is what makes the origin
    // trustworthy. `supportFetchAPI` is what lets the page `fetch` the host origin, which is a
    // cross-origin request the workspace makes on every call.
    let declared: Record<string, unknown>[] = [];
    registerWorkspaceProtocol({
      protocol: {
        registerSchemesAsPrivileged(schemes: Record<string, unknown>[]) {
          declared = schemes;
        },
        handle: () => undefined,
      },
      assetsDirectory: "/bundle/app/dist",
    });

    expect(declared).toHaveLength(1);
    expect(declared[0]).toMatchObject({
      scheme: WORKSPACE_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    });
  });

  it("registers the handler on the scheme itself", () => {
    let handled: string | undefined;
    registerWorkspaceProtocol({
      protocol: {
        registerSchemesAsPrivileged: () => undefined,
        handle(scheme: string) {
          handled = scheme;
        },
      },
      assetsDirectory: "/bundle/app/dist",
    });

    expect(handled).toBe(WORKSPACE_SCHEME);
  });

  it("answers for the fixed origin the window loads", () => {
    // The window loads `app://ohara/index.html`, so the origin those documents are scoped to is the
    // one web storage is keyed by. A different origin here would move every draft on upgrade.
    expect(WORKSPACE_ORIGIN).toBe(`${WORKSPACE_SCHEME}://ohara`);
  });
});

describe("the file a request names", () => {
  const directory = "/bundle/Resources/ohara/app/dist";

  it("resolves under the packaged directory", () => {
    expect(assetPathOf(directory, "app://ohara/index.html")).toBe(`${directory}/index.html`);
    expect(assetPathOf(directory, "app://ohara/assets/main-abc123.js")).toBe(`${directory}/assets/main-abc123.js`);
  });

  it("serves the index for the bare origin, which is a navigation not a file", () => {
    expect(assetPathOf(directory, "app://ohara")).toBe(`${directory}/index.html`);
    expect(assetPathOf(directory, "app://ohara/")).toBe(`${directory}/index.html`);
  });

  it("refuses an encoded separator that would climb out of the directory", () => {
    // The parser resolves a literal `..` before this sees it, so a plain `app://ohara/../../etc/passwd`
    // arrives as `/etc/passwd` and stays inside. The escape that survives parsing is the encoded
    // separator: this decodes into `../../secret` here, and is the one a check has to catch.
    const escaping = "app://ohara/assets%2f..%2f..%2f..%2fsecret";

    expect(() => assetPathOf(directory, escaping), "an encoded escape was served").toThrow(/escapes/);
  });

  it("refuses a malformed escape rather than decoding it as written", () => {
    expect(() => assetPathOf(directory, "app://ohara/assets/%E0%A4%A")).toThrow(/encoding is not valid/);
  });
});

describe("the file a request actually reaches", () => {
  it("refuses a path that is a symlink out of the directory", async () => {
    // Lexical containment decides where the path points; it does not decide what the file at that path
    // is. A symlink inside the served directory turns `app://ohara/thing` into a read of whatever it
    // names, which is the whole check undone by a file rather than by a path. The bundle is signed, so
    // planting one is not a remote attack — but the handler is a file reader whose path a page chooses,
    // and "resolved" is not the same claim as "inside".
    const base = await mkdtemp(join(tmpdir(), "ohara-protocol-"));
    try {
      const served = join(base, "dist");
      const outside = join(base, "secret.txt");
      await mkdir(served);
      await writeFile(outside, "not yours");
      await writeFile(join(served, "index.html"), "document");
      await symlink(outside, join(served, "link.html"));

      await expect(readWithin(served, "app://ohara/link.html")).rejects.toThrow(/escapes/);
      await expect(readWithin(served, "app://ohara/index.html")).resolves.toBe("document");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("refuses a link that resolves to a directory, rather than reading it as bytes", async () => {
    const base = await mkdtemp(join(tmpdir(), "ohara-protocol-"));
    try {
      const served = join(base, "dist");
      await mkdir(served);
      await writeFile(join(base, "x.txt"), "not yours");
      await symlink(base, join(served, "up"));

      await expect(readWithin(served, "app://ohara/up/x.txt")).rejects.toThrow(/escapes/);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

describe("the host origin the page is told", () => {
  const directory = "/bundle/Resources/ohara/app/dist";

  function handlerFor(hostOrigin: string | undefined) {
    let handler: ((request: { url: string }) => Promise<Response>) | undefined;
    registerWorkspaceProtocol({
      protocol: {
        registerSchemesAsPrivileged: () => undefined,
        handle(_scheme: string, given: (request: { url: string }) => Promise<Response>) {
          handler = given;
        },
      },
      assetsDirectory: directory,
      realpath: async (path: string) => path,
      readFile: async (path: string) => Buffer.from(
        path.endsWith(".html")
          ? `<meta name="ohara-host-origin" content="${HOST_ORIGIN_PLACEHOLDER}" />`
          : "body{}",
        "utf8",
      ),
      hostOriginOf: () => hostOrigin,
    });
    if (handler === undefined) throw new Error("no handler was registered");
    return handler;
  }

  it("replaces the placeholder in a document with the origin it was given", async () => {
    // The page cannot ask for this: `window.location.origin` is `app://ohara`, and a bridge call is
    // asynchronous while the first request goes out during the first render.
    const body = await (await handlerFor("http://127.0.0.1:4511")({ url: "app://ohara/index.html" })).text();

    expect(body).toContain('content="http://127.0.0.1:4511"');
    expect(body).not.toContain("ohara-host-origin-->");
  });

  it("leaves the placeholder when no host is known, so the page reads no host", async () => {
    // A window opened before a host was found is a workspace with no data; substituting an invented
    // origin would make every request go somewhere that does not exist.
    const body = await (await handlerFor(undefined)({ url: "app://ohara/index.html" })).text();

    expect(body).toContain("ohara-host-origin-->");
  });

  it("does not touch a file that is not a document", async () => {
    // Only the document carries the marker. Rewriting a script or a font would be a corrupt asset with
    // no symptom until something failed to parse.
    const response = await handlerFor("http://127.0.0.1:4511")({ url: "app://ohara/assets/main.js" });

    expect(await response.text()).toBe("body{}");
  });

  it("escapes the origin so a value cannot end the attribute", async () => {
    // The value comes from the host's own publication, but a document server that interpolated it raw
    // would be the injection point for anything that ever wrote that file.
    const body = await (await handlerFor('http://a"b')({ url: "app://ohara/index.html" })).text();

    expect(body).toContain("&quot;");
    expect(body).not.toContain('content="http://a"b"');
  });
});

describe("the content type a file is served with", () => {
  it("names the three kinds the workspace is built from", () => {
    // A `text/plain` script is refused by the browser, and the failure reads as a broken build rather
    // than as a missing entry in a table.
    expect(contentTypeOf("/index.html")).toBe("text/html; charset=utf-8");
    expect(contentTypeOf("/assets/main-abc123.js")).toBe("text/javascript; charset=utf-8");
    expect(contentTypeOf("/assets/main-abc123.css")).toBe("text/css; charset=utf-8");
  });

  it("never guesses from the directory the file sits in", () => {
    // The host's own table maps `.json` to `application/json`, which is what a data fetch wants and
    // not what a module script is; this one is a document server, so anything not listed is served as
    // bytes rather than as the extension's guess.
    expect(MIME_TYPES[".js"]).toBe("text/javascript; charset=utf-8");
    expect(contentTypeOf("/assets/thing.woff2")).toBe("font/woff2");
    expect(contentTypeOf("/assets/unknown.bin")).toBe("application/octet-stream");
  });
});
