import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { FastifyRequest, FastifyReply } from "fastify";
import {
  admissionControl,
  clearShedMarkets,
  getShedMarkets,
  updateMarketShedState,
} from "./admissionControl.js";
import { lagDetector } from "../../services/lag-detector.js";

const mockRequest = (
  url: string,
  method: string = "POST",
  opts: { body?: unknown; params?: unknown } = {}
): FastifyRequest =>
  ({
    url,
    method,
    body: opts.body,
    params: opts.params,
  }) as FastifyRequest;

const mockReply = (): FastifyReply =>
  ({
    status: vi.fn().mockReturnThis(),
    header: vi.fn().mockReturnThis(),
    send: vi.fn().mockResolvedValue(undefined),
  }) as any;

vi.mock("../../services/lag-detector.js", () => ({
  lagDetector: {
    getMetrics: vi.fn(),
  },
}));

describe("admissionControl middleware", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalShed = process.env.PER_MARKET_SHED_THRESHOLD;
  const originalRecovery = process.env.PER_MARKET_RECOVERY_THRESHOLD;

  beforeEach(() => {
    vi.clearAllMocks();
    clearShedMarkets();
    process.env.NODE_ENV = originalNodeEnv;
    delete process.env.PER_MARKET_SHED_THRESHOLD;
    delete process.env.PER_MARKET_RECOVERY_THRESHOLD;
  });

  afterEach(() => {
    clearShedMarkets();
    process.env.NODE_ENV = originalNodeEnv;
    if (originalShed === undefined) delete process.env.PER_MARKET_SHED_THRESHOLD;
    else process.env.PER_MARKET_SHED_THRESHOLD = originalShed;
    if (originalRecovery === undefined)
      delete process.env.PER_MARKET_RECOVERY_THRESHOLD;
    else process.env.PER_MARKET_RECOVERY_THRESHOLD = originalRecovery;
  });

  it("should allow requests when not shedding", async () => {
    const request = mockRequest("/v1/orders");
    const reply = mockReply();

    vi.mocked(lagDetector.getMetrics).mockResolvedValue({
      settlementQueueDepth: 100,
      outboxUnpublishedCount: 0,
      totalLag: 100,
      shedding: false,
      timestamp: Date.now(),
    });

    await admissionControl(request, reply);

    expect(reply.status).not.toHaveBeenCalled();
    expect(reply.send).not.toHaveBeenCalled();
  });

  it("should reject requests with 503 when shedding", async () => {
    const request = mockRequest("/v1/orders");
    const reply = mockReply();

    vi.mocked(lagDetector.getMetrics).mockResolvedValue({
      settlementQueueDepth: 2000,
      outboxUnpublishedCount: 500,
      totalLag: 2250,
      shedding: true,
      timestamp: Date.now(),
    });

    await admissionControl(request, reply);

    expect(reply.status).toHaveBeenCalledWith(503);
    expect(reply.header).toHaveBeenCalledWith("Retry-After", "30");
    expect(reply.send).toHaveBeenCalledWith(
      expect.objectContaining({
        error: "matching_backpressured",
        retryAfterSeconds: 30,
      })
    );
  });

  it("should skip admission control for cancellations", async () => {
    const request = mockRequest("/v1/orders/123/cancel", "DELETE");
    const reply = mockReply();

    vi.mocked(lagDetector.getMetrics).mockResolvedValue({
      settlementQueueDepth: 2000,
      outboxUnpublishedCount: 500,
      totalLag: 2250,
      shedding: true,
      timestamp: Date.now(),
    });

    await admissionControl(request, reply);

    // Should NOT reject
    expect(reply.status).not.toHaveBeenCalled();
  });

  it("should skip admission control for POST cancel", async () => {
    const request = mockRequest("/v1/orders/123/cancel", "POST");
    const reply = mockReply();

    vi.mocked(lagDetector.getMetrics).mockResolvedValue({
      settlementQueueDepth: 2000,
      outboxUnpublishedCount: 500,
      totalLag: 2250,
      shedding: true,
      timestamp: Date.now(),
    });

    await admissionControl(request, reply);

    // Should NOT reject
    expect(reply.status).not.toHaveBeenCalled();
  });

  it("should skip admission control for admin operations", async () => {
    const request = mockRequest("/admin/markets/123/status", "PATCH");
    const reply = mockReply();

    vi.mocked(lagDetector.getMetrics).mockResolvedValue({
      settlementQueueDepth: 2000,
      outboxUnpublishedCount: 500,
      totalLag: 2250,
      shedding: true,
      timestamp: Date.now(),
    });

    await admissionControl(request, reply);

    // Should NOT reject
    expect(reply.status).not.toHaveBeenCalled();
  });

  it("should include lag details in rejection response", async () => {
    const request = mockRequest("/v1/orders");
    const reply = mockReply();

    vi.mocked(lagDetector.getMetrics).mockResolvedValue({
      settlementQueueDepth: 1500,
      outboxUnpublishedCount: 300,
      totalLag: 1650,
      shedding: true,
      timestamp: Date.now(),
    });

    await admissionControl(request, reply);

    expect(reply.send).toHaveBeenCalledWith(
      expect.objectContaining({
        error: "matching_backpressured",
        details: {
          settlementQueueDepth: 1500,
          outboxUnpublishedCount: 300,
          totalLag: 1650,
        },
      })
    );
  });

  it("sheds only requests targeting a per-market shed market (issue #967)", async () => {
    process.env.PER_MARKET_SHED_THRESHOLD = "500";
    process.env.PER_MARKET_RECOVERY_THRESHOLD = "250";
    // Activate shedding for market-bad only.
    updateMarketShedState("market-bad", 600);

    vi.mocked(lagDetector.getMetrics).mockResolvedValue({
      settlementQueueDepth: 0,
      outboxUnpublishedCount: 0,
      totalLag: 0,
      shedding: false,
      timestamp: Date.now(),
    });

    const shedReply = mockReply();
    await admissionControl(
      mockRequest("/v1/orders", "POST", { body: { marketId: "market-bad" } }),
      shedReply
    );

    expect(shedReply.status).toHaveBeenCalledWith(503);
    expect(shedReply.send).toHaveBeenCalledWith(
      expect.objectContaining({
        error: "market_backpressured",
        details: { marketId: "market-bad" },
        retryAfterSeconds: 30,
      })
    );

    // A different market is not shed (global probe allows).
    const okReply = mockReply();
    await admissionControl(
      mockRequest("/v1/orders", "POST", { body: { marketId: "market-ok" } }),
      okReply
    );
    expect(okReply.status).not.toHaveBeenCalled();
    expect(okReply.send).not.toHaveBeenCalled();
  });

  it("fails closed (sheds traffic) when lag probe errors in production", async () => {
    process.env.NODE_ENV = "production";
    const request = mockRequest("/v1/orders");
    const reply = mockReply();

    vi.mocked(lagDetector.getMetrics).mockRejectedValue(
      new Error("db unavailable")
    );

    await admissionControl(request, reply);

    expect(reply.status).toHaveBeenCalledWith(503);
    expect(reply.header).toHaveBeenCalledWith("Retry-After", "30");
    expect(reply.send).toHaveBeenCalledWith(
      expect.objectContaining({
        error: "lag_detector_probe_failed",
        retryAfterSeconds: 30,
      })
    );
  });

  describe("updateMarketShedState", () => {
    beforeEach(() => {
      process.env.PER_MARKET_SHED_THRESHOLD = "500";
      process.env.PER_MARKET_RECOVERY_THRESHOLD = "250";
      vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.spyOn(console, "info").mockImplementation(() => {});
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("adds a market to the shed registry once lag reaches the shed threshold", () => {
      updateMarketShedState("market-a", 499);
      expect(getShedMarkets().has("market-a")).toBe(false);

      updateMarketShedState("market-a", 500);
      expect(getShedMarkets().has("market-a")).toBe(true);
    });

    it("keeps a shed market shed until lag drops to the recovery threshold", () => {
      updateMarketShedState("market-a", 600);
      updateMarketShedState("market-a", 251);
      expect(getShedMarkets().has("market-a")).toBe(true);

      updateMarketShedState("market-a", 250);
      expect(getShedMarkets().has("market-a")).toBe(false);
    });

    it("tracks markets independently", () => {
      updateMarketShedState("market-a", 600);
      updateMarketShedState("market-b", 10);

      expect(Array.from(getShedMarkets())).toEqual(["market-a"]);
    });

    it("is read by the middleware: shed markets get 503, recovered markets pass", async () => {
      vi.mocked(lagDetector.getMetrics).mockResolvedValue({
        settlementQueueDepth: 0,
        outboxUnpublishedCount: 0,
        totalLag: 0,
        shedding: false,
        timestamp: Date.now(),
      });
      const req = () =>
        mockRequest("/v1/orders", "POST", { body: { marketId: "market-a" } });

      updateMarketShedState("market-a", 600);
      const shedReply = mockReply();
      await admissionControl(req(), shedReply);
      expect(shedReply.status).toHaveBeenCalledWith(503);

      updateMarketShedState("market-a", 100);
      const okReply = mockReply();
      await admissionControl(req(), okReply);
      expect(okReply.status).not.toHaveBeenCalled();
    });
  });
});
