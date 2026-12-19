import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  workerCtor: vi.fn(),
  handlers: {} as Record<string, (...args: unknown[]) => void>,
  stalledInc: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("dotenv/config", () => ({}));
vi.mock("bullmq", () => ({
  Worker: class {
    constructor(...args: unknown[]) {
      h.workerCtor(...args);
    }
    on(event: string, fn: (...args: unknown[]) => void) {
      h.handlers[event] = fn;
      return this;
    }
    close = vi.fn();
  },
}));
vi.mock("../../../../src/services/redis.js", () => ({ redis: { disconnect: vi.fn() } }));
vi.mock("../../../indexer/src/logger.js", () => ({ createLogger: () => h.logger }));
vi.mock("../../../../src/services/prisma.js", () => ({ disconnectPrisma: vi.fn() }));
vi.mock("./settlement-worker.js", () => ({
  SettlementWorker: class {
    process = vi.fn();
  },
}));
vi.mock("../../../packages/shared/src/queue-config.js", () => ({
  redisConnectionFromEnv: () => ({}),
  settlementQueueName: () => "settlement-test",
}));
vi.mock("../../../../src/services/metrics.js", () => ({
  settlementJobStalledTotal: { inc: h.stalledInc },
}));

describe("bootstrap — stalled-job reclaim bound (MAX_STALLED_COUNT)", () => {
  beforeAll(async () => {
    vi.spyOn(process, "on").mockImplementation(() => process);
    await import("./bullmq-consumer.js");
    await vi.waitFor(() => expect(h.workerCtor).toHaveBeenCalledTimes(1));
  });

  function workerOptions(): Record<string, unknown> {
    return h.workerCtor.mock.calls[0][2] as Record<string, unknown>;
  }

  it("allows a job to be reclaimed as stalled exactly once (maxStalledCount = 1)", () => {
    expect(workerOptions().maxStalledCount).toBe(1);
  });

  it("does not let a job be recycled forever (maxStalledCount is never 0/unbounded or > 1)", () => {
    const n = workerOptions().maxStalledCount as number;
    expect(Number.isInteger(n)).toBe(true);
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(1);
  });

  it("keeps the stall lock longer than the per-job processing timeout so live jobs are not reclaimed", () => {
    expect(workerOptions().lockDuration as number).toBeGreaterThan(30_000);
  });

  it("surfaces a stall (the single reclaim) as a metric", () => {
    h.handlers.stalled?.("job-1");
    expect(h.stalledInc).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("stalled"),
      expect.objectContaining({ jobId: "job-1" })
    );
  });

  it("routes a second stall (BullMQ 'failed') onto the normal failure path with an error log", () => {
    h.handlers.failed?.({ id: "job-1", attemptsMade: 1 }, new Error("job stalled more than allowable limit"));
    expect(h.logger.error).toHaveBeenCalledWith(
      "Settlement job failed",
      expect.objectContaining({ jobId: "job-1", error: "job stalled more than allowable limit" })
    );
  });
});
