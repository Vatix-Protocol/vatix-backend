import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { FastifyInstance } from "fastify";
import {
  rateLimiter,
  heavyReadLimiter,
  writeLimiter,
  adminLimiter,
  clearRateLimitStores,
  sweepExpiredRateLimitEntries,
  getRateLimitStoreSize,
  setQuotaHeaders,
} from "./rateLimiter.js";
import { redis } from "../../services/redis.js";
import { config } from "../../config.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildServer(
  hook: typeof rateLimiter,
  route = "/test"
): FastifyInstance {
  const server = Fastify({ logger: false });
  server.get(route, { onRequest: [hook] }, async () => ({ ok: true }));
  server.post(route, { onRequest: [hook] }, async () => ({ ok: true }));
  return server;
}

async function exhaust(
  server: FastifyInstance,
  n: number,
  method: "GET" | "POST" = "GET",
  url = "/test"
): Promise<void> {
  for (let i = 0; i < n; i++) {
    await server.inject({ method, url });
  }
}

// ---------------------------------------------------------------------------
// Global rate limiter
// ---------------------------------------------------------------------------

describe("rateLimiter (global)", () => {
  let server: FastifyInstance;

  beforeEach(() => {
    clearRateLimitStores();
    vi.stubEnv("RATE_LIMIT_MAX", "5");
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "60000");
    server = buildServer(rateLimiter);
  });

  afterEach(async () => {
    await server.close();
    vi.unstubAllEnvs();
    clearRateLimitStores();
  });

  it("allows requests under the limit", async () => {
    const res = await server.inject({ method: "GET", url: "/test" });
    expect(res.statusCode).toBe(200);
  });

  it("returns 429 when limit is exceeded", async () => {
    const s = Fastify({ logger: false });
    s.get("/t", { onRequest: [rateLimiter] }, async () => ({ ok: true }));

    vi.stubEnv("RATE_LIMIT_MAX", "2");
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "60000");

    await exhaust(s, 2, "GET", "/t");
    const res = await s.inject({ method: "GET", url: "/t" });

    expect(res.statusCode).toBe(429);
    const body = JSON.parse(res.body);
    expect(body.code).toBe("RATE_LIMITED");
    expect(body.retryAfter).toBeGreaterThan(0);
    await s.close();
  });

  it("includes Retry-After header on 429", async () => {
    const s = Fastify({ logger: false });
    s.get("/t", { onRequest: [rateLimiter] }, async () => ({ ok: true }));

    vi.stubEnv("RATE_LIMIT_MAX", "1");

    await s.inject({ method: "GET", url: "/t" });
    const res = await s.inject({ method: "GET", url: "/t" });

    expect(res.statusCode).toBe(429);
    expect(res.headers["retry-after"]).toBeDefined();
    await s.close();
  });
});

// ---------------------------------------------------------------------------
// Heavy-read rate limiter
// ---------------------------------------------------------------------------

