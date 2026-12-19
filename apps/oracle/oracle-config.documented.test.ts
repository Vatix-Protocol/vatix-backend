/**
 * Pins the documented behavior of `newConfigCorrelationId` (exercised via
 * `loadOracleConfig` / `OracleConfigError`) and `describeOracleConfig`
 * (#1644, #1645), and locks the documented contracts of `loadOracleConfig`
 * and `resolveSignerKey` (#1646, #1647). Each case maps to a bullet in the
 * functions' doc comments; removing that behavior must fail a test here.
 */
import { describe, it, expect } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import {
  loadOracleConfig,
  resolveSignerKey,
  describeOracleConfig,
  OracleConfigError,
  ORACLE_CONFIG_ERROR_CODES,
} from "./oracle-config.js";

function catchConfigError(fn: () => unknown): OracleConfigError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(OracleConfigError);
    return error as OracleConfigError;
  }
  throw new Error("expected OracleConfigError to be thrown");
}

describe("loadOracleConfig documented behavior (#1646)", () => {
  it("returns defaults when nothing is set", () => {
    const config = loadOracleConfig({});
    expect(config.secretKey).toBeUndefined();
    expect(config.signerPublicKey).toBeUndefined();
    expect(config.trustedSignerPublicKey).toBeUndefined();
    expect(config.logLevel).toBe("info");
  });

  it.each([
    ["ORACLE_POLL_INTERVAL_MS", "not-a-number"],
    ["ORACLE_CHALLENGE_WINDOW_SECONDS", "-5"],
    ["ORACLE_CHALLENGE_WINDOW_SECONDS", String(365 * 86_400)],
    ["ORACLE_PRIMARY_TIMEOUT_MS", "1.5"],
    ["ORACLE_FALLBACK_TIMEOUT_MS", "999999999"],
    ["ORACLE_MIN_CONFIDENCE_THRESHOLD", "1.5"],
    ["ORACLE_LOG_LEVEL", "verbose"],
    ["ORACLE_REQUIRE_SECRET_KEY", "yes"],
  ])(
    "fails closed on a present-but-invalid %s instead of defaulting",
    (variable, value) => {
      const error = catchConfigError(() =>
        loadOracleConfig({ [variable]: value })
      );
      expect(error.code).toBe(
        ORACLE_CONFIG_ERROR_CODES.ORACLE_CONFIG_INVALID_VALUE
      );
      expect(error.variable).toBe(variable);
    }
  );

  it("rejects an ORACLE_SECRET_KEY that is not a Stellar secret key", () => {
    const error = catchConfigError(() =>
      loadOracleConfig({ ORACLE_SECRET_KEY: Keypair.random().publicKey() })
    );
    expect(error.code).toBe(
      ORACLE_CONFIG_ERROR_CODES.ORACLE_CONFIG_INVALID_SECRET
    );
  });

  it("rejects an ORACLE_SIGNER_PUBLIC_KEY that is not a G… account id", () => {
    const error = catchConfigError(() =>
      loadOracleConfig({ ORACLE_SIGNER_PUBLIC_KEY: "not-an-account" })
    );
    expect(error.code).toBe(
      ORACLE_CONFIG_ERROR_CODES.ORACLE_CONFIG_INVALID_VALUE
    );
    expect(error.variable).toBe("ORACLE_SIGNER_PUBLIC_KEY");
  });

  it("accepts a pinned signer that matches the derived public key", () => {
    const keypair = Keypair.random();
    const config = loadOracleConfig({
      ORACLE_SECRET_KEY: keypair.secret(),
      ORACLE_SIGNER_PUBLIC_KEY: keypair.publicKey(),
    });
    expect(config.signerPublicKey).toBe(keypair.publicKey());
    expect(config.trustedSignerPublicKey).toBe(keypair.publicKey());
  });

  it("fails with ORACLE_CONFIG_SIGNER_MISMATCH when the pinned signer drifts", () => {
    const error = catchConfigError(() =>
      loadOracleConfig({
        ORACLE_SECRET_KEY: Keypair.random().secret(),
        ORACLE_SIGNER_PUBLIC_KEY: Keypair.random().publicKey(),
      })
    );
    expect(error.code).toBe(
      ORACLE_CONFIG_ERROR_CODES.ORACLE_CONFIG_SIGNER_MISMATCH
    );
  });

  it("requires ORACLE_SECRET_KEY when ORACLE_REQUIRE_SECRET_KEY is truthy", () => {
    for (const flag of ["true", "1", "TRUE"]) {
      const error = catchConfigError(() =>
        loadOracleConfig({ ORACLE_REQUIRE_SECRET_KEY: flag })
      );
      expect(error.code).toBe(
        ORACLE_CONFIG_ERROR_CODES.ORACLE_CONFIG_MISSING_SECRET
      );
    }
    const keypair = Keypair.random();
    expect(
      loadOracleConfig({
        ORACLE_REQUIRE_SECRET_KEY: "true",
        ORACLE_SECRET_KEY: keypair.secret(),
      }).secretKey
    ).toBe(keypair.secret());
  });
});

