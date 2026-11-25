import { describe, expect, it } from "vitest";
import { brokerOfPublishedHost } from "../../../desktop/src/session-credential.js";

/**
 * The broker the shell holds during startup.
 *
 * `docs/desktop-app.md` §Credentials on ordinary requests: the shell carries Authorization on `GET /api/host`
 * and reads the published credential "when it attaches to a host", and the credential is bound to the origin
 * that published it. The awkward ordering is the point of this module: the identity handshake is what decides
 * which host the shell is talking to, so a broker keyed on that decision would answer nothing to exactly the
 * handshake that makes it — and the host answers 401 to an unauthenticated `/api/host`, which would turn every
 * launch into "no host found".
 *
 * So the broker binds to the origin in the publication, and the credential beside it. This is not a second
 * discovery: it answers which origin the neighbouring file belongs to.
 */
describe("the broker during startup", () => {
  it("presents the credential to the origin the publication names", async () => {
    // Without this the first handshake has no bearer, so neither a found host nor a started one is ever
    // confirmed.
    const broker = brokerOfPublishedHost({
      readPublished: async () => ({ origin: "http://127.0.0.1:4520", instanceId: "instance-1", pid: 4242 }),
      readCredential: async () => "local-credential",
      // Liveness is a seam of its own: `process.kill` on an arbitrary pid is a fact about this machine, not
      // about the rule under test.
      isLive: () => true,
    });

    await expect(broker.read()).resolves.toEqual({ token: "local-credential", origin: "http://127.0.0.1:4520" });
  });

  it("follows the publication when a restarted host advanced to another port", async () => {
    // The origin is read per request rather than captured: a host that advanced keeps its runtime directory,
    // and a captured origin would present the new credential to the old one — which is another host's.
    let origin = "http://127.0.0.1:4520";
    const broker = brokerOfPublishedHost({
      readPublished: async () => ({ origin, instanceId: "instance-1", pid: 4242 }),
      readCredential: async () => `credential-for-${origin}`,
      isLive: () => true,
    });

    await expect(broker.read()).resolves.toEqual({
      token: "credential-for-http://127.0.0.1:4520",
      origin: "http://127.0.0.1:4520",
    });

    origin = "http://127.0.0.1:4521";
    await expect(broker.read()).resolves.toEqual({
      token: "credential-for-http://127.0.0.1:4521",
      origin: "http://127.0.0.1:4521",
    });
  });

  it("presents nothing when no host has published", async () => {
    // A record is the announcement a credential belongs beside. Without one there is no origin this token
    // could be bound to, so presenting it to anything would be presenting it to the wrong host.
    const broker = brokerOfPublishedHost({
      readPublished: async () => undefined,
      readCredential: async () => "orphaned-credential",
      isLive: () => true,
    });

    await expect(broker.read()).resolves.toBeUndefined();
  });

  it("presents nothing when the credential has not been written yet", async () => {
    // A record appears before the credential does. That is a host still starting rather than a host without
    // authentication, and the caller's next step is the same as no session.
    const broker = brokerOfPublishedHost({
      readPublished: async () => ({ origin: "http://127.0.0.1:4520", instanceId: "instance-1", pid: 4242 }),
      readCredential: async () => undefined,
      isLive: () => true,
    });

    await expect(broker.read()).resolves.toBeUndefined();
  });

  it("answers nothing when the publication changes while the credential is read", async () => {
    // The race this exists for: a host restarting on another port rewrites the record and then the credential.
    // Reading the old record and the new credential would bind the new bearer to the old origin, and whatever
    // listens there next would be handed a credential published for a different host. The record is therefore
    // read on both sides of the credential, and a change between them is not a session at all.
    let record = { origin: "http://127.0.0.1:4520", instanceId: "instance-before", pid: 4242 };
    const broker = brokerOfPublishedHost({
      readPublished: async () => record,
      readCredential: async () => {
        // The restart lands between the two reads.
        record = { origin: "http://127.0.0.1:4521", instanceId: "instance-after", pid: 4242 };
        return "credential-of-the-new-host";
      },
      isLive: () => true,
    });

    await expect(broker.read()).resolves.toBeUndefined();
  });

  it("answers nothing when the publication disappears while the credential is read", async () => {
    // A host that exited has removed its record; the credential beside it is no longer attributable.
    let present = { origin: "http://127.0.0.1:4520", instanceId: "instance-1", pid: 4242 } as
      | { origin: string; instanceId: string; pid: number }
      | undefined;
    const broker = brokerOfPublishedHost({
      readPublished: async () => present,
      readCredential: async () => {
        present = undefined;
        return "orphaned-credential";
      },
      isLive: () => true,
    });

    await expect(broker.read()).resolves.toBeUndefined();
  });

  it("answers the same origin when the publication did not change", async () => {
    // The comparison must not be so cautious that a stable host answers nothing: reading twice is normal.
    let reads = 0;
    const broker = brokerOfPublishedHost({
      readPublished: async () => {
        reads += 1;
        return { origin: "http://127.0.0.1:4520", instanceId: "instance-1", pid: 4242 };
      },
      readCredential: async () => "credential",
      isLive: () => true,
    });

    await expect(broker.read()).resolves.toEqual({ token: "credential", origin: "http://127.0.0.1:4520" });
    expect(reads).toBe(2);
  });

  it("presents nothing when the process that wrote the record is gone", async () => {
    // `docs/storage.md` §Runtime directory: "a killed host leaves it behind … a reader must therefore check
    // that the recorded `pid` is still running". A record whose process is gone is not a publication, and the
    // bearer beside it would otherwise go to whatever listens at that port now — for this shell, a credential
    // published for a host that no longer exists.
    const broker = brokerOfPublishedHost({
      readPublished: async () => ({ origin: "http://127.0.0.1:4520", instanceId: "instance-1", pid: 4242 }),
      readCredential: async () => "credential-of-a-dead-host",
      isLive: () => false,
    });

    await expect(broker.read()).resolves.toBeUndefined();
  });

  it("does not even read the credential for a dead host", async () => {
    // The order matters: the liveness check gates the read, so a record that is known stale is not used to
    // attribute a file at all.
    let credentialReads = 0;
    const broker = brokerOfPublishedHost({
      readPublished: async () => ({ origin: "http://127.0.0.1:4520", instanceId: "instance-1", pid: 4242 }),
      readCredential: async () => {
        credentialReads += 1;
        return "credential";
      },
      isLive: () => false,
    });

    await broker.read();
    expect(credentialReads).toBe(0);
  });

  it("presents nothing when the process dies while the credential is read", async () => {
    // An unchanged record is not a live process. A host that exited during the credential read wrote nothing —
    // the record it left is byte-for-byte the one read before it — so a broker that only compared the two
    // records would answer for a host that is gone, which is the case `docs/desktop-app.md` §Credentials on
    // ordinary requests rules out by binding the answer to a running process.
    let alive = true;
    const broker = brokerOfPublishedHost({
      readPublished: async () => ({ origin: "http://127.0.0.1:4520", instanceId: "instance-1", pid: 4242 }),
      readCredential: async () => {
        alive = false;
        return "credential-of-a-host-that-just-died";
      },
      isLive: () => alive,
    });

    await expect(broker.read()).resolves.toBeUndefined();
  });

  it("checks liveness on both sides of the credential read", async () => {
    // The count is the assertion: one check before the read gates it, and one after decides whether the record
    // is still a host. A single check would leave the read itself as an unchecked window.
    let checks = 0;
    const broker = brokerOfPublishedHost({
      readPublished: async () => ({ origin: "http://127.0.0.1:4520", instanceId: "instance-1", pid: 4242 }),
      readCredential: async () => "credential",
      isLive: () => {
        checks += 1;
        return true;
      },
    });

    await expect(broker.read()).resolves.toEqual({ token: "credential", origin: "http://127.0.0.1:4520" });
    expect(checks).toBe(2);
  });
});
