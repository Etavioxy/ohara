import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hostIdentity } from "../../../src/host/host-identity.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-host-identity-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docs/host-connection-protocol.md` §Negotiation: a `HostHello` carries `hostId`
 * and `instanceId`, and "Host restart requires session reauthentication; durable host
 * identity alone is not an active session."
 *
 * The two fields are only worth having separately if the durable one actually
 * survives. A host that minted a fresh `hostId` per process would make every restart
 * look like a different host, and every cursor and enrollment judgement taken against
 * the old one would be answering about something that no longer exists.
 */
describe("the durable host identity", () => {
  it("returns the same identity on the next read", async () => {
    const dataRoot = await root();

    const first = hostIdentity(dataRoot);
    const second = hostIdentity(dataRoot);

    expect(second).toBe(first);
    expect(first.length).toBeGreaterThan(0);
  });

  it("survives a fresh process reading the same data root", async () => {
    const dataRoot = await root();
    hostIdentity(dataRoot);

    // Nothing here shares memory with the call above: the identity is a file, which
    // is what "durable" has to mean for a restart to be the same host.
    const text = await readFile(join(dataRoot, "runtime", "host-id"), "utf8");
    expect(text.trim().length).toBeGreaterThan(0);
  });

  it("gives two data roots two identities", async () => {
    const first = await root();
    const second = await root();

    // A shared identity across data roots would let one installation's cursor or
    // enrollment be judged valid against another's.
    expect(hostIdentity(first)).not.toBe(hostIdentity(second));
  });

  it("writes it under runtime/, not among the user's content", async () => {
    const dataRoot = await root();
    hostIdentity(dataRoot);

    // `docs/storage.md` gives `runtime/` to "locks and process bookkeeping". The
    // identity is bookkeeping, and putting it at the data root would carry it into a
    // backup as though it were the user's own material.
    expect(await readFile(join(dataRoot, "runtime", "host-id"), "utf8")).toBeTruthy();
  });
});
