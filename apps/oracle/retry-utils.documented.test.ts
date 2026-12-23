/**
 * Pins the documented behavior of `isRetryableError`: it classifies an error
 * as retryable (transient) unless it is a non-transient client failure
 * (4xx / bad request / invalid), as stated in the module header and the
 * function's inline comments.
 */
import { describe, it, expect } from "vitest";
import { isRetryableError } from "./retry-utils.js";

describe("isRetryableError (documented behavior)", () => {
  it("treats transient failures as retryable", () => {
    expect(isRetryableError(new Error("Network timeout"))).toBe(true);
    expect(isRetryableError(new Error("ECONNRESET"))).toBe(true);
    expect(isRetryableError(new Error("HTTP 500 Internal Server Error"))).toBe(
      true
    );
    expect(isRetryableError(new Error("HTTP 503 Service Unavailable"))).toBe(
      true
    );
  });

  it("treats non-Error values as retryable", () => {
    expect(isRetryableError("Something went wrong")).toBe(true);
    expect(isRetryableError(undefined)).toBe(true);
  });

  it("treats 4xx client errors as non-retryable (failure path)", () => {
    expect(isRetryableError(new Error("HTTP 400 Bad Request"))).toBe(false);
    expect(isRetryableError(new Error("HTTP 401 Unauthorized"))).toBe(false);
    expect(isRetryableError(new Error("HTTP 403 Forbidden"))).toBe(false);
    expect(isRetryableError(new Error("HTTP 404 Not Found"))).toBe(false);
  });

  it("matches client-error markers case-insensitively", () => {
    expect(isRetryableError(new Error("BAD REQUEST"))).toBe(false);
    expect(isRetryableError(new Error("Invalid configuration"))).toBe(false);
  });
});
