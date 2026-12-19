/**
 * buildSubmissionIdempotencyKey (#1649): the key is a pure function of
 * (marketId, oracleAddress, resolvedAt normalised to UTC ISO-8601) and
 * rejects missing / unparseable components.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  buildSubmissionIdempotencyKey,
  SubmissionQueueValidationError,
} from "./submission-queue.js";

const ORACLE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OTHER_ORACLE = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const base = {
  marketId: "market-1",
  oracleAddress: ORACLE,
  resolvedAt: "2025-01-01T00:00:00.000Z",
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("buildSubmissionIdempotencyKey", () => {
  it("composes marketId, oracleAddress and UTC ISO resolvedAt", () => {
    expect(buildSubmissionIdempotencyKey(base)).toBe(
      `market-1:${ORACLE}:2025-01-01T00:00:00.000Z`
    );
  });

  it("does not depend on wall-clock time or randomness", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2020-01-01T00:00:00Z"));
    const first = buildSubmissionIdempotencyKey(base);
    vi.setSystemTime(new Date("2030-06-15T12:34:56Z"));
    vi.spyOn(Math, "random").mockReturnValue(0.987654321);
    expect(buildSubmissionIdempotencyKey(base)).toBe(first);
  });

  it("collapses equivalent resolvedAt spellings to one key", () => {
    const utc = buildSubmissionIdempotencyKey(base);
    expect(
      buildSubmissionIdempotencyKey({
        ...base,
        resolvedAt: "2025-01-01T02:00:00+02:00",
      })
    ).toBe(utc);
    expect(
      buildSubmissionIdempotencyKey({ ...base, resolvedAt: "2025-01-01T00:00:00Z" })
    ).toBe(utc);
  });

  it("differs per market, per oracle and per resolution instant", () => {
    const key = buildSubmissionIdempotencyKey(base);
    expect(buildSubmissionIdempotencyKey({ ...base, marketId: "market-2" })).not.toBe(key);
    expect(
      buildSubmissionIdempotencyKey({ ...base, oracleAddress: OTHER_ORACLE })
    ).not.toBe(key);
    expect(
      buildSubmissionIdempotencyKey({ ...base, resolvedAt: "2025-01-01T00:00:01.000Z" })
    ).not.toBe(key);
  });

  it.each([
    ["missing marketId", { ...base, marketId: "" }],
    ["missing oracleAddress", { ...base, oracleAddress: "" }],
    ["unparseable resolvedAt", { ...base, resolvedAt: "not-a-date" }],
    ["empty resolvedAt", { ...base, resolvedAt: "" }],
  ])("throws SubmissionQueueValidationError on %s", (_label, input) => {
    expect(() => buildSubmissionIdempotencyKey(input)).toThrow(
      SubmissionQueueValidationError
    );
  });

  it("throws SubmissionQueueValidationError on undefined input", () => {
    expect(() =>
      buildSubmissionIdempotencyKey(undefined as unknown as typeof base)
    ).toThrow(SubmissionQueueValidationError);
  });
});
