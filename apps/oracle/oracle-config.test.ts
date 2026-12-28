import { describe, it, expect, beforeEach, vi } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { loadOracleConfig, parseLogLevel, parseBoundedInt, parseBoundedFloat } from "./oracle-config.js";

describe("oracle-config", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  it("loads default config when env is empty", () => {
    const config = loadOracleConfig({});
    expect(config).toBeDefined();
    expect(config.challengeWindowSeconds).toBe(86400);
    expect(config.logLevel).toBe("info");
    expect(config.secretKey).toBeUndefined();
  });

  it("loads config from env", () => {
    const keypair = Keypair.random();
    const config = loadOracleConfig({
      ORACLE_CHALLENGE_WINDOW_SECONDS: "3600",
      ORACLE_LOG_LEVEL: "debug",
      ORACLE_SECRET_KEY: keypair.secret(),
    });
    expect(config.challengeWindowSeconds).toBe(3600);
    expect(config.logLevel).toBe("debug");
    expect(config.secretKey).toBe(keypair.secret());
    // The derived public key is exposed so operators can confirm the signer.
    expect(config.signerPublicKey).toBe(keypair.publicKey());
  });

  it("throws on invalid challenge window", () => {
    expect(() =>
      loadOracleConfig({ ORACLE_CHALLENGE_WINDOW_SECONDS: "invalid" })
    ).toThrow();
    expect(() =>
      loadOracleConfig({ ORACLE_CHALLENGE_WINDOW_SECONDS: "-1" })
    ).toThrow();
  });

  it("throws on invalid log level", () => {
    expect(() => loadOracleConfig({ ORACLE_LOG_LEVEL: "invalid" })).toThrow();
  });

  describe("parseLogLevel (#1714)", () => {
    it("defaults to info when unset", () => {
      expect(parseLogLevel(undefined)).toBe("info");
    });

    it("accepts valid log levels", () => {
      expect(parseLogLevel("debug")).toBe("debug");
      expect(parseLogLevel("info")).toBe("info");
      expect(parseLogLevel("warn")).toBe("warn");
      expect(parseLogLevel("error")).toBe("error");
    });

    it("throws on an invalid log level", () => {
      expect(() => parseLogLevel("invalid")).toThrow();
    });
  });

  describe("parseBoundedInt (#1712)", () => {
    it("parses a valid bounded integer", () => {
      expect(parseBoundedInt("42", 0, 100, "TEST_VAR")).toBe(42);
      expect(parseBoundedInt("0", 0, 100, "TEST_VAR")).toBe(0);
      expect(parseBoundedInt("100", 0, 100, "TEST_VAR")).toBe(100);
    });

    it("fails closed on present-but-invalid values", () => {
      expect(() => parseBoundedInt("invalid", 0, 100, "TEST_VAR")).toThrow();
      expect(() => parseBoundedInt("1.5", 0, 100, "TEST_VAR")).toThrow();
      expect(() => parseBoundedInt("", 0, 100, "TEST_VAR")).toThrow();
    });

    it("fails closed when out of bounds", () => {
      expect(() => parseBoundedInt("-1", 0, 100, "TEST_VAR")).toThrow();
      expect(() => parseBoundedInt("101", 0, 100, "TEST_VAR")).toThrow();
    });
  });

  describe("parseBoundedFloat (#1713)", () => {
    it("parses a valid bounded float in (0, max]", () => {
      expect(parseBoundedFloat("0.5", 1, "TEST_VAR")).toBe(0.5);
      expect(parseBoundedFloat("1", 1, "TEST_VAR")).toBe(1);
      expect(parseBoundedFloat("0.001", 1, "TEST_VAR")).toBe(0.001);
    });

    it("fails closed on present-but-invalid values", () => {
      expect(() => parseBoundedFloat("invalid", 1, "TEST_VAR")).toThrow();
      expect(() => parseBoundedFloat("", 1, "TEST_VAR")).toThrow();
      expect(() => parseBoundedFloat("NaN", 1, "TEST_VAR")).toThrow();
      expect(() => parseBoundedFloat("Infinity", 1, "TEST_VAR")).toThrow();
    });

    it("fails closed when out of bounds", () => {
      expect(() => parseBoundedFloat("0", 1, "TEST_VAR")).toThrow();
      expect(() => parseBoundedFloat("-0.5", 1, "TEST_VAR")).toThrow();
      expect(() => parseBoundedFloat("1.5", 1, "TEST_VAR")).toThrow();
    });
  });

  describe("minConfidenceThreshold (#991)", () => {
    it("defaults to 0.75 when unset", () => {
      const config = loadOracleConfig({});
      expect(config.minConfidenceThreshold).toBe(0.75);
    });

    it("reads a valid value from env", () => {
      const config = loadOracleConfig({
        ORACLE_MIN_CONFIDENCE_THRESHOLD: "0.9",
      });
      expect(config.minConfidenceThreshold).toBe(0.9);
    });

    it("throws when out of the [0,1] range", () => {
      expect(() =>
        loadOracleConfig({ ORACLE_MIN_CONFIDENCE_THRESHOLD: "1.5" })
      ).toThrow();
      expect(() =>
        loadOracleConfig({ ORACLE_MIN_CONFIDENCE_THRESHOLD: "-0.1" })
      ).toThrow();
    });

    it("throws on a non-numeric value", () => {
      expect(() =>
        loadOracleConfig({ ORACLE_MIN_CONFIDENCE_THRESHOLD: "not-a-number" })
      ).toThrow();
    });
  });
});
