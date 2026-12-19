import { describe, it, expect, vi } from "vitest";
import { rateLimitKey } from "./httpServer.js";

vi.mock("./services/prisma.js", () => ({
  getPrismaClient: vi.fn(),
}));

// Pins the documented contract of rateLimitKey (#1656): principal first,
// socket address as fallback, and nothing but the route + identity in the key.
describe("rateLimitKey", () => {
  const route = "/v1/markets";

  it("prefers the authenticated principal over the socket address", () => {
    expect(rateLimitKey(route, "GPRINCIPAL", "10.0.0.1")).toBe(
      `${route}:GPRINCIPAL`,
    );
  });

  it("cannot be bypassed by rotating source addresses when authenticated", () => {
    const keys = new Set(
      ["10.0.0.1", "10.0.0.2", "192.168.1.9", "::1", undefined].map((addr) =>
        rateLimitKey(route, "GPRINCIPAL", addr),
      ),
    );
    expect(keys.size).toBe(1);
  });

  it("falls back to the socket address when there is no principal", () => {
    expect(rateLimitKey(route, undefined, "10.0.0.1")).toBe(`${route}:10.0.0.1`);
    expect(rateLimitKey(route, undefined, "10.0.0.1")).not.toBe(
      rateLimitKey(route, undefined, "10.0.0.2"),
    );
  });

  it("uses a stable placeholder when neither identity is known", () => {
    expect(rateLimitKey(route, undefined, undefined)).toBe(`${route}:unknown`);
  });

  it("scopes keys per route", () => {
    expect(rateLimitKey("/a", "GPRINCIPAL", undefined)).not.toBe(
      rateLimitKey("/b", "GPRINCIPAL", undefined),
    );
  });

  it("contains only the route and the identity, never credentials", () => {
    const key = rateLimitKey(route, "GPRINCIPAL", "10.0.0.1");
    expect(key.split(":")).toEqual([route, "GPRINCIPAL"]);
    expect(key).not.toMatch(/bearer|token|authorization|secret/i);
    expect(key).not.toContain("10.0.0.1");
  });
});
