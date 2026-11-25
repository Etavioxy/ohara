/**
 * Waiting for a host to publish, by watching the directory rather than by polling it.
 *
 * `docs/storage.md` §Runtime directory makes `endpoint.json` the host's announcement; a shell that has just
 * launched one has to learn when it appears. Polling is the obvious way and the wrong one — it is a duration
 * dressed as a condition, and `docs/testing/AGENTS.md` §No sleeps, no polling says the same for checks
 * because it is the same defect: a wait whose length is a guess.
 *
 * `fs.watch` on the runtime directory is the seam. The host rewrites the record on every start, so any
 * change to the directory is a reason to look; a watch that reports a change for an unrelated file costs one
 * extra read and nothing else.
 */

import { mkdirSync, watch } from "node:fs";
import type { PublishedEndpoint } from "./endpoint-file.js";

export interface PublicationWatchInput {
  /** The runtime directory the host publishes into. */
  directory: string;
  readPublished(): Promise<PublishedEndpoint | undefined>;
  /** How long the child may take to bind before the start counts as failed. */
  timeoutMs?: number;
  /** Overrides `fs.watch`, so a check drives the seam rather than a real directory. */
  watchDirectory?(directory: string, onChange: () => void, onError: () => void): { close(): void };
}

/**
 * Resolves with the first publication naming `pid`, or `undefined`.
 *
 * The pid is the identity: a record for another process is another client's host, which discovery has
 * already refused to attach to. It is not this child's answer, so the wait continues rather than settling on
 * it — and it reports `undefined` at the deadline, which the caller turns into a failed start.
 */
export async function waitForPublicationOf(
  input: PublicationWatchInput,
  pid: number | undefined,
): Promise<PublishedEndpoint | undefined> {
  const matches = (published: PublishedEndpoint | undefined): boolean =>
    published !== undefined && pid !== undefined && published.pid === pid;

  // Read once before watching: a host that bound before this was called has already written the record, and
  // a watch registered first would wait for a change that already happened.
  const immediate = await input.readPublished();
  if (matches(immediate)) return immediate;
  if (pid === undefined) return undefined;

  return await new Promise<PublishedEndpoint | undefined>((resolve) => {
    let settled = false;
    const finish = (value: PublishedEndpoint | undefined): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      watcher?.close();
      resolve(value);
    };

    const look = (): void => {
      // A read that fails is not an answer: the record may be mid-write, and the next change reports again.
      void input.readPublished().then(
        (published) => {
          if (matches(published)) finish(published);
        },
        () => undefined,
      );
    };

    const timer = setTimeout(() => finish(undefined), input.timeoutMs ?? 20_000);
    timer.unref?.();

    // A watch that cannot be opened is not an answer either. The wait continues with the read taken below and the
    // deadline, so a directory this process cannot watch degrades to "no change is reported" rather than to a
    // rejected start — the host may still have published by the time the deadline runs out.
    const open = input.watchDirectory ?? defaultWatch;
    let watcher: { close(): void } | undefined;
    try {
      watcher = open(input.directory, look, () => finish(undefined));
    } catch {
      watcher = undefined;
    }
    // Read once more, after the watch exists. The read above the promise and this one are not the same read:
    // a record written between them would be in neither — the first read missed it and the change it caused
    // happened before there was a watch to report it. With the watch in place, a later write is an event and an
    // earlier one is found here, so the pair has no gap between them.
    look();
  });
}

/**
 * `fs.watch` on the runtime directory, narrowed to the one event this needs.
 *
 * The directory is created first. `fs.watch` throws `ENOENT` on a path that does not exist, and a fresh data root
 * has no `runtime/` until a host binds into it — so the ordinary first launch would otherwise fail to watch the
 * one directory whose changes it is waiting for, and wait out the whole deadline. Creating it is what the host
 * does with the same mode (`src/host/endpoint.ts`), so either side may get there first.
 */
function defaultWatch(directory: string, onChange: () => void, onError: () => void): { close(): void } {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const watcher = watch(directory, { persistent: false }, onChange);
  // A directory that disappears under the watch is a data root removed, not a host that will publish.
  watcher.on("error", onError);
  return watcher;
}
