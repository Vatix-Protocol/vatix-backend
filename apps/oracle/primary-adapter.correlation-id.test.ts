/**
 * Pins the documented behavior of `generateCorrelationId` (#1700):
 * "Uses `crypto.randomUUID` when available, otherwise a non-secret fallback."
 *
 * The function is module-private, so it is exercised through
 * `PrimaryProviderError`, which calls it when no correlation id is supplied.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { PrimaryProviderError } from "./primary-adapter.js";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FALLBACK_RE = /^primary-[0-9a-z]+-[0-9a-z]{1,8}$/;

function newId(): string {
  return new PrimaryProviderError("PRIMARY_TIMEOUT", "boom").correlationId;
}

describe("generateCorrelationId documented behavior (#1700)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses crypto.randomUUID when available", () => {
    const randomUUID = vi
      .fn()
      .mockReturnValue("11111111-2222-4333-8444-555555555555");
    vi.stubGlobal("crypto", { randomUUID });

    expect(newId()).toBe("11111111-2222-4333-8444-555555555555");
    expect(randomUUID).toHaveBeenCalledTimes(1);
  });

  it("returns a real UUID with the platform crypto", () => {
    expect(newId()).toMatch(UUID_RE);
  });

  it("falls back to a non-secret id when crypto is unavailable", () => {
    vi.stubGlobal("crypto", undefined);

    const id = newId();
    expect(id).toMatch(FALLBACK_RE);
    expect(id).not.toMatch(UUID_RE);
  });

  it("falls back when crypto exists but has no randomUUID", () => {
    vi.stubGlobal("crypto", {});

    expect(newId()).toMatch(FALLBACK_RE);
  });

  it("fallback ids are distinct across calls", () => {
    vi.stubGlobal("crypto", undefined);

    const ids = new Set(Array.from({ length: 50 }, () => newId()));
    expect(ids.size).toBe(50);
  });

  it("an explicit correlation id bypasses generation", () => {
    const randomUUID = vi.fn();
    vi.stubGlobal("crypto", { randomUUID });

    const err = new PrimaryProviderError(
      "PRIMARY_TIMEOUT",
      "boom",
      undefined,
      "given"
    );
    expect(err.correlationId).toBe("given");
    expect(randomUUID).not.toHaveBeenCalled();
  });
});
