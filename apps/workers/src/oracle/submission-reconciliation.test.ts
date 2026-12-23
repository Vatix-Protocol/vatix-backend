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

describe("claimSubmissionIntent", () => {
  let prisma: {
    oracleReport: {
      upsert: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    prisma = {
      oracleReport: {
        upsert: vi.fn(),
      },
    };
  });

  it("upserts on the (marketId, payloadHash) unique constraint so retries reuse one row", async () => {
    const payload = { marketId: "market-1", outcome: true, timestamp: "t1" };
    const payloadHash = computePayloadHash(payload);
    const existingRow = {
      marketId: "market-1",
      payloadHash,
      status: "PENDING",
      attempts: 1,
    };
    prisma.oracleReport.upsert.mockResolvedValue(existingRow);

    const first = await claimSubmissionIntent(
      prisma as any,
      "market-1",
      payloadHash,
      mockLogger
    );
    const second = await claimSubmissionIntent(
      prisma as any,
      "market-1",
      payloadHash,
      mockLogger
    );

    expect(first).toBe(existingRow);
    expect(second).toBe(existingRow);
    expect(prisma.oracleReport.upsert).toHaveBeenCalledTimes(2);
    for (const call of prisma.oracleReport.upsert.mock.calls) {
      expect(call[0]).toEqual(
        expect.objectContaining({
          where: {
            marketId_payloadHash: { marketId: "market-1", payloadHash },
          },
        })
      );
    }
  });
});

describe("recordBroadcast", () => {
  let prisma: {
    oracleReport: {
      update: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    prisma = {
      oracleReport: {
        update: vi.fn(),
      },
    };
  });

  it("persists the broadcast tx hash immediately after sendTransaction returns, before confirmation polling", async () => {
    const txHash = "tx-hash-123";
    const updatedRow = {
      marketId: "market-1",
      payloadHash: "payload-hash-1",
      txHash,
      status: "BROADCAST",
      broadcastAt: new Date(),
    };
    prisma.oracleReport.update.mockResolvedValue(updatedRow);

    const result = await recordBroadcast(
      prisma as any,
      "market-1",
      "payload-hash-1",
      txHash,
      mockLogger
    );

    expect(result).toBe(updatedRow);
    expect(prisma.oracleReport.update).toHaveBeenCalledTimes(1);
    expect(prisma.oracleReport.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          marketId_payloadHash: {
            marketId: "market-1",
            payloadHash: "payload-hash-1",
          },
        },
        data: expect.objectContaining({
          txHash,
          status: "BROADCAST",
          broadcastAt: expect.any(Date),
        }),
      })
    );
  });
});

describe("recordConfirmed", () => {
  let prisma: {
    oracleReport: {
      update: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    prisma = {
      oracleReport: {
        update: vi.fn(),
      },
    };
  });

  it("marks the submission confirmed on-chain and records confirmation latency", async () => {
    const broadcastAt = new Date(Date.now() - 1500);
    const confirmedRow = {
      marketId: "market-1",
      payloadHash: "payload-hash-1",
      status: "CONFIRMED",
      broadcastAt,
      confirmedAt: new Date(),
    };
    prisma.oracleReport.update.mockResolvedValue(confirmedRow);

    const result = await recordConfirmed(
      prisma as any,
      "market-1",
      "payload-hash-1",
      mockLogger
    );

    expect(result).toBe(confirmedRow);
    expect(prisma.oracleReport.update).toHaveBeenCalledTimes(1);
    expect(prisma.oracleReport.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          marketId_payloadHash: {
            marketId: "market-1",
            payloadHash: "payload-hash-1",
          },
        },
        data: expect.objectContaining({
          status: "CONFIRMED",
          confirmedAt: expect.any(Date),
        }),
      })
    );
    expect(oracleSubmissionConfirmationLatency).toHaveBeenCalled();
  });
});
