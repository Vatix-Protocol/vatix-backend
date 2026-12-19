import { describe, it, expect } from "vitest";
import { buildSignableMessage } from "./stellarAuth.js";

describe("buildSignableMessage (#1632)", () => {
  it("builds a deterministic UTF-8 canonical message with keys sorted alphabetically regardless of caller object construction", () => {
    const fields = {
      marketId: "market-1",
      nonce: "nonce-1",
      outcome: "YES",
      price: 0.6,
      quantity: 100,
      side: "BUY",
      timestamp: 1_700_000_000_000,
      userAddress: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    };

    // Same logical payload, but constructed with a different insertion order.
    const differentlyConstructed = {
      userAddress: fields.userAddress,
      timestamp: fields.timestamp,
      side: fields.side,
      quantity: fields.quantity,
      price: fields.price,
      outcome: fields.outcome,
      nonce: fields.nonce,
      marketId: fields.marketId,
    } as typeof fields;

    const a = buildSignableMessage(fields);
    const b = buildSignableMessage(differentlyConstructed);

    expect(Buffer.isBuffer(a)).toBe(true);
    expect(a.equals(b)).toBe(true);
    expect(a.toString("utf8")).toBe(
      JSON.stringify({
        marketId: fields.marketId,
        nonce: fields.nonce,
        outcome: fields.outcome,
        price: fields.price,
        quantity: fields.quantity,
        side: fields.side,
        timestamp: fields.timestamp,
        userAddress: fields.userAddress,
      })
    );
  });
});
