/**
 * Starts a real host process for a scenario.
 *
 * The host is the built CLI, not an in-process import: a scenario exercises the
 * program a user runs, including its argument parsing, its endpoint publication
 * and its exit codes. The data root points at a temporary directory, so a
 * scenario never touches the user's real data root.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface HostProcess {
  /** The data root the host was given. */
  dataRoot: string;
  /** The origin the host published. */
  origin: string;
  /** The host's local credential, read from its runtime directory. */
  credential: string;
  /** The child process, for a scenario that stops it. */
  child: ChildProcess;
  /** Stops the host and removes its data root. */
  stop(): Promise<void>;
  /**
   * Ends the host and leaves its data root in place.
   *
   * A restart observation asks what a fresh process reads from the root the previous
   * one wrote, so the root must survive this call and be removed by the last process's
   * `stop` — a root removed here would leave the next process nothing to read.
   */
  kill(): Promise<void>;
}

export interface StartHostOptions {
  /** Environment additions, such as the stub provider configuration. */
  env?: Record<string, string>;
  /** The port to ask for; the host may bind the next one if it is taken. */
  port?: number;
  /** How long to wait for the endpoint before giving up. */
  timeoutMs?: number;
  /** The About Me and Whither content the run reads. */
  inputs?: { aboutMe: string; whither: string };
  /**
   * An existing data root to start over.
   *
   * Supplied rather than created for a restart: the question is what a fresh process
   * reads from the root the previous one wrote, and a new root answers a different one.
   */
  dataRoot?: string;
}

/**
 * The fixture the plan pins to `docs/concrete-insight.md`.
 *
 * The scenario compares what the run read against these exact strings, so the
 * content is fixed here rather than invented per test.
 */
export const INPUT_FIXTURE = {
  aboutMe: "# About Me\n\nI plan trips and need the visa route settled before booking.\n",
  whither: "# Whither\n\nA three-week trip that does not require a visa I cannot obtain.\n",
} as const;

/**
 * A port no other scenario in this process is using.
 *
 * The host increments from the port it is given when that one is taken, so two
 * scenarios that both start at the default would race for the same range. Each
 * host gets its own base instead.
 */
let portCursor = 4600;
function nextPort(): number {
  portCursor += 1;
  return portCursor;
}

async function writeInputs(
  dataRoot: string,
  inputs: { aboutMe: string; whither: string } | undefined,
): Promise<void> {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const { INPUT_FILENAMES } = await import("../../src/host/inputs.js");
  await mkdir(dataRoot, { recursive: true, mode: 0o700 });
  const chosen = inputs ?? INPUT_FIXTURE;
  await writeFile(join(dataRoot, INPUT_FILENAMES.aboutMe), chosen.aboutMe, { mode: 0o600 });
  await writeFile(join(dataRoot, INPUT_FILENAMES.whither), chosen.whither, { mode: 0o600 });
  // A host reads its toolset catalog at start and reports a root it cannot read as an
  // error, so a fixture that starts one owes it a catalog. `docs/testing/AGENTS.md`
  // §Fixtures own their resources: the root lives under the data root this fixture
  // created, so it is removed with it. One executable is what a catalog view needs to
  // describe a toolset; the scenario does not invoke it.
  const toolsetRoot = join(dataRoot, "toolset", "sample");
  await mkdir(toolsetRoot, { recursive: true, mode: 0o700 });
  await writeFile(join(toolsetRoot, "run"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
}

/**
 * Starts the host and waits for it to publish its endpoint.
 *
 * The timeout is small on purpose: a scenario that cannot start the host should
 * fail fast rather than consume the round.
 */
export async function startHost(options: StartHostOptions = {}): Promise<HostProcess> {
  const dataRoot = options.dataRoot ?? (await mkdtemp(join(tmpdir(), "ohara-e2e-")));
  // Written only for a root this call created: a restart must read what the previous
  // process wrote, not a fixture's copy of it.
  if (options.dataRoot === undefined) await writeInputs(dataRoot, options.inputs);
  // Each host asks for its own port. The host increments from the port it is
  // given when that one is taken, so two scenarios starting at the same default
  // would race for the same range.
  const port = options.port ?? nextPort();
  const child = spawn(
    process.execPath,
    [join(process.cwd(), "dist", "cli", "main.js"), "serve", "--port", String(port)],
    {
      env: { ...process.env, OHARA_DATA_ROOT: dataRoot, ...options.env },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  // A fixture owns what it created even when it fails: `docs/testing/AGENTS.md` §Fixtures own
  // their resources. Startup can fail after the child is spawned and the temporary root is on
  // disk — the host never publishes, or the credential file is unreadable — and the caller
  // has no handle to clean up with, so the process and the root leaked into the next case.
  let published: PublishedEndpoint;
  let credential: string;
  try {
    published = await waitForEndpoint(child, options.timeoutMs ?? 5_000);
    credential = await readCredential(dataRoot);
  } catch (error) {
    child.kill("SIGKILL");
    if (options.dataRoot === undefined) await rm(dataRoot, { recursive: true, force: true });
    throw error;
  }

  return {
    dataRoot,
    origin: published.origin,
    credential,
    child,
    async kill() {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
        setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 2_000).unref();
      });
    },
    async stop() {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
        // A host that ignores the signal is still stopped, so the scenario does
        // not hang on cleanup.
        setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 2_000).unref();
      });
      await rm(dataRoot, { recursive: true, force: true });
    },
  };
}

interface PublishedEndpoint {
  origin: string;
  port: number;
}

function waitForEndpoint(child: ChildProcess, timeoutMs: number): Promise<PublishedEndpoint> {
  return new Promise((resolve, reject) => {
    let buffered = "";
    const timer = setTimeout(() => {
      reject(new Error(`the host did not publish an endpoint within ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      buffered += chunk.toString("utf8");
      const line = buffered.split("\n").find((candidate) => candidate.trim().length > 0);
      if (line === undefined) return;
      try {
        const parsed = JSON.parse(line) as PublishedEndpoint;
        if (typeof parsed.origin === "string") {
          clearTimeout(timer);
          resolve(parsed);
        }
      } catch {
        // Not the endpoint line yet.
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      buffered += chunk.toString("utf8");
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`the host exited with ${String(code)} before publishing: ${buffered}`));
    });
  });
}

async function readCredential(dataRoot: string): Promise<string> {
  const { readFile } = await import("node:fs/promises");
  // The credential is written beside the endpoint record, in the same host-only
  // directory, as its own file.
  return (await readFile(join(dataRoot, "runtime", "credential"), "utf8")).trim();
}