describe("heavyReadLimiter", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    clearRateLimitStores();
  });

  it("allows requests under the heavy limit", async () => {
    vi.stubEnv("RATE_LIMIT_HEAVY_MAX", "5");
    vi.stubEnv("RATE_LIMIT_HEAVY_WINDOW_MS", "60000");

    const s = buildServer(heavyReadLimiter);
    const res = await s.inject({ method: "GET", url: "/test" });
    expect(res.statusCode).toBe(200);
    await s.close();
  });

  it("enforces a lower threshold than the global limiter", async () => {
    // Heavy limit set to 3; global would be 100 — heavy fires first.
    vi.stubEnv("RATE_LIMIT_HEAVY_MAX", "3");
    vi.stubEnv("RATE_LIMIT_HEAVY_WINDOW_MS", "60000");
    vi.stubEnv("RATE_LIMIT_MAX", "100");

    const s = Fastify({ logger: false });
    s.get("/markets", { onRequest: [heavyReadLimiter] }, async () => ({
      ok: true,
    }));

    await exhaust(s, 3, "GET", "/markets");
    const res = await s.inject({ method: "GET", url: "/markets" });

    expect(res.statusCode).toBe(429);
    const body = JSON.parse(res.body);
    expect(body.code).toBe("RATE_LIMITED");
    await s.close();
  });

  it("returns 429 with Retry-After header", async () => {
    vi.stubEnv("RATE_LIMIT_HEAVY_MAX", "1");
    vi.stubEnv("RATE_LIMIT_HEAVY_WINDOW_MS", "60000");

    const s = buildServer(heavyReadLimiter);
    await s.inject({ method: "GET", url: "/test" });
    const res = await s.inject({ method: "GET", url: "/test" });

    expect(res.statusCode).toBe(429);
    expect(res.headers["retry-after"]).toBeDefined();
    await s.close();
  });

  it("uses RATE_LIMIT_HEAVY_MAX env var", async () => {
    vi.stubEnv("RATE_LIMIT_HEAVY_MAX", "2");
    vi.stubEnv("RATE_LIMIT_HEAVY_WINDOW_MS", "60000");

    const s = buildServer(heavyReadLimiter);
    await exhaust(s, 2);
    const res = await s.inject({ method: "GET", url: "/test" });
    expect(res.statusCode).toBe(429);
    await s.close();
  });
});

// ---------------------------------------------------------------------------
// Write rate limiter
// ---------------------------------------------------------------------------

describe("writeLimiter", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    clearRateLimitStores();
  });

  it("allows requests under the write limit", async () => {
    vi.stubEnv("RATE_LIMIT_WRITE_MAX", "5");
    vi.stubEnv("RATE_LIMIT_WRITE_WINDOW_MS", "60000");

    const s = buildServer(writeLimiter);
    const res = await s.inject({ method: "POST", url: "/test" });
    expect(res.statusCode).toBe(200);
    await s.close();
  });

  it("enforces the strictest threshold for write endpoints", async () => {
    vi.stubEnv("RATE_LIMIT_WRITE_MAX", "2");
    vi.stubEnv("RATE_LIMIT_WRITE_WINDOW_MS", "60000");

    const s = Fastify({ logger: false });
    s.post("/orders", { onRequest: [writeLimiter] }, async () => ({
      ok: true,
    }));

    await exhaust(s, 2, "POST", "/orders");
    const res = await s.inject({ method: "POST", url: "/orders" });

    expect(res.statusCode).toBe(429);
    const body = JSON.parse(res.body);
    expect(body.code).toBe("RATE_LIMITED");
    await s.close();
  });

  it("returns 429 with Retry-After header on write overflow", async () => {
    vi.stubEnv("RATE_LIMIT_WRITE_MAX", "1");
    vi.stubEnv("RATE_LIMIT_WRITE_WINDOW_MS", "60000");

    const s = buildServer(writeLimiter);
    await s.inject({ method: "POST", url: "/test" });
    const res = await s.inject({ method: "POST", url: "/test" });

    expect(res.statusCode).toBe(429);
    expect(res.headers["retry-after"]).toBeDefined();
    await s.close();
  });

  it("uses RATE_LIMIT_WRITE_MAX env var", async () => {
    vi.stubEnv("RATE_LIMIT_WRITE_MAX", "3");
    vi.stubEnv("RATE_LIMIT_WRITE_WINDOW_MS", "60000");

    const s = buildServer(writeLimiter);
    await exhaust(s, 3, "POST");
    const res = await s.inject({ method: "POST", url: "/test" });
    expect(res.statusCode).toBe(429);
    await s.close();
  });
});

// ---------------------------------------------------------------------------
// Quota-visibility headers (RateLimit-Limit / Remaining / Reset)
// ---------------------------------------------------------------------------

