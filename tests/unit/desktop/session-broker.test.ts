import { describe, expect, it } from "vitest";
import { brokerFor, sessionTokenFrom } from "../../../desktop/src/session-credential.js";

/**
 * The broker the desktop actually holds, filled from what the host published.
 *
 * `docs/desktop-app.md` §Credentials on ordinary requests: "The broker is filled from the host-only
 * credential the host publishes in its runtime directory, per storage §Runtime directory. The shell
 * reads that file when it attaches to a host, because a native local client authenticates with it
 * directly rather than exchanging a pairing token; a pairing token belongs to the browser path."
 *
 * So the desktop's broker is not a keychain and not a pairing exchange: it is a reader of one file,
 * bound to the origin that file was published beside.
 */
describe("the broker the shell holds", () => {
  it("presents the published credential to the origin it was published for", async () => {
    const broker = brokerFor({ origin: "http://127.0.0.1:4511", readCredential: async () => "local-credential" });

    await expect(sessionTokenFrom({ origin: "http://127.0.0.1:4511", broker })).resolves.toBe("local-credential");
  });

  it("presents nothing to any other origin", async () => {
    // "A credential is bound to its origin: the shell presents it only to the enrolled host origin and
    // never reuses it across hosts." A host that advanced to another port, or a lookalike a page named,
    // must not receive the credential published for this one.
    const broker = brokerFor({ origin: "http://127.0.0.1:4511", readCredential: async () => "local-credential" });

    await expect(sessionTokenFrom({ origin: "http://127.0.0.1:4512", broker })).resolves.toBeUndefined();
    await expect(sessionTokenFrom({ origin: "http://127.0.0.1:4511.evil", broker })).resolves.toBeUndefined();
  });

  it("answers nothing when the host published no credential", async () => {
    // A host that has not written the file yet is a host being started, not a failure: the caller's next
    // step is "no host found", which is the same answer as no session.
    const broker = brokerFor({ origin: "http://127.0.0.1:4511", readCredential: async () => undefined });

    await expect(sessionTokenFrom({ origin: "http://127.0.0.1:4511", broker })).resolves.toBeUndefined();
  });

  it("treats an empty file as no credential rather than as an empty bearer", async () => {
    // A truncated write leaves an empty file. Presenting "" would send `Authorization: Bearer ` and read
    // as a rejected token instead of as a host that has not finished publishing.
    const broker = brokerFor({ origin: "http://127.0.0.1:4511", readCredential: async () => "  \n" });

    await expect(sessionTokenFrom({ origin: "http://127.0.0.1:4511", broker })).resolves.toBeUndefined();
  });

  it("re-reads on every request, so a host that restarted is not answered with the old credential", async () => {
    // The credential is regenerated per process, and the runtime directory is reused across restarts. A
    // broker that cached the first read would keep presenting a credential the new host never issued.
    let reads = 0;
    const broker = brokerFor({
      origin: "http://127.0.0.1:4511",
      readCredential: async () => {
        reads += 1;
        return `credential-${reads}`;
      },
    });

    await expect(sessionTokenFrom({ origin: "http://127.0.0.1:4511", broker })).resolves.toBe("credential-1");
    await expect(sessionTokenFrom({ origin: "http://127.0.0.1:4511", broker })).resolves.toBe("credential-2");
  });
});
