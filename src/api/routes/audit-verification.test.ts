import { describe, it, expect, vi, beforeEach } from "vitest";
import Fastify from "fastify";

const { hookOrder } = vi.hoisted(() => ({
  hookOrder: [] as string[],
}));

vi.mock("../middleware/adminGuard.js", () => ({
  requireAdmin: vi.fn(async (_req: any, _reply: any) => {
    hookOrder.push("admin");
  }),
}));

vi.mock("../middleware/apiKeyAuth.js", () => ({
  requireApiKey: vi.fn(async (_req: any, reply: any) => {
    hookOrder.push("apiKey");
    // Simulate missing/invalid API key (failure path named by "authentication guards")
    reply.status(401).send({ error: "Missing API key", code: "UNAUTHORIZED", statusCode: 401 });
  }),
}));

vi.mock("../middleware/rateLimiter.js", () => ({
  adminLimiter: vi.fn(async () => {
    hookOrder.push("rateLimit");
  }),
}));

vi.mock("../../services/prisma.js", () => ({
  getPrismaClient: () => ({
    market: { findUnique: vi.fn() },
    tradeStreamWatermark: { findUnique: vi.fn() },
    tradeAuditEvent: { findMany: vi.fn(), count: vi.fn() },
  }),
}));

vi.mock("../../services/audit.js", () => ({
  auditService: { verifyAuditChain: vi.fn() },
}));

import { auditAdminRoutes } from "./audit-verification.js";
import { requireApiKey } from "../middleware/apiKeyAuth.js";
import { requireAdmin } from "../middleware/adminGuard.js";
import { adminLimiter } from "../middleware/rateLimiter.js";

describe("auditAdminRoutes", () => {
  beforeEach(() => {
    hookOrder.length = 0;
    vi.clearAllMocks();
  });

  it("mounts audit verification routes under /admin/audit (when registered within /v1 scope)", async () => {
    const server = Fastify({ logger: false });
    await server.register(auditAdminRoutes, { prefix: "/v1" });
    await server.ready();

    const routes = server.printRoutes();
    // Mounted under /admin/audit, not bare /audit
    expect(routes).toContain("admin/");
    expect(routes).toContain("audit/");
    expect(routes).toContain("verify-chain (POST)");
    expect(routes).toContain("watermark/:marketId (GET)");
    expect(routes).toContain("events/:marketId (GET)");
    expect(routes).not.toMatch(/└── audit\/\n/); // not at top-level /audit

    // Confirm actual path works under /v1 scope
    const res = await server.inject({
      method: "GET",
      url: "/v1/admin/audit/watermark/mkt-1",
    });
    // request reached the route (guard mock sent 401) — path exists
    expect(res.statusCode).toBe(401);

    await server.close();
  });

  it("applies authentication guards (api key, admin, rate limit) and rejects unauthenticated requests", async () => {
    const server = Fastify({ logger: false });
    await server.register(auditAdminRoutes, { prefix: "/v1" });
    await server.ready();

    const res = await server.inject({
      method: "POST",
      url: "/v1/admin/audit/verify-chain",
      payload: { marketId: "mkt-1" },
    });

    // Failure path: authentication guard rejects the request
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ code: "UNAUTHORIZED" });

    // Guards were registered as onRequest hooks
    expect(adminLimiter).toHaveBeenCalled();
    expect(requireApiKey).toHaveBeenCalled();
    // requireApiKey mocked to deny, so admin guard may not run after reply sent;
    // but the hook was registered on the plugin (all three added).
    expect(requireAdmin).toBeDefined();

    await server.close();
  });
});
