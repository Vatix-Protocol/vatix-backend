import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Fastify, { FastifyInstance } from "fastify";
import { errorHandler, isSafeToExpose } from "./errorHandler.js";
import {
  ContractError,
  ValidationError,
  NotFoundError,
  UnauthorizedError,
  ForbiddenError,
} from "./errors.js";
import {
  MarketTransitionError,
  MARKET_INVALID_TRANSITION_CODE,
} from "@vatix/shared/marketLifecycle.js";

describe("Error Handler Middleware", () => {
  let server: FastifyInstance;

  beforeEach(async () => {
    server = Fastify({ logger: false, genReqId: () => "test-request-id" });
    server.setErrorHandler(errorHandler);
  });

  afterEach(async () => {
    await server.close();
  });

  // Helper
  const inject = (throw_: () => never) => {
    server.get("/test", async () => {
      throw_();
    });
    return server.inject({ method: "GET", url: "/test" });
  };

  describe("envelope shape", () => {
    it("has code, message, statusCode, requestId", async () => {
      server.get("/test", async () => {
        throw new NotFoundError("x");
      });
      const res = await server.inject({ method: "GET", url: "/test" });
      const body = JSON.parse(res.body);
      expect(body).toMatchObject({
        code: "NOT_FOUND",
        error: "x",
        statusCode: 404,
        requestId: "test-request-id",
      });
    });

    it("statusCode in body matches HTTP status", async () => {
      server.get("/test", async () => {
        throw new NotFoundError();
      });
      const res = await server.inject({ method: "GET", url: "/test" });
      const body = JSON.parse(res.body);
      expect(body.statusCode).toBe(res.statusCode);
    });
  });

  describe("ValidationError", () => {
    it("returns 400 with code validation_error", async () => {
      server.get("/test", async () => {
        throw new ValidationError("bad input");
      });
      const res = await server.inject({ method: "GET", url: "/test" });
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).code).toBe("VALIDATION_ERROR");
    });

    it("puts fields inside metadata", async () => {
      const fields = { email: "invalid" };
      server.get("/test", async () => {
        throw new ValidationError("bad", fields);
      });
      const res = await server.inject({ method: "GET", url: "/test" });
      expect(JSON.parse(res.body).fields).toEqual(fields);
    });

    it("omits metadata when no fields", async () => {
      server.get("/test", async () => {
        throw new ValidationError("bad");
      });
      const res = await server.inject({ method: "GET", url: "/test" });
      expect(JSON.parse(res.body).fields).toBeUndefined();
    });
  });

  describe("NotFoundError", () => {
    it("returns 404 with code not_found", async () => {
      server.get("/test", async () => {
        throw new NotFoundError("gone");
      });
      const res = await server.inject({ method: "GET", url: "/test" });
      expect(res.statusCode).toBe(404);
      expect(JSON.parse(res.body).code).toBe("NOT_FOUND");
    });
  });

  describe("UnauthorizedError", () => {
    it("returns 401 with code unauthorized", async () => {
      server.get("/test", async () => {
        throw new UnauthorizedError();
      });
      const res = await server.inject({ method: "GET", url: "/test" });
      expect(res.statusCode).toBe(401);
      expect(JSON.parse(res.body).code).toBe("UNAUTHORIZED");
    });
  });

  describe("ForbiddenError", () => {
    it("returns 403 with code forbidden", async () => {
      server.get("/test", async () => {
        throw new ForbiddenError();
      });
      const res = await server.inject({ method: "GET", url: "/test" });
      expect(res.statusCode).toBe(403);
      expect(JSON.parse(res.body).code).toBe("FORBIDDEN");
    });
  });

  describe("MarketTransitionError", () => {
    it("returns 409 with the stable transition code", async () => {
      server.get("/test", async () => {
        throw new MarketTransitionError("RESOLVED", "CANCELLED");
      });
      const res = await server.inject({ method: "GET", url: "/test" });
      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body).code).toBe(MARKET_INVALID_TRANSITION_CODE);
    });

    it("does not include a stack field in the response body", async () => {
      server.get("/test", async () => {
        throw new MarketTransitionError("RESOLVED", "CANCELLED");
      });
      const res = await server.inject({ method: "GET", url: "/test" });
      const body = JSON.parse(res.body);
      expect(body).not.toHaveProperty("stack");
    });

    it("logs at warn level as a client error", async () => {
      const warnCalls: unknown[] = [];
      const errorCalls: unknown[] = [];
      const logServer = Fastify({
        logger: {
          level: "trace",
          stream: {
            write(line: string) {
              const entry = JSON.parse(line);
              if (entry.level === 40) warnCalls.push(entry);
              if (entry.level === 50) errorCalls.push(entry);
            },
          },
        },
        genReqId: () => "test-request-id",
      });
      logServer.setErrorHandler(errorHandler);
      logServer.get("/test", async () => {
        throw new MarketTransitionError("RESOLVED", "CANCELLED");
      });

      const res = await logServer.inject({ method: "GET", url: "/test" });
      await logServer.close();

      expect(res.statusCode).toBe(409);
      expect(warnCalls.length).toBeGreaterThan(0);
      expect(errorCalls.length).toBe(0);
    });
  });

  describe("generic Error", () => {
    it("returns 500 with code internal_error", async () => {
      server.get("/test", async () => {
        throw new Error("boom");
      });
      const res = await server.inject({ method: "GET", url: "/test" });
      expect(res.statusCode).toBe(500);
      expect(JSON.parse(res.body).code).toBe("INTERNAL_ERROR");
    });

    it("exposes message in development", async () => {
      const orig = process.env.NODE_ENV;
      process.env.NODE_ENV = "development";
      server.get("/test", async () => {
        throw new Error("db failed");
      });
      const res = await server.inject({ method: "GET", url: "/test" });
      expect(JSON.parse(res.body).error).toBe("db failed");
      process.env.NODE_ENV = orig;
    });

    it("hides message in production", async () => {
      const orig = process.env.NODE_ENV;
      process.env.NODE_ENV = "production";
      server.get("/test", async () => {
        throw new Error("db failed");
      });

      const response = await server.inject({
        method: "GET",
        url: "/test",
      });

      const body = JSON.parse(response.body);
      expect(body.error).toBe("Internal server error");
      expect(body.error).not.toContain("Database");

      process.env.NODE_ENV = orig;
    });
  });

  describe("production 4xx message safety", () => {
    it("keeps AppError subclass message and fields in production", async () => {
      const orig = process.env.NODE_ENV;
      process.env.NODE_ENV = "production";
      const fields = { email: "invalid" };
      server.get("/test", async () => {
        throw new ValidationError("bad input", fields);
      });
      const res = await server.inject({ method: "GET", url: "/test" });
      const body = JSON.parse(res.body);
      expect(res.statusCode).toBe(400);
      expect(body.error).toBe("bad input");
      expect(body.fields).toEqual(fields);
      process.env.NODE_ENV = orig;
    });

    it("replaces non-AppError 4xx message with generic message in production", async () => {
      const orig = process.env.NODE_ENV;
      process.env.NODE_ENV = "production";
      const logLines: string[] = [];
      const logServer = Fastify({
        logger: {
          level: "trace",
          stream: {
            write(line: string) {
              logLines.push(line);
            },
          },
        },
        genReqId: () => "test-request-id",
      });
      logServer.setErrorHandler(errorHandler);
      logServer.get("/test", async () => {
        const err = new Error("prisma: table users not found") as Error & {
          statusCode: number;
        };
        err.statusCode = 400;
        throw err;
      });

      const res = await logServer.inject({ method: "GET", url: "/test" });
      await logServer.close();

      const body = JSON.parse(res.body);
      expect(res.statusCode).toBe(400);
      expect(body.error).not.toBe("prisma: table users not found");
      expect(body.error).toBe("Invalid request");
      expect(body.statusCode).toBe(400);

      const logged = logLines.join("\n");
      expect(logged).toContain("prisma: table users not found");

      process.env.NODE_ENV = orig;
    });
  });

  describe("Response Format", () => {
    it("should have consistent format with error, code, requestId, and statusCode", async () => {
      server.get("/test", async () => {
        throw new NotFoundError("Resource not found");
      });

      const response = await server.inject({
        method: "GET",
        url: "/test",
      });

      const body = JSON.parse(response.body);
      expect(body).toHaveProperty("error");
      expect(body).toHaveProperty("code");
      expect(body).toHaveProperty("requestId");
      expect(body).toHaveProperty("statusCode");
      expect(typeof body.error).toBe("string");
      expect(typeof body.code).toBe("string");
      expect(typeof body.requestId).toBe("string");
      expect(typeof body.statusCode).toBe("number");
    });

    it("should return correct code per error type", async () => {
      const cases: [() => Error, string][] = [
        [() => new ValidationError("bad"), "VALIDATION_ERROR"],
        [() => new NotFoundError("nope"), "NOT_FOUND"],
        [() => new UnauthorizedError("denied"), "UNAUTHORIZED"],
        [() => new ForbiddenError("forbidden"), "FORBIDDEN"],
        [() => new Error("boom"), "INTERNAL_ERROR"],
      ];

      for (const [makeError, expectedCode] of cases) {
        const res = await inject(() => {
          throw makeError();
        });
        expect(JSON.parse(res.body).code).toBe(expectedCode);
      }
    });
  });
});

describe("isSafeToExpose", () => {
  it("accepts AppError subclasses", () => {
    expect(isSafeToExpose(new NotFoundError("x"))).toBe(true);
    expect(isSafeToExpose(new ValidationError("x"))).toBe(true);
    expect(isSafeToExpose(new ContractError("x"))).toBe(true);
  });

  it("accepts MarketTransitionError", () => {
    expect(
      isSafeToExpose(new MarketTransitionError("RESOLVED", "ACTIVE")),
    ).toBe(true);
  });

  it("rejects arbitrary upstream errors", () => {
    expect(isSafeToExpose(new Error("prisma: connection refused"))).toBe(false);
    expect(isSafeToExpose(new TypeError("stellar sdk failure"))).toBe(false);
  });

  it("rejects Fastify-style errors that carry a statusCode", () => {
    const err = Object.assign(new Error("body must be object"), {
      statusCode: 400,
      code: "FST_ERR_VALIDATION",
    });
    expect(isSafeToExpose(err)).toBe(false);
  });
});
