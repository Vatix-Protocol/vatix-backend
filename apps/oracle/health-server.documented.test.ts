/**
 * Pins the documented behavior of `buildHealthServer` in
 * `apps/oracle/health-server.ts` (#1718):
 * "Build (but do not listen on) the oracle health server."
 */

import { describe, it, expect } from "vitest";
import { buildHealthServer } from "./health-server.js";
import { ORACLE_HEALTH_ERROR_CODES } from "./routes/health.js";

describe("buildHealthServer (documented behavior, #1718)", () => {
  it("builds a Fastify instance with health routes registered without listening on any socket", async () => {
    const app = await buildHealthServer({ probes: [] });

    try {
      expect(app.server.listening).toBe(false);
      expect(app.server.address()).toBeNull();
      expect(app.addresses()).toEqual([]);

      const liveness = await app.inject({
        method: "GET",
        url: "/health",
        headers: { "x-correlation-id": "corr-1718" },
      });
      expect(liveness.statusCode).toBe(200);
      expect(liveness.json()).toMatchObject({
        status: "ok",
        service: "vatix-oracle",
        correlationId: "corr-1718",
      });

      const readiness = await app.inject({
        method: "GET",
        url: "/health/ready",
      });
      expect(readiness.statusCode).toBe(200);
      expect(readiness.json()).toMatchObject({
        status: "ok",
        service: "vatix-oracle",
        dependencies: {},
      });

      expect(app.server.listening).toBe(false);
      expect(app.server.address()).toBeNull();
    } finally {
      await app.close();
    }
  });

  it("registers only the oracle probe surface and returns 404 for non-probe routes", async () => {
    const app = await buildHealthServer({
      probes: [],
      serviceName: "custom-oracle",
    });

    try {
      const live = await app.inject({ method: "GET", url: "/health" });
      expect(live.statusCode).toBe(200);
      expect(live.json().service).toBe("custom-oracle");

      for (const path of ["/config", "/keys", "/queue", "/metrics"]) {
        const res = await app.inject({ method: "GET", url: path });
        expect(res.statusCode).toBe(404);
      }
    } finally {
      await app.close();
    }
  });

  it("supports default zero-argument construction without binding a port or invoking readiness probes on /health", async () => {
    const app = await buildHealthServer();

    try {
      expect(app.server.listening).toBe(false);
      expect(app.server.address()).toBeNull();

      const liveness = await app.inject({ method: "GET", url: "/health" });
      expect(liveness.statusCode).toBe(200);
      expect(liveness.json()).toMatchObject({
        status: "ok",
        service: "vatix-oracle",
      });
      expect(app.server.listening).toBe(false);
    } finally {
      await app.close();
    }
  });

  it("forwards requiredToken so unauthenticated /health/ready calls fail closed with 401 UNAUTHORIZED", async () => {
    const app = await buildHealthServer({
      probes: [],
      requiredToken: "secret-probe-token",
    });

    try {
      const missing = await app.inject({ method: "GET", url: "/health/ready" });
      expect(missing.statusCode).toBe(401);
      expect(missing.json()).toMatchObject({
        status: "degraded",
        code: ORACLE_HEALTH_ERROR_CODES.UNAUTHORIZED,
        dependencies: {},
      });

      const wrong = await app.inject({
        method: "GET",
        url: "/health/ready",
        headers: { "x-health-token": "wrong-token" },
      });
      expect(wrong.statusCode).toBe(401);

      const accepted = await app.inject({
        method: "GET",
        url: "/health/ready",
        headers: { "x-health-token": "secret-probe-token" },
      });
      expect(accepted.statusCode).toBe(200);
      expect(accepted.json()).toMatchObject({
        status: "ok",
        dependencies: {},
      });
    } finally {
      await app.close();
    }
  });
});