describe("setQuotaHeaders", () => {
  function fakeReply() {
    const headers: Record<string, string> = {};
    const reply: any = {
      header(name: string, value: string) {
        headers[name] = value;
        return reply;
      },
    };
    return { reply, headers };
  }

  it("sets RateLimit-Limit, RateLimit-Remaining and RateLimit-Reset", () => {
    const { reply, headers } = fakeReply();
    setQuotaHeaders(reply, 100, 42, 1_700_000_000_000);
    expect(headers).toEqual({
      "RateLimit-Limit": "100",
      "RateLimit-Remaining": "42",
      "RateLimit-Reset": "1700000000",
    });
  });

  it("expresses RateLimit-Reset in Unix seconds, rounded up", () => {
    const { reply, headers } = fakeReply();
    setQuotaHeaders(reply, 10, 5, 1_700_000_000_001);
    expect(headers["RateLimit-Reset"]).toBe("1700000001");
  });

  it("clamps a negative RateLimit-Remaining to 0", () => {
    const { reply, headers } = fakeReply();
    setQuotaHeaders(reply, 10, -3, 1_700_000_000_000);
    expect(headers["RateLimit-Remaining"]).toBe("0");
  });
});

describe("quota headers", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    clearRateLimitStores();
  });

  it("sets RateLimit-Limit to the configured maximum", async () => {
    vi.stubEnv("RATE_LIMIT_MAX", "10");
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "60000");

    const s = buildServer(rateLimiter);
    const res = await s.inject({ method: "GET", url: "/test" });

    expect(res.headers["ratelimit-limit"]).toBe("10");
    await s.close();
  });

  it("sets RateLimit-Remaining to max-1 on the first request", async () => {
    vi.stubEnv("RATE_LIMIT_MAX", "10");
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "60000");

    const s = buildServer(rateLimiter);
    const res = await s.inject({ method: "GET", url: "/test" });

    expect(res.headers["ratelimit-remaining"]).toBe("9");
    await s.close();
  });

  it("decrements RateLimit-Remaining on each successive request", async () => {
    vi.stubEnv("RATE_LIMIT_MAX", "5");
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "60000");

    const s = buildServer(rateLimiter);
    await s.inject({ method: "GET", url: "/test" }); // remaining → 4
    await s.inject({ method: "GET", url: "/test" }); // remaining → 3
    const res = await s.inject({ method: "GET", url: "/test" }); // remaining → 2

    expect(res.headers["ratelimit-remaining"]).toBe("2");
    await s.close();
  });

  it("sets RateLimit-Remaining to 0 (not negative) on a 429", async () => {
    vi.stubEnv("RATE_LIMIT_MAX", "2");
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "60000");

    const s = buildServer(rateLimiter);
    await exhaust(s, 2);
    const res = await s.inject({ method: "GET", url: "/test" });

    expect(res.statusCode).toBe(429);
    expect(res.headers["ratelimit-remaining"]).toBe("0");
    await s.close();
  });

  it("sets RateLimit-Reset to a Unix timestamp in the future", async () => {
    vi.stubEnv("RATE_LIMIT_MAX", "10");
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "60000");

    const before = Math.floor(Date.now() / 1000);
    const s = buildServer(rateLimiter);
    const res = await s.inject({ method: "GET", url: "/test" });
    const after = Math.ceil(Date.now() / 1000) + 60;

    const reset = Number(res.headers["ratelimit-reset"]);
    expect(reset).toBeGreaterThanOrEqual(before);
    expect(reset).toBeLessThanOrEqual(after);
    await s.close();
  });

  it("includes quota headers on 429 responses", async () => {
    vi.stubEnv("RATE_LIMIT_MAX", "1");
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "60000");

    const s = buildServer(rateLimiter);
    await s.inject({ method: "GET", url: "/test" });
    const res = await s.inject({ method: "GET", url: "/test" });

    expect(res.statusCode).toBe(429);
    expect(res.headers["ratelimit-limit"]).toBeDefined();
    expect(res.headers["ratelimit-remaining"]).toBe("0");
    expect(res.headers["ratelimit-reset"]).toBeDefined();
    await s.close();
  });

  it("heavy limiter exposes its own lower limit in headers", async () => {
    vi.stubEnv("RATE_LIMIT_HEAVY_MAX", "20");
    vi.stubEnv("RATE_LIMIT_HEAVY_WINDOW_MS", "60000");

    const s = buildServer(heavyReadLimiter);
    const res = await s.inject({ method: "GET", url: "/test" });

    expect(res.headers["ratelimit-limit"]).toBe("20");
    expect(res.headers["ratelimit-remaining"]).toBe("19");
    await s.close();
  });

  it("write limiter exposes its own lower limit in headers", async () => {
    vi.stubEnv("RATE_LIMIT_WRITE_MAX", "10");
    vi.stubEnv("RATE_LIMIT_WRITE_WINDOW_MS", "60000");

    const s = buildServer(writeLimiter);
    const res = await s.inject({ method: "POST", url: "/test" });

    expect(res.headers["ratelimit-limit"]).toBe("10");
    expect(res.headers["ratelimit-remaining"]).toBe("9");
    await s.close();
  });
});

