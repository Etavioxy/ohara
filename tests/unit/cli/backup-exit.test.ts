import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EXIT_CODES, runExecutable } from "../../../src/cli/run-executable.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-backup-exit-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docs/storage.md`: "Remote failure marks that export failed without blocking execution
 * or deleting the local bundle."
 *
 * The bundle survives, and the command has to say so: an exporter that returns a state of
 * `remote_failed` while the process exits `0` reports a failed off-site copy as a
 * succeeded one, and a scheduled backup would then never be noticed as broken.
 *
 * `docs/run-lifecycle.md`: "Exit codes are `0` for an accepted request or a successful
 * read… and `5` for a rejected action. A rejected action still prints its JSON body, so a
 * caller distinguishes rejection from transport failure by exit code rather than by parsing
 * prose."
 */
describe("a backup whose remote copy failed", () => {
  it("reports failure in the exit code and still names the local bundle", async () => {
    const result = await runExecutable(["backup", "--to", await root()], {
      ...dependencies(),
      backup: async () => ({
        bundlePath: "/tmp/backup-1",
        state: "remote_failed",
        manifest: {},
      }),
    });

    // Not `0`: the off-site copy did not happen.
    expect(result.exitCode).toBe(EXIT_CODES.rejected);
    // And not silent either: the caller still learns where the local bundle is, because
    // "without… deleting the local bundle" — the data is there to move by hand.
    const body = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(body["state"]).toBe("remote_failed");
    expect(body["bundlePath"]).toBe("/tmp/backup-1");
  });

  it("exits zero when the remote copy succeeded", async () => {
    const result = await runExecutable(["backup", "--to", await root()], {
      ...dependencies(),
      backup: async () => ({ bundlePath: "/tmp/backup-2", state: "exported", manifest: {} }),
    });

    expect(result.exitCode).toBe(EXIT_CODES.accepted);
  });
});

/** The minimum the parser needs; every other subcommand is unreachable here. */
function dependencies(): Parameters<typeof runExecutable>[1] {
  const unavailable = async (): Promise<never> => {
    throw Object.assign(new Error("not used"), { code: "host_unavailable" });
  };
  return {
    request: unavailable,
    status: unavailable,
    serve: unavailable,
    scenario: unavailable,
    backup: unavailable,
    probe: unavailable,
    onboard: unavailable,
    extension: unavailable,
  } as unknown as Parameters<typeof runExecutable>[1];
}

describe("a restore command", () => {
  it("names the directory it verified into", async () => {
    // `docs/storage.md` §Storage Extension and backup: restore "verifies all hashes into a
    // new private root… does not merge histories or activate restored work automatically".
    // The rule lives in the service; the command exists so a caller can reach it, and the
    // answer has to name where the copy went rather than only that it happened.
    const result = await runExecutable(["restore", "--from", "/tmp/bundle-1", "--to", "/tmp/restored-1"], {
      ...dependencies(),
      restore: async (bundlePath, destination) => ({ bundlePath, destination, state: "restored" }),
    });

    expect(result.exitCode).toBe(EXIT_CODES.accepted);
    expect(JSON.parse(result.stdout)).toEqual({
      bundlePath: "/tmp/bundle-1",
      destination: "/tmp/restored-1",
      state: "restored",
    });
  });

  it("rejects a restore that does not name both ends", async () => {
    // Half a restore is not a smaller restore: a caller that names only the bundle would
    // have the service verify into wherever the service's own root is.
    const attempted: string[] = [];
    const result = await runExecutable(["restore", "--from", "/tmp/bundle-1"], {
      ...dependencies(),
      restore: async (bundlePath, destination) => {
        attempted.push(bundlePath, destination);
        return {};
      },
    });

    expect(attempted).toEqual([]);
    expect(result.exitCode).toBe(EXIT_CODES.malformed);
    expect(JSON.parse(result.stdout).message).toContain("--to");
  });
});
