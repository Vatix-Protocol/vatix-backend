/**
 * Pins `safeEqual` (private in metricsAuth.ts) to its documented behavior:
 * both inputs are hashed first, so timingSafeEqual always receives
 * equal-length buffers and never throws on mismatched input lengths.
 * Exercised through `authorizeMetricsScrape`, its only caller.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const calls: Array<[Buffer, Buffer]> = [];

vi.mock("node:crypto", async () => {
  const actual =
    await vi.importActual<typeof import("node:crypto")>("node:crypto");
  return {
    ...actual,
    timingSafeEqual: (a: Buffer, b: Buffer) => {
      calls.push([a, b]);
      // Real behavior: throws RangeError on mismatched lengths.
      return actual.timingSafeEqual(a, b);
    },
  };
});

import {
  authorizeMetricsScrape,
  type MetricsScrapePolicy,
} from "./metricsAuth.js";

const POLICY: MetricsScrapePolicy = {
  token: "s3cret-token",
  allowedIps: [],
  requireAuth: true,
};

const scrape = (token: string) =>
  authorizeMetricsScrape({ authorization: `Bearer ${token}` }, POLICY);

describe("safeEqual (via authorizeMetricsScrape)", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it("accepts an identical token", () => {
    expect(scrape("s3cret-token")).toEqual({ allowed: true });
  });

  it("rejects a same-length wrong token", () => {
    expect(scrape("s3cret-tokeX").allowed).toBe(false);
  });

  it.each(["x", "s3cret-token-and-then-some", "a".repeat(10_000)])(
    "rejects a different-length token without throwing (%#)",
    (token) => {
      expect(() => scrape(token)).not.toThrow();
      expect(scrape(token).allowed).toBe(false);
    }
  );

  it("hashes both inputs so timingSafeEqual always gets equal-length digests", () => {
    for (const token of ["x", "s3cret-token", "a".repeat(10_000)]) {
      scrape(token);
    }
    expect(calls).toHaveLength(3);
    for (const [a, b] of calls) {
      expect(a.length).toBe(32);
      expect(b.length).toBe(32);
    }
  });

  it("does not pass raw input to timingSafeEqual", () => {
    scrape("s3cret-token");
    const [a, b] = calls[0];
    expect(a.toString()).not.toBe("s3cret-token");
    expect(b.toString()).not.toBe("s3cret-token");
  });
});
