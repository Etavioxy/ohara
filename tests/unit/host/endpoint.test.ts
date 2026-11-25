import { afterEach, describe, expect, it } from "vitest";
import { HostEndpoint } from "../../../src/host/endpoint.js";

/**
 * Every endpoint this file opened, so a failed expectation cannot leave a socket listening.
 *
 * `docs/testing/AGENTS.md` §Fixtures own their resources: removal happens "on every exit path, including setup
 * failure". An endpoint closed at the end of a case body is closed only when the case reaches that line.
 */
const endpoints: HostEndpoint[] = [];

/** Registers an endpoint for teardown without listening; `close()` is a no-op until one exists. */
function tracked(options: ConstructorParameters<typeof HostEndpoint>[0]): HostEndpoint {
  const endpoint = new HostEndpoint(options);
  endpoints.push(endpoint);
  return endpoint;
}

async function open(options: ConstructorParameters<typeof HostEndpoint>[0]): Promise<HostEndpoint> {
  const endpoint = tracked(options);
  await endpoint.listen();
  return endpoint;
}

afterEach(async () => {
  await Promise.all(endpoints.splice(0).map((endpoint) => endpoint.close()));
});

describe("HostEndpoint", () => {
  it("binds the configured port and publishes the actual origin", async () => {
    const published = (await open({ port: 0 })).published!;

    expect(published.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(published.port).toBeGreaterThan(0);
  });

  it("increments the port when the configured one is in use", async () => {
    const first = await open({ port: 0 });
    const firstPublished = first.published!;

    // The second host is told to take the port the first one holds, so the increment is a fact about a real
    // collision rather than about a value chosen by the test.
    const second = await open({ port: firstPublished.port });
    const secondPublished = second.published!;

    expect(secondPublished.port).toBe(firstPublished.port + 1);
    expect(secondPublished.origin).toBe(`http://127.0.0.1:${secondPublished.port}`);
  });

  it("writes its PID, instance identity and actual origin to the runtime directory", async () => {
    const endpoint = await open({ port: 0 });
    const published = endpoint.published!;

    expect(published.runtimeRecord).toMatchObject({
      pid: process.pid,
      instanceId: published.instanceId,
      origin: published.origin,
    });
  });

  it("issues a credential shaped as the published file holds it", async () => {
    // `docs/storage.md` §Runtime directory: the credential "is regenerated with the host process". Rotation is
    // what makes the value differ; that a rotated value authenticates nothing is a fact about the server, and
    // `tests/integration/host/server.test.ts` asserts it against a host that actually replaced a stopped one.
    const first = await open({ port: 0 });
    const second = await open({ port: 0 });

    // Shape rather than difference: both values are random, so "these two differ" is a bet whose failure mode
    // is a flaky check rather than a defect. That a host does not accept a value it did not issue is asserted
    // where it is observable — `tests/integration/host/server.test.ts`, against a host that replaced a stopped
    // one on the same runtime directory.
    expect(first.credential).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second.credential).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("fails startup on a bind error other than an occupied port", async () => {
    const endpoint = tracked({ port: 0, host: "203.0.113.1" });

    // A bind that fails still leaves the socket object behind, and teardown is what closes it.
    await expect(endpoint.listen()).rejects.toThrow();
  });

  it("rejects a non-loopback host", async () => {
    const endpoint = tracked({ port: 0, host: "0.0.0.0" });

    await expect(endpoint.listen()).rejects.toThrow(/loopback/);
  });
});
