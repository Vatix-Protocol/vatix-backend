import { describe, it, expect } from "vitest";
import { computeEffectiveWorstPrice, MAX_SLIPPAGE } from "./validation.js";

/**
 * Locks the documented contract of `computeEffectiveWorstPrice`:
 *  - no limitPrice → null (uncapped market order)
 *  - BUY cap   = limitPrice * (1 + maxSlippagePct / 100)
 *  - SELL floor = limitPrice * (1 - maxSlippagePct / 100)
 *  - limitPrice without maxSlippagePct falls back to MAX_SLIPPAGE
 *  - result is clamped into [0, 1]
 */
describe("computeEffectiveWorstPrice (documented contract)", () => {
  it("returns null when neither bound is supplied", () => {
    expect(computeEffectiveWorstPrice("BUY")).toBeNull();
    expect(computeEffectiveWorstPrice("SELL", null, null)).toBeNull();
  });

  it("returns null without a limitPrice even if a slippage is given", () => {
    expect(computeEffectiveWorstPrice("SELL", undefined, 10)).toBeNull();
  });

  it("computes the BUY cap as limitPrice * (1 + pct/100)", () => {
    expect(computeEffectiveWorstPrice("BUY", 0.4, 25)).toBeCloseTo(0.5, 12);
    expect(computeEffectiveWorstPrice("BUY", 0.6, 0)).toBeCloseTo(0.6, 12);
  });

  it("computes the SELL floor as limitPrice * (1 - pct/100)", () => {
    expect(computeEffectiveWorstPrice("SELL", 0.4, 25)).toBeCloseTo(0.3, 12);
    expect(computeEffectiveWorstPrice("SELL", 0.6, 0)).toBeCloseTo(0.6, 12);
  });

  it("falls back to MAX_SLIPPAGE when maxSlippagePct is omitted", () => {
    expect(computeEffectiveWorstPrice("BUY", 0.2)).toBeCloseTo(
      0.2 * (1 + MAX_SLIPPAGE),
      12
    );
    expect(computeEffectiveWorstPrice("SELL", 0.2, null)).toBeCloseTo(
      0.2 * (1 - MAX_SLIPPAGE),
      12
    );
  });

  it("clamps results into the valid price range", () => {
    expect(computeEffectiveWorstPrice("BUY", 0.9, 50)).toBe(1);
    expect(computeEffectiveWorstPrice("SELL", 0.3, 100)).toBe(0);
    const v = computeEffectiveWorstPrice("BUY", 0.95, 100)!;
    expect(v).toBeLessThanOrEqual(1);
    expect(v).toBeGreaterThanOrEqual(0);
  });
});
