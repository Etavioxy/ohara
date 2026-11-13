import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readInputFor, writeInputFor, INPUT_FILENAMES } from "../../../src/host/inputs.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-inputs-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("readInputFor", () => {
  it("reads About Me and Whither from the data root", async () => {
    const dir = await root();
    await writeFile(join(dir, INPUT_FILENAMES.aboutMe), "about me body", "utf8");
    await writeFile(join(dir, INPUT_FILENAMES.whither), "whither body", "utf8");
    const read = readInputFor(dir);

    expect(read("ohara://input/about-me", "user-1")).toBe("about me body");
    expect(read("ohara://input/whither", "user-1")).toBe("whither body");
  });

  it("refuses a reference that does not name one of the two inputs", async () => {
    const dir = await root();
    await writeFile(join(dir, "secrets.md"), "not an input", "utf8");
    const read = readInputFor(dir);

    expect(read("ohara://input/secrets", "user-1")).toBeUndefined();
  });

  it("reports a missing input as unreadable", async () => {
    const dir = await root();

    expect(readInputFor(dir)("ohara://input/about-me", "user-1")).toBeUndefined();
  });
});

describe("writeInputFor", () => {
  it("lets the host user write an input", async () => {
    const dir = await root();
    const write = writeInputFor(dir);

    write("ohara://input/about-me", "user-1", "written by the user");

    expect(await readFile(join(dir, INPUT_FILENAMES.aboutMe), "utf8")).toBe("written by the user");
  });

  it("refuses a write from an agent identity", async () => {
    const dir = await root();
    const write = writeInputFor(dir);

    expect(() => write("ohara://input/about-me", "agent:execution-1", "agent wrote this")).toThrow(/read-only/);
  });

  it("refuses a write to a reference that is not one of the two inputs", async () => {
    const dir = await root();
    const write = writeInputFor(dir);

    expect(() => write("ohara://input/secrets", "user-1", "nope")).toThrow(/not an input/);
  });
});
