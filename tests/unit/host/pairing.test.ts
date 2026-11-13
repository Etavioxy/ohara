import { describe, expect, it } from "vitest";
import { InMemoryPairingTokens } from "../../../src/host/pairing.js";

describe("InMemoryPairingTokens", () => {
  it("issues a token that can be consumed once", () => {
    const pairing = new InMemoryPairingTokens();
    const token = pairing.issue();

    expect(pairing.consume(token)).toBe(true);
    // A leaked URL must not be replayable after the exchange.
    expect(pairing.consume(token)).toBe(false);
  });

  it("refuses a token it never issued", () => {
    const pairing = new InMemoryPairingTokens();

    expect(pairing.consume("not-a-token")).toBe(false);
  });

  it("issues distinct tokens", () => {
    const pairing = new InMemoryPairingTokens();

    expect(pairing.issue()).not.toBe(pairing.issue());
  });
});
