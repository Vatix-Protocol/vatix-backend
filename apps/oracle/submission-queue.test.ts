import { describe, it, expect } from "vitest";
import {
  validateSubmissionQueueItem,
  SubmissionQueueValidationError,
  SUBMISSION_QUEUE_ERROR_CODES,
} from "./submission-queue.js";

const validItem = {
  id: "market-1:oracle-1:2024-01-01T00:00:00.000Z",
  request: {
    marketId: "market-1",
    oracleAddress: "oracle-1",
  },
  result: {
    outcome: "yes",
    timestamp: "2024-01-01T00:00:00.000Z",
    source: "provider",
  },
  status: "pending",
  enqueuedAt: "2024-01-01T00:00:00.000Z",
  attempts: 0,
};

describe("validateSubmissionQueueItem", () => {
  it("returns the item when it is valid", () => {
    expect(validateSubmissionQueueItem(validItem)).toEqual(validItem);
  });

  it("throws a 400-status error on invalid input", () => {
    expect(() => validateSubmissionQueueItem(null)).toThrow(
      SubmissionQueueValidationError
    );
    try {
      validateSubmissionQueueItem(null);
    } catch (err) {
      expect(err).toBeInstanceOf(SubmissionQueueValidationError);
      expect((err as SubmissionQueueValidationError).statusCode).toBe(400);
      expect((err as SubmissionQueueValidationError).code).toBe(
        SUBMISSION_QUEUE_ERROR_CODES.SUBMISSION_QUEUE_INVALID_ITEM
      );
    }
  });
});
