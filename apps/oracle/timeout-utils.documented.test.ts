/**
 * Pins the documented behavior of `validateTimeout` (#1703): in production an
 * out-of-range timeout throws instead of being silently clamped; outside
 * production it is clamped with a warning. Removing either must fail here.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  validateTimeout,
  TimeoutValidationError,
  MIN_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
} from "./timeout-utils.js";

describe("validateTimeout documented behavior (#1703)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe("in production", () => {
    it("throws TimeoutValidationError below the minimum, without warning or clamping", () => {
      vi.stubEnv("NODE_ENV", "production");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const call = () => validateTimeout(MIN_TIMEOUT_MS - 1);
      expect(call).toThrow(TimeoutValidationError);
      expect(call).toThrow(/below the minimum/);
      expect(warn).not.toHaveBeenCalled();
    });

    it("throws TimeoutValidationError above the maximum, without warning or clamping", () => {
      vi.stubEnv("NODE_ENV", "production");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const call = () => validateTimeout(MAX_TIMEOUT_MS + 1);
      expect(call).toThrow(TimeoutValidationError);
      expect(call).toThrow(/exceeds the maximum/);
      expect(warn).not.toHaveBeenCalled();
    });

    it("accepts the exact bounds", () => {
      vi.stubEnv("NODE_ENV", "production");
      expect(validateTimeout(MIN_TIMEOUT_MS)).toBe(MIN_TIMEOUT_MS);
      expect(validateTimeout(MAX_TIMEOUT_MS)).toBe(MAX_TIMEOUT_MS);
    });
  });

  describe("outside production", () => {
    it("clamps below the minimum and warns", () => {
      vi.stubEnv("NODE_ENV", "development");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      expect(validateTimeout(MIN_TIMEOUT_MS - 1)).toBe(MIN_TIMEOUT_MS);
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it("clamps above the maximum and warns", () => {
      vi.stubEnv("NODE_ENV", "test");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      expect(validateTimeout(MAX_TIMEOUT_MS + 1)).toBe(MAX_TIMEOUT_MS);
      expect(warn).toHaveBeenCalledTimes(1);
    });
  });

  it("throws for invalid values regardless of environment", () => {
    for (const env of ["production", "development"]) {
      vi.stubEnv("NODE_ENV", env);
      expect(() => validateTimeout(NaN)).toThrow(TimeoutValidationError);
      expect(() => validateTimeout("5000")).toThrow(TimeoutValidationError);
    }
  });
});
