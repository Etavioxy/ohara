/**
 * Opening a URL in the user's browser, with the scheme check the contract requires.
 *
 * `docs/desktop-app.md` §Preload capabilities: "`external.open` accepts `http` and `https` only
 * and rejects other schemes."
 *
 * The check lives here rather than in the preload so it can be read and tested without an
 * Electron process, and it takes the shell as an argument rather than importing it for the same
 * reason: a function that reaches for the operating system cannot be tested without one.
 */

/** The part of Electron's `shell` this needs. */
export interface ExternalShell {
  openExternal(url: string): Promise<void>;
}

/** The schemes that leave the application for a browser. */
const BROWSER_SCHEMES: ReadonlySet<string> = new Set(["http:", "https:"]);

/**
 * Opens `url` in the browser, or refuses.
 *
 * Refusal is a throw rather than a resolved no-op: the renderer asked for something the shell
 * will not do, and a promise that resolves would report it as done. `URL` parses the scheme
 * rather than a prefix match, which is what keeps `httpsx:` from passing as `https:`.
 *
 * `file:` is the case that matters most. The renderer runs with `sandbox: true` and no Node
 * access, so it cannot read the filesystem; handing a `file:` URL to the operating system would
 * restore exactly that access through a different door.
 */
export async function openExternal(shell: ExternalShell, url: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`external.open: not a URL: ${url}`);
  }
  if (!BROWSER_SCHEMES.has(parsed.protocol)) {
    throw new Error(`external.open: refusing scheme ${parsed.protocol}`);
  }
  await shell.openExternal(parsed.toString());
}
