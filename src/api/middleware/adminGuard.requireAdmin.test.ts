import { describe, it, expect, vi } from "vitest";
import type { FastifyReply, FastifyRequest } from "fastify";
import { requireAdmin } from "./adminGuard.js";
import type { AdminIdentityService } from "../../services/admin-identity.js";

function makeReply() {
  const reply = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    send(body: unknown) {
      this.body = body;
      return this;
    },
  };
  return reply as unknown as FastifyReply & {
    statusCode: number;
    body: unknown;
  };
}

function makeRequest(authorization?: string) {
  return {
    id: "req-test",
    headers: authorization ? { authorization } : {},
    log: { error: vi.fn() },
  } as unknown as FastifyRequest;
}

function makeIdentityService(
  overrides: Partial<AdminIdentityService> = {}
): AdminIdentityService {
  return {
    validateCredential: vi.fn().mockResolvedValue(true),
    listActiveAdmins: vi.fn().mockResolvedValue([{ id: "admin-1" }]),
    ...overrides,
  } as unknown as AdminIdentityService;
}

describe("requireAdmin documented status semantics (#1630)", () => {
  it("returns 401 for missing/non-Bearer auth, malformed credentials, or failed validation (unauthenticated)", async () => {
    const guard = requireAdmin({
      identityService: makeIdentityService(),
      isProduction: false,
    });

    const missing = makeReply();
    await guard(makeRequest(), missing);
    expect(missing.statusCode).toBe(401);

    const nonBearer = makeReply();
    await guard(makeRequest("Basic abc"), nonBearer);
    expect(nonBearer.statusCode).toBe(401);

    const malformed = makeReply();
    await guard(makeRequest("Bearer no-colon"), malformed);
    expect(malformed.statusCode).toBe(401);

    const invalidCredsReply = makeReply();
    const invalidCredsGuard = requireAdmin({
      identityService: makeIdentityService({
        validateCredential: vi.fn().mockResolvedValue(false),
      }),
      isProduction: false,
    });
    await invalidCredsGuard(makeRequest("Bearer alice:wrong"), invalidCredsReply);
    expect(invalidCredsReply.statusCode).toBe(401);
  });

  it("returns 503 fail-closed in production when no active AdminIdentity rows exist", async () => {
    const reply = makeReply();
    const guard = requireAdmin({
      identityService: makeIdentityService({
        listActiveAdmins: vi.fn().mockResolvedValue([]),
      }),
      isProduction: true,
    });

    await guard(makeRequest("Bearer alice:secret"), reply);

    expect(reply.statusCode).toBe(503);
  });

  it("returns 500 on unexpected error while evaluating the guard (documented failure path)", async () => {
    const reply = makeReply();
    const request = makeRequest("Bearer alice:secret");
    const guard = requireAdmin({
      identityService: makeIdentityService({
        validateCredential: vi.fn().mockRejectedValue(new Error("store down")),
      }),
      isProduction: false,
    });

    await guard(request, reply);

    expect(reply.statusCode).toBe(500);
    expect(request.log.error).toHaveBeenCalled();
  });
});
