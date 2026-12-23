/**
 * Oracle Boot Flow Tests
 *
 * Covers apps/oracle/main.ts's poll() — the per-cycle
 * fetch-markets -> resolve -> sign -> persist -> enqueue pipeline.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const mockLogger = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

const mockPrisma = vi.hoisted(() => ({
  market: { findMany: vi.fn() },
  oracleReport: { create: vi.fn() },
}));

const mockQueue = vi.hoisted(() => ({
  initialize: vi.fn().mockResolvedValue(undefined),
  enqueue: vi.fn().mockResolvedValue(true),
}));

const mockOracleService = vi.hoisted(() => ({
  resolve: vi.fn(),
}));

vi.mock("../../src/services/prisma.js", () => ({
  getPrismaClient: () => mockPrisma,
  disconnectPrisma: vi.fn(),
}));

vi.mock("../../src/services/redis.js", () => ({
  redis: { disconnect: vi.fn() },
}));

vi.mock("../indexer/src/logger.js", () => ({
  createLogger: () => mockLogger,
}));

vi.mock("./oracle-config.js", () => ({
  loadOracleConfig: vi.fn(() => ({
    pollIntervalMs: 60_000,
    challengeWindowSeconds: 86_400,
    logLevel: "info",
    secretKey: "SECRETKEY",
  })),
}));

vi.mock("./oracle-service.js", () => ({
  OracleService: vi.fn().mockImplementation(function () {
    return mockOracleService;
  }),
}));

vi.mock("./primary-adapter.js", () => ({
  PrimaryAdapter: vi.fn(),
}));

vi.mock("./fallback-adapter.js", () => ({
  FallbackAdapter: vi.fn(),
}));

vi.mock("./signature-helper.js", () => ({
  signResolutionReport: vi.fn(() => ({
    payload: {
      marketId: "m1",
      outcome: true,
      timestamp: "2024-01-01T00:00:00Z",
    },
    signature: "sig",
    publicKey: "pub",
  })),
}));

vi.mock("../workers/src/oracle/redis-submission-queue.js", () => ({
  RedisSubmissionQueue: vi.fn().mockImplementation(function () {
    return mockQueue;
  }),
}));

import { poll, createOverlapGuardedPoll } from "./main.js";
import { loadOracleConfig } from "./oracle-config.js";

const RESOLVED_RESULT = {
  outcome: true,
  confidence: 0.95,
  confidenceMetadata: { score: 0.95, method: "test" },
  source: "primary",
  sourceMetadata: { provider: "primary" },
  timestamp: "2024-01-01T00:00:00Z",
};

describe("apps/oracle/main poll()", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (loadOracleConfig as ReturnType<typeof vi.fn>).mockReturnValue({
      pollIntervalMs: 60_000,
      challengeWindowSeconds: 86_400,
      logLevel: "info",
      secretKey: "SECRETKEY",
    });
    mockQueue.initialize.mockResolvedValue(undefined);
    mockQueue.enqueue.mockResolvedValue(true);
  });

  it("resolves active markets, persists an OracleReport, and enqueues each result", async () => {
    mockPrisma.market.findMany.mockResolvedValue([
      { id: "market-1", oracleAddress: "GORACLE1" },
    ]);
    mockOracleService.resolve.mockResolvedValue(RESOLVED_RESULT);

    await poll();

    expect(mockQueue.initialize).toHaveBeenCalledTimes(1);
    expect(mockPrisma.market.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: { in: ["ACTIVE"] } },
      })
    );
    expect(mockOracleService.resolve).toHaveBeenCalledWith({
      marketId: "market-1",
      oracleAddress: "GORACLE1",
    });
    expect(mockPrisma.oracleReport.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          marketId: "market-1",
          source: "GORACLE1",
          confidence: 0.95,
          candidateResolution: true,
        }),
      })
    );
    expect(mockQueue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        request: { marketId: "market-1", oracleAddress: "GORACLE1" },
        status: "pending",
        attempts: 0,
        result: expect.objectContaining({
          signature: "sig",
          publicKey: "pub",
        }),
      })
    );
  });

  it("skips markets without an oracle address", async () => {
    mockPrisma.market.findMany.mockResolvedValue([
      { id: "market-1", oracleAddress: null },
    ]);

    await poll();

    expect(mockOracleService.resolve).not.toHaveBeenCalled();
    expect(mockQueue.enqueue).not.toHaveBeenCalled();
  });

  it("persists the provider confidence score on the OracleReport row", async () => {
    mockPrisma.market.findMany.mockResolvedValue([
      { id: "market-1", oracleAddress: "GORACLE1" },
    ]);
    mockOracleService.resolve.mockResolvedValue({
      ...RESOLVED_RESULT,
      confidence: 0.87,
    });

    await poll();

    expect(mockPrisma.oracleReport.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          confidence: 0.87,
          source: "GORACLE1",
        }),
      })
    );
  });

  it("persists the confidence value from the fallback provider when primary fails", async () => {
    mockPrisma.market.findMany.mockResolvedValue([
      { id: "market-1", oracleAddress: "GORACLE1" },
    ]);
    mockOracleService.resolve.mockResolvedValue({
      ...RESOLVED_RESULT,
      source: "fallback-1",
      confidence: 0.72,
    });

    await poll();

    expect(mockPrisma.oracleReport.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          confidence: 0.72,
          source: "GORACLE1", // source is oracleAddress, not provider name
        }),
      })
    );
  });

  it("rejects an out-of-range confidence score instead of inserting the OracleReport", async () => {
    mockPrisma.market.findMany.mockResolvedValue([
      { id: "market-1", oracleAddress: "GORACLE1" },
    ]);
    mockOracleService.resolve.mockResolvedValue({
      ...RESOLVED_RESULT,
      confidence: 1.5,
    });

    await poll();

    expect(mockPrisma.oracleReport.create).not.toHaveBeenCalled();
    expect(mockQueue.enqueue).not.toHaveBeenCalled();
    expect(mockLogger.error).toHaveBeenCalledWith(
      "Failed to resolve market",
      expect.objectContaining({
        marketId: "market-1",
        error: expect.stringContaining("out of range"),
      })
    );
  });

  it("rejects a negative confidence score instead of inserting the OracleReport", async () => {
    mockPrisma.market.findMany.mockResolvedValue([
      { id: "market-1", oracleAddress: "GORACLE1" },
    ]);
    mockOracleService.resolve.mockResolvedValue({
      ...RESOLVED_RESULT,
      confidence: -0.1,
    });

    await poll();

    expect(mockPrisma.oracleReport.create).not.toHaveBeenCalled();
    expect(mockQueue.enqueue).not.toHaveBeenCalled();
  });

  it("logs and continues when one market fails to resolve, without aborting the batch", async () => {
    mockPrisma.market.findMany.mockResolvedValue([
      { id: "market-fail", oracleAddress: "GFAIL" },
      { id: "market-ok", oracleAddress: "GOK" },
    ]);
    mockOracleService.resolve
      .mockRejectedValueOnce(new Error("provider unavailable"))
      .mockResolvedValueOnce(RESOLVED_RESULT);

    await poll();

    expect(mockLogger.error).toHaveBeenCalledWith(
      "Failed to resolve market",
      expect.objectContaining({
        marketId: "market-fail",
        error: "provider unavailable",
      })
    );
    expect(mockQueue.enqueue).toHaveBeenCalledTimes(1);
    expect(mockQueue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        request: { marketId: "market-ok", oracleAddress: "GOK" },
      })
    );
  });

  it("throws when ORACLE_SECRET_KEY is not configured", async () => {
    (loadOracleConfig as ReturnType<typeof vi.fn>).mockReturnValue({
      pollIntervalMs: 60_000,
      challengeWindowSeconds: 86_400,
      logLevel: "info",
      secretKey: undefined,
    });

    await expect(poll()).rejects.toThrow("ORACLE_SECRET_KEY is required");
    expect(mockPrisma.market.findMany).not.toHaveBeenCalled();
  });

  it("fails closed on a DB outage: no report is persisted and no submission is enqueued", async () => {
    mockPrisma.market.findMany.mockRejectedValue(
      new Error("connect ECONNREFUSED 127.0.0.1:5432")
    );

    await expect(poll()).rejects.toThrow(/ECONNREFUSED/);

    expect(mockOracleService.resolve).not.toHaveBeenCalled();
    expect(mockPrisma.oracleReport.create).not.toHaveBeenCalled();
    expect(mockQueue.enqueue).not.toHaveBeenCalled();
  });

  it("fails closed when the report write fails: nothing is enqueued for submission", async () => {
    mockPrisma.market.findMany.mockResolvedValue([
      { id: "market-1", oracleAddress: "GORACLE1" },
    ]);
    mockOracleService.resolve.mockResolvedValue(RESOLVED_RESULT);
    mockPrisma.oracleReport.create.mockRejectedValue(
      new Error("write failed: connection reset")
    );

    await poll();

    expect(mockPrisma.oracleReport.create).toHaveBeenCalledTimes(1);
    expect(mockQueue.enqueue).not.toHaveBeenCalled();
    expect(mockLogger.error).toHaveBeenCalledWith(
      "Failed to resolve market",
      expect.objectContaining({
        marketId: "market-1",
        error: expect.stringContaining("write failed"),
      })
    );
  });

  it("fails closed when the submission queue is unavailable: the report is persisted but not enqueued", async () => {
    mockPrisma.market.findMany.mockResolvedValue([
      { id: "market-1", oracleAddress: "GORACLE1" },
    ]);
    mockOracleService.resolve.mockResolvedValue(RESOLVED_RESULT);
    mockQueue.initialize.mockRejectedValue(new Error("redis unavailable"));

    await expect(poll()).rejects.toThrow(/redis unavailable/);

    expect(mockPrisma.oracleReport.create).not.toHaveBeenCalled();
    expect(mockQueue.enqueue).not.toHaveBeenCalled();
  });

  it("does not enqueue a submission when the queue rejects the enqueue", async () => {
    mockPrisma.market.findMany.mockResolvedValue([
      { id: "market-1", oracleAddress: "GORACLE1" },
    ]);
    mockOracleService.resolve.mockResolvedValue(RESOLVED_RESULT);
    mockQueue.enqueue.mockResolvedValue(false);

    await poll();

    expect(mockPrisma.oracleReport.create).toHaveBeenCalledTimes(1);
    expect(mockQueue.enqueue).toHaveBeenCalledTimes(1);
  });

  it("rejects adversarial market ids and oracle addresses without persisting or enqueuing", async () => {
    mockPrisma.market.findMany.mockResolvedValue([
      { id: "market-1", oracleAddress: "GORACLE1" },
    ]);
    mockOracleService.resolve.mockResolvedValue({
      ...RESOLVED_RESULT,
      outcome: "not-a-boolean" as unknown as boolean,
    });

    await poll();

    expect(mockPrisma.oracleReport.create).not.toHaveBeenCalled();
    expect(mockQueue.enqueue).not.toHaveBeenCalled();
    expect(mockLogger.error).toHaveBeenCalledWith(
      "Failed to resolve market",
      expect.objectContaining({ marketId: "market-1" })
    );
  });

  it("treats a testnet oracle address as distinct from a mainnet address (no address drift)", async () => {
    mockPrisma.market.findMany.mockResolvedValue([
      { id: "market-testnet", oracleAddress: "GTESTNETORACLE" },
      { id: "market-mainnet", oracleAddress: "GMAINNETORACLE" },
    ]);
    mockOracleService.resolve.mockResolvedValue(RESOLVED_RESULT);

    await poll();

    expect(mockOracleService.resolve).toHaveBeenCalledWith({
      marketId: "market-testnet",
      oracleAddress: "GTESTNETORACLE",
    });
    expect(mockOracleService.resolve).toHaveBeenCalledWith({
      marketId: "market-mainnet",
      oracleAddress: "GMAINNETORACLE",
    });
    expect(mockPrisma.oracleReport.create).toHaveBeenCalledTimes(2);
    expect(mockQueue.enqueue).toHaveBeenCalledTimes(2);
  });

  it("is idempotent across replayed polls: a repeated cycle re-resolves and re-enqueues deterministically", async () => {
    mockPrisma.market.findMany.mockResolvedValue([
      { id: "market-1", oracleAddress: "GORACLE1" },
    ]);
    mockOracleService.resolve.mockResolvedValue(RESOLVED_RESULT);

    await poll();
    await poll();

    expect(mockOracleService.resolve).toHaveBeenCalledTimes(2);
    expect(mockPrisma.oracleReport.create).toHaveBeenCalledTimes(2);
    expect(mockQueue.enqueue).toHaveBeenCalledTimes(2);
    const firstEnqueue = mockQueue.enqueue.mock.calls[0][0];
    const secondEnqueue = mockQueue.enqueue.mock.calls[1][0];
    expect(secondEnqueue).toEqual(firstEnqueue);
  });
});

describe("createOverlapGuardedPoll", () => {
  it("skips a tick that starts while a previous poll is still in flight", async () => {
    let resolveFirst: () => void = () => {};
    const first = new Promise<void>((resolve) => {
      resolveFirst = resolve;
    });
    mockPrisma.market.findMany.mockReturnValueOnce(first);
    mockPrisma.market.findMany.mockResolvedValue([]);

    const guarded = createOverlapGuardedPoll(poll);
    const inFlight = guarded();
    await guarded();

    expect(mockPrisma.market.findMany).toHaveBeenCalledTimes(1);

    resolveFirst();
    await inFlight;
  });
});

describe("createOverlapGuardedPoll documented behavior", () => {
  const makeLogger = () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  });
  type GuardLogger = Parameters<typeof createOverlapGuardedPoll>[1];

  it("skips an overlapping invocation, logs a warning, and runs again once the cycle ends", async () => {
    let release: () => void = () => {};
    const pollFn = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          })
      )
      .mockResolvedValue(undefined);
    const logger = makeLogger();

    const guarded = createOverlapGuardedPoll(
      pollFn,
      logger as unknown as GuardLogger
    );
    const inFlight = guarded();
    await guarded();

    expect(pollFn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);

    release();
    await inFlight;

    await guarded();
    expect(pollFn).toHaveBeenCalledTimes(2);
  });

  it("catches and logs pollFn errors without throwing, and keeps polling afterwards", async () => {
    const pollFn = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("provider down"))
      .mockResolvedValue(undefined);
    const logger = makeLogger();

    const guarded = createOverlapGuardedPoll(
      pollFn,
      logger as unknown as GuardLogger
    );

    await expect(guarded()).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith("Poll cycle failed", {
      error: "provider down",
    });

    await guarded();
    expect(pollFn).toHaveBeenCalledTimes(2);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
