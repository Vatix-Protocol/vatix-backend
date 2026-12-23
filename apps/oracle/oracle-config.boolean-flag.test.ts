/**
 * Pins the documented behavior of `parseBooleanFlag` (exercised via
 * `loadOracleConfig` with `ORACLE_REQUIRE_SECRET_KEY`, the only boolean flag
 * the loader reads). Its doc comment says: "Parse a boolean-ish flag; only
 * explicit truthy/falsy strings are accepted." Removing that contract must
 * fail a test here.
 */
import { describe, it, expect } from "vitest";
import {
  loadOracleConfig,
  OracleConfigError,
  ORACLE_CONFIG_ERROR_CODES,
} from "./oracle-config.js";

const FLAG = "ORACLE_REQUIRE_SECRET_KEY";

function catchConfigError(fn: () => unknown): OracleConfigError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(OracleConfigError);
    return error as OracleConfigError;
  }
  throw new Error("expected OracleConfigError to be thrown");
}

describe("parseBooleanFlag documented behavior", () => {
  it.each(["true", "1", "TRUE", " True ", "\t1\n"])(
    "accepts explicit truthy value %j (requires a secret key)",
    (value) => {
      const error = catchConfigError(() =>
        loadOracleConfig({ [FLAG]: value })
      );
      expect(error.code).toBe(
        ORACLE_CONFIG_ERROR_CODES.ORACLE_CONFIG_MISSING_SECRET
      );
    }
  );

  it.each(["false", "0", "FALSE", " False "])(
    "accepts explicit falsy value %j (does not require a secret key)",
    (value) => {
      const config = loadOracleConfig({ [FLAG]: value });
      expect(config.secretKey).toBeUndefined();
      expect(config.signerPublicKey).toBeUndefined();
    }
  );

  it("treats an unset or empty flag as false", () => {
    expect(loadOracleConfig({}).secretKey).toBeUndefined();
    expect(loadOracleConfig({ [FLAG]: "" }).secretKey).toBeUndefined();
  });

  it.each(["yes", "no", "on", "off", "2", "truthy", "t"])(
    "rejects non-explicit value %j with ORACLE_CONFIG_INVALID_VALUE",
    (value) => {
      const error = catchConfigError(() =>
        loadOracleConfig({ [FLAG]: value })
      );
      expect(error.code).toBe(
        ORACLE_CONFIG_ERROR_CODES.ORACLE_CONFIG_INVALID_VALUE
      );
      expect(error.variable).toBe(FLAG);
    }
  );

  it("does not echo the rejected value in the error message", () => {
    const error = catchConfigError(() =>
      loadOracleConfig({ [FLAG]: "maybe-secret-value" })
    );
    expect(error.message).toContain(FLAG);
    expect(error.message).not.toContain("maybe-secret-value");
  });
});
