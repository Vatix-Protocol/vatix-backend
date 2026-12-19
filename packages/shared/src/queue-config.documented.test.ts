/**
 * Pins the documented behaviour of `submissionQueueName` (#1660) and
 * `redisConnectionFromEnv` (#1661).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  REDIS_CONFIG_ERROR_CODES,
  RedisConfigError,
  redisConnectionFromEnv,
  settlementQueueName,
  submissionQueueName,
} from "./queue-config.js";

const originalEnv = process.env;

beforeEach(() => {
  process.env = { ...originalEnv };
  delete process.env.SUBMISSION_QUEUE_NAME;
  delete process.env.SETTLEMENT_QUEUE_NAME;
  delete process.env.REDIS_KEY_PREFIX;
  delete process.env.REDIS_URL;
  delete process.env.REDIS_USERNAME;
  delete process.env.REDIS_PASSWORD;
  delete process.env.REDIS_TLS;
  delete process.env.REDIS_TLS_REQUIRED;
  delete process.env.REDIS_TLS_CA_FILE;
  delete process.env.REDIS_TLS_CA_CERT;
});

afterEach(() => {
  process.env = originalEnv;
});

describe("submissionQueueName (#1660)", () => {
  it('defaults to "oracle-submissions"', () => {
    expect(submissionQueueName()).toBe("oracle-submissions");
  });

  it("intentionally omits REDIS_KEY_PREFIX, unlike the settlement queue", () => {
    process.env.REDIS_KEY_PREFIX = "custom:";
    expect(submissionQueueName()).toBe("oracle-submissions");
    expect(submissionQueueName().startsWith("custom:")).toBe(false);
    expect(settlementQueueName()).toBe("custom:settlement-trades");
  });

  it("is evaluated at call time, so env overrides apply without re-import", () => {
    expect(submissionQueueName()).toBe("oracle-submissions");
    process.env.SUBMISSION_QUEUE_NAME = "oracle-submissions-test";
    process.env.REDIS_KEY_PREFIX = "vatix:";
    expect(submissionQueueName()).toBe("oracle-submissions-test");
    delete process.env.SUBMISSION_QUEUE_NAME;
    expect(submissionQueueName()).toBe("oracle-submissions");
  });
});

describe("redisConnectionFromEnv (#1661)", () => {
  it("fails fast in production when REDIS_URL is unset instead of using localhost", () => {
    process.env.NODE_ENV = "production";
    let caught: unknown;
    try {
      redisConnectionFromEnv();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RedisConfigError);
    expect((caught as RedisConfigError).code).toBe(
      REDIS_CONFIG_ERROR_CODES.REDIS_URL_REQUIRED
    );
  });

  it("uses REDIS_URL in production when it is set", () => {
    process.env.NODE_ENV = "production";
    process.env.REDIS_URL = "redis://broker.internal:6380";
    expect(redisConnectionFromEnv()).toEqual({
      host: "broker.internal",
      port: 6380,
    });
  });

  it("falls back to localhost:6379 outside production", () => {
    process.env.NODE_ENV = "development";
    expect(redisConnectionFromEnv()).toEqual({ host: "localhost", port: 6379 });
  });

  it("parses credentials embedded in REDIS_URL", () => {
    process.env.NODE_ENV = "test";
    process.env.REDIS_URL = "redis://worker:s3cret@cache.internal:6390";
    expect(redisConnectionFromEnv()).toEqual({
      host: "cache.internal",
      port: 6390,
      username: "worker",
      password: "s3cret",
    });
  });

  it("enables TLS for a rediss:// URL", () => {
    process.env.NODE_ENV = "test";
    process.env.REDIS_URL = "rediss://cache.internal:6380";
    expect(redisConnectionFromEnv().tls).toEqual({ rejectUnauthorized: true });
  });
});
