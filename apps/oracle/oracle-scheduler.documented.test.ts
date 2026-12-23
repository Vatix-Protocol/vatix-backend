/**
 * Pins the documented behavior of `getOraclePollIntervalMs` in
 * `oracle-scheduler.ts` (#1710). Each case maps to a line in the function's
 * doc comment; removing that behavior must fail a test here.
 */
import { describe, it, expect, afterEach } from "vitest";
import {
  getOraclePollIntervalMs,
  MIN_POLL_INTERVAL_MS,
  MAX_POLL_INTERVAL_MS,
  DEFAULT_POLL_INTERVAL_MS,
} from "./oracle-scheduler.js";

const ENV_KEY = "ORACLE_POLL_INTERVAL_MS";

describe("getOraclePollIntervalMs documented behavior (#1710)", () => {
  const original = process.env[ENV_KEY];

  afterEach(() => {
    if (original === undefined) {
      delete process.env[ENV_KEY];
    } else {
      process.env[ENV_KEY] = original;
    }
  });

  it("returns the recommended default when ORACLE_POLL_INTERVAL_MS is unset", () => {
    delete process.env[ENV_KEY];
    expect(getOraclePollIntervalMs()).toBe(DEFAULT_POLL_INTERVAL_MS);
    expect(DEFAULT_POLL_INTERVAL_MS).toBe(30_000);
  });

  it("returns the recommended default when ORACLE_POLL_INTERVAL_MS is empty", () => {
    process.env[ENV_KEY] = "";
    expect(getOraclePollIntervalMs()).toBe(DEFAULT_POLL_INTERVAL_MS);
  });

  it("reads a valid positive integer from the environment", () => {
    process.env[ENV_KEY] = "15000";
    expect(getOraclePollIntervalMs()).toBe(15_000);
  });

  it("accepts the lower and upper safety bounds inclusively", () => {
    process.env[ENV_KEY] = String(MIN_POLL_INTERVAL_MS);
    expect(getOraclePollIntervalMs()).toBe(MIN_POLL_INTERVAL_MS);

    process.env[ENV_KEY] = String(MAX_POLL_INTERVAL_MS);
    expect(getOraclePollIntervalMs()).toBe(MAX_POLL_INTERVAL_MS);
  });

  it.each([
    ["a non-numeric string", "not-a-number"],
    ["a fractional value", "1.5"],
    ["zero", "0"],
    ["a negative value", "-1000"],
  ])("throws a positive-integer error for %s", (_label, value) => {
    process.env[ENV_KEY] = value;
    expect(() => getOraclePollIntervalMs()).toThrow(
      /ORACLE_POLL_INTERVAL_MS must be a positive integer/
    );
  });

  it("throws the lower safety bound error when below the minimum", () => {
    process.env[ENV_KEY] = String(MIN_POLL_INTERVAL_MS - 1);
    expect(() => getOraclePollIntervalMs()).toThrow(
      /lower safety bound/
    );
  });

  it("throws the upper safety bound error when above the maximum", () => {
    process.env[ENV_KEY] = String(MAX_POLL_INTERVAL_MS + 1);
    expect(() => getOraclePollIntervalMs()).toThrow(
      /upper safety bound/
    );
  });
});
