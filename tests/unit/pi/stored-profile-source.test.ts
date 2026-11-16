import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { StoredProfileSource } from "../../../src/pi/stored-profile-source.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-profile-source-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const fromDocument = {
  id: "default",
  revision: "1",
  provider: "anthropic",
  model: "claude-sonnet-4",
  settings: {},
  credentialRef: "ohara://credential/anthropic",
  capabilities: ["tool_use"],
};

/**
 * Three places a profile can be configured — the configuration document, the store, and
 * the host's environment — and the order among them is the contract.
 *
 * `docs/views/app-configuration.md` §Configuration file: "Configuration is one TOML
 * document. The panel edits it; the host reads it. There is no second representation that
 * could disagree with the file." So a profile the document carries wins over an environment
 * variable of the same id: the variable is a way to configure a host that has no document,
 * not a way to override one the user edited.
 */
describe("resolving a profile from more than one place", () => {
  it("prefers the document's profile to the environment's", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const source = new StoredProfileSource({
      store,
      readPayload: () => undefined,
      readFromDocument: (id) => (id === "default" ? fromDocument : undefined),
      readFromEnvironment: () => JSON.stringify({ provider: "env", model: "env-model", credentialRef: "env-ref" }),
    });

    // The user edited the document; an unrelated variable must not quietly win.
    expect(source.readProfile("ohara://configuration/default?revision=1")).toMatchObject({
      provider: "anthropic",
      model: "claude-sonnet-4",
    });
    await store.close();
  });

  it("falls back to the environment when the document names nothing", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const source = new StoredProfileSource({
      store,
      readPayload: () => undefined,
      readFromDocument: () => undefined,
      readFromEnvironment: () => JSON.stringify({ provider: "env", model: "env-model", credentialRef: "env-ref" }),
    });

    // A scenario configures its host this way, before there is a document to read.
    expect(source.readProfile("ohara://configuration/default?revision=1")).toMatchObject({
      provider: "env",
      model: "env-model",
    });
    await store.close();
  });

  it("resolves nothing when neither names the profile", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const source = new StoredProfileSource({ store, readPayload: () => undefined });

    // The launch then fails with the reference it could not resolve, rather than running
    // on a model the caller did not name.
    expect(source.readProfile("ohara://configuration/default?revision=1")).toBeUndefined();
    await store.close();
  });
});
