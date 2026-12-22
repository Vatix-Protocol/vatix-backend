import { describe, it, expect } from "vitest";
import Fastify from "fastify";
import { healthRoutes } from "./health.js";

function buildServer() {
  const server = Fastify({ logger: false });
  server.register(healthRoutes, { prefix: "/v1" });
  return server;
}

describe("GET /v1/health (liveness)", () => {
  it("returns 200 with the documented response shape", async () => {
    const server = buildServer();
    const res = await server.inject({ method: "GET", url: "/v1/health" });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe("ok");
    expect(typeof body.service).toBe("string");
    expect(typeof body.version).toBe("string");
    expect(typeof body.uptime).toBe("number");
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
    expect(new Date(body.timestamp).toISOString()).toBe(body.timestamp);
  });

  it("does not depend on DB or Redis: always 200 even when they are unavailable", async () => {
    const original = {
      DATABASE_URL: process.env.DATABASE_URL,
      REDIS_URL: process.env.REDIS_URL,
    };
    // Point dependencies at unreachable hosts; liveness must not touch them.
    process.env.DATABASE_URL = "postgres://nobody:nopass@127.0.0.1:1/none";
    process.env.REDIS_URL = "redis://127.0.0.1:1";

    try {
      const server = buildServer();
      const res = await server.inject({ method: "GET", url: "/v1/health" });

      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe("ok");
    } finally {
      for (const [key, value] of Object.entries(original)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("registers only the liveness route, not readiness", async () => {
    const server = buildServer();
    const res = await server.inject({ method: "GET", url: "/v1/ready" });

    expect(res.statusCode).toBe(404);
  });
});