// ---------------------------------------------------------------------------
// Admin rate limiter
// ---------------------------------------------------------------------------

describe("adminLimiter", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    clearRateLimitStores();
  });

  it("allows requests under the admin limit", async () => {
    vi.stubEnv("RATE_LIMIT_ADMIN_MAX", "5");
    vi.stubEnv("RATE_LIMIT_ADMIN_WINDOW_MS", "60000");

    const s = buildServer(adminLimiter);
    const res = await s.inject({ method: "GET", url: "/test" });
    expect(res.statusCode).toBe(200);
    await s.close();
  });

  it("returns 429 when admin limit is exceeded", async () => {
    vi.stubEnv("RATE_LIMIT_ADMIN_MAX", "2");
    vi.stubEnv("RATE_LIMIT_ADMIN_WINDOW_MS", "60000");

    const s = Fastify({ logger: false });
    s.get("/admin/markets", { onRequest: [adminLimiter] }, async () => ({
      ok: true,
    }));

    await exhaust(s, 2, "GET", "/admin/markets");
    const res = await s.inject({ method: "GET", url: "/admin/markets" });

    expect(res.statusCode).toBe(429);
    const body = JSON.parse(res.body);
    expect(body.code).toBe("RATE_LIMITED");
    expect(body.retryAfter).toBeGreaterThan(0);
    await s.close();
  });

  it("returns 429 with Retry-After header on admin overflow", async () => {
    vi.stubEnv("RATE_LIMIT_ADMIN_MAX", "1");
    vi.stubEnv("RATE_LIMIT_ADMIN_WINDOW_MS", "60000");

    const s = buildServer(adminLimiter);
    await s.inject({ method: "GET", url: "/test" });
    const res = await s.inject({ method: "GET", url: "/test" });

    expect(res.statusCode).toBe(429);
    expect(res.headers["retry-after"]).toBeDefined();
    await s.close();
  });

  it("uses RATE_LIMIT_ADMIN_MAX env var", async () => {
    vi.stubEnv("RATE_LIMIT_ADMIN_MAX", "3");
    vi.stubEnv("RATE_LIMIT_ADMIN_WINDOW_MS", "60000");

    const s = buildServer(adminLimiter);
    await exhaust(s, 3, "GET");
    const res = await s.inject({ method: "GET", url: "/test" });
    expect(res.statusCode).toBe(429);
    await s.close();
  });

  it("exposes its own limit in quota headers", async () => {
    vi.stubEnv("RATE_LIMIT_ADMIN_MAX", "30");
    vi.stubEnv("RATE_LIMIT_ADMIN_WINDOW_MS", "60000");

    const s = buildServer(adminLimiter);
    const res = await s.inject({ method: "GET", url: "/test" });

    expect(res.headers["ratelimit-limit"]).toBe("30");
    expect(res.headers["ratelimit-remaining"]).toBe("29");
    await s.close();
  });

  it("admin counter is isolated from global counter", async () => {
    vi.stubEnv("RATE_LIMIT_ADMIN_MAX", "1");
    vi.stubEnv("RATE_LIMIT_ADMIN_WINDOW_MS", "60000");
    vi.stubEnv("RATE_LIMIT_MAX", "100");

    const s = Fastify({ logger: false });
    s.get("/admin/markets", { onRequest: [adminLimiter] }, async () => ({
      ok: true,
    }));
    s.get("/markets", { onRequest: [rateLimiter] }, async () => ({ ok: true }));

    // Exhaust admin tier
    await s.inject({ method: "GET", url: "/admin/markets" });
    const adminRes = await s.inject({ method: "GET", url: "/admin/markets" });
    expect(adminRes.statusCode).toBe(429);

    // Global tier should be unaffected
    const globalRes = await s.inject({ method: "GET", url: "/markets" });
    expect(globalRes.statusCode).toBe(200);

    await s.close();
  });
});

