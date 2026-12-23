import { describe, it, expect, vi, beforeEach } from "vitest";
import fastify from "fastify";
import { auditVerificationRoutes } from "./audit-verification";
import { auditService } from "../../services/audit";
import { errorHandler } from "../middleware/errorHandler";

const mockPrisma = {
  market: {
    findUnique: vi.fn(),
  },
};

vi.mock("../../services/prisma", () => ({
  getPrismaClient: () => mockPrisma,
  disconnectPrisma: vi.fn(),
}));

vi.mock("../../services/audit", () => ({
  auditService: {
    verifyAuditChain: vi.fn(),
  },
}));

vi.mock("../middleware/rateLimiter", () => ({
  adminLimiter: async () => {},
}));

const cleanResult = {
  valid: true,
  totalEvents: 3,
  mismatchCount: 0,
  gapCount: 0,
  errors: [],
};

describe("auditVerificationRoutes: hash chain verification", () => {
  const createTestServer = async () => {
    const app = fastify();
    app.setErrorHandler(errorHandler);
    await app.register(auditVerificationRoutes);
    return app;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.market.findUnique.mockResolvedValue({
      id: "market-1",
      deletedAt: null,
    });
    vi.mocked(auditService.verifyAuditChain).mockResolvedValue(cleanResult);
  });

  it("reports an intact chain as valid with no mismatches or gaps", async () => {
    const app = await createTestServer();
    const response = await app.inject({
      method: "POST",
      url: "/audit/verify-chain",
      payload: { marketId: "market-1" },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.marketId).toBe("market-1");
    expect(body.valid).toBe(true);
    expect(body.totalEvents).toBe(3);
    expect(body.mismatchCount).toBe(0);
    expect(body.gapCount).toBe(0);
    expect(body.errors).toEqual([]);
    expect(typeof body.verifiedAt).toBe("string");
  });

  it("detects tampering: a broken hash chain is reported as invalid with errors", async () => {
    vi.mocked(auditService.verifyAuditChain).mockResolvedValue({
      valid: false,
      totalEvents: 3,
      mismatchCount: 1,
      gapCount: 0,
      errors: [
        {
          streamId: "trade-stream-2",
          reason: "entryHash does not match recomputed hash",
          kind: "hash_mismatch",
        },
      ],
    } as Awaited<ReturnType<typeof auditService.verifyAuditChain>>);

    const app = await createTestServer();
    const response = await app.inject({
      method: "POST",
      url: "/audit/verify-chain",
      payload: { marketId: "market-1" },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.valid).toBe(false);
    expect(body.mismatchCount).toBe(1);
    expect(body.errors).toHaveLength(1);
    expect(body.errors[0].streamId).toBe("trade-stream-2");
  });

  it("reports a broken chain link (archived row removed) via gapCount", async () => {
    vi.mocked(auditService.verifyAuditChain).mockResolvedValue({
      valid: false,
      totalEvents: 2,
      mismatchCount: 0,
      gapCount: 1,
      errors: [
        {
          streamId: "trade-stream-5",
          reason: "prevHash does not match preceding entryHash",
          kind: "chain_gap",
        },
      ],
    } as Awaited<ReturnType<typeof auditService.verifyAuditChain>>);

    const app = await createTestServer();
    const response = await app.inject({
      method: "POST",
      url: "/audit/verify-chain",
      payload: { marketId: "market-1" },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.valid).toBe(false);
    expect(body.gapCount).toBe(1);
  });

  it("rejects verification for a market that does not exist", async () => {
    mockPrisma.market.findUnique.mockResolvedValue(null);

    const app = await createTestServer();
    const response = await app.inject({
      method: "POST",
      url: "/audit/verify-chain",
      payload: { marketId: "missing-market" },
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("Market not found");
    expect(auditService.verifyAuditChain).not.toHaveBeenCalled();
  });

  it("rejects verification for a soft-deleted market", async () => {
    mockPrisma.market.findUnique.mockResolvedValue({
      id: "market-1",
      deletedAt: new Date("2026-01-01T00:00:00.000Z"),
    });

    const app = await createTestServer();
    const response = await app.inject({
      method: "POST",
      url: "/audit/verify-chain",
      payload: { marketId: "market-1" },
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("Market not found");
    expect(auditService.verifyAuditChain).not.toHaveBeenCalled();
  });

  it("rejects a range where startTime is after endTime", async () => {
    const app = await createTestServer();
    const response = await app.inject({
      method: "POST",
      url: "/audit/verify-chain",
      payload: {
        marketId: "market-1",
        startTime: "2026-02-01T00:00:00.000Z",
        endTime: "2026-01-01T00:00:00.000Z",
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("startTime must be before endTime");
    expect(auditService.verifyAuditChain).not.toHaveBeenCalled();
  });

  it("passes the requested time range through to the chain verifier", async () => {
    const app = await createTestServer();
    const response = await app.inject({
      method: "POST",
      url: "/audit/verify-chain",
      payload: {
        marketId: "market-1",
        startTime: "2026-01-01T00:00:00.000Z",
        endTime: "2026-02-01T00:00:00.000Z",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(auditService.verifyAuditChain).toHaveBeenCalledWith(
      "market-1",
      new Date("2026-01-01T00:00:00.000Z"),
      new Date("2026-02-01T00:00:00.000Z")
    );
  });
});
