import { describe, it, expect, vi } from "vitest";
import { validateLimitPrice, validatePrice } from "./validation.js";

vi.mock("../services/prisma.js", () => ({
  getPrismaClient: () => ({}),
}));

// Pins validateLimitPrice (#1664): optional, but when present it must satisfy
// the same constraints as a regular limit price (validatePrice).
describe("validateLimitPrice", () => {
  it("treats an absent limit price as valid", () => {
    expect(validateLimitPrice(undefined, "BUY")).toBeNull();
    expect(validateLimitPrice(null, "SELL")).toBeNull();
  });

  it("accepts valid tick-aligned prices on both sides", () => {
    expect(validateLimitPrice(0.5, "BUY")).toBeNull();
    expect(validateLimitPrice(0.01, "SELL")).toBeNull();
    expect(validateLimitPrice(0.99, "BUY")).toBeNull();
  });

  it.each([
    ["a string", "0.5"],
    ["NaN", Number.NaN],
    ["zero", 0],
    ["one", 1],
    ["negative", -0.1],
    ["above one", 1.5],
    ["off-tick", 0.555],
  ])("rejects %s exactly when a regular limit price is rejected", (_label, value) => {
    expect(validatePrice(value)).not.toBeNull();
    expect(validateLimitPrice(value, "BUY")).not.toBeNull();
    expect(validateLimitPrice(value, "SELL")).not.toBeNull();
  });

  it("returns limitPrice-specific messages", () => {
    expect(validateLimitPrice("0.5", "BUY")).toBe("limitPrice must be a number");
    expect(validateLimitPrice(1, "BUY")).toBe(
      "limitPrice must be between 0 and 1 (exclusive)",
    );
    expect(validateLimitPrice(0.555, "BUY")).toMatch(/^limitPrice: /);
  });

  it("rejects a BUY cap that reaches 1 after slippage", () => {
    expect(validateLimitPrice(0.99, "BUY", 5)).toBe(
      "limitPrice must be below 1 after slippage for a BUY order",
    );
    expect(validateLimitPrice(0.5, "BUY", 5)).toBeNull();
  });

  it("rejects a SELL floor that reaches 0 after slippage", () => {
    expect(validateLimitPrice(0.5, "SELL", 100)).toBe(
      "limitPrice must be above 0 after slippage for a SELL order",
    );
    expect(validateLimitPrice(0.5, "SELL", 50)).toBeNull();
  });

  it("rejects invalid slippage and unknown sides", () => {
    expect(validateLimitPrice(0.5, "BUY", 101)).not.toBeNull();
    expect(validateLimitPrice(0.5, "HOLD" as never)).toBe(
      "side must be 'BUY' or 'SELL'",
    );
  });
});
