import { describe, it, expect } from "vitest";
import {
  isClientSafeErrorMessage,
  ValidationError,
  NotFoundError,
  UnauthorizedError,
  ForbiddenError,
  MatchingUnavailableError,
  ServiceUnavailableError,
} from "./errors.js";

describe("isClientSafeErrorMessage", () => {
  it("returns true for API-authored AppError subclasses (safe to expose)", () => {
    // Only AppError subclasses authored by the API layer qualify.
    expect(isClientSafeErrorMessage(new ValidationError("bad input"))).toBe(
      true
    );
    expect(isClientSafeErrorMessage(new NotFoundError("missing"))).toBe(true);
    expect(isClientSafeErrorMessage(new UnauthorizedError())).toBe(true);
    expect(isClientSafeErrorMessage(new ForbiddenError())).toBe(true);
    expect(
      isClientSafeErrorMessage(
        new MatchingUnavailableError("no leader lease")
      )
    ).toBe(true);
    expect(
      isClientSafeErrorMessage(new ServiceUnavailableError("try later"))
    ).toBe(true);
  });

  it("returns false for arbitrary upstream errors that must not leak", () => {
    // Arbitrary upstream errors (Prisma, Stellar SDK, etc.) must not leak.
    expect(
      isClientSafeErrorMessage(
        new Error('prisma: relation "users" does not exist')
      )
    ).toBe(false);
    expect(isClientSafeErrorMessage({ message: "stellar sdk timeout" })).toBe(
      false
    );
    expect(isClientSafeErrorMessage("raw upstream failure")).toBe(false);
    expect(isClientSafeErrorMessage(null)).toBe(false);
  });
});
