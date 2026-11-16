import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { authenticatedUser, readInputFor, writeInputFor, seedInputs, stripGuidance, INPUT_FILENAMES, INPUT_TEMPLATES } from "../../../src/host/inputs.js";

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

    write("ohara://input/about-me", authenticatedUser("user-1"), "written by the user");

    expect(await readFile(join(dir, INPUT_FILENAMES.aboutMe), "utf8")).toBe("written by the user");
  });

  it("does not accept an agent identity as the writer", async () => {
    const dir = await root();
    const write = writeInputFor(dir);

    // The refusal is a type error, not a runtime check: an agent identity is a
    // different type from an authenticated user, so it cannot reach this call.
    // @ts-expect-error an agent principal is not an AuthenticatedUser
    expect(() => write("ohara://input/about-me", "agent:execution-1", "agent wrote this")).toThrow();
  });

  it("refuses a write to a reference that is not one of the two inputs", async () => {
    const dir = await root();
    const write = writeInputFor(dir);

    expect(() => write("ohara://input/secrets", authenticatedUser("user-1"), "nope")).toThrow(/not an input/);
  });
});

describe("stripGuidance", () => {
  it("removes an HTML comment and keeps the prose around it", () => {
    const body = "# About Me\n\n<!-- guidance -->\n\nI am a person.\n";

    expect(stripGuidance(body)).toBe("# About Me\n\nI am a person.");
  });

  it("removes a multi-line comment", () => {
    const body = "# Whither\n\n<!--\nline one\nline two\n-->\n\nA goal.\n";

    expect(stripGuidance(body)).toBe("# Whither\n\nA goal.");
  });

  it("leaves a body with no comment unchanged apart from trimming", () => {
    expect(stripGuidance("  plain prose  ")).toBe("plain prose");
  });
});

describe("seedInputs", () => {
  it("writes a placeholder for each input that does not exist", async () => {
    const dir = await root();

    const written = seedInputs(dir);

    expect(written).toEqual({ aboutMe: true, whither: true });
    // The placeholder is guidance for a person, so it must read as guidance and
    // must not survive into the prompt: asserting the file equals the constant
    // the code just wrote would only restate the implementation. The heading
    // stays outside the comment, so what remains after stripping is the title
    // and nothing that reads as the user's own words.
    for (const name of [INPUT_FILENAMES.aboutMe, INPUT_FILENAMES.whither]) {
      const content = await readFile(join(dir, name), "utf8");
      expect(content).toMatch(/<!--[\s\S]*-->/);
      const remaining = stripGuidance(content).trim();
      expect(remaining).toMatch(/^#\s+\S/);
      expect(remaining.split("\n").filter((line) => line.trim().length > 0)).toHaveLength(1);
    }
  });

  it("does not overwrite a file the user already wrote", async () => {
    const dir = await root();
    await writeFile(join(dir, INPUT_FILENAMES.aboutMe), "my own words", "utf8");

    const written = seedInputs(dir);

    expect(written).toEqual({ aboutMe: false, whither: true });
    expect(await readFile(join(dir, INPUT_FILENAMES.aboutMe), "utf8")).toBe("my own words");
  });

  it("reads a placeholder that was never edited as empty", async () => {
    const dir = await root();
    seedInputs(dir);

    expect(readInputFor(dir)("ohara://input/about-me", "user-1")).toBe("# About Me");
  });

  it("creates the data root when the first run has not made it yet", async () => {
    // `docs/views/app-configuration.md` §Configuration file: "The same first run
    // creates the data root and writes the two input placeholders." A first run is
    // by definition the case where the directory is not there, so a function that
    // only writes into an existing one fails exactly when it is needed.
    const parent = await root();
    const dir = join(parent, "not-created-yet");
    expect(existsSync(dir)).toBe(false);

    const written = seedInputs(dir);

    expect(written).toEqual({ aboutMe: true, whither: true });
    expect(existsSync(join(dir, INPUT_FILENAMES.aboutMe))).toBe(true);
    expect(existsSync(join(dir, INPUT_FILENAMES.whither))).toBe(true);
  });
});

describe("input files written before the rename", () => {
  it("still reads a file under its old name", async () => {
    // A person's writing is their own; renaming the file must not make it
    // disappear from the agent's context.
    const dir = await root();
    await writeFile(join(dir, "about-me.md"), "my own words", "utf8");

    const read = readInputFor(dir)("ohara://input/about-me", "user-1");

    expect(read).toBe("my own words");
  });

  it("prefers the current name when both exist", async () => {
    const dir = await root();
    await writeFile(join(dir, "about-me.md"), "older words", "utf8");
    await writeFile(join(dir, INPUT_FILENAMES.aboutMe), "current words", "utf8");

    expect(readInputFor(dir)("ohara://input/about-me", "user-1")).toBe("current words");
  });

  it("does not write a placeholder beside a file under the old name", async () => {
    const dir = await root();
    await writeFile(join(dir, "about-me.md"), "my own words", "utf8");

    const written = seedInputs(dir);

    expect(written.aboutMe).toBe(false);
    expect(existsSync(join(dir, INPUT_FILENAMES.aboutMe))).toBe(false);
  });
});
