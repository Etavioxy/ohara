import { mkdir, mkdtemp, readFile, rm, stat, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CredentialStore } from "../../../src/storage/credentials.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-credentials-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docs/onboarding.md` §Credential: "The store is `<data root>/secrets/`, one file
 * per credential reference, mode `0600`." `docs/storage.md`: "An environment
 * variable of the derived name is read as an override for automation, and the
 * stored file wins when both exist."
 *
 * The order is the contract, not a preference: a credential the user chose in
 * onboarding must not be replaced by a variable that happened to be exported in
 * the shell that started the host.
 */
describe("the credential store", () => {
  it("writes one file per reference, readable only by its owner", async () => {
    const dataRoot = await root();
    const store = new CredentialStore(dataRoot);

    await store.write("ohara://credential/anthropic", "sk-ant-secret");

    const directory = join(dataRoot, "secrets");
    const entries = await readdir(directory);
    expect(entries).toHaveLength(1);

    const path = join(directory, entries[0]!);
    const mode = (await stat(path)).mode & 0o777;
    // A group- or world-readable credential is a leak with a longer fuse, so the
    // mode is asserted rather than assumed from the umask the process happened to
    // have.
    expect(mode.toString(8)).toBe("600");
  });

  it("repairs the mode of a file that was already world-readable", async () => {
    const dataRoot = await root();
    const store = new CredentialStore(dataRoot);
    const directory = join(dataRoot, "secrets");
    await mkdir(directory, { recursive: true });
    // The case the mode option cannot cover: `writeFile` applies `mode` only when it
    // creates the file, and a credential that was once world-readable stays that way
    // through every later write. This is a rotation — the user pastes a new key over
    // a file whose permissions drifted — and it is exactly when the leak would persist.
    const path = join(directory, "anthropic.secret");
    await writeFile(path, "old-value", { encoding: "utf8", mode: 0o644 });
    expect(((await stat(path)).mode & 0o777).toString(8)).toBe("644");

    await store.write("ohara://credential/anthropic", "new-value");

    expect(((await stat(path)).mode & 0o777).toString(8)).toBe("600");
    expect(store.resolve("ohara://credential/anthropic", {})).toBe("new-value");
  });

  it("reads back what it wrote, under the store rather than the environment", async () => {
    const dataRoot = await root();
    const store = new CredentialStore(dataRoot);
    await store.write("ohara://credential/anthropic", "stored-value");

    // Both exist and the file is the one that answers: the user chose that
    // credential, and did not choose the shell's.
    const resolved = store.resolve("ohara://credential/anthropic", {
      OHARA_SECRET_ANTHROPIC: "from-the-shell",
    });

    expect(resolved).toBe("stored-value");
  });

  it("falls back to the derived environment variable when no file was written", async () => {
    const dataRoot = await root();
    const store = new CredentialStore(dataRoot);

    // `ohara://credential/anthropic` reads `OHARA_SECRET_ANTHROPIC`: the reference's
    // `credential` segment names the kind of thing, so repeating it would ask for
    // `OHARA_SECRET_CREDENTIAL_ANTHROPIC`.
    expect(store.resolve("ohara://credential/anthropic", { OHARA_SECRET_ANTHROPIC: "from-the-shell" }))
      .toBe("from-the-shell");
  });

  it("reports an absent credential as absent rather than as an empty one", async () => {
    const dataRoot = await root();
    const store = new CredentialStore(dataRoot);

    // A host that treated "no credential" as "" would create a session with an
    // empty key and learn the difference from the provider's error.
    expect(store.resolve("ohara://credential/anthropic", {})).toBeUndefined();
    expect(store.isAvailable("ohara://credential/anthropic", {})).toBe(false);
  });

  it("refuses a reference that is not a credential reference", async () => {
    const dataRoot = await root();
    const store = new CredentialStore(dataRoot);

    // The store's directory is derived from the reference, so a reference that is
    // not one would put a file somewhere nothing reads or, worse, outside the
    // directory. Rejecting it here keeps the path a function of a validated value.
    await expect(store.write("ohara://record/../secrets", "value")).rejects.toThrow("credential_reference_invalid");
    await expect(store.write("../../etc/passwd", "value")).rejects.toThrow("credential_reference_invalid");
  });

  it("keeps two references in two files", async () => {
    const dataRoot = await root();
    const store = new CredentialStore(dataRoot);

    await store.write("ohara://credential/anthropic", "one");
    await store.write("ohara://credential/openai", "two");

    expect(store.resolve("ohara://credential/anthropic", {})).toBe("one");
    expect(store.resolve("ohara://credential/openai", {})).toBe("two");
    expect(await readdir(join(dataRoot, "secrets"))).toHaveLength(2);
  });

  /**
   * `docs/onboarding.md` §Credential gives browser sign-in as one of the two ways to obtain a credential, and
   * `docs/storage.md` makes `secrets/` the only place one lives. An OAuth credential is a refresh token, an
   * access token and an expiry, so it cannot be stored as the one opaque string a key is.
   */
  it("stores an OAuth credential as a document, and reads the access token as the request value", async () => {
    const dataRoot = await root();
    const store = new CredentialStore(dataRoot);

    await store.write("ohara://credential/anthropic", {
      type: "oauth",
      refresh: "refresh-token",
      access: "access-token",
      expires: 1_900_000_000_000,
    });

    // `resolve` answers with what a request carries, which is the access token. The refresh token stays on
    // disk for the runtime, which renews it from the same file.
    expect(store.resolve("ohara://credential/anthropic", {})).toBe("access-token");
    expect(store.read("ohara://credential/anthropic", {})).toEqual({
      type: "oauth",
      refresh: "refresh-token",
      access: "access-token",
      expires: 1_900_000_000_000,
    });
    // The document is JSON, so a refresh token is in a file whose mode is what keeps it private.
    const path = join(dataRoot, "secrets", "anthropic.secret");
    expect(((await stat(path)).mode & 0o777).toString(8)).toBe("600");
  });

  it("reads an environment override as a key, whichever shape the store holds", async () => {
    const dataRoot = await root();
    const store = new CredentialStore(dataRoot);

    // An environment variable is one string, so it can only ever be a key. A host that read it as an OAuth
    // document would refuse every container that configures itself this way.
    expect(store.read("ohara://credential/anthropic", { OHARA_SECRET_ANTHROPIC: "sk-from-env" }))
      .toEqual({ type: "api_key", key: "sk-from-env" });
  });
});
