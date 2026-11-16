import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readFetchPolicy } from "../../../src/cli/extension-policy.js";

const roots: string[] = [];
async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-fetch-policy-"));
  roots.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("the extension fetch policy", () => {
  it("allows nothing when the document has no section", async () => {
    const dir = await root();
    await writeFile(join(dir, "config.toml"), "[connection]\nport = 4511\n", "utf8");
    expect(readFetchPolicy(dir).allowedHosts).toEqual([]);
  });
  it("reads the configured hosts and proxy", async () => {
    const dir = await root();
    await writeFile(join(dir, "config.toml"), '[extensions.fetch]\nproxy_url = "http://127.0.0.1:7890"\nallowed_hosts = ["github.com"]\ntimeout_ms = 60000\n', "utf8");
    const policy = readFetchPolicy(dir);
    expect(policy.allowedHosts).toEqual(["github.com"]);
    expect(policy.proxyUrl).toBe("http://127.0.0.1:7890");
    expect(policy.timeoutMs).toBe(60000);
  });
  it("falls back to the documented timeout for a value a socket cannot use", async () => {
    const dir = await root();
    await writeFile(join(dir, "config.toml"), '[extensions.fetch]\nallowed_hosts = []\ntimeout_ms = 0\n', "utf8");
    expect(readFetchPolicy(dir).timeoutMs).toBe(60000);
  });
});
