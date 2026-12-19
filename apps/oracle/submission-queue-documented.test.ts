/**
 * Pins the documented behaviour of `isSameSubmissionPayload` (#1650) and the
 * `truncateForLog` / idempotency-conflict policy (#1652) in
 * `submission-queue.ts`.
 */

import { describe, it, expect, vi } from "vitest";
import type { ILogger } from "../../packages/shared/src/logger.js";
import {
  SubmissionQueue,
  SubmissionQueueError,
  SUBMISSION_QUEUE_ERROR_CODES,
  isSameSubmissionPayload,
  type SubmissionQueueItem,
} from "./submission-queue.js";

const ORACLE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OTHER_ORACLE = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

function makeLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn().mockReturnThis(),
  } as unknown as ILogger;
}

function makeItem(
  overrides: Partial<SubmissionQueueItem> = {}
): SubmissionQueueItem {
  return {
    id: "market-001:oracle:2026-01-01T00:00:00.000Z",
    request: { marketId: "market-001", oracleAddress: ORACLE },
    result: {
      outcome: true,
      confidence: 0.95,
      confidenceMetadata: { score: 0.95, method: "primary-provider" },
      source: "primary",
      sourceMetadata: { provider: "primary" },
      timestamp: "2026-01-01T00:00:00.000Z",
    },
    status: "pending",
    enqueuedAt: "2026-01-01T00:00:00.000Z",
    attempts: 0,
    ...overrides,
  };
}

describe("isSameSubmissionPayload (#1650)", () => {
  it("is true for a replay of the same resolution payload", () => {
    expect(isSameSubmissionPayload(makeItem(), makeItem())).toBe(true);
  });

  it("ignores mutable queue bookkeeping (status, attempts, timestamps)", () => {
    const a = makeItem();
    const b = makeItem({
      status: "failed",
      attempts: 3,
      enqueuedAt: "2030-06-01T00:00:00.000Z",
      lastAttemptAt: "2030-06-01T00:00:05.000Z",
      lastError: "rpc timeout",
    });
    expect(isSameSubmissionPayload(a, b)).toBe(true);
    expect(isSameSubmissionPayload(b, a)).toBe(true);
  });

  it.each([
    ["marketId", { request: { marketId: "market-002", oracleAddress: ORACLE } }],
    [
      "oracleAddress",
      { request: { marketId: "market-001", oracleAddress: OTHER_ORACLE } },
    ],
    ["outcome", { result: { ...makeItem().result, outcome: false } }],
    [
      "timestamp",
      { result: { ...makeItem().result, timestamp: "2026-01-02T00:00:00.000Z" } },
    ],
    ["source", { result: { ...makeItem().result, source: "fallback" as const } }],
  ])("is false when %s differs", (_field, overrides) => {
    expect(
      isSameSubmissionPayload(
        makeItem(),
        makeItem(overrides as Partial<SubmissionQueueItem>)
      )
    ).toBe(false);
  });
});

describe("truncateForLog / idempotency conflict policy (#1652)", () => {
  it("caps a stored lastError at 512 chars plus an ellipsis", () => {
    const queue = new SubmissionQueue(makeLogger(), {
      maxAttemptsBeforeQuarantine: 10,
    });
    queue.enqueue(makeItem());
    const updated = queue.recordFailure(makeItem().id, "x".repeat(2_000));
    expect(updated.lastError).toBe(`${"x".repeat(512)}…`);
  });

  it("keeps a short lastError verbatim", () => {
    const queue = new SubmissionQueue(makeLogger(), {
      maxAttemptsBeforeQuarantine: 10,
    });
    queue.enqueue(makeItem());
    expect(queue.recordFailure(makeItem().id, "rpc timeout").lastError).toBe(
      "rpc timeout"
    );
  });

  it('defaults to "throw": a conflicting payload raises a non-retryable 409 and leaves the entry untouched', () => {
    const queue = new SubmissionQueue(makeLogger());
    expect(queue.idempotencyConflict).toBe("throw");
    const original = queue.enqueue(makeItem());
    const snapshot = structuredClone(original);

    let caught: unknown;
    try {
      queue.enqueue(
        makeItem({ result: { ...makeItem().result, outcome: false } })
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(SubmissionQueueError);
    const err = caught as SubmissionQueueError;
    expect(err.code).toBe(
      SUBMISSION_QUEUE_ERROR_CODES.SUBMISSION_QUEUE_IDEMPOTENCY_CONFLICT
    );
    expect(err.statusCode).toBe(409);
    expect(err.retryable).toBe(false);
    expect(queue.get(original.id)).toEqual(snapshot);
  });

  it('"return-existing" logs the conflict and returns the existing entry', () => {
    const logger = makeLogger();
    const queue = new SubmissionQueue(logger, {
      idempotencyConflict: "return-existing",
    });
    const original = queue.enqueue(makeItem());

    const returned = queue.enqueue(
      makeItem({ result: { ...makeItem().result, outcome: false } })
    );

    expect(returned).toBe(original);
    expect(returned.result.outcome).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith(
      "Oracle submission idempotency conflict",
      expect.objectContaining({
        code: SUBMISSION_QUEUE_ERROR_CODES.SUBMISSION_QUEUE_IDEMPOTENCY_CONFLICT,
      })
    );
  });
});