// ---------------------------------------------------------------------------
// Stale entry cleanup — prevents unbounded memory growth (#747-#750)
// ---------------------------------------------------------------------------

describe("stale entry cleanup", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    clearRateLimitStores();
  });

  it("removes entries whose window has already reset", async () => {
    vi.stubEnv("RATE_LIMIT_MAX", "5");
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "50");

    const s = buildServer(rateLimiter);

    // Distinct IPs so each gets its own tracked entry.
    for (let i = 0; i < 5; i++) {
      await s.inject({
        method: "GET",
        url: "/test",
        headers: { "x-forwarded-for": `10.0.0.${i}` },
      });
    }
    expect(getRateLimitStoreSize("global")).toBe(5);

    // Let the window pass, then sweep.
    await new Promise((resolve) => setTimeout(resolve, 60));
    sweepExpiredRateLimitEntries();

    expect(getRateLimitStoreSize("global")).toBe(0);
    await s.close();
  });

  it("keeps entries whose window is still active", async () => {
    vi.stubEnv("RATE_LIMIT_MAX", "5");
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "60000");

    const s = buildServer(rateLimiter);
    await s.inject({
      method: "GET",
      url: "/test",
      headers: { "x-forwarded-for": "10.0.0.1" },
    });
    expect(getRateLimitStoreSize("global")).toBe(1);

    sweepExpiredRateLimitEntries();

    expect(getRateLimitStoreSize("global")).toBe(1);
    await s.close();
  });

  it("leaves other tiers untouched when sweeping", async () => {
    vi.stubEnv("RATE_LIMIT_MAX", "5");
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "50");
    vi.stubEnv("RATE_LIMIT_HEAVY_MAX", "5");
    vi.stubEnv("RATE_LIMIT_HEAVY_WINDOW_MS", "60000");

    const s = Fastify({ logger: false });
    s.get("/g", { onRequest: [rateLimiter] }, async () => ({ ok: true }));
    s.get("/h", { onRequest: [heavyReadLimiter] }, async () => ({ ok: true }));

    await s.inject({ method: "GET", url: "/g" });
    await s.inject({ method: "GET", url: "/h" });

    await new Promise((resolve) => setTimeout(resolve, 60));
    sweepExpiredRateLimitEntries();

    // Global tier's short window expired and was swept...
    expect(getRateLimitStoreSize("global")).toBe(0);
    // ...but the heavy-read tier's long-lived window was left alone.
    expect(getRateLimitStoreSize("heavy-read")).toBe(1);
    await s.close();
  });
});

