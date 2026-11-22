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
