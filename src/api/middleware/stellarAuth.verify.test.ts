import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { FastifyInstance } from "fastify";
import { Keypair } from "@stellar/stellar-sdk";
import {
  buildSignableMessage,
  verifyStellarSignature,
} from "./stellarAuth.js";
import { errorHandler } from "./errorHandler.js";

const NONCE = "test-nonce";
vi.mock("./nonceStore.js", () => ({
  consumeNonce: vi.fn(async () => true),
}));

describe("verifyStellarSignature (documented behavior)", () => {
  let app: FastifyInstance;
  const keypair = Keypair.random();
  const userAddress = keypair.publicKey();

  const body = {
    marketId: "market-1",
    userAddress,
    side: "BUY",
    outcome: "YES",
    price: 0.6,
    quantity: 100,
  };

  function headers(ts = Date.now()) {
    const signature = Buffer.from(
      keypair.sign(buildSignableMessage({ ...body, nonce: NONCE, timestamp: ts }))
    ).toString("base64");
    return {
      "x-signature": signature,
      "x-timestamp": String(ts),
      "x-nonce": NONCE,
    };
  }

  beforeEach(async () => {
    app = Fastify({ logger: false });
    app.setErrorHandler(errorHandler);
    app.post("/protected", { preHandler: verifyStellarSignature }, async () => ({
      ok: true,
    }));
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    vi.clearAllMocks();
  });

  it("enforces wallet ownership using x-signature/x-timestamp/x-nonce and the canonical body+timestamp+nonce message", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/protected",
      headers: headers(),
      payload: body,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });

  it("rejects a stale timestamp (replay window) with 401 as documented", async () => {
    const staleTs = Date.now() - 6 * 60 * 1000; // outside ±5 min
    const res = await app.inject({
      method: "POST",
      url: "/protected",
      headers: headers(staleTs),
      payload: body,
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().error).toContain("expired");
  });
});
