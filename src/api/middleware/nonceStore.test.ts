import { describe, it, expect, beforeEach, vi } from "vitest";

// In-memory stand-in for the shared Redis instance every API replica talks to.
const { store } = vi.hoisted(() => ({ store: new Map<string, number>() }));

vi.mock("../../services/redis.js", () => ({
  redis: {
    set: vi.fn(async (key: string, _value: string, ttl?: number) => {
      store.set(key, Date.now() + (ttl ?? 0) * 1000);
    }),
    delIfExists: vi.fn(async (key: string) => {
      const expiresAt = store.get(key);
      if (expiresAt === undefined) return false;
      store.delete(key);
      return expiresAt > Date.now();
    }),
  },
}));

import { redis } from "../../services/redis.js";
import { issueChallenge, consumeNonce } from "./nonceStore.js";

const ADDRESS = "GADDRESS";

describe("nonceStore", () => {
  beforeEach(() => {
    store.clear();
    vi.useRealTimers();
    delete process.env.CHALLENGE_TTL_SECONDS;
  });

  it("issues a unique nonce with the configured TTL", async () => {
    process.env.CHALLENGE_TTL_SECONDS = "60";
    const first = await issueChallenge(ADDRESS);
    const second = await issueChallenge(ADDRESS);

    expect(first.ttlSeconds).toBe(60);
    expect(first.nonce).not.toBe(second.nonce);
    expect(first.expiresAt).toBeGreaterThan(Date.now());
  });

  it("stores the issued nonce in shared Redis with the TTL, keyed by address", async () => {
    process.env.CHALLENGE_TTL_SECONDS = "45";
    vi.mocked(redis.set).mockClear();
    const before = Date.now();
    const challenge = await issueChallenge(ADDRESS);

    expect(redis.set).toHaveBeenCalledTimes(1);
    expect(redis.set).toHaveBeenCalledWith(
      `auth:nonce:${ADDRESS}:${challenge.nonce}`,
      "1",
      45
    );
    expect(challenge.ttlSeconds).toBe(45);
    expect(challenge.expiresAt).toBeGreaterThanOrEqual(before + 45_000);
    expect(challenge.expiresAt).toBeLessThanOrEqual(Date.now() + 45_000);
  });

  it("falls back to the default TTL when CHALLENGE_TTL_SECONDS is invalid", async () => {
    process.env.CHALLENGE_TTL_SECONDS = "-5";
    const challenge = await issueChallenge(ADDRESS);

    expect(challenge.ttlSeconds).toBe(120);
  });

  it("issues a challenge that is consumable once and then gone", async () => {
    const { nonce } = await issueChallenge(ADDRESS);

    expect(store.size).toBe(1);
    await expect(consumeNonce(ADDRESS, nonce)).resolves.toBe(true);
    expect(store.size).toBe(0);
  });

  it("consumes a nonce exactly once — a replay against a second replica fails", async () => {
    const { nonce } = await issueChallenge(ADDRESS);

    await expect(consumeNonce(ADDRESS, nonce)).resolves.toBe(true);
    await expect(consumeNonce(ADDRESS, nonce)).resolves.toBe(false);
  });

  it("rejects a nonce issued for a different address", async () => {
    const { nonce } = await issueChallenge(ADDRESS);

    await expect(consumeNonce("GOTHER", nonce)).resolves.toBe(false);
  });

  it("rejects an unknown nonce", async () => {
    await expect(consumeNonce(ADDRESS, "never-issued")).resolves.toBe(false);
  });

  it("fails closed past the expiry boundary", async () => {
    process.env.CHALLENGE_TTL_SECONDS = "1";
    const { nonce } = await issueChallenge(ADDRESS);

    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 1_001);

    await expect(consumeNonce(ADDRESS, nonce)).resolves.toBe(false);
  });

  it("consumes through one atomic delIfExists call on the namespaced key, never a check-then-delete", async () => {
    const { nonce } = await issueChallenge(ADDRESS);
    vi.mocked(redis.delIfExists).mockClear();

    await consumeNonce(ADDRESS, nonce);

    expect(redis.delIfExists).toHaveBeenCalledTimes(1);
    expect(redis.delIfExists).toHaveBeenCalledWith(
      `auth:nonce:${ADDRESS}:${nonce}`
    );
  });

  describe("loadTtlSeconds (via issueChallenge)", () => {
    it("defaults to 120 seconds when CHALLENGE_TTL_SECONDS is unset", async () => {
      const { ttlSeconds } = await issueChallenge(ADDRESS);
      expect(ttlSeconds).toBe(120);
    });

    it("honours a valid CHALLENGE_TTL_SECONDS override", async () => {
      process.env.CHALLENGE_TTL_SECONDS = "45";
      const { ttlSeconds } = await issueChallenge(ADDRESS);
      expect(ttlSeconds).toBe(45);
    });

    it.each(["abc", "", "0", "-5", "1.5", "NaN"])(
      "falls back to 120 for invalid value %j",
      async (raw) => {
        process.env.CHALLENGE_TTL_SECONDS = raw;
        const { ttlSeconds } = await issueChallenge(ADDRESS);
        expect(ttlSeconds).toBe(120);
      }
    );
  });

  it("yields a single winner for a concurrent double-submit", async () => {
    const { nonce } = await issueChallenge(ADDRESS);

    const results = await Promise.all([
      consumeNonce(ADDRESS, nonce),
      consumeNonce(ADDRESS, nonce),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
  });
});