describe("resolveSignerKey documented behavior (#1647)", () => {
  it("returns no key when absent and not required", () => {
    expect(resolveSignerKey(undefined, false, "cid")).toEqual({
      secretKey: undefined,
      signerPublicKey: undefined,
    });
    expect(resolveSignerKey("", false, "cid")).toEqual({
      secretKey: undefined,
      signerPublicKey: undefined,
    });
  });

  it("denies by default: a missing key throws ORACLE_CONFIG_MISSING_SECRET when required", () => {
    for (const raw of [undefined, ""]) {
      const error = catchConfigError(() => resolveSignerKey(raw, true, "cid-1"));
      expect(error.code).toBe(
        ORACLE_CONFIG_ERROR_CODES.ORACLE_CONFIG_MISSING_SECRET
      );
      expect(error.variable).toBe("ORACLE_SECRET_KEY");
      expect(error.correlationId).toBe("cid-1");
    }
  });

  it("throws ORACLE_CONFIG_INVALID_SECRET for a present non-secret key without leaking it", () => {
    const bogus = `SBOGUS${"X".repeat(40)}`;
    for (const raw of [bogus, Keypair.random().publicKey()]) {
      const error = catchConfigError(() => resolveSignerKey(raw, false, "cid"));
      expect(error.code).toBe(
        ORACLE_CONFIG_ERROR_CODES.ORACLE_CONFIG_INVALID_SECRET
      );
      expect(error.message).not.toContain(raw);
    }
  });

  it("never includes a valid key in any error message", () => {
    const keypair = Keypair.random();
    const error = catchConfigError(() =>
      loadOracleConfig({
        ORACLE_SECRET_KEY: keypair.secret(),
        ORACLE_SIGNER_PUBLIC_KEY: Keypair.random().publicKey(),
      })
    );
    expect(error.message).not.toContain(keypair.secret());
  });

  it("returns the key and its derived public key when valid", () => {
    const keypair = Keypair.random();
    expect(resolveSignerKey(keypair.secret(), true, "cid")).toEqual({
      secretKey: keypair.secret(),
      signerPublicKey: keypair.publicKey(),
    });
  });
});

describe("newConfigCorrelationId / ORACLE_CONFIG_MISSING_SECRET", () => {
  it("fails closed with MISSING_SECRET when a secret is required but not provided", () => {
    const err = catchConfigError(() =>
      loadOracleConfig({ ORACLE_REQUIRE_SECRET_KEY: "true" })
    );
    expect(err.code).toBe(ORACLE_CONFIG_ERROR_CODES.ORACLE_CONFIG_MISSING_SECRET);
    expect(err.variable).toBe("ORACLE_SECRET_KEY");
  });

  it("treats an empty secret as missing when required", () => {
    const err = catchConfigError(() =>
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
    const err = catchConfigError(() => loadOracleConfig({ ORACLE_SECRET_KEY: secret }));
    expect(err.correlationId).toMatch(/^ocfg_[0-9a-z]+_[0-9a-z]+$/);
    expect(err.correlationId).not.toContain(secret);
    expect(err.message).not.toContain(secret);
  });

  it("generates a fresh correlation id per config load", () => {
    const ids = new Set(
      Array.from({ length: 20 }, () =>
        catchConfigError(() => loadOracleConfig({ ORACLE_REQUIRE_SECRET_KEY: "true" }))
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
  });
});
