/**
 * Oracle health routes — liveness/readiness split, fail-closed dependency
 * handling, correlation ids and probe authz (#1116).
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import fastify, { type FastifyInstance } from "fastify";
import {
  healthRoutes,
  runDependencyProbes,
  tokensMatch,
  ORACLE_HEALTH_ERROR_CODES,
  type DependencyProbe,
  correlationIdFor,
  defaultDependencyProbes,
} from "./health.js";

const okProbe = (name: string): DependencyProbe => ({
  name,
  check: async () => undefined,
});

const failingProbe = (name: string): DependencyProbe => ({
  name,
  check: async () => {
    throw new Error("connect ECONNREFUSED 10.0.0.5:5432 (password=hunter2)");
  },
});

const slowProbe = (name: string): DependencyProbe => ({
  name,
  check: () => new Promise(() => {}),
});

async function buildApp(
  probes: DependencyProbe[],
  extra: { requiredToken?: string; probeTimeoutMs?: number } = {}
): Promise<FastifyInstance> {
  const instance = fastify({ logger: false });
  await instance.register(healthRoutes, { probes, ...extra });
  await instance.ready();
  return instance;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /health — liveness (#1116)", () => {
  it("returns 200 with no dependency access at all", async () => {
    const check = vi.fn().mockResolvedValue(undefined);
    const app = await buildApp([{ name: "database", check }]);

    const res = await app.inject({ method: "GET", url: "/health" });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe("ok");
    expect(body.service).toBe("vatix-oracle");
    expect(typeof body.uptime).toBe("number");
    expect(typeof body.timestamp).toBe("string");
    expect(check).not.toHaveBeenCalled();

    await app.close();
  });

  it("stays 200 while a dependency is down (a DB blip must not restart the oracle)", async () => {
    const app = await buildApp([failingProbe("database")]);

    const res = await app.inject({ method: "GET", url: "/health" });

    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it("echoes the caller correlation id", async () => {
    const app = await buildApp([okProbe("database")]);

    const res = await app.inject({
      method: "GET",
      url: "/health",
      headers: { "x-correlation-id": "corr-123" },
    });

    expect(res.json().correlationId).toBe("corr-123");
    await app.close();
  });
});

describe("GET /health/ready — readiness (#1116)", () => {
  it("returns 200 when every dependency is reachable", async () => {
    const app = await buildApp([okProbe("database"), okProbe("redis")]);

    const res = await app.inject({ method: "GET", url: "/health/ready" });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: "ok",
      dependencies: { database: "ok", redis: "ok" },
    });
    await app.close();
  });

  it("fails closed with 503 when a dependency is unavailable", async () => {
    const app = await buildApp([okProbe("database"), failingProbe("redis")]);

    const res = await app.inject({ method: "GET", url: "/health/ready" });

    expect(res.statusCode).toBe(503);
    const body = res.json();
    expect(body.status).toBe("degraded");
    expect(body.code).toBe(ORACLE_HEALTH_ERROR_CODES.DEPENDENCY_UNAVAILABLE);
    expect(body.dependencies).toEqual({
      database: "ok",
      redis: "unavailable",
    });
    await app.close();
  });

  it("never leaks dependency error details", async () => {
    const app = await buildApp([failingProbe("database")]);

    const res = await app.inject({ method: "GET", url: "/health/ready" });

    expect(res.body).not.toContain("ECONNREFUSED");
    expect(res.body).not.toContain("10.0.0.5");
    expect(res.body).not.toContain("hunter2");
    await app.close();
  });

  it("times out a hung dependency instead of hanging the probe", async () => {
    const app = await buildApp([slowProbe("database")], { probeTimeoutMs: 25 });

    const res = await app.inject({ method: "GET", url: "/health/ready" });

    expect(res.statusCode).toBe(503);
    expect(res.json().dependencies.database).toBe("unavailable");
    await app.close();
  });

  it("reports DEPENDENCY_TIMEOUT when a dependency exceeds its deadline", async () => {
    const app = await buildApp([slowProbe("database")], { probeTimeoutMs: 25 });

    const res = await app.inject({ method: "GET", url: "/health/ready" });

    expect(res.statusCode).toBe(503);
    const body = res.json();
    expect(body.code).toBe(ORACLE_HEALTH_ERROR_CODES.DEPENDENCY_TIMEOUT);
    expect(body.code).not.toBe(ORACLE_HEALTH_ERROR_CODES.DEPENDENCY_UNAVAILABLE);
    await app.close();
  });

  it("reports DEPENDENCY_UNAVAILABLE when a dependency fails fast", async () => {
    const app = await buildApp([failingProbe("database")], { probeTimeoutMs: 25 });

    const res = await app.inject({ method: "GET", url: "/health/ready" });

    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe(ORACLE_HEALTH_ERROR_CODES.DEPENDENCY_UNAVAILABLE);
    await app.close();
  });
});

describe("probe authz (#1116)", () => {
  it("rejects a missing or wrong token when one is configured (deny-by-default)", async () => {
    const app = await buildApp([okProbe("database")], {
      requiredToken: "s3cret",
    });

    const missing = await app.inject({ method: "GET", url: "/health/ready" });
    expect(missing.statusCode).toBe(401);
    expect(missing.json().code).toBe(ORACLE_HEALTH_ERROR_CODES.UNAUTHORIZED);

    const wrong = await app.inject({
      method: "GET",
      url: "/health/ready",
      headers: { "x-health-token": "nope" },
    });
    expect(wrong.statusCode).toBe(401);

    await app.close();
  });

  it("accepts the configured token", async () => {
    const app = await buildApp([okProbe("database")], {
      requiredToken: "s3cret",
    });

    const res = await app.inject({
      method: "GET",
      url: "/health/ready",
      headers: { "x-health-token": "s3cret" },
    });

    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it("keeps liveness reachable without the token", async () => {
    const app = await buildApp([okProbe("database")], {
      requiredToken: "s3cret",
    });

    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    await app.close();
  });
});

describe("runDependencyProbes (#1116)", () => {
  it("marks every dependency ok when all checks resolve", async () => {
    const results = await runDependencyProbes(
      [okProbe("database"), okProbe("redis")],
      100,
      "corr-1"
    );

    expect(results).toEqual({ database: "ok", redis: "ok" });
  });

  it("fails closed without surfacing the error message", async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const results = await runDependencyProbes(
      [failingProbe("redis")],
      100,
      "corr-2",
      logger
    );

    expect(results).toEqual({ redis: "unavailable" });
    expect(logger.warn).toHaveBeenCalledWith(
      { correlationId: "corr-2", dependency: "redis" },
      "Oracle readiness dependency unavailable"
    );
  });

  it("emits a structured log per dependency with name, status and correlation id", async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const results = await runDependencyProbes(
      [okProbe("database"), failingProbe("redis")],
      100,
      "corr-3",
      logger
    );

    expect(results).toEqual({ database: "ok", redis: "unavailable" });
    expect(logger.info).toHaveBeenCalledWith(
      { dependency: "database", status: "ok", correlationId: "corr-3" },
      expect.any(String)
    );
    expect(logger.warn).toHaveBeenCalledWith(
      { dependency: "redis", status: "unavailable", correlationId: "corr-3" },
      expect.any(String)
    );
  });

  it("logs a timeout outcome without leaking secret material", async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const results = await runDependencyProbes(
      [slowProbe("database")],
      25,
      "corr-4",
      logger
    );

    expect(results).toEqual({ database: "timeout" });
    expect(logger.warn).toHaveBeenCalledWith(
      { dependency: "database", status: "timeout", correlationId: "corr-4" },
      expect.any(String)
    );

    const serialized = JSON.stringify(logger.warn.mock.calls);
    expect(serialized).not.toContain("ECONNREFUSED");
    expect(serialized).not.toContain("10.0.0.5");
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("password");
  });
});

describe("tokensMatch (#1116)", () => {
  it("compares without throwing on length mismatch", () => {
    expect(tokensMatch("abc", "abc")).toBe(true);
    expect(tokensMatch("abc", "abd")).toBe(false);
    expect(tokensMatch("abc", "abcdef")).toBe(false);
    expect(tokensMatch(undefined, "abc")).toBe(false);
    expect(tokensMatch(["abc"], "abc")).toBe(false);
  });

  it("matches identical tokens and rejects mismatches", () => {
    expect(tokensMatch("abc", "abc")).toBe(true);
    expect(tokensMatch("abc", "abd")).toBe(false);
    expect(tokensMatch("abc", "abcd")).toBe(false);
  });
});

describe("defaultDependencyProbes (#1725)", () => {
  it("exposes Postgres and Redis as the default critical dependencies", () => {
    const probes = defaultDependencyProbes();
    const names = probes.map((p) => p.name);

    expect(names).toContain("postgres");
    expect(names).toContain("redis");
    expect(probes).toHaveLength(2);
  });

  it("returns probes that fail closed when the dependency is unreachable", async () => {
    const probes = defaultDependencyProbes();
    const results = await runDependencyProbes(probes, 50, "corr-default");

    // Without a live Postgres/Redis in the unit-test environment, every
    // default probe must report unavailable rather than throwing.
    for (const name of Object.keys(results)) {
      expect(results[name]).toBe("unavailable");
    }
  });
});

describe("correlationIdFor (#1723)", () => {
  it("echoes a caller-supplied correlation id", () => {
    expect(correlationIdFor({ "x-correlation-id": "corr-abc" })).toBe("corr-abc");
  });

  it("generates a non-empty id when the caller supplies none", () => {
    const id = correlationIdFor({});
    expect(typeof id).toBe("string");
    expect(id.length).toBeGreaterThan(0);
  });

  it("generates a fresh id per call when none is supplied", () => {
    expect(correlationIdFor({})).not.toBe(correlationIdFor({}));
  });
});
