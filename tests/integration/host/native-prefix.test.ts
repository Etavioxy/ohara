import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { buildPrefixVerifier } from "../../../src/host/native-prefix.js";

const roots: string[] = [];
async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-prefix-"));
  roots.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docs/storage.md` §Events and native history: "Before publishing a checkpoint's native
 * prefix descriptor, the host flushes the referenced session file and verifies the
 * complete-entry prefix hash; an incomplete JSONL tail cannot become a checkpoint
 * position."
 */
describe("the native prefix verifier", () => {
  it("accepts a complete file and an entry it holds", async () => {
    const dir = await root();
    const manager = SessionManager.create(dir, dir);
    manager.appendMessage({ role: "user", content: "one", timestamp: 1 } as never);
    const leaf = manager.getLeafId()!;
    const verifier = buildPrefixVerifier(() => manager);

    expect(verifier(manager.getSessionId(), leaf)).toBe(true);
  });

  it("refuses the file after its last record was cut in half", async () => {
    const dir = await root();
    const manager = SessionManager.create(dir, dir);
    manager.appendMessage({ role: "user", content: "one", timestamp: 1 } as never);
    const leaf = manager.getLeafId()!;
    const file = manager.getSessionFile()!;
    const verifier = buildPrefixVerifier(() => manager);

    // The death the check exists for: the process stopped mid-append.
    const text = (await import("node:fs")).readFileSync(file, "utf8");
    await writeFile(file, `${text}{"type":"message","id":"half`, "utf8");

    expect(verifier(manager.getSessionId(), leaf)).toBe(false);
  });

  it("refuses an entry that belongs to another session", async () => {
    const dir = await root();
    const manager = SessionManager.create(dir, dir);
    manager.appendMessage({ role: "user", content: "one", timestamp: 1 } as never);
    const verifier = buildPrefixVerifier(() => manager);

    expect(verifier(manager.getSessionId(), "no-such-entry")).toBe(false);
  });

  it("refuses a session it has no manager for", async () => {
    const verifier = buildPrefixVerifier(() => undefined);
    expect(verifier("unknown", "entry")).toBe(false);
  });
});
