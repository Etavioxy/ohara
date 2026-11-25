import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { waitForPublicationOf } from "../../../desktop/src/publication-watch.js";

/**
 * Waiting for a host's own publication.
 *
 * `docs/storage.md` §Runtime directory makes `endpoint.json` the host's announcement; a shell that launched
 * one has to learn when it appears. Waiting on a directory change rather than on a duration is
 * `docs/testing/AGENTS.md` §No sleeps, no polling's rule, and it is a production rule too: a poll interval is
 * a guess about how long a bind takes.
 *
 * The deadline is the one place time is consulted, so it is driven by a logical clock here — a check that
 * waited 150 milliseconds would fail on a slow machine and pass on a fast one for the wrong reason.
 *
 * The identity is the whole point of the wait. A record for a different pid is another client's host, which
 * discovery had already refused; settling on it would report `owned` for a host this application did not
 * start and turn on a stop action that is not its to offer.
 */
function watcher() {
  let change: (() => void) | undefined;
  return {
    watchDirectory: (_directory: string, onChange: () => void) => {
      change = onChange;
      return { close: () => void (change = undefined) };
    },
    /** Reports a directory change, as `fs.watch` would. */
    change(): void {
      change?.();
    },
    /** Whether a watch is still registered, so a settled wait is shown to have released it. */
    get watching(): boolean {
      return change !== undefined;
    },
  };
}

const child = { origin: "http://127.0.0.1:4520", instanceId: "i-child", pid: 77 };

const directories: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("the publication a start waits for", () => {
  it("answers a record that is already there, without waiting for a change", async () => {
    // The host may bind before this is called. Registering a watch first would wait for a change that has
    // already happened, and the shell would report a failed start for a host that is running.
    const watched = watcher();
    const published = await waitForPublicationOf(
      { directory: "/runtime", readPublished: async () => child, watchDirectory: watched.watchDirectory },
      77,
    );

    expect(published).toEqual(child);
    // Nothing was watched, because nothing needed waiting for.
    expect(watched.watching).toBe(false);
  });

  it("answers the record when it appears", async () => {
    const watched = watcher();
    let reads = 0;
    const published = waitForPublicationOf(
      {
        directory: "/runtime",
        readPublished: async () => {
          reads += 1;
          // Nothing before the watch exists, then the record, so only a read taken after it can find it.
          return reads <= 2 ? undefined : child;
        },
        watchDirectory: watched.watchDirectory,
      },
      77,
    );

    // The read taken before the promise and the one taken with the watch in place both find nothing.
    await Promise.resolve();
    await Promise.resolve();
    watched.change();

    await expect(published).resolves.toEqual(child);
    // The watch is released once the wait settles, or the directory stays open for the process's lifetime.
    expect(watched.watching).toBe(false);
  });

  it("finds a record written before the watch existed", async () => {
    // The case the second read closes: a host that bound between the read above the promise and the watch
    // being opened. Its record is written, and the change it caused belongs to the interval before a watcher
    // could report it — so a wait that only listened would sit there until the deadline with the answer on
    // disk.
    const watched = watcher();
    let reads = 0;
    const published = waitForPublicationOf(
      {
        directory: "/runtime",
        readPublished: async () => {
          reads += 1;
          // The first read is the one above the promise; the record is already there when the watch is opened.
          return reads === 1 ? undefined : child;
        },
        watchDirectory: watched.watchDirectory,
        timeoutMs: 30_000,
      },
      77,
    );

    // No change is ever reported: only the read taken after the watch is opened can settle this.
    await expect(published).resolves.toEqual(child);
  });

  it("never settles on another process's record", async () => {
    // Another client's host on the same data root. Its publication is not this child's answer: settling on it
    // would be the `owned` claim the start path exists to avoid making.
    vi.useFakeTimers();
    const watched = watcher();
    let reads = 0;
    const published = waitForPublicationOf(
      {
        directory: "/runtime",
        readPublished: async () => {
          reads += 1;
          return reads === 1 ? undefined : { ...child, pid: 9999 };
        },
        watchDirectory: watched.watchDirectory,
        timeoutMs: 30_000,
      },
      77,
    );

    await Promise.resolve();
    watched.change();
    // A change that reports another process's record leaves the wait running; the deadline is what ends it.
    await vi.advanceTimersByTimeAsync(30_000);

    await expect(published).resolves.toBeUndefined();
  });

  it("does not wait at all when the child has no pid to match", async () => {
    // Without a pid there is no record that could be attributed to this process, so waiting would be waiting
    // for an answer that cannot be recognised. The caller turns this into a failed start.
    const watched = watcher();
    let reads = 0;
    const published = await waitForPublicationOf(
      {
        directory: "/runtime",
        readPublished: async () => {
          reads += 1;
          return child;
        },
        watchDirectory: watched.watchDirectory,
      },
      undefined,
    );

    expect(published).toBeUndefined();
    // One read to see whether anything is there, and nothing further.
    expect(reads).toBe(1);
    expect(watched.watching).toBe(false);
  });

  it("answers undefined at the deadline, on a clock the check advances", async () => {
    // The deadline exists because a binary that never binds must not leave the window waiting forever. It is
    // a bound on the wait, not the mechanism of it: a change still ends the wait immediately, and this case
    // reaches only the bound.
    vi.useFakeTimers();
    const watched = watcher();
    const published = waitForPublicationOf(
      { directory: "/runtime", readPublished: async () => undefined, watchDirectory: watched.watchDirectory, timeoutMs: 20_000 },
      77,
    );

    await vi.advanceTimersByTimeAsync(20_000);

    await expect(published).resolves.toBeUndefined();
    expect(watched.watching).toBe(false);
  });

  it("ends the wait at the deadline even when the directory reports no change", async () => {
    // The bound has to hold against a stuck directory too: a watch that never fires is not a reason to keep a
    // start pending forever.
    vi.useFakeTimers();
    const watched = watcher();
    const published = waitForPublicationOf(
      { directory: "/runtime", readPublished: async () => undefined, watchDirectory: watched.watchDirectory, timeoutMs: 5_000 },
      77,
    );

    await vi.advanceTimersByTimeAsync(5_000);

    await expect(published).resolves.toBeUndefined();
  });
});

describe("a runtime directory that is not there yet", () => {
  it("creates it rather than failing to watch", async () => {
    // A data root that was just created has no `runtime/`. `fs.watch` throws `ENOENT` on a path that does not
    // exist, so watching first would make the ordinary first launch — a fresh profile, no host yet — the one case
    // where the shell never notices its own host publish. The host creates this directory with the same mode
    // (`src/host/endpoint.ts`), so either side may be the one that gets there first.
    const parent = await mkdtemp(join(tmpdir(), "ohara-watch-"));
    directories.push(parent);
    const directory = join(parent, "runtime");
    vi.useFakeTimers();

    const published = waitForPublicationOf({ directory, readPublished: async () => undefined, timeoutMs: 1_000 }, 77);
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(published).resolves.toBeUndefined();
    expect((await stat(directory)).isDirectory()).toBe(true);
  });

  it("still ends the wait when the directory cannot be watched at all", async () => {
    // The tolerance is not a promise that a watch exists: a directory this process cannot open leaves the wait on
    // its deadline, which is `undefined` and therefore a failed start rather than a hang.
    vi.useFakeTimers();
    const published = waitForPublicationOf(
      {
        directory: "/runtime",
        readPublished: async () => undefined,
        watchDirectory: () => {
          throw Object.assign(new Error("cannot watch"), { code: "ENOENT" });
        },
        timeoutMs: 1_000,
      },
      77,
    );
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(published).resolves.toBeUndefined();
  });
});
