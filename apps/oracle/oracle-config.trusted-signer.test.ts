/**
 * parseTrustedSigner (#1648): validates the optional pinned trusted signer
 * (ORACLE_SIGNER_PUBLIC_KEY, #1113). Exercised through loadOracleConfig since
 * the helper is module-private.
 */
import { describe, it, expect } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import {
  loadOracleConfig,
  OracleConfigError,
  ORACLE_CONFIG_ERROR_CODES,
} from "./oracle-config.js";

function expectInvalidSigner(raw: string) {
  let caught: unknown;
  try {
    loadOracleConfig({ ORACLE_SIGNER_PUBLIC_KEY: raw });
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(OracleConfigError);
  const err = caught as OracleConfigError;
  expect(err.code).toBe(ORACLE_CONFIG_ERROR_CODES.ORACLE_CONFIG_INVALID_VALUE);
  expect(err.variable).toBe("ORACLE_SIGNER_PUBLIC_KEY");
}

describe("parseTrustedSigner (via loadOracleConfig)", () => {
  it("is optional: unset leaves trustedSignerPublicKey undefined", () => {
    expect(loadOracleConfig({}).trustedSignerPublicKey).toBeUndefined();
  });

  it("treats an empty string as unset", () => {
    expect(
      loadOracleConfig({ ORACLE_SIGNER_PUBLIC_KEY: "" }).trustedSignerPublicKey
    ).toBeUndefined();
  });

  it("pins a valid Stellar account id even without a secret key", () => {
    const pk = Keypair.random().publicKey();
    const config = loadOracleConfig({ ORACLE_SIGNER_PUBLIC_KEY: pk });
    expect(config.trustedSignerPublicKey).toBe(pk);
    expect(config.secretKey).toBeUndefined();
  });

  it("rejects a malformed value", () => {
    expectInvalidSigner("not-a-key");
  });

  it("rejects a secret seed in place of an account id", () => {
    expectInvalidSigner(Keypair.random().secret());
  });

  it("rejects an account id with a broken checksum", () => {
    const pk = Keypair.random().publicKey();
    const last = pk.slice(-1) === "A" ? "B" : "A";
    expectInvalidSigner(pk.slice(0, -1) + last);
  });
});
