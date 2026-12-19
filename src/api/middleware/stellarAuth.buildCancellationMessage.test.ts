import { describe, it, expect } from "vitest";
import { buildCancellationMessage } from "./stellarAuth.js";

describe("buildCancellationMessage (#1633)", () => {
  it("builds a deterministic UTF-8 canonical cancellation message (orderId, nonce, timestamp, userAddress)", () => {
    const fields = {
      orderId: "order-123",
      nonce: "nonce-1",
      timestamp: 1_700_000_000_000,
      userAddress: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    };

    // Same logical payload, but constructed with a different insertion order.
    const differentlyConstructed = {
      userAddress: fields.userAddress,
      timestamp: fields.timestamp,
      nonce: fields.nonce,
      orderId: fields.orderId,
    } as typeof fields;

    const a = buildCancellationMessage(fields);
    const b = buildCancellationMessage(differentlyConstructed);

    expect(Buffer.isBuffer(a)).toBe(true);
    expect(a.equals(b)).toBe(true);
    expect(a.toString("utf8")).toBe(
      JSON.stringify({
        nonce: fields.nonce,
        orderId: fields.orderId,
        timestamp: fields.timestamp,
        userAddress: fields.userAddress,
      })
    );
  });
});