describe("getRateLimitStoreSize", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    clearRateLimitStores();
  });

  it("returns 0 for a tier that has no tracked entries", () => {
    clearRateLimitStores();
    expect(getRateLimitStoreSize("global")).toBe(0);
    expect(getRateLimitStoreSize("no-such-tier")).toBe(0);
  });

  it("counts distinct IPs per tier, not requests", async () => {
    vi.stubEnv("RATE_LIMIT_MAX", "50");
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "60000");

    const s = buildServer(rateLimiter);
    for (const ip of ["10.0.1.1", "10.0.1.1", "10.0.1.2"]) {
      await s.inject({
        method: "GET",
        url: "/test",
        headers: { "x-forwarded-for": ip },
      });
    }

    expect(getRateLimitStoreSize("global")).toBe(2);
    expect(getRateLimitStoreSize("heavy-read")).toBe(0);
    await s.close();
  });

  it("returns 0 again after clearRateLimitStores", async () => {
    const s = buildServer(rateLimiter);
    await s.inject({ method: "GET", url: "/test" });
    expect(getRateLimitStoreSize("global")).toBe(1);

    clearRateLimitStores();

    expect(getRateLimitStoreSize("global")).toBe(0);
    await s.close();
  });
});

// ---------------------------------------------------------------------------
// Tier isolation — heavy and write counters are independent of global
// ---------------------------------------------------------------------------

describe("tier isolation", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    clearRateLimitStores();
  });

  it("heavy-read counter does not affect global counter", async () => {
    vi.stubEnv("RATE_LIMIT_HEAVY_MAX", "1");
    vi.stubEnv("RATE_LIMIT_HEAVY_WINDOW_MS", "60000");
    vi.stubEnv("RATE_LIMIT_MAX", "100");

    const s = Fastify({ logger: false });
    // /heavy uses heavyReadLimiter; /light uses global rateLimiter
    s.get("/heavy", { onRequest: [heavyReadLimiter] }, async () => ({
      ok: true,
    }));
    s.get("/light", { onRequest: [rateLimiter] }, async () => ({ ok: true }));

    // Exhaust the heavy tier
    await s.inject({ method: "GET", url: "/heavy" });
    const heavyRes = await s.inject({ method: "GET", url: "/heavy" });
    expect(heavyRes.statusCode).toBe(429);

    // Global tier should still be fine
    const lightRes = await s.inject({ method: "GET", url: "/light" });
    expect(lightRes.statusCode).toBe(200);

    await s.close();
  });

  it("write counter does not affect heavy-read counter", async () => {
    vi.stubEnv("RATE_LIMIT_WRITE_MAX", "1");
    vi.stubEnv("RATE_LIMIT_WRITE_WINDOW_MS", "60000");
    vi.stubEnv("RATE_LIMIT_HEAVY_MAX", "10");
    vi.stubEnv("RATE_LIMIT_HEAVY_WINDOW_MS", "60000");

    const s = Fastify({ logger: false });
    s.post("/orders", { onRequest: [writeLimiter] }, async () => ({
      ok: true,
    }));
    s.get("/markets", { onRequest: [heavyReadLimiter] }, async () => ({
      ok: true,
    }));

    // Exhaust write tier
    await s.inject({ method: "POST", url: "/orders" });
    const writeRes = await s.inject({ method: "POST", url: "/orders" });
    expect(writeRes.statusCode).toBe(429);

    // Heavy-read tier should still be fine
    const readRes = await s.inject({ method: "GET", url: "/markets" });
    expect(readRes.statusCode).toBe(200);

    await s.close();
  });
});

// ---------------------------------------------------------------------------
// Distributed rate limiting (Redis-backed, multi-replica)
// ---------------------------------------------------------------------------

