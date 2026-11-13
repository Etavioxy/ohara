import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CursorCodec, CursorError } from "../../../src/storage/cursor.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-cursor-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const binding = {
  principalId: "user-1",
  rootRunId: "execution-1",
  authorizationRevision: "3",
  sequence: 42,
};

describe("CursorCodec", () => {
  it("round-trips a bound cursor", async () => {
    const codec = await CursorCodec.open(await root());

    expect(codec.decode(codec.encode(binding))).toEqual(binding);
  });

  it("uses a fresh nonce for every token", async () => {
    const codec = await CursorCodec.open(await root());

    expect(codec.encode(binding)).not.toBe(codec.encode(binding));
  });

  it("rejects a tampered token before parsing it", async () => {
    const codec = await CursorCodec.open(await root());
    const token = codec.encode(binding);
    const tampered = `${token.slice(0, -2)}xy`;

    expect(() => codec.decode(tampered)).toThrow(CursorError);
  });

  it("rejects a token bound to another principal", async () => {
    const codec = await CursorCodec.open(await root());
    const token = codec.encode(binding);

    expect(() => codec.decode(token, { principalId: "user-2" })).toThrow(CursorError);
  });

  it("rejects a token whose authorization revision changed", async () => {
    const codec = await CursorCodec.open(await root());
    const token = codec.encode(binding);

    expect(() => codec.decode(token, { authorizationRevision: "4" })).toThrow(CursorError);
  });

  it("does not expose the raw sequence in the token", async () => {
    const codec = await CursorCodec.open(await root());

    const token = codec.encode(binding);
    const decoded = Buffer.from(token, "base64url").toString("utf8");

    // The payload is ciphertext: neither the sequence nor the binding is readable.
    expect(decoded).not.toContain("sequence");
    expect(decoded).not.toContain("principalId");
    expect(decoded).not.toContain("execution-1");
  });

  it("persists its key so a restarted host reads its own cursors", async () => {
    const dir = await root();
    const first = await CursorCodec.open(dir);
    const token = first.encode(binding);

    const second = await CursorCodec.open(dir);

    expect(second.decode(token)).toEqual(binding);
  });
});
