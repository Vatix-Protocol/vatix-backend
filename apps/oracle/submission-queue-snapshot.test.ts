/**
 * Locks the documented behavior of the `countBy` grouping inside
 * `SubmissionQueue.getSnapshot` (#1651): the snapshot is grouped by status
 * and includes quarantined items so operators can size DLQ/replay work.
 * `countBy` is a closure local to `getSnapshot`, so it is exercised through
 * that public method.
 */

import { describe, it, expect, vi } from "vitest";
import type { ILogger } from "../../packages/shared/src/logger.js";
import {
  SubmissionQueue,
  type SubmissionQueueItem,
} from "./submission-queue.js";

function makeLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn().mockReturnThis(),
  } as unknown as ILogger;
}

function makeItem(id: string): SubmissionQueueItem {
  return {
    id,
    request: {
      marketId: `market-${id}`,
      oracleAddress: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    },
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
  };
}

describe("SubmissionQueue snapshot countBy (#1651)", () => {
  it("is all zeros for an empty queue", () => {
    const snapshot = new SubmissionQueue(makeLogger()).getSnapshot();
    expect(snapshot).toMatchObject({
      pending: 0,
      submitted: 0,
      failed: 0,
      quarantined: 0,
    });
    expect(snapshot.items).toEqual([]);
  });

  it("groups items by status, counting quarantined items separately", () => {
    const queue = new SubmissionQueue(makeLogger(), {
      maxAttemptsBeforeQuarantine: 2,
    });
    for (const id of ["p1", "p2", "s1", "f1", "q1", "q2"]) {
      queue.enqueue(makeItem(id));
    }
    queue.recordSuccess("s1");
    queue.recordFailure("f1", "boom");
    queue.quarantine("q1", "operator");
    queue.recordFailure("q2", "boom");
    queue.recordFailure("q2", "boom"); // hits the threshold -> quarantined

    const snapshot = queue.getSnapshot();
    expect(snapshot.pending).toBe(2);
    expect(snapshot.submitted).toBe(1);
    expect(snapshot.failed).toBe(1);
    expect(snapshot.quarantined).toBe(2);
    // Quarantined items stay visible in the snapshot for DLQ sizing.
    expect(
      snapshot.items.filter((i) => i.status === "quarantined").map((i) => i.id)
    ).toEqual(["q1", "q2"]);
    expect(
      snapshot.pending +
        snapshot.submitted +
        snapshot.failed +
        snapshot.quarantined
    ).toBe(snapshot.items.length);
  });

  it("returns a copy of the items so callers cannot mutate the queue", () => {
    const queue = new SubmissionQueue(makeLogger());
    queue.enqueue(makeItem("p1"));
    const snapshot = queue.getSnapshot();
    snapshot.items.length = 0;
    expect(queue.getSnapshot().pending).toBe(1);
    expect(queue.getSnapshot().items).toHaveLength(1);
  });
});
