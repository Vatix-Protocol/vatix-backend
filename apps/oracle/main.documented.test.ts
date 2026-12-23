/**
 * Pins the documented behavior of `isDependencyOutage` in apps/oracle/main.ts:
 * it classifies a thrown dependency error (RPC/DB/Redis) so writes fail
 * closed, returning true for infrastructure outages and false for
 * deterministic resolution errors.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("../../src/services/prisma.js", () => ({
  getPrismaClient: () => ({}),
  disconnectPrisma: vi.fn(),
}));
vi.mock("../../src/services/redis.js", () => ({
  redis: { disconnect: vi.fn() },
}));
vi.mock("../indexer/src/logger.js", () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

import {
  isDependencyOutage,
  OracleError,
  ORACLE_ERROR_CODES,
} from "./main.js";

describe("isDependencyOutage", () => {
  it.each(["P1001", "P1002", "P1008", "P1017"])(
    "treats Prisma connection code %s as an outage",
    (code) => {
      expect(isDependencyOutage(Object.assign(new Error("x"), { code }))).toBe(
        true
      );
    }
  );

  it.each(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND"])(
    "treats network code %s as an outage",
    (code) => {
      expect(isDependencyOutage({ code })).toBe(true);
    }
  );

  it("treats outage-style messages (including Redis) as an outage", () => {
    expect(isDependencyOutage(new Error("connect ECONNREFUSED 1.2.3.4"))).toBe(
      true
    );
    expect(isDependencyOutage(new Error("Connection closed"))).toBe(true);
    expect(isDependencyOutage(new Error("Redis is down"))).toBe(true);
  });

  it("does not treat deterministic resolution errors as an outage", () => {
    expect(
      isDependencyOutage(
        new OracleError(ORACLE_ERROR_CODES.RESOLUTION_FAILED, "bad outcome")
      )
    ).toBe(false);
    expect(isDependencyOutage(new Error("market already resolved"))).toBe(
      false
    );
    expect(isDependencyOutage({ code: "P2002", message: "unique" })).toBe(
      false
    );
  });

  it("returns false for non-object or empty values", () => {
    expect(isDependencyOutage(null)).toBe(false);
    expect(isDependencyOutage(undefined)).toBe(false);
    expect(isDependencyOutage("ECONNREFUSED")).toBe(false);
    expect(isDependencyOutage(42)).toBe(false);
  });
});
