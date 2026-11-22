import { describe, expect, it } from "vitest";
import { sessionTokenFrom } from "../../../desktop/src/session-credential.js";

/**
 * `docs/host-connection-protocol.md` §Pairing: the local workspace link may carry a single-use
 * pairing token; exchanging it yields the session bearer. "Desktop holds bearer tokens in the
 * native session broker, not page snapshots" — so the desktop is where the exchanged token lives,
 * and the shell is what has to read it back.
 *
 * Two tokens, two lifetimes, and conflating them is the mistake this module exists to avoid:
 *
 * - a pairing token is single-use and consumed by the exchange; storing it would store something
 *   already spent;
 * - a session bearer is durable for the process and is what `/api/host` and every other `/api/*`
 *   request needs.
 *
 * The web build keeps the session bearer in `sessionStorage`, which the desktop cannot use: a
 * renderer's storage is a page snapshot, and the protocol says the broker is native. So the shell
 * takes it from the broker and hands it to the host runtime.
 */
describe("sessionTokenFrom", () => {
  it("returns the bearer the broker holds", async () => {
    const broker = { read: async () => ({ token: "bearer-1", origin: "http://127.0.0.1:39271" }) };

    await expect(sessionTokenFrom({ origin: "http://127.0.0.1:39271", broker })).resolves.toBe("bearer-1");
  });

  it("returns nothing when the broker holds no session", async () => {
    // No session is not an error: the shell starts before any host has been paired, and discovery
    // has to answer "nothing found" rather than fail.
    const broker = { read: async () => undefined };

    await expect(sessionTokenFrom({ origin: "http://127.0.0.1:39271", broker })).resolves.toBeUndefined();
  });

  it("refuses a bearer issued for a different origin", async () => {
    // The protocol binds a session to a host, an origin and an instance. A token minted for one
    // origin must not be presented to another, or a compromised local origin could be reached with
    // a credential the user issued to a different host.
    const broker = { read: async () => ({ token: "bearer-1", origin: "http://127.0.0.1:1111" }) };

    await expect(sessionTokenFrom({ origin: "http://127.0.0.1:39271", broker })).resolves.toBeUndefined();
  });

  it("never returns a pairing token", async () => {
    // The broker separates the two; a store that offered the pairing token here would present a
    // spent credential, and the failure would look like a rejected password.
    const broker = {
      read: async () => ({ token: "bearer-1", origin: "http://127.0.0.1:39271", pairingToken: "pair-1" }),
    };

    await expect(sessionTokenFrom({ origin: "http://127.0.0.1:39271", broker })).resolves.toBe("bearer-1");
  });
});
