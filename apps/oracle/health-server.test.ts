/**
 * Oracle health server — opt-in bind policy and deny-by-default exposure
 * (#1116).
 */

import { describe, it, expect } from "vitest";
import { createServer } from "node:net";
import {
  resolveHealthServerOptions,
  isLoopbackHost,
  isValidBindHost,
  startHealthServer,
} from "./health-server.js";

async function getAvailablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not determine an available TCP port");
  }
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return address.port;
}

describe("resolveHealthServerOptions (#1116)", () => {
  it("is disabled unless ORACLE_HEALTH_PORT is set", () => {
    expect(resolveHealthServerOptions({})).toBeNull();
  });

  it("defaults to loopback so the probe surface is not routable by default", () => {
    expect(resolveHealthServerOptions({ ORACLE_HEALTH_PORT: "9099" })).toEqual({
      host: "127.0.0.1",
      port: 9099,
    });
  });

  it("honours an explicit host and token", () => {
    expect(
      resolveHealthServerOptions({
        ORACLE_HEALTH_PORT: "9099",
        ORACLE_HEALTH_HOST: "0.0.0.0",
        ORACLE_HEALTH_TOKEN: "tok",
      })
    ).toEqual({ host: "0.0.0.0", port: 9099, requiredToken: "tok" });
  });

  it("rejects malformed and explicitly blank hosts", () => {
    expect(() =>
      resolveHealthServerOptions({
        ORACLE_HEALTH_PORT: "9099",
        ORACLE_HEALTH_HOST: "not a valid host",
      })
    ).toThrow(/ORACLE_HEALTH_HOST/);
    expect(() =>
      resolveHealthServerOptions({
        ORACLE_HEALTH_PORT: "9099",
        ORACLE_HEALTH_HOST: "   ",
      })
    ).toThrow(/ORACLE_HEALTH_HOST/);
  });

  it("rejects an invalid port", () => {
    expect(() =>
      resolveHealthServerOptions({ ORACLE_HEALTH_PORT: "not-a-port" })
    ).toThrow(/ORACLE_HEALTH_PORT/);
    expect(() =>
      resolveHealthServerOptions({ ORACLE_HEALTH_PORT: "70000" })
    ).toThrow(/ORACLE_HEALTH_PORT/);
  });

  it("refuses a non-loopback production bind without a token", () => {
    expect(() =>
      resolveHealthServerOptions({
        NODE_ENV: "production",
        ORACLE_HEALTH_PORT: "9099",
        ORACLE_HEALTH_HOST: "0.0.0.0",
      })
    ).toThrow(/ORACLE_HEALTH_TOKEN/);
  });

  it("allows a non-loopback production bind when a token is set", () => {
    expect(
      resolveHealthServerOptions({
        NODE_ENV: "production",
        ORACLE_HEALTH_PORT: "9099",
        ORACLE_HEALTH_HOST: "0.0.0.0",
        ORACLE_HEALTH_TOKEN: "tok",
      })
    ).toEqual({ host: "0.0.0.0", port: 9099, requiredToken: "tok" });
  });
});

describe("isLoopbackHost", () => {
  it("recognises loopback addresses", () => {
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("::1")).toBe(true);
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
  });

  it("rejects non-loopback and malformed hosts", () => {
    expect(isLoopbackHost("192.168.1.10")).toBe(false);
    expect(isLoopbackHost("example.com")).toBe(false);
    expect(isLoopbackHost("")).toBe(false);
    expect(isLoopbackHost("not a valid host")).toBe(false);
  });
});

describe("isValidBindHost (#1716)", () => {
  it("accepts syntactically valid IPv4 and IPv6 addresses", () => {
    expect(isValidBindHost("127.0.0.1")).toBe(true);
    expect(isValidBindHost("0.0.0.0")).toBe(true);
    expect(isValidBindHost("::1")).toBe(true);
    expect(isValidBindHost("::")).toBe(true);
  });

  it("accepts syntactically valid DNS hostnames", () => {
    expect(isValidBindHost("localhost")).toBe(true);
    expect(isValidBindHost("oracle.internal")).toBe(true);
    expect(isValidBindHost("health-1.example.com")).toBe(true);
  });

  it("rejects malformed IP addresses and invalid hostnames", () => {
    expect(isValidBindHost("")).toBe(false);
    expect(isValidBindHost("   ")).toBe(false);
    expect(isValidBindHost("999.999.999.999")).toBe(false);
    expect(isValidBindHost("not a valid host")).toBe(false);
    expect(isValidBindHost("-bad.example.com")).toBe(false);
    expect(isValidBindHost("bad-.example.com")).toBe(false);
    expect(isValidBindHost("bad_host.example.com")).toBe(false);
  });
});

describe("startHealthServer (#1116)", () => {
  it("does not start a server when the feature is disabled", async () => {
    await expect(startHealthServer({}, {})).resolves.toBeUndefined();
  });

  it("starts the health server when ORACLE_HEALTH_PORT is configured", async () => {
    const port = await getAvailablePort();
    const server = await startHealthServer(
      { probes: [] },
      {
        ORACLE_HEALTH_PORT: String(port),
        ORACLE_HEALTH_HOST: "127.0.0.1",
      }
    );

    try {
      expect(server).toBeDefined();
      const response = await server?.app.inject({
        method: "GET",
        url: "/health/ready",
      });
      expect(response?.statusCode).toBe(200);
    } finally {
      await server?.close();
    }
  });

  it("prefers an explicitly supplied token over the environment token", async () => {
    const port = await getAvailablePort();
    const server = await startHealthServer(
      { requiredToken: "options-token", probes: [] },
      {
        ORACLE_HEALTH_PORT: String(port),
        ORACLE_HEALTH_HOST: "127.0.0.1",
        ORACLE_HEALTH_TOKEN: "environment-token",
      }
    );

    try {
      const accepted = await server?.app.inject({
        method: "GET",
        url: "/health/ready",
        headers: { "x-health-token": "options-token" },
      });
      const rejected = await server?.app.inject({
        method: "GET",
        url: "/health/ready",
        headers: { "x-health-token": "environment-token" },
      });
      expect(accepted?.statusCode).toBe(200);
      expect(rejected?.statusCode).toBe(401);
    } finally {
      await server?.close();
    }
  });
});
