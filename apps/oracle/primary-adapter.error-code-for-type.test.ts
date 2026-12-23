/**
 * Pins the documented behavior of `errorCodeForType`: map a legacy error
 * type to its stable error code, for consumers migrating from `type` to `code`.
 */
import { describe, expect, it } from "vitest";
import { PrimaryProviderError, errorCodeForType } from "./primary-adapter.js";
import type { PrimaryProviderErrorType } from "./primary-adapter.js";

describe("errorCodeForType", () => {
  it.each([
    ["AUTHENTICATION", "PRIMARY_AUTH_FAILED"],
    ["NOT_FOUND", "PRIMARY_NOT_FOUND"],
    ["RATE_LIMIT", "PRIMARY_RATE_LIMITED"],
    ["TIMEOUT", "PRIMARY_TIMEOUT"],
    ["UPSTREAM", "PRIMARY_UPSTREAM_ERROR"],
    ["INVALID_RESPONSE", "PRIMARY_INVALID_RESPONSE"],
  ] as const)("maps legacy type %s to code %s", (type, code) => {
    expect(errorCodeForType(type)).toBe(code);
  });

  it("is consistent with the legacy type exposed on PrimaryProviderError", () => {
    const err = new PrimaryProviderError("PRIMARY_RATE_LIMITED", "boom");
    expect(errorCodeForType(err.type)).toBe(err.code);
  });

  it("returns undefined for an unknown legacy type", () => {
    expect(
      errorCodeForType("NOPE" as unknown as PrimaryProviderErrorType)
    ).toBeUndefined();
  });
});
