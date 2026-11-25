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
      readPublished: async () => ({ origin: "http://127.0.0.1:4520" }),
      readCredential: async () => "local-credential",
    });

    await expect(broker.read()).resolves.toEqual({ token: "local-credential", origin: "http://127.0.0.1:4520" });
  });

  it("follows the publication when a restarted host advanced to another port", async () => {
    // The origin is read per request rather than captured: a host that advanced keeps its runtime directory,
    // and a captured origin would present the new credential to the old one — which is another host's.
    let origin = "http://127.0.0.1:4520";
    const broker = brokerOfPublishedHost({
      readPublished: async () => ({ origin }),
      readCredential: async () => `credential-for-${origin}`,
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
    });

    await expect(broker.read()).resolves.toBeUndefined();
  });

  it("presents nothing when the credential has not been written yet", async () => {
    // A record appears before the credential does. That is a host still starting rather than a host without
    // authentication, and the caller's next step is the same as no session.
    const broker = brokerOfPublishedHost({
      readPublished: async () => ({ origin: "http://127.0.0.1:4520" }),
      readCredential: async () => undefined,
    });

    await expect(broker.read()).resolves.toBeUndefined();
  });

  it("re-reads the record per request, so a stale token is never paired with a new origin", async () => {
    // Caching the first publication would present an old origin's credential beside a new host's record.
    let reads = 0;
    const broker = brokerOfPublishedHost({
      readPublished: async () => {
        reads += 1;
        return { origin: `http://127.0.0.1:45${20 + reads}` };
      },
      readCredential: async () => "credential",
    });

    await expect(broker.read()).resolves.toEqual({ token: "credential", origin: "http://127.0.0.1:4521" });
    await expect(broker.read()).resolves.toEqual({ token: "credential", origin: "http://127.0.0.1:4522" });
  });
});