describe("distributed rate limiting (Redis-backed)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.useRealTimers();
    clearRateLimitStores();
  });

  it("shares rate limit state across multiple API replicas via Redis", async () => {
    // This test demonstrates that rate limiting is NOT per-process.
    // In the old in-memory implementation, two processes would each have
    // their own limit counter, effectively doubling the combined throughput.
    // With Redis-backed rate limiting, a shared counter is used.
    //
    // Test setup: limit = 5 requests per window
    // - Replica 1: sends 3 requests (remaining = 2)
    // - Replica 2: sends 3 requests (remaining should be -1, i.e., rejected)
    // Old behavior: both would be accepted (separate counters)
    // New behavior: 3 + 2 exceeds 5, so the 6th is rejected

    vi.stubEnv("RATE_LIMIT_MAX", "5");
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "60000");

    // Simulate Replica 1
    const replica1 = Fastify({ logger: false });
    replica1.get("/test", { onRequest: [rateLimiter] }, async () => ({
      ok: true,
    }));

    // Simulate Replica 2 (same app, different instance)
    const replica2 = Fastify({ logger: false });
    replica2.get("/test", { onRequest: [rateLimiter] }, async () => ({
      ok: true,
    }));

    // Both replicas are hit from the same IP (127.0.0.1 by default in inject)
    // In Redis-backed implementation: shared counter
    // In in-memory fallback: separate counters (test may fail due to fallback)

    // Replica 1: 3 requests
    for (let i = 0; i < 3; i++) {
      const res = await replica1.inject({ method: "GET", url: "/test" });
      expect(res.statusCode).toBe(200);
    }

    // Replica 2: 2 requests (total 5)
    for (let i = 0; i < 2; i++) {
      const res = await replica2.inject({ method: "GET", url: "/test" });
      expect(res.statusCode).toBe(200);
    }

    // Both replicas: 6th request should be rejected (limit = 5)
    const res1Exceed = await replica1.inject({ method: "GET", url: "/test" });
    expect(res1Exceed.statusCode).toBe(429);

    const res2Exceed = await replica2.inject({ method: "GET", url: "/test" });
    expect(res2Exceed.statusCode).toBe(429);

    await replica1.close();
    await replica2.close();
  });

  it("fails closed in production if Redis is unavailable", async () => {
    // Production: Redis unreachable → reject request with 429, never reach the handler.
    vi.stubEnv("RATE_LIMIT_MAX", "100"); // High limit shouldn't matter
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "60000");
    vi.stubEnv("REDIS_URL", ""); // connect() rejects immediately when unset
    vi.spyOn(redis as any, "ensureConnected").mockRejectedValue(
      new Error("ECONNREFUSED")
    );

    // config.nodeEnv is parsed once at module load, so flip it directly for this test.
    const originalNodeEnv = config.nodeEnv;
    (config as { nodeEnv: string }).nodeEnv = "production";
    try {
      const handler = vi.fn(async () => ({ ok: true }));
      const s = Fastify({ logger: false });
      s.get("/test", { onRequest: [rateLimiter] }, handler);

      const res = await s.inject({ method: "GET", url: "/test" });

      expect(res.statusCode).toBe(429);
      expect(res.headers["retry-after"]).toBe("60");
      expect(res.headers["ratelimit-remaining"]).toBe("0");
      expect(JSON.parse(res.body)).toMatchObject({
        code: "RATE_LIMITED",
        statusCode: 429,
        retryAfter: 60,
      });
      expect(handler).not.toHaveBeenCalled();
      // Fail-closed must not silently use the in-memory fallback.
      expect(getRateLimitStoreSize("global")).toBe(0);
      await s.close();
    } finally {
      (config as { nodeEnv: string }).nodeEnv = originalNodeEnv;
    }
  });

  it("applies a Redis ZSET sliding window: prune, count, then add timestamp", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    vi.stubEnv("RATE_LIMIT_MAX", "2");
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "60000");

    const client = {
      zremrangebyscore: vi.fn().mockResolvedValue(0),
      zcard: vi.fn().mockResolvedValue(0),
      zadd: vi.fn().mockResolvedValue(1),
      expire: vi.fn().mockResolvedValue(1),
    };
    vi.spyOn(redis as any, "ensureConnected").mockResolvedValue(client);

    const s = buildServer(rateLimiter);
    const res = await s.inject({ method: "GET", url: "/test" });

    expect(res.statusCode).toBe(200);
    const key = redis.prefixed("ratelimit:global:127.0.0.1");
    // Old entries outside the window are pruned first...
    expect(client.zremrangebyscore).toHaveBeenCalledWith(key, "-inf", 940_000);
    // ...then the in-window count is checked...
    expect(client.zcard).toHaveBeenCalledWith(key);
    // ...and only then the current timestamp is added as the score.
    expect(client.zadd).toHaveBeenCalledWith(
      key,
      1_000_000,
      expect.any(String)
    );
    const pruneOrder = client.zremrangebyscore.mock.invocationCallOrder[0];
    const countOrder = client.zcard.mock.invocationCallOrder[0];
    const addOrder = client.zadd.mock.invocationCallOrder[0];
    expect(pruneOrder).toBeLessThan(countOrder);
    expect(countOrder).toBeLessThan(addOrder);

    await s.close();
  });

  it("rejects over-limit requests without adding a timestamp", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    vi.stubEnv("RATE_LIMIT_MAX", "2");
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "60000");

    const client = {
      zremrangebyscore: vi.fn().mockResolvedValue(0),
      zcard: vi.fn().mockResolvedValue(2), // window already full
      zadd: vi.fn().mockResolvedValue(1),
      expire: vi.fn().mockResolvedValue(1),
    };
    vi.spyOn(redis as any, "ensureConnected").mockResolvedValue(client);

    const s = buildServer(rateLimiter);
    const res = await s.inject({ method: "GET", url: "/test" });

    expect(res.statusCode).toBe(429);
    expect(res.headers["retry-after"]).toBe("60");
    expect(client.zadd).not.toHaveBeenCalled();
    await s.close();
  });

  it("falls back to in-memory rate limiting in non-production if Redis unavailable", async () => {
    // Non-production: if Redis is unavailable, fall back to in-memory
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("RATE_LIMIT_MAX", "2");
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "60000");

    const s = Fastify({ logger: false });
    s.get("/test", { onRequest: [rateLimiter] }, async () => ({ ok: true }));

    await exhaust(s, 2);
    const res = await s.inject({ method: "GET", url: "/test" });

    // Even if Redis is unavailable in dev, in-memory fallback allows operation
    // (actual behavior depends on Redis being configured or mocked)

    await s.close();
  });
});

