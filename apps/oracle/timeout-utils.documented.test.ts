/**
 * Pins formatDuration to its documented behavior:
 * "Format duration for logging/metrics."
 */

import { describe, it, expect } from "vitest";
import { formatDuration } from "./timeout-utils.js";

describe("formatDuration (documented behavior)", () => {
  it("formats durations under one second as whole milliseconds", () => {
    expect(formatDuration(0)).toBe("0ms");
    expect(formatDuration(250)).toBe("250ms");
    expect(formatDuration(999)).toBe("999ms");
  });

  it("rounds fractional milliseconds to whole numbers", () => {
    expect(formatDuration(12.4)).toBe("12ms");
    expect(formatDuration(12.6)).toBe("13ms");
  });

  it("switches to seconds with two decimals at exactly 1000ms", () => {
    expect(formatDuration(1000)).toBe("1.00s");
    expect(formatDuration(1234)).toBe("1.23s");
    expect(formatDuration(60000)).toBe("60.00s");
  });

  it("returns a string suffixed with the unit", () => {
    expect(formatDuration(5)).toMatch(/^\d+ms$/);
    expect(formatDuration(5000)).toMatch(/^\d+\.\d{2}s$/);
  });
});
