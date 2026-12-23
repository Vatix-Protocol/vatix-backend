import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";

vi.mock("@stellar/stellar-sdk", () => ({
  rpc: {
    Api: {
      GetTransactionStatus: {
        SUCCESS: "SUCCESS",
        FAILED: "FAILED",
        NOT_FOUND: "NOT_FOUND",
      },
    },
  },
}));

import {
  checkOnChainStatus,
  computePayloadHash,
  isDefinitivelyConfirmed,
  reconcileInFlightSubmissions,
  claimSubmissionIntent,
  recordBroadcast,
  recordConfirmed,
  resetForRetry,
  recordFailed,
} from "./submission-reconciliation.js";
import { oracleSubmissionConfirmationLatency } from "../../../../src/services/metrics.js";

const mockLogger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  child: vi.fn(),
};

describe("computePayloadHash", () => {
  it("is stable for the same payload and differs for different payloads", () => {
    const a = computePayloadHash({
      marketId: "m1",
      outcome: true,
      timestamp: "t1",
    });
    const b = computePayloadHash({
      marketId: "m1",
      outcome: true,
      timestamp: "t1",
    });
    const c = computePayloadHash({
      marketId: "m1",
      outcome: false,
      timestamp: "t1",
    });

    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("returns a 64-char lowercase sha256 hex digest of the JSON-serialised payload", () => {
    const payload = { marketId: "m1", outcome: true, timestamp: "t1" };
    const hash = computePayloadHash(payload);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(
      createHash("sha256").update(JSON.stringify(payload)).digest("hex")
    );
  });

  it("hashes retries/redeliveries of the same stable payload to the same key", () => {
    const build = () => ({ marketId: "m1", outcome: true, timestamp: "2026-01-01T00:00:00.000Z" });
    const keys = new Set(Array.from({ length: 5 }, () => computePayloadHash(build())));
    expect(keys.size).toBe(1);
  });

  it("does not dedupe when a per-attempt wall-clock timestamp is minted (why the payload must be stable)", () => {
    const first = computePayloadHash({ marketId: "m1", outcome: true, timestamp: "2026-01-01T00:00:00.000Z" });
    const retry = computePayloadHash({ marketId: "m1", outcome: true, timestamp: "2026-01-01T00:00:01.000Z" });
    expect(first).not.toBe(retry);
  });

  it("is deterministic for primitive and nested payloads", () => {
    expect(computePayloadHash("x")).toBe(computePayloadHash("x"));
    expect(computePayloadHash({ a: { b: [1, 2] } })).toBe(computePayloadHash({ a: { b: [1, 2] } }));
    expect(computePayloadHash({ a: { b: [1, 2] } })).not.toBe(computePayloadHash({ a: { b: [2, 1] } }));
  });
});

describe("isDefinitivelyConfirmed (Issue 4 — hash-only confirm marks CONFIRMED too early)", () => {
  it("is true only for SUCCESS with a positive ledger number", () => {
    expect(isDefinitivelyConfirmed({ status: "SUCCESS", ledger: 10 })).toBe(
      true
    );
  });

  it("is false for SUCCESS missing ledger metadata — must not be trusted on status alone", () => {
    expect(isDefinitivelyConfirmed({ status: "SUCCESS" } as any)).toBe(false);
    expect(
      isDefinitivelyConfirmed({ status: "SUCCESS", ledger: 0 } as any)
    ).toBe(false);
    expect(
      isDefinitivelyConfirmed({ status: "SUCCESS", ledger: NaN } as any)
    ).toBe(false);
  });

  it("is false for any non-SUCCESS status regardless of ledger", () => {
    expect(
      isDefinitivelyConfirmed({ status: "FAILED", ledger: 10 } as any)
    ).toBe(false);
    expect(
      isDefinitivelyConfirmed({ status: "NOT_FOUND", ledger: 10 } as any)
    ).toBe(false);
  });
});

describe("checkOnChainStatus", () => {
  it("returns CONFIRMED on SUCCESS with ledger metadata", async () => {
    const server = {
      getTransaction: vi
        .fn()
        .mockResolvedValue({ status: "SUCCESS", ledger: 10 }),
    };
    await expect(
      checkOnChainStatus(server as any, "hash1", new Date())
    ).resolves.toBe("CONFIRMED");
  });

  it("does not confirm on SUCCESS status alone when ledger metadata is missing (Issue 4)", async () => {
    const server = {
      getTransaction: vi.fn().mockResolvedValue({ status: "SUCCESS" }),
    };
    await expect(
      checkOnChainStatus(server as any, "hash1", new Date())
    ).resolves.toBe("AMBIGUOUS");
  });

  it("returns FAILED on an on-chain FAILED status", async () => {
    const server = {
      getTransaction: vi.fn().mockResolvedValue({ status: "FAILED" }),
    };
    await expect(
      checkOnChainStatus(server as any, "hash1", new Date())
    ).resolves.toBe("FAILED");
  });

  it("returns AMBIGUOUS for NOT_FOUND within the tx's timebound", async () => {
    const server = {
      getTransaction: vi.fn().mockResolvedValue({ status: "NOT_FOUND" }),
    };
    const broadcastAt = new Date(); // just broadcast — well within the 30s timebound
    await expect(
      checkOnChainStatus(server as any, "hash1", broadcastAt)
    ).resolves.toBe("AMBIGUOUS");
  });

  it("returns FAILED for NOT_FOUND once the timebound has definitely expired", async () => {
    const server = {
      getTransaction: vi.fn().mockResolvedValue({ status: "NOT_FOUND" }),
    };
    const broadcastAt = new Date(Date.now() - 5 * 60 * 1000); // 5 minutes ago
    await expect(
      checkOnChainStatus(server as any, "hash1", broadcastAt)
    ).resolves.toBe("FAILED");
  });

  it("returns AMBIGUOUS for NOT_FOUND when broadcastAt is unknown", async () => {
    const server = {
      getTransaction: vi.fn().mockResolvedValue({ status: "NOT_FOUND" }),
    };
    await expect(
      checkOnChainStatus(server as any, "hash1", null)
    ).resolves.toBe("AMBIGUOUS");
  });
});

describe("resetForRetry", () => {
  let prisma: {
    oracleReport: {
      update: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    prisma = {
      oracleReport: {
        update: vi.fn().mockResolvedValue({}),
      },
    };
  });

  it("clears a submission's broadcast state back to PENDING so a fresh tx can be built and sent", async () => {
    await resetForRetry(prisma as any, "market-1", "hash1", mockLogger);

    expect(prisma.oracleReport.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          marketId_payloadHash: { marketId: "market-1", payloadHash: "hash1" },
        },
        data: expect.objectContaining({
          status: "PENDING",
          txHash: null,
          broadcastAt: null,
        }),
      })
    );
  });

  it("is only safe once non-inclusion is definite — NOT_FOUND within the timebound stays AMBIGUOUS and must not be reset", async () => {
    const server = {
      getTransaction: vi.fn().mockResolvedValue({ status: "NOT_FOUND" }),
    };
    const broadcastAt = new Date(); // within the 30s timebound — ambiguous

    await expect(
      checkOnChainStatus(server as any, "hash1", broadcastAt)
    ).resolves.toBe("AMBIGUOUS");
  });

  it("is safe once the previous tx's timebound has expired network-wide (NOT_FOUND is then FAILED)", async () => {
    const server = {
      getTransaction: vi.fn().mockResolvedValue({ status: "NOT_FOUND" }),
    };
    const broadcastAt = new Date(Date.now() - 5 * 60 * 1000); // timebound expired

    await expect(
      checkOnChainStatus(server as any, "hash1", broadcastAt)
    ).resolves.toBe("FAILED");
  });
});

