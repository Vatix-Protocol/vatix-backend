/**
 * Pins the documented behavior of `assertValidConfidence` in main.ts:
 * "Validates a resolved confidence value. Throws a typed OracleError so the
 * caller can fail closed instead of persisting an out-of-range report."
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("../../src/services/prisma.js", () => ({
  getPrismaClient: () => ({}),
  disconnectPrisma: vi.fn(),
}));

vi.mock("../../src/services/redis.js", () => ({
  redis: { disconnect: vi.fn() },
}));

import {
  assertValidConfidence,
  OracleError,
  ORACLE_ERROR_CODES,
} from "./main.js";

function catchError(fn: () => unknown): OracleError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(OracleError);
    return error as OracleError;
  }
  throw new Error("expected OracleError to be thrown");
}

describe("assertValidConfidence documented behavior (#1706)", () => {
  it.each([0, 0.5, 0.95, 1])("accepts in-range confidence %s", (value) => {
    expect(() => assertValidConfidence(value, "m1")).not.toThrow();
  });

  it.each([
    ["below range", -0.01],
    ["above range", 1.01],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["-Infinity", Number.NEGATIVE_INFINITY],
    ["numeric string", "0.5"],
    ["null", null],
    ["undefined", undefined],
  ])("throws a typed OracleError for %s", (_label, value) => {
    const error = catchError(() => assertValidConfidence(value, "market-42"));
    expect(error.code).toBe(ORACLE_ERROR_CODES.INVALID_CONFIDENCE);
    expect(error.marketId).toBe("market-42");
  });
});
