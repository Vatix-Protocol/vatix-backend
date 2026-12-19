import { describe, it, expect, vi, afterEach } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import {
  signResolutionReport,
  verifyResolutionReport,
  canonicalise,
  LegacySignatureRejectedError,
  OracleSignatureError,
  CURRENT_SIGNATURE_VERSION,
} from "./signature-helper.js";
import type {
  ResolutionPayload,
  SignedResolutionReport,
} from "./signature-helper.js";

/** Builds a pre-#978 legacy report: domain-separated only, no network passphrase. */
function signLegacyReport(
  payload: ResolutionPayload,
  keypair: Keypair
): SignedResolutionReport {
  const legacyMessage = Buffer.from(
    JSON.stringify({
      domain: "vatix.oracle-resolution.v1",
      payload: {
        marketId: payload.marketId,
        outcome: payload.outcome,
        timestamp: payload.timestamp,
      },
    }),
    "utf8"
  );
  return {
    payload,
    signature: keypair.sign(legacyMessage).toString("base64"),
    publicKey: keypair.publicKey(),
  };
}

const testKeypair = Keypair.random();
const SECRET = testKeypair.secret();

const basePayload: ResolutionPayload = {
  marketId: "market-001",
  outcome: true,
  timestamp: "2026-01-01T00:00:00.000Z",
};

describe("canonicalise (#1621)", () => {
  it("produces a deterministic, domain- and network-separated canonical string with explicit payload keys", () => {
    const passphrase = "Test SDF Network ; September 2015";
    const a = canonicalise(basePayload, passphrase);
    const b = canonicalise({ ...basePayload }, passphrase);

    expect(a).toBe(b);
    expect(a).toBe(
      JSON.stringify({
        domain: "vatix.oracle-resolution.v1",
        network: passphrase,
        payload: {
          marketId: basePayload.marketId,
          outcome: basePayload.outcome,
          timestamp: basePayload.timestamp,
        },
      })
    );

    // Different network passphrase => different signed bytes (prevents cross-network replay).
    const mainnet = canonicalise(
      basePayload,
      "Public Global Stellar Network ; September 2015"
    );
    expect(mainnet).not.toBe(a);

    // Domain tag is embedded (prevents cross-domain replay).
    const parsed = JSON.parse(a) as { domain: string; network: string; payload: unknown };
    expect(parsed.domain).toBe("vatix.oracle-resolution.v1");
    expect(parsed.network).toBe(passphrase);
  });
});

describe("signResolutionReport", () => {
  it("returns a report with payload, signature, and publicKey", () => {
    const report = signResolutionReport(basePayload, SECRET);

    expect(report.payload).toEqual(basePayload);
    expect(typeof report.signature).toBe("string");
    expect(report.signature.length).toBeGreaterThan(0);
    expect(report.publicKey).toBe(testKeypair.publicKey());
  });

  it("produces the same signature for identical payloads (deterministic)", () => {
    const r1 = signResolutionReport(basePayload, SECRET);
    const r2 = signResolutionReport(basePayload, SECRET);

    expect(r1.signature).toBe(r2.signature);
  });

  it("produces different signatures when marketId differs", () => {
    const r1 = signResolutionReport(basePayload, SECRET);
    const r2 = signResolutionReport(
      { ...basePayload, marketId: "market-002" },
      SECRET
    );

    expect(r1.signature).not.toBe(r2.signature);
  });

  it("produces different signatures when outcome differs", () => {
    const r1 = signResolutionReport({ ...basePayload, outcome: true }, SECRET);
    const r2 = signResolutionReport({ ...basePayload, outcome: false }, SECRET);

    expect(r1.signature).not.toBe(r2.signature);
  });

  it("throws on an invalid secret key", () => {
    expect(() => signResolutionReport(basePayload, "not-a-key")).toThrow();
  });

  it("refuses an invalid payload before signing", () => {
    const keypair = Keypair.random();
    const emptyPayload = {} as ResolutionPayload;

    let result: SignedResolutionReport | undefined;
    let caught: unknown;
    try {
      result = signResolutionReport(emptyPayload, keypair.secret());
    } catch (err) {
      caught = err;
    }

    expect(result).toBeUndefined();
    expect(caught).toBeInstanceOf(OracleSignatureError);
    expect((caught as OracleSignatureError).code).toBe(
      "ORACLE_SIGNATURE_INVALID_PAYLOAD"
    );
  });
});

describe("domain separation (#978)", () => {
  const TESTNET = "Test SDF Network ; September 2015";
  const MAINNET = "Public Global Stellar Network ; September 2015";

  it("a report signed for one network does not verify on another", () => {
    const report = signResolutionReport(basePayload, SECRET, TESTNET);

    expect(verifyResolutionReport(report, TESTNET)).toBe(true);
    expect(verifyResolutionReport(report, MAINNET)).toBe(false);
  });

  it("changes the signature when the bound network changes", () => {
    const onTestnet = signResolutionReport(basePayload, SECRET, TESTNET);
    const onMainnet = signResolutionReport(basePayload, SECRET, MAINNET);

    expect(onTestnet.signature).not.toBe(onMainnet.signature);
  });

  it("does not verify against the bare (pre-#978) message layout", () => {
    const report = signResolutionReport(basePayload, SECRET, TESTNET);
    const bare = JSON.stringify({
      marketId: basePayload.marketId,
      outcome: basePayload.outcome,
      timestamp: basePayload.timestamp,
    });
    const keypair = Keypair.fromPublicKey(report.publicKey);

    expect(
      keypair.verify(
        Buffer.from(bare, "utf8"),
        Buffer.from(report.signature, "base64")
      )
    ).toBe(false);
  });
});

