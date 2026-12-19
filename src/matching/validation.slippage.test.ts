/**
 * validateMaxSlippagePct (#1665): optional, numeric, 0–100 % inclusive on
 * both ends; only folded into limit-price checks when a limitPrice exists.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("../services/prisma.js", () => ({
  getPrismaClient: () => ({ market: { findUnique: vi.fn() } }),
}));

import { validateMaxSlippagePct } from "./validation.js";

describe("validateMaxSlippagePct", () => {
  it("accepts an omitted value (undefined / null)", () => {
    expect(validateMaxSlippagePct(undefined)).toBeNull();
    expect(validateMaxSlippagePct(null)).toBeNull();
  });

  it("is inclusive on both ends of 0–100", () => {
    expect(validateMaxSlippagePct(0)).toBeNull();
    expect(validateMaxSlippagePct(100)).toBeNull();
    expect(validateMaxSlippagePct(2.5)).toBeNull();
  });

  it("rejects values just outside the range", () => {
    expect(validateMaxSlippagePct(-0.0001)).toBe(
      "maxSlippagePct must be between 0 and 100"
    );
    expect(validateMaxSlippagePct(100.0001)).toBe(
      "maxSlippagePct must be between 0 and 100"
    );
    expect(validateMaxSlippagePct(Infinity)).toBe(
      "maxSlippagePct must be between 0 and 100"
    );
  });

  it("rejects non-numbers and NaN", () => {
    for (const bad of ["5", NaN, true, {}, []]) {
      expect(validateMaxSlippagePct(bad)).toBe("maxSlippagePct must be a number");
    }
  });
});
