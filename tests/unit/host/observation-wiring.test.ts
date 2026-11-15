import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { CursorCodec } from "../../../src/storage/cursor.js";
import { ObservationEndpoint } from "../../../src/host/observation.js";
import { defaultConnectionLimits } from "../../../src/host/connection-limits.js";
import { createServer, type Server } from "node:http";

const roots: string[] = [];
const servers: Server[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-observation-wiring-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("ObservationEndpoint construction", () => {
  it("installs an upgrade listener on the host server and removes it on close", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const cursors = await CursorCodec.open(join(dir, "runtime"));
    const server = createServer();
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));

    const before = server.listenerCount("upgrade");
    const endpoint = new ObservationEndpoint({
      server,
      store,
      cursors,
      origin: "http://127.0.0.1:1",
      authenticate: () => "user-1",
      authorize: () => true,
      authorizationRevisionOf: () => "1",
      readSnapshot: () => ({ executions: [], checkpoints: [], presentationRefs: [] }),
      readEvents: () => [],
      rootRunOf: (runId) => runId,
      limits: defaultConnectionLimits,
    });

    // The endpoint is what makes the host serve the observation socket; without
    // the listener an upgrade never reaches it.
    expect(server.listenerCount("upgrade")).toBe(before + 1);

    await endpoint.close();

    // A closed endpoint must not leave a listener that reaches a closed server.
    expect(server.listenerCount("upgrade")).toBe(before);
    await store.close();
  });
});
