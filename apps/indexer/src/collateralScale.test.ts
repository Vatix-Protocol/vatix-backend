import { describe, it, expect } from "vitest";
import {
  validateCollateralScale,
  CollateralDepositedErrorCode,
} from "./collateralDepositedParser.js";
import { amountRawToDecimal } from "./decimalUtils.js";
import { CollateralDepositedParseError } from "./types.js";

// Pins validateCollateralScale (#1657) to the same 7-decimal / Decimal(20,8)
// bounds amountRawToDecimal enforces elsewhere.
const MAX_RAW = 9_999_999_999_990_000_000n;

function errorOf(fn: () => void): CollateralDepositedParseError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(CollateralDepositedParseError);
    return err as CollateralDepositedParseError;
  }
  throw new Error("expected validateCollateralScale to throw");
}

describe("validateCollateralScale", () => {
  it("accepts in-range positive amounts", () => {
    expect(() => validateCollateralScale(1n, "evt-1")).not.toThrow();
    expect(() => validateCollateralScale(10_000_000n, "evt-1")).not.toThrow();
  });

  it("accepts exactly the largest value amountRawToDecimal accepts", () => {
    expect(() => amountRawToDecimal(MAX_RAW)).not.toThrow();
    expect(() => validateCollateralScale(MAX_RAW, "evt-max")).not.toThrow();
  });

  it("rejects one past the shared bound with SCALE_EXCEEDED", () => {
    expect(() => amountRawToDecimal(MAX_RAW + 1n)).toThrow();
    const err = errorOf(() => validateCollateralScale(MAX_RAW + 1n, "evt-big"));
    expect(err.errorCode).toBe(CollateralDepositedErrorCode.SCALE_EXCEEDED);
    expect(err.eventId).toBe("evt-big");
    expect(err.message).toContain("7-decimal");
  });

  it("rejects an i128-sized amount the parser could otherwise return", () => {
    const i128Max = (1n << 127n) - 1n;
    const err = errorOf(() => validateCollateralScale(i128Max, "evt-i128"));
    expect(err.errorCode).toBe(CollateralDepositedErrorCode.SCALE_EXCEEDED);
  });

  it("rejects zero and negative amounts with their own codes", () => {
    expect(errorOf(() => validateCollateralScale(0n, "evt-0")).errorCode).toBe(
      CollateralDepositedErrorCode.ZERO_AMOUNT,
    );
    expect(errorOf(() => validateCollateralScale(-1n, "evt-neg")).errorCode).toBe(
      CollateralDepositedErrorCode.NEGATIVE_AMOUNT,
    );
  });
});
