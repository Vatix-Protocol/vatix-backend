import { describe, it, expect, vi, beforeEach } from "vitest";
import Fastify from "fastify";

const { inc, metricsMock } = vi.hoisted(() => ({
  inc: vi.fn(),
  metricsMock: vi.fn().mockResolvedValue("# HELP ok\nok 1\n"),
}));

vi.mock("../../config.js", () => ({
  metricsScrapePolicy: {
    token: "s3cret-token",
    allowedIps: [],
    requireAuth: true,
  },
}));

vi.mock("../../services/metrics.js", () => ({
  metricsRegistry: {
    contentType: "text/plain; version=0.0.4; charset=utf-8",
    metrics: () => metricsMock(),
  },
  metricsScrapeRejectedTotal: { inc: (...args: unknown[]) => inc(...args) },
}));

import { metricsRoutes } from "./metrics.js";

describe("metricsRoutes", () => {
  beforeEach(() => {
    inc.mockClear();
    metricsMock.mockClear();
  });

  it("serves the Prometheus scrape endpoint unprefixed at GET /metrics when authorized", async () => {
    const server = Fastify({ logger: false });
    await server.register(metricsRoutes);

    const res = await server.inject({
      method: "GET",
      url: "/metrics",
      headers: { authorization: "Bearer s3cret-token" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/plain");
    expect(res.body).toContain("ok 1");
    expect(metricsMock).toHaveBeenCalledOnce();
    expect(inc).not.toHaveBeenCalled();

    await server.close();
  });

  it("denies an unauthorized scrape: counts the denial and never echoes the presented credential", async () => {
    const server = Fastify({ logger: false });
    await server.register(metricsRoutes);

    const leaked = "wrong-token-DO-NOT-ECHO";
    const res = await server.inject({
      method: "GET",
      url: "/metrics",
      headers: { authorization: `Bearer ${leaked}` },
    });

    // Failure path: denied by its own authorization (bearer token policy).
    expect(res.statusCode).toBe(401);
    expect(res.headers["www-authenticate"]).toBe('Bearer realm="metrics"');
    expect(res.json()).toMatchObject({
      code: "METRICS_AUTH_INVALID",
      error: "Invalid bearer token",
    });

    // Denial is counted; the presented credential is never echoed.
    expect(inc).toHaveBeenCalledWith({ reason: "invalid_token" });
    expect(res.body).not.toContain(leaked);

    await server.close();
  });
});