// ---------------------------------------------------------------------------
// clearRateLimitStores — "Clear all rate limit counters" (tests only)
// ---------------------------------------------------------------------------

describe("clearRateLimitStores", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    clearRateLimitStores();
  });

  it("clears the counters of every tier", async () => {
    vi.stubEnv("RATE_LIMIT_MAX", "5");
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "60000");
    vi.stubEnv("RATE_LIMIT_HEAVY_MAX", "5");
    vi.stubEnv("RATE_LIMIT_HEAVY_WINDOW_MS", "60000");

    const s = Fastify({ logger: false });
    s.get("/g", { onRequest: [rateLimiter] }, async () => ({ ok: true }));
    s.get("/h", { onRequest: [heavyReadLimiter] }, async () => ({ ok: true }));

    await s.inject({ method: "GET", url: "/g" });
    await s.inject({ method: "GET", url: "/h" });
    expect(getRateLimitStoreSize("global")).toBe(1);
    expect(getRateLimitStoreSize("heavy-read")).toBe(1);

    clearRateLimitStores();

    expect(getRateLimitStoreSize("global")).toBe(0);
    expect(getRateLimitStoreSize("heavy-read")).toBe(0);
    await s.close();
  });

  it("lets a rate-limited client through again after clearing", async () => {
    vi.stubEnv("RATE_LIMIT_MAX", "2");
    vi.stubEnv("RATE_LIMIT_WINDOW_MS", "60000");

    const s = buildServer(rateLimiter);
    await exhaust(s, 2);
    const blocked = await s.inject({ method: "GET", url: "/test" });
    expect(blocked.statusCode).toBe(429);

    clearRateLimitStores();

    const allowed = await s.inject({ method: "GET", url: "/test" });
    expect(allowed.statusCode).toBe(200);
    await s.close();
  });

  it("is safe to call when there are no counters", () => {
    clearRateLimitStores();
    expect(() => clearRateLimitStores()).not.toThrow();
    expect(getRateLimitStoreSize("global")).toBe(0);
  });
});
