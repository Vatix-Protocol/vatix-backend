/**
 * Pins the documented behavior of `newConfigCorrelationId` (exercised via
 * `loadOracleConfig` / `OracleConfigError`) and `describeOracleConfig`
 * (#1644, #1645).
 */
import { describe, it, expect } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import {
  loadOracleConfig,
  describeOracleConfig,
  OracleConfigError,
  ORACLE_CONFIG_ERROR_CODES,
} from "./oracle-config.js";

function captureError(fn: () => unknown): OracleConfigError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(OracleConfigError);
    return err as OracleConfigError;
  }
  throw new Error("expected OracleConfigError");
}

describe("newConfigCorrelationId / ORACLE_CONFIG_MISSING_SECRET", () => {
  it("fails closed with MISSING_SECRET when a secret is required but not provided", () => {
    const err = captureError(() =>
      loadOracleConfig({ ORACLE_REQUIRE_SECRET_KEY: "true" })
    );
    expect(err.code).toBe(ORACLE_CONFIG_ERROR_CODES.ORACLE_CONFIG_MISSING_SECRET);
    expect(err.variable).toBe("ORACLE_SECRET_KEY");
  });

  it("treats an empty secret as missing when required", () => {
    const err = captureError(() =>
      loadOracleConfig({ ORACLE_REQUIRE_SECRET_KEY: "1", ORACLE_SECRET_KEY: "" })
    );
    expect(err.code).toBe(ORACLE_CONFIG_ERROR_CODES.ORACLE_CONFIG_MISSING_SECRET);
  });

  it("starts normally when the required secret is provided", () => {
    const kp = Keypair.random();
    const config = loadOracleConfig({
      ORACLE_REQUIRE_SECRET_KEY: "true",
      ORACLE_SECRET_KEY: kp.secret(),
    });
    expect(config.signerPublicKey).toBe(kp.publicKey());
  });

  it("attaches a loggable ocfg_ correlation id that carries no key material", () => {
    const secret = "SNOTAREALKEYBUTSTILLSECRET";
    const err = captureError(() => loadOracleConfig({ ORACLE_SECRET_KEY: secret }));
    expect(err.correlationId).toMatch(/^ocfg_[0-9a-z]+_[0-9a-z]+$/);
    expect(err.correlationId).not.toContain(secret);
    expect(err.message).not.toContain(secret);
  });

  it("generates a fresh correlation id per config load", () => {
    const ids = new Set(
      Array.from({ length: 20 }, () =>
        captureError(() => loadOracleConfig({ ORACLE_REQUIRE_SECRET_KEY: "true" }))
          .correlationId
      )
    );
    expect(ids.size).toBe(20);
  });

  it("gives a directly constructed error its own correlation id", () => {
    const err = new OracleConfigError(
      ORACLE_CONFIG_ERROR_CODES.ORACLE_CONFIG_MISSING_SECRET,
      "ORACLE_SECRET_KEY",
      "missing"
    );
    expect(err.correlationId).toMatch(/^ocfg_/);
  });
});

describe("describeOracleConfig", () => {
  it("reports the public key derived from the signing key when present", () => {
    const kp = Keypair.random();
    const summary = describeOracleConfig(
      loadOracleConfig({ ORACLE_SECRET_KEY: kp.secret() })
    );
    expect(summary.secretKeyConfigured).toBe(true);
    expect(summary.signerPublicKey).toBe(kp.publicKey());
  });

  it("omits signerPublicKey when no signing key is configured", () => {
    const summary = describeOracleConfig(loadOracleConfig({}));
    expect(summary.secretKeyConfigured).toBe(false);
    expect("signerPublicKey" in summary).toBe(false);
  });

  it("never includes the secret key itself", () => {
    const kp = Keypair.random();
    const summary = describeOracleConfig(
      loadOracleConfig({ ORACLE_SECRET_KEY: kp.secret() })
    );
    expect(JSON.stringify(summary)).not.toContain(kp.secret());
    expect("secretKey" in summary).toBe(false);
  });

  it("includes the pinned trusted signer when configured", () => {
    const kp = Keypair.random();
    const summary = describeOracleConfig(
      loadOracleConfig({
        ORACLE_SECRET_KEY: kp.secret(),
        ORACLE_SIGNER_PUBLIC_KEY: kp.publicKey(),
      })
    );
    expect(summary.trustedSignerPublicKey).toBe(kp.publicKey());
  });
});
