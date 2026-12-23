import { describe, it, expect } from "vitest";
import {
  parseProviderAllowlist,
  PriceProviderAllowlistInvalidError,
  PRICE_PROVIDER_ERROR_CODES,
} from "./price-fetcher.js";

/**
 * Pins `parseProviderAllowlist` to its doc comment:
 * - `undefined` / blank input → `[]`.
 * - Non-blank input with only blank entries → throws
 *   `PriceProviderAllowlistInvalidError` (fail closed).
 * - The raw value is never echoed in the error message.
 */
describe("parseProviderAllowlist (documented behavior)", () => {
  it("returns [] for undefined", () => {
    expect(parseProviderAllowlist(undefined)).toEqual([]);
  });

  it("returns [] for empty and whitespace-only input", () => {
    expect(parseProviderAllowlist("")).toEqual([]);
    expect(parseProviderAllowlist("   ")).toEqual([]);
    expect(parseProviderAllowlist("\t\n ")).toEqual([]);
  });

  it("throws PriceProviderAllowlistInvalidError when non-blank input has only blank entries", () => {
    for (const raw of [",", " , ,, ", ",,,"]) {
      let error: unknown;
      try {
        parseProviderAllowlist(raw);
      } catch (err) {
        error = err;
      }
      expect(error).toBeInstanceOf(PriceProviderAllowlistInvalidError);
      expect((error as PriceProviderAllowlistInvalidError).code).toBe(
        PRICE_PROVIDER_ERROR_CODES.PRICE_PROVIDER_ALLOWLIST_INVALID
      );
    }
  });

  it("never echoes the raw value in the error message", () => {
    // Only separators and whitespace can reach the throw path, so use a raw
    // value with a distinctive shape and assert it is not reproduced.
    const raw = " ,\t,   ,,  ,";
    let message = "";
    try {
      parseProviderAllowlist(raw);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).not.toBe("");
    expect(message).not.toContain(raw);
    expect(message).not.toContain(raw.trim());
  });
});
