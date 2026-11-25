/**
 * Reading the session bearer the desktop holds for a host.
 *
 * `docs/host-connection-protocol.md` §Pairing describes two tokens with two lifetimes: a
 * single-use pairing token, consumed by the exchange at `/auth/exchange`, and the session bearer
 * that the exchange issues. The protocol says the desktop keeps the bearer "in the native session
 * broker, not page snapshots" — the web build's `sessionStorage` is exactly the page snapshot the
 * sentence rules out.
 *
 * The broker is an argument, so the rule can be read without a keychain: what this module decides
 * is *which* credential may be presented to *which* origin, and that is a decision worth a test.
 *
 * Why this exists at all: the host's `/api/host` sits under `/api/*`, which answers 401 to every
 * request without a bearer. A shell that read the published endpoint and asked who was there,
 * without a token, found nothing on every real host — the discovery fix was correct and inert
 * until this seam existed.
 */

import { processIsAlive } from "./endpoint-file.js";

/** A credential as the broker returns it. */
export interface BrokeredSession {
  token: string;
  /** The origin the token was issued for. A bearer is bound to it. */
  origin: string;
}

export interface SessionBroker {
  read(): Promise<BrokeredSession | undefined>;
}

export interface SessionTokenInput {
  /** The origin the shell is about to present the token to. */
  origin: string;
  broker: SessionBroker;
}

/**
 * The bearer to present to `origin`, or `undefined`.
 *
 * `undefined` and not a throw for both refusals — no session, and a session for another origin.
 * The caller's next step is the same either way: report no host found. A throw would turn a
 * machine that has never been paired into a startup failure.
 *
 * The origin comparison is whole-origin and case-insensitive, the same rule as
 * `remote-isolation.ts`: the protocol binds a session to an origin, and a prefix match would let a
 * lookalike origin spend a bearer issued to the real one.
 */
export async function sessionTokenFrom(input: SessionTokenInput): Promise<string | undefined> {
  const session = await input.broker.read();
  if (session === undefined) return undefined;
  if (session.origin.toLowerCase() !== input.origin.toLowerCase()) return undefined;
  return session.token;
}

/**
 * A broker filled from the credential a host publishes in its runtime directory.
 *
 * `docs/desktop-app.md` §Credentials on ordinary requests: the shell "reads that file when it attaches
 * to a host, because a native local client authenticates with it directly rather than exchanging a
 * pairing token; a pairing token belongs to the browser path." `docs/storage.md` §Runtime directory
 * has the host write it as `runtime/credential`, mode `0600`, beside the endpoint record.
 *
 * Bound to the origin the credential was published for, so a host that advanced to another port — or a
 * page that names one — is never presented with it. Bound by reading, not by caching: the value is
 * regenerated per process and the directory is reused across restarts, so a cached credential would be
 * one the new host never issued.
 */
export function brokerFor(input: {
  origin: string;
  readCredential(): Promise<string | undefined>;
}): SessionBroker {
  return {
    async read() {
      const token = (await input.readCredential())?.trim();
      // An empty or whitespace-only file is a write that has not finished, not an empty bearer:
      // presenting `Bearer ` would read as a rejected token instead of as a host still starting.
      if (token === undefined || token === "") return undefined;
      return { token, origin: input.origin };
    },
  };
}

/**
 * The broker for the host the runtime directory names, whichever host that turns out to be.
 *
 * `docs/desktop-app.md` §Credentials on ordinary requests binds the credential to the origin that published
 * it, and `docs/storage.md` §Runtime directory has the record and the credential written side by side. So the
 * origin to bind to is the publication's, and not a value this process decided earlier: the shell asks the
 * host it found or started for its identity *before* that decision exists, and a broker keyed on the decision
 * would answer nothing to exactly those handshakes.
 *
 * Reading the record here is not a second discovery: it answers which origin the credential beside it belongs
 * to, and a session for any other origin is refused by `sessionTokenFrom` as before.
 *
 * Two files read as two files is a race with a credential in it. A host restarting on a different port
 * rewrites the record and then the credential; a reader that took the old record and the new credential would
 * bind the new bearer to the old origin, and whatever listens at that port next would be handed a credential
 * published for a different host. So the pair is read the way `docs/storage.md` §Runtime directory says it must
 * be — together: record, credential, record again. A record that changed in between means this read cannot say
 * which publication the credential belongs to, so nothing is answered.
 *
 * The one interleaving that remains is a credential written later than the record it sits beside, which would
 * bind the previous host's credential to the new origin. That direction is not a leak — the new host rejects a
 * credential it did not issue — and it closes itself: the credential is re-read on the next request. The other
 * direction is the leak, and the second read is what closes it.
 */
export function brokerOfPublishedHost(input: {
  readPublished(): Promise<{ origin: string; instanceId: string; pid: number } | undefined>;
  readCredential(): Promise<string | undefined>;
  /** Whether the record's process is still running; `endpoint-file.ts` is the real one. */
  isLive?(pid: number): boolean;
}): SessionBroker {
  const isLive = input.isLive ?? processIsAlive;
  return {
    async read() {
      const before = await input.readPublished();
      // No record is no host: there is nothing this credential could be bound to.
      if (before === undefined) return undefined;
      // §Runtime directory: the record outlives a killed host, and only its `pid` says whether it still holds.
      // A bearer handed out on behalf of a process that is gone goes to whatever is listening at that port now.
      if (!isLive(before.pid)) return undefined;
      const session = await brokerFor({ origin: before.origin, readCredential: input.readCredential }).read();
      if (session === undefined) return undefined;
      const after = await input.readPublished();
      // A publication that changed while the credential was read is one the credential may not belong to.
      // Answering nothing is the fail-closed half: a stale token presented to a moved origin is the leak.
      if (after === undefined || after.instanceId !== before.instanceId || after.origin !== before.origin) {
        return undefined;
      }
      // And the record being unchanged is not the process still being there: a host that exited during the
      // credential read left the same record behind. The check is repeated rather than trusted, because
      // `docs/desktop-app.md` §Credentials on ordinary requests binds the answer to a running process, and the
      // window between the two reads is exactly when a dying host writes nothing.
      if (!isLive(after.pid)) return undefined;
      return session;
    },
  };
}
