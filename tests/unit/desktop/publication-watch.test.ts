import { describe, expect, it } from "vitest";
import { waitForPublicationOf } from "../../../desktop/src/publication-watch.js";

/**
 * Waiting for a host's own publication.
 *
 * `docs/storage.md` §Runtime directory makes `endpoint.json` the host's announcement; a shell that launched
 * one has to learn when it appears. Waiting on a directory change rather than on a duration is the rule from
 * `docs/testing/AGENTS.md` §No sleeps, no polling, and it is a production rule too: a poll interval is a
 * guess about how long a bind takes.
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
  };
}

const child = { origin: "http://127.0.0.1:4520", instanceId: "i-child", pid: 77 };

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
  });

  it("answers the record when it appears", async () => {
    const watched = watcher();
    let reads = 0;
    const published = waitForPublicationOf(
      {
        directory: "/runtime",
        readPublished: async () => {
          reads += 1;
          return reads === 1 ? undefined : child;
        },
        watchDirectory: watched.watchDirectory,
      },
      77,
    );

    // The first read finds nothing; the change releases the latch.
    await Promise.resolve();
    watched.change();

    await expect(published).resolves.toEqual(child);
  });

  it("never settles on another process's record", async () => {
    // Another client's host on the same data root. Its publication is not this child's answer: settling on it
    // would be the `owned` claim the start path exists to avoid making.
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
        timeoutMs: 400,
      },
      77,
    );

    await Promise.resolve();
    watched.change();

    // The wait keeps going until its deadline, then reports that nothing arrived.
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
  });

  it("answers the deadline rather than a duration-shaped guess", async () => {
    // The deadline exists because a binary that never binds must not leave the window waiting forever. It is
    // a bound on the wait, not the mechanism of it: nothing here advances on time when a change arrives.
    const published = await waitForPublicationOf(
      { directory: "/runtime", readPublished: async () => undefined, watchDirectory: watcher().watchDirectory, timeoutMs: 150 },
      77,
    );

    expect(published).toBeUndefined();
  });
});
