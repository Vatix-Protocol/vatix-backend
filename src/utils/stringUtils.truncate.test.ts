import { describe, it, expect } from "vitest";
import { truncate } from "./stringUtils.js";

/**
 * Locks the documented contract of `truncate`: the result never exceeds
 * `maxLen`, ends with the ellipsis when truncated, normalises `maxLen` via
 * `Math.floor` (non-finite → 0), and never throws.
 */
describe("truncate (documented contract)", () => {
  it("matches the documented examples", () => {
    expect(truncate("Hello, world!", 8)).toBe("Hello, …");
    expect(truncate("Hello, world!", 8, "...")).toBe("Hello...");
    expect(truncate("Hi", 10)).toBe("Hi");
  });

  it("returns the string unchanged when it fits within maxLen", () => {
    expect(truncate("Hello", 5)).toBe("Hello");
  });

  it("ends with the ellipsis and never exceeds maxLen when truncating", () => {
    for (const maxLen of [2, 3, 5, 8, 12]) {
      const out = truncate("The quick brown fox jumps", maxLen);
      expect(out.length).toBeLessThanOrEqual(maxLen);
      expect(out.endsWith("…")).toBe(true);
    }
    const custom = truncate("The quick brown fox jumps", 10, "...");
    expect(custom).toHaveLength(10);
    expect(custom.endsWith("...")).toBe(true);
  });

  it("floors a fractional maxLen", () => {
    expect(truncate("Hello, world!", 8.9)).toBe("Hello, …");
  });

  it("treats non-finite maxLen as 0", () => {
    expect(truncate("Hello", NaN)).toBe("");
    expect(truncate("Hello", Infinity)).toBe("");
    expect(truncate("Hello", -Infinity)).toBe("");
  });

  it("returns the ellipsis sliced to the limit when limit <= ellipsis length", () => {
    expect(truncate("Hello", 1)).toBe("…");
    expect(truncate("Hello", 2, "...")).toBe("..");
    expect(truncate("Hello", 3, "...")).toBe("...");
  });

  it("never throws on edge inputs", () => {
    expect(() => truncate("", 0)).not.toThrow();
    expect(() => truncate("Hello", NaN, "...")).not.toThrow();
    expect(() => truncate("Hello", 2, "")).not.toThrow();
  });
});
