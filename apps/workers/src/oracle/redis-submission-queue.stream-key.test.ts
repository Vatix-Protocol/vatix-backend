/**
 * buildStreamKey contract tests
 *
 * Pins the documented behavior of `buildStreamKey` in
 * `redis-submission-queue.ts`: the stream key is built from REDIS_KEY_PREFIX
 * (default "vatix:"), read once at construction time, so the prefix stays
 * consistent for the lifetime of a RedisSubmissionQueue instance.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { RedisSubmissionQueue } from "./redis-submission-queue.js";

const mockLogger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  child: vi.fn().mockReturnValue({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn(),
  }),
};

const createMockRedisClient = () => ({
  xgroup: vi.fn(),
  xadd: vi.fn(),
  exists: vi.fn(),
  set: vi.fn(),
  del: vi.fn(),
  xreadgroup: vi.fn(),
  xack: vi.fn(),
  xclaim: vi.fn(),
});

/** The consumer group is created on the instance's stream key, so the call is the observable. */
const createdStreamKey = (mockClient: any): string =>
  mockClient.xgroup.mock.calls[0][1];

describe("RedisSubmissionQueue stream key", () => {
  let mockClient: any;

  beforeEach(() => {
    mockClient = createMockRedisClient();
    mockClient.xgroup.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("captures REDIS_KEY_PREFIX at construction time and keeps the key stable for the instance lifetime", async () => {
    vi.stubEnv("REDIS_KEY_PREFIX", "first:");
    const queue = new RedisSubmissionQueue({
      redisClient: mockClient,
      visibilityTimeoutMs: 5000,
      logger: mockLogger,
    });

    // Changing the environment after construction must not move the key.
    vi.stubEnv("REDIS_KEY_PREFIX", "second:");

    await queue.initialize();

    expect(createdStreamKey(mockClient)).toBe("first:oracle:submissions");
  });

  it("prefers an explicit keyPrefix over REDIS_KEY_PREFIX", async () => {
    vi.stubEnv("REDIS_KEY_PREFIX", "env:");
    const queue = new RedisSubmissionQueue({
      redisClient: mockClient,
      visibilityTimeoutMs: 5000,
      logger: mockLogger,
      keyPrefix: "explicit:",
    });

    await queue.initialize();

    expect(createdStreamKey(mockClient)).toBe("explicit:oracle:submissions");
  });

  it("treats an empty keyPrefix as absent and falls back to REDIS_KEY_PREFIX", async () => {
    vi.stubEnv("REDIS_KEY_PREFIX", "env:");
    const queue = new RedisSubmissionQueue({
      redisClient: mockClient,
      visibilityTimeoutMs: 5000,
      logger: mockLogger,
      keyPrefix: "",
    });

    await queue.initialize();

    expect(createdStreamKey(mockClient)).toBe("env:oracle:submissions");
  });

  it("falls back to the vatix: prefix when neither an explicit prefix nor REDIS_KEY_PREFIX is set", async () => {
    vi.stubEnv("REDIS_KEY_PREFIX", "");
    const queue = new RedisSubmissionQueue({
      redisClient: mockClient,
      visibilityTimeoutMs: 5000,
      logger: mockLogger,
    });

    await queue.initialize();

    expect(createdStreamKey(mockClient)).toBe("vatix:oracle:submissions");
  });
});
