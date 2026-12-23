/**
 * Pins the documented behaviour of `legacyTypeForCode` (#1701) in
 * `primary-adapter.ts`: the legacy error `type` is derived from the stable
 * error `code`. The function is private, so it is exercised through the
 * public `PrimaryProviderError` constructor, which sets `type` from it.
 */

import { describe, expect, it } from "vitest";
import {
  PrimaryProviderError,
  type PrimaryProviderErrorCode,
  type PrimaryProviderErrorType,
} from "./primary-adapter.js";

const EXPECTED_LEGACY_TYPE: Record<
  PrimaryProviderErrorCode,
  PrimaryProviderErrorType
> = {
  PRIMARY_AUTH_FAILED: "AUTHENTICATION",
  PRIMARY_NOT_FOUND: "NOT_FOUND",
  PRIMARY_RATE_LIMITED: "RATE_LIMIT",
  PRIMARY_TIMEOUT: "TIMEOUT",
  PRIMARY_UPSTREAM_ERROR: "UPSTREAM",
  PRIMARY_INVALID_RESPONSE: "INVALID_RESPONSE",
  PRIMARY_NETWORK_ERROR: "UPSTREAM",
};

describe("PrimaryProviderError legacy type (legacyTypeForCode)", () => {
  it.each(
    Object.entries(EXPECTED_LEGACY_TYPE) as [
      PrimaryProviderErrorCode,
      PrimaryProviderErrorType,
    ][]
  )("derives type %s from code %s", (code, type) => {
    const error = new PrimaryProviderError(code, "boom");

    expect(error.code).toBe(code);
    expect(error.type).toBe(type);
  });

  it("keeps the legacy type stable for the same code across instances", () => {
    const first = new PrimaryProviderError("PRIMARY_TIMEOUT", "a");
    const second = new PrimaryProviderError("PRIMARY_TIMEOUT", "b");

    expect(first.type).toBe("TIMEOUT");
    expect(second.type).toBe(first.type);
  });
});
