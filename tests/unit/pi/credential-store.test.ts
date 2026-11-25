import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  credentialFileName,
  credentialOfDocument,
  credentialProviderId,
  documentOfCredential,
  type OAuthCredentialValue,
} from "../../../src/storage/credentials.js";
import { credentialRefOfProvider, piCredentialStoreOf } from "../../../src/pi/credential-store.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-pi-credential-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const oauth: OAuthCredentialValue = {
  type: "oauth",
  refresh: "refresh-token",
  access: "access-token",
  expires: 1_900_000_000_000,
};

/**
 * `docs/onboarding.md` §Credential: the credential is written to `<data root>/secrets/`, and `docs/storage.md`
 * makes that the only place one lives. Pi's `CredentialStore` is the interface its login flows write through
 * and its OAuth refresh reads through, so the two have to be the same files: a second store would be a
 * credential the runtime can refresh but the configuration does not name.
 */
describe("the credential reference and the provider id", () => {
  it("names the same thing from both directions", () => {
    // Pi asks about a provider id; the configuration names a reference. The derivation is stated once, so
    // the two cannot disagree about which file holds the credential.
    expect(credentialRefOfProvider("anthropic")).toBe("ohara://credential/anthropic");
    expect(credentialProviderId(credentialRefOfProvider("anthropic"))).toBe("anthropic");
    expect(credentialFileName("ohara://credential/anthropic")).toBe("anthropic.secret");
  });
});

/**
 * `docs/onboarding.md` §Credential: "The store is `<data root>/secrets/`, one file per credential reference,
 * mode `0600`." The mode is what makes the OAuth document safe to write as JSON: it holds a refresh token,
 * which is a longer-lived secret than the key it replaces.
 */
describe("storing two shapes of credential", () => {
  it("writes an OAuth credential as a document that reads back whole", async () => {
    const dataRoot = await root();
    const store = piCredentialStoreOf(dataRoot);

    await store.modify("anthropic", async () => oauth);

    const path = join(dataRoot, "secrets", "anthropic.secret");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const document = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    // The refresh token is the part worth checking: storing only the access token would leave the session
    // unable to renew itself at the first expiry, with nothing on disk to recover from.
    expect(document["refresh"]).toBe("refresh-token");
    expect(await store.read("anthropic")).toEqual(oauth);
  });

  it("writes a key as the bare value, which is what the store wrote before OAuth existed", async () => {
    const dataRoot = await root();
    const store = piCredentialStoreOf(dataRoot);

    await store.modify("anthropic", async () => ({ type: "api_key", key: "sk-ant" }));

    // The document is the key itself: a file written by an older version, or by `printf`, still reads.
    expect(await readFile(join(dataRoot, "secrets", "anthropic.secret"), "utf8")).toBe("sk-ant");
    expect(await store.read("anthropic")).toEqual({ type: "api_key", key: "sk-ant" });
  });

  it("reads back what a bare write left, through the shared parser", async () => {
    const dataRoot = await root();
    await writeFile(join(dataRoot, "secrets", "anthropic.secret"), "sk-written-by-hand", "utf8").catch(async () => {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(join(dataRoot, "secrets"), { recursive: true, mode: 0o700 });
      await writeFile(join(dataRoot, "secrets", "anthropic.secret"), "sk-written-by-hand", "utf8");
    });

    expect(await piCredentialStoreOf(dataRoot).read("anthropic"))
      .toEqual({ type: "api_key", key: "sk-written-by-hand" });
  });

  it("treats a key that begins with a brace as a key", async () => {
    // A provider that issues a key beginning with `{` would otherwise be unreadable because of its first
    // character, and the failure would look like a corrupt store rather than like a valid credential.
    expect(credentialOfDocument(`{not-json-key`)).toEqual({ type: "api_key", key: `{not-json-key` });
  });

  it("round-trips an OAuth credential through the document form", () => {
    expect(credentialOfDocument(documentOfCredential(oauth))).toEqual(oauth);
    expect(credentialOfDocument(documentOfCredential({ type: "api_key", key: "k" })))
      .toEqual({ type: "api_key", key: "k" });
  });

  it("treats an empty file as no credential rather than as an empty one", async () => {
    const dataRoot = await root();
    const store = piCredentialStoreOf(dataRoot);
    await store.modify("anthropic", async () => ({ type: "api_key", key: "" }));

    // An empty key is the state `docs/onboarding.md` §Failure and recovery makes a failure at the step, not
    // a credential. Reporting it as present would carry a session as far as the provider's error.
    expect(credentialOfDocument("")).toBeUndefined();
  });
});

/**
 * Pi's contract for `modify`: "Serialized write — the only write path… Mutual exclusion per provider id".
 * A login that raced a rotation would otherwise interleave the read and the write and store a credential
 * derived from the one it replaced.
 */
describe("serializing writes for one provider", () => {
  it("does not interleave two modifications of the same provider", async () => {
    const dataRoot = await root();
    const store = piCredentialStoreOf(dataRoot);
    const order: string[] = [];

    // Each write reads, waits, then writes. Without a lock both would read the same starting value and the
    // second would overwrite the first with a value derived from a credential that no longer exists.
    await Promise.all([
      store.modify("anthropic", async (current) => {
        order.push(`first saw ${current === undefined ? "nothing" : current.type}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { type: "api_key", key: "first" };
      }),
      store.modify("anthropic", async (current) => {
        order.push(`second saw ${current === undefined ? "nothing" : current.type}`);
        return { type: "api_key", key: "second" };
      }),
    ]);

    expect(order).toEqual(["first saw nothing", "second saw api_key"]);
    expect(await store.read("anthropic")).toEqual({ type: "api_key", key: "second" });
  });

  it("leaves the credential unchanged when the writer returns nothing", async () => {
    // The contract: "return the new credential, or undefined to leave the entry unchanged". A store that
    // deleted on `undefined` would log the user out whenever a refresh decided to keep what it had.
    const dataRoot = await root();
    const store = piCredentialStoreOf(dataRoot);
    await store.modify("anthropic", async () => oauth);

    await store.modify("anthropic", async () => undefined);

    expect(await store.read("anthropic")).toEqual(oauth);
  });

  it("lists what it holds without listing any value", async () => {
    const dataRoot = await root();
    const store = piCredentialStoreOf(dataRoot);
    await store.modify("anthropic", async () => oauth);
    await store.modify("openai", async () => ({ type: "api_key", key: "sk-openai" }));

    const listed = await store.list();

    expect(listed.map((entry) => entry.providerId).sort()).toEqual(["anthropic", "openai"]);
    // The two facts the contract names, and nothing else: `list` is what a status read uses, and a value
    // reaching it would be a secret in a UI.
    expect(JSON.stringify(listed)).not.toContain("refresh-token");
    expect(JSON.stringify(listed)).not.toContain("sk-openai");
  });

  it("reports an absent provider as absent rather than as a failure", async () => {
    const dataRoot = await root();
    // The directory does not exist yet, which is the state of a data root before anything is written.
    expect(await piCredentialStoreOf(dataRoot).read("anthropic")).toBeUndefined();
    expect(await piCredentialStoreOf(dataRoot).list()).toEqual([]);
  });

  it("deletes, and deleting twice is the state asked for", async () => {
    const dataRoot = await root();
    const store = piCredentialStoreOf(dataRoot);
    await store.modify("anthropic", async () => oauth);

    await store.delete("anthropic");
    await store.delete("anthropic");

    expect(await store.read("anthropic")).toBeUndefined();
    expect(await readdir(join(dataRoot, "secrets"))).toEqual([]);
  });
});
