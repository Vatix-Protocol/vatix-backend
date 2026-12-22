/**
 * Pins the documented behaviour of `wait` in `retry-utils.ts`:
 * "Wait for a specified duration."
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { wait } from "./retry-utils.js";

describe("wait (documented: waits for a specified duration)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not resolve before the specified duration has elapsed", async () => {
    vi.useFakeTimers();
    let resolved = false;
    const promise = wait(500).then(() => {
      resolved = true;
    });

    await vi.advanceTimersByTimeAsync(499);
    expect(resolved).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await promise;
    expect(resolved).toBe(true);
  });

  it("resolves once the specified duration has elapsed", async () => {
    vi.useFakeTimers();
    const promise = wait(1_000);

    await vi.advanceTimersByTimeAsync(1_000);
    await expect(promise).resolves.toBeUndefined();
  });
});