describe("verifyResolutionReport", () => {
  it("returns true for a freshly signed report", () => {
    const report = signResolutionReport(basePayload, SECRET);

    expect(verifyResolutionReport(report)).toBe(true);
  });

  it("returns false when the signature is tampered", () => {
    const report = signResolutionReport(basePayload, SECRET);
    const tampered = { ...report, signature: "dGFtcGVyZWQ=" };

    expect(verifyResolutionReport(tampered)).toBe(false);
  });

  it("returns false when the payload marketId is changed after signing", () => {
    const report = signResolutionReport(basePayload, SECRET);
    const tampered = {
      ...report,
      payload: { ...report.payload, marketId: "market-evil" },
    };

    expect(verifyResolutionReport(tampered)).toBe(false);
  });

  it("returns false when the payload outcome is changed after signing", () => {
    const report = signResolutionReport(basePayload, SECRET);
    const tampered = {
      ...report,
      payload: { ...report.payload, outcome: false },
    };

    expect(verifyResolutionReport(tampered)).toBe(false);
  });

  it("returns false for a malformed signature string", () => {
    const report = signResolutionReport(basePayload, SECRET);
    const tampered = { ...report, signature: "!!!not-base64!!!" };

    expect(verifyResolutionReport(tampered)).toBe(false);
  });

  it("returns false when the publicKey does not match the signing key", () => {
    const other = Keypair.random();
    const report = signResolutionReport(basePayload, SECRET);
    const tampered = { ...report, publicKey: other.publicKey() };

    expect(verifyResolutionReport(tampered)).toBe(false);
  });

  it("returns false (without throwing) when signed by an untrusted second key", () => {
    const untrusted = Keypair.random();
    const report = signResolutionReport(basePayload, untrusted.secret());

    expect(() =>
      verifyResolutionReport(report, undefined, {
        expectedPublicKey: testKeypair.publicKey(),
      })
    ).not.toThrow();
    expect(
      verifyResolutionReport(report, undefined, {
        expectedPublicKey: testKeypair.publicKey(),
      })
    ).toBe(false);
  });
});

describe("reports without a payload (#1564)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Labels only — the report body itself is never printed in test output.
  const reportsWithoutPayload: Array<[string, unknown]> = [
    ["null", null],
    ["an empty object", {}],
    ["a null payload", { payload: null }],
  ];

  it.each(reportsWithoutPayload)(
    "returns false without throwing for %s",
    (_label, report) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      let result: boolean | undefined;

      // No version and no migration flag: had the legacy-version check run,
      // this would throw LegacySignatureRejectedError instead of returning.
      expect(() => {
        result = verifyResolutionReport(
          report as SignedResolutionReport,
          "Test SDF Network ; September 2015",
          { env: {} }
        );
      }).not.toThrow();

      expect(result).toBe(false);
      expect(warn).not.toHaveBeenCalled();
    }
  );
});

describe("signature envelope versioning (#993)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("stamps newly signed reports with the current version", () => {
    const report = signResolutionReport(basePayload, SECRET);
    expect(report.version).toBe(CURRENT_SIGNATURE_VERSION);
    expect(CURRENT_SIGNATURE_VERSION).toBe(2);
  });

  it("rejects a legacy (passphrase-less) signature in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv(
      "SOROBAN_NETWORK_PASSPHRASE",
      "Public Global Stellar Network ; September 2015"
    );
    const legacy = signLegacyReport(basePayload, testKeypair);

    expect(() => verifyResolutionReport(legacy)).toThrow(
      LegacySignatureRejectedError
    );
  });

  it("rejects a legacy signature when NODE_ENV is unset (fail closed)", () => {
    vi.stubEnv("NODE_ENV", undefined);
    vi.stubEnv("ORACLE_ALLOW_LEGACY_SIGNATURES", undefined);
    const legacy = signLegacyReport(basePayload, testKeypair);

    expect(() => verifyResolutionReport(legacy)).toThrow(
      LegacySignatureRejectedError
    );
  });

  it("rejects a legacy signature in development without the migration flag", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("ORACLE_ALLOW_LEGACY_SIGNATURES", undefined);
    const legacy = signLegacyReport(basePayload, testKeypair);

    expect(() => verifyResolutionReport(legacy)).toThrow(
      LegacySignatureRejectedError
    );
  });

  it("accepts a legacy signature only with the explicit migration flag", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("ORACLE_ALLOW_LEGACY_SIGNATURES", "true");
    const legacy = signLegacyReport(basePayload, testKeypair);

    expect(verifyResolutionReport(legacy)).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("legacy v1 oracle signature"),
      expect.objectContaining({ event: "oracle.legacy_signature_verified" })
    );
  });

  it("holds legacy version rejection/flag contract (#1622)", () => {
    const legacy = signLegacyReport(basePayload, testKeypair);

    // Legacy (v1/missing version) is rejected outright by default (fail closed).
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv(
      "SOROBAN_NETWORK_PASSPHRASE",
      "Public Global Stellar Network ; September 2015"
    );
    vi.stubEnv("ORACLE_ALLOW_LEGACY_SIGNATURES", undefined);
    expect(() =>
      verifyResolutionReport(legacy, undefined, {
        expectedPublicKey: testKeypair.publicKey(),
      })
    ).toThrow(LegacySignatureRejectedError);

    // Outside production with the explicit migration flag, the pre-#978
    // canonical is verified (never a silent fallback).
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("ORACLE_ALLOW_LEGACY_SIGNATURES", "true");
    expect(
      verifyResolutionReport(legacy, undefined, {
        expectedPublicKey: testKeypair.publicKey(),
      })
    ).toBe(true);
    expect(warn).toHaveBeenCalled();
  });
});
