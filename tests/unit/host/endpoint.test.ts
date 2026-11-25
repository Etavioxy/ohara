import { describe, expect, it } from "vitest";
import { HostEndpoint } from "../../../src/host/endpoint.js";

describe("HostEndpoint", () => {
  it("binds the configured port and publishes the actual origin", async () => {
    const endpoint = new HostEndpoint({ port: 0 });

    const published = await endpoint.listen();

    expect(published.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(published.port).toBeGreaterThan(0);
    await endpoint.close();
  });

  it("increments the port when the configured one is in use", async () => {
    const first = new HostEndpoint({ port: 0 });
    const firstPublished = await first.listen();

    const second = new HostEndpoint({ port: firstPublished.port });
    const secondPublished = await second.listen();

    expect(secondPublished.port).toBe(firstPublished.port + 1);
    expect(secondPublished.origin).toBe(`http://127.0.0.1:${secondPublished.port}`);
    await second.close();
    await first.close();
  });

  it("writes its PID, instance identity and actual origin to the runtime directory", async () => {
    const endpoint = new HostEndpoint({ port: 0 });

    const published = await endpoint.listen();

    expect(published.runtimeRecord).toMatchObject({
      pid: process.pid,
      instanceId: published.instanceId,
      origin: published.origin,
    });
    await endpoint.close();
  });

  it("issues a credential per process, so a value from a previous host authenticates nothing", async () => {
    // `docs/storage.md` §Runtime directory: the credential "is regenerated with the host process: a value read
    // from an older copy is no longer valid". This is what bounds the interval a local client cannot close —
    // between the broker's liveness check and the request reaching the wire, a host may exit, and a bearer
    // attached afterwards must not authenticate anything at the origin it names.
    const first = new HostEndpoint({ port: 0 });
    await first.listen();
    const second = new HostEndpoint({ port: 0 });
    await second.listen();

    expect(first.credential).not.toBe(second.credential);
    // A bearer is 32 random bytes, base64url: the shape the published file holds.
    expect(first.credential).toMatch(/^[A-Za-z0-9_-]{43}$/);

    await second.close();
    await first.close();
  });

  it("fails startup on a bind error other than an occupied port", async () => {
    const endpoint = new HostEndpoint({ port: 0, host: "203.0.113.1" });

    await expect(endpoint.listen()).rejects.toThrow();
  });

  it("rejects a non-loopback host", async () => {
    const endpoint = new HostEndpoint({ port: 0, host: "0.0.0.0" });

    await expect(endpoint.listen()).rejects.toThrow(/loopback/);
  });
});