describe("reconcileInFlightSubmissions", () => {
  let prisma: {
    oracleReport: {
      findMany: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    prisma = {
      oracleReport: {
        findMany: vi.fn(),
        update: vi.fn().mockResolvedValue({ broadcastAt: null }),
      },
    };
  });

  it("is a no-op without a Stellar server (off-chain deployments)", async () => {
    const summary = await reconcileInFlightSubmissions(
      prisma as any,
      undefined,
      mockLogger
    );

    expect(summary).toEqual({ confirmed: 0, failed: 0, ambiguous: 0 });
    expect(prisma.oracleReport.findMany).not.toHaveBeenCalled();
  });

  it("confirms rows whose broadcast tx succeeded on-chain", async () => {
    prisma.oracleReport.findMany.mockResolvedValue([
      {
        marketId: "market-1",
        payloadHash: "hash1",
        txHash: "tx1",
        attempts: 1,
        broadcastAt: new Date(),
      },
    ]);
    const server = {
      getTransaction: vi
        .fn()
        .mockResolvedValue({ status: "SUCCESS", ledger: 10 }),
    };

    const summary = await reconcileInFlightSubmissions(
      prisma as any,
      server as any,
      mockLogger
    );

    expect(summary.confirmed).toBe(1);
    expect(prisma.oracleReport.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          marketId_payloadHash: { marketId: "market-1", payloadHash: "hash1" },
        },
        data: expect.objectContaining({ status: "CONFIRMED", txHash: "tx1" }),
      })
    );
  });

  it("clears rows for retry once non-inclusion is definite", async () => {
    prisma.oracleReport.findMany.mockResolvedValue([
      {
        marketId: "market-1",
        payloadHash: "hash1",
        txHash: "tx1",
        attempts: 1,
        broadcastAt: new Date(Date.now() - 5 * 60 * 1000),
      },
    ]);
    const server = {
      getTransaction: vi.fn().mockResolvedValue({ status: "NOT_FOUND" }),
    };

    const summary = await reconcileInFlightSubmissions(
      prisma as any,
      server as any,
      mockLogger
    );

    expect(summary.failed).toBe(1);
    expect(prisma.oracleReport.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "PENDING",
          txHash: null,
          broadcastAt: null,
        }),
      })
    );
  });
});
