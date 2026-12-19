/**
 * Pins the documented behavior of `signResolutionReport` and the private
 * `legacyCanonicalise` helper (#1642, #1643).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import {
  signResolutionReport,
  verifyResolutionReport,
  canonicalise,
  OracleSignatureError,
  CURRENT_SIGNATURE_VERSION,
  LEGACY_SIGNATURE_MIGRATION_FLAG,
} from "./signature-helper.js";
import type {
  ResolutionPayload,
  SignedResolutionReport,
} from "./signature-helper.js";

const TESTNET = "Test SDF Network ; September 2015";
const MAINNET = "Public Global Stellar Network ; September 2015";

const keypair = Keypair.random();
const payload: ResolutionPayload = {
  marketId: "market-doc-1",
  outcome: true,
  timestamp: "2026-01-01T00:00:00.000Z",
};

/** The exact pre-#978 string: domain tag + payload, no network passphrase. */
function expectedLegacyString(p: ResolutionPayload): string {
  return JSON.stringify({
    domain: "vatix.oracle-resolution.v1",
    payload: { marketId: p.marketId, outcome: p.outcome, timestamp: p.timestamp },
  });
}

function legacyReport(p: ResolutionPayload, kp = keypair): SignedResolutionReport {
  return {
    payload: p,
    signature: kp.sign(Buffer.from(expectedLegacyString(p), "utf8")).toString("base64"),
    publicKey: kp.publicKey(),
    version: 1,
  };
}

const migrationEnv = {
  [LEGACY_SIGNATURE_MIGRATION_FLAG]: "true",
  NODE_ENV: "test",
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("signResolutionReport (documented behavior)", () => {
  it("signs the payload with the given secret key and returns payload, signature, public key, current version", () => {
    const report = signResolutionReport(payload, keypair.secret(), TESTNET);

    expect(report.payload).toEqual(payload);
    expect(report.publicKey).toBe(keypair.publicKey());
    expect(report.version).toBe(CURRENT_SIGNATURE_VERSION);

    const message = Buffer.from(canonicalise(payload, TESTNET), "utf8");
    expect(keypair.verify(message, Buffer.from(report.signature, "base64"))).toBe(true);
  });

  it("is deterministic for the same key, payload and network", () => {
    const a = signResolutionReport(payload, keypair.secret(), TESTNET);
    const b = signResolutionReport(payload, keypair.secret(), TESTNET);
    expect(a.signature).toBe(b.signature);
  });

  it("binds the signature to the network passphrase", () => {
    const testnet = signResolutionReport(payload, keypair.secret(), TESTNET);
    const mainnet = signResolutionReport(payload, keypair.secret(), MAINNET);
    expect(testnet.signature).not.toBe(mainnet.signature);

    const mainnetMessage = Buffer.from(canonicalise(payload, MAINNET), "utf8");
    expect(
      keypair.verify(mainnetMessage, Buffer.from(testnet.signature, "base64"))
    ).toBe(false);
  });

  it("uses the given secret key, not another one", () => {
    const other = Keypair.random();
    const report = signResolutionReport(payload, other.secret(), TESTNET);
    expect(report.publicKey).toBe(other.publicKey());
    expect(report.publicKey).not.toBe(keypair.publicKey());
  });

  it("rejects an invalid payload before signing", () => {
    expect(() =>
      signResolutionReport({ ...payload, marketId: "" }, keypair.secret(), TESTNET)
    ).toThrow(OracleSignatureError);
  });

  it("rejects an invalid secret key", () => {
    expect(() => signResolutionReport(payload, "not-a-secret", TESTNET)).toThrow();
  });
});

describe("legacyCanonicalise (documented behavior, via verifyResolutionReport)", () => {
  it("recognizes a domain-separated, non-network-separated legacy signature when the migration flag is on", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(
      verifyResolutionReport(legacyReport(payload), TESTNET, { env: migrationEnv })
    ).toBe(true);
  });

  it("is not network-separated: the same legacy signature verifies on any network", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const report = legacyReport(payload);
    expect(verifyResolutionReport(report, TESTNET, { env: migrationEnv })).toBe(true);
    expect(verifyResolutionReport(report, MAINNET, { env: migrationEnv })).toBe(true);
  });

  it("is domain-separated: a signature over the bare payload (no domain tag) does not verify", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const bare = JSON.stringify({
      marketId: payload.marketId,
      outcome: payload.outcome,
      timestamp: payload.timestamp,
    });
    const report: SignedResolutionReport = {
      payload,
      signature: keypair.sign(Buffer.from(bare, "utf8")).toString("base64"),
      publicKey: keypair.publicKey(),
      version: 1,
    };
    expect(verifyResolutionReport(report, TESTNET, { env: migrationEnv })).toBe(false);
  });

  it("is never used for new signatures", () => {
    const report = signResolutionReport(payload, keypair.secret(), TESTNET);
    const legacyMessage = Buffer.from(expectedLegacyString(payload), "utf8");
    expect(
      keypair.verify(legacyMessage, Buffer.from(report.signature, "base64"))
    ).toBe(false);
    expect(canonicalise(payload, TESTNET)).not.toBe(expectedLegacyString(payload));
  });

  it("rejects a tampered legacy payload", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const report = legacyReport(payload);
    const tampered = { ...report, payload: { ...payload, outcome: false } };
    expect(verifyResolutionReport(tampered, TESTNET, { env: migrationEnv })).toBe(false);
  });
});
