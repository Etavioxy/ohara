/**
 * Whether a page may hold the desktop bridge, and which origin is authoritative.
 *
 * `docs/desktop-app.md` §Remote hosts: "The shell does not load the remote host's HTML as its
 * main document, does not grant a remote origin desktop capabilities, and does not treat a
 * page's self-declared host as authoritative."
 *
 * Both functions exist because each rule has a plausible-looking wrong version. Capabilities are
 * easiest to grant by "is this a page at all", which is true of a remote one; and the host a
 * frame belongs to is easiest to read from the frame, which is the party the rule protects
 * against.
 */

/** What a page may do with the native surface. */
export type PageCapabilities = "full" | "none";

export interface CapabilityInput {
  /** The origin the page is actually served from. */
  pageOrigin: string;
  /** The origin the shell opened for itself. */
  localOrigin: string;
}

/**
 * Whether a page at `pageOrigin` may reach the bridge.
 *
 * Whole-origin comparison, not a prefix: a prefix check would grant `app://ohara.evil.test`
 * everything `app://ohara` has. An opaque origin (`null`) belongs to no host and gets nothing.
 *
 * The bridge exposes the keychain, file picking and external opening, so a remote page holding
 * it would hold the machine — which is why the answer for a remote origin is `none` rather than
 * a smaller set. There is no reduced bridge to hand out.
 */
export function capabilitiesFor(input: CapabilityInput): PageCapabilities {
  if (input.pageOrigin === "null" || input.pageOrigin.length === 0) return "none";
  // Origins compare case-insensitively, and refusing the application's own page would be the
  // same defect pointing the other way.
  return input.pageOrigin.toLowerCase() === input.localOrigin.toLowerCase() ? "full" : "none";
}

export interface TrustedOriginInput {
  /** The origin the shell connected to, which it chose. */
  shellOrigin: string | undefined;
  /** What the page says its host is. Never authoritative. */
  declaredByPage: string | undefined;
}

/**
 * The origin a connection is authorized against.
 *
 * Always the shell's, never the page's: a frame can declare any host, and reading it would let
 * the untrusted side name its own authority. `declaredByPage` is an argument only so the rule is
 * visible — it is deliberately unused, and a caller that passed it instead would have to delete
 * this paragraph to do it.
 *
 * `undefined` when the shell has no origin: nothing to compare against means nothing can be
 * authorized, where answering with the declared origin would be the defect itself.
 */
export function trustedOriginFor(input: TrustedOriginInput): string | undefined {
  return input.shellOrigin;
}
