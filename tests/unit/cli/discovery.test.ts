import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverHost, HostUnavailableError } from "../../../src/cli/discovery.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-discovery-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("discoverHost", () => {
  it("reads the published endpoint and credential", async () => {
    const dir = await root();
    await writeFile(
      join(dir, "endpoint.json"),
      JSON.stringify({ origin: "http://127.0.0.1:4512", port: 4512, pid: 1, instanceId: "i" }),
    );
    await writeFile(join(dir, "credential"), "local-secret\n");

    const connection = await discoverHost(dir);

    expect(connection.endpoint.origin).toBe("http://127.0.0.1:4512");
    expect(connection.credential).toBe("local-secret");
  });

  it("reports an unavailable host rather than assuming a port", async () => {
    const dir = await root();

    await expect(discoverHost(dir)).rejects.toThrow(HostUnavailableError);
  });

  it("reports a malformed endpoint record", async () => {
    const dir = await root();
    await writeFile(join(dir, "endpoint.json"), "not json");
    await writeFile(join(dir, "credential"), "x");

    await expect(discoverHost(dir)).rejects.toThrow(/not valid JSON/);
  });

  it("reports a missing credential", async () => {
    const dir = await root();
    await writeFile(join(dir, "endpoint.json"), JSON.stringify({ origin: "http://127.0.0.1:4511", port: 4511 }));

    await expect(discoverHost(dir)).rejects.toThrow(/credential/);
  });

  it("reports an empty credential", async () => {
    const dir = await root();
    await writeFile(join(dir, "endpoint.json"), JSON.stringify({ origin: "http://127.0.0.1:4511", port: 4511 }));
    await writeFile(join(dir, "credential"), "   \n");

    await expect(discoverHost(dir)).rejects.toThrow(/empty/);
  });
});
