import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { FastifyInstance } from "fastify";
import { Keypair } from "@stellar/stellar-sdk";
import {
  buildCancellationMessage,
  verifyStellarCancellationSignature,
} from "./stellarAuth.js";
import { errorHandler } from "./errorHandler.js";

const NONCE = "test-nonce";
vi.mock("./nonceStore.js", () => ({
  consumeNonce: vi.fn(async () => true),
}));

describe("verifyStellarCancellationSignature (documented behavior)", () => {
  let app: FastifyInstance;
  const keypair = Keypair.random();
  const userAddress = keypair.publicKey();
  const orderId = "order-123";

  function headers(ts = Date.now()) {
    const signature = Buffer.from(
      keypair.sign(
        buildCancellationMessage({
          orderId,
          nonce: NONCE,
          timestamp: ts,
          userAddress,
        })
      )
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
    app.post(
      "/orders/:id/cancel",
      { preHandler: verifyStellarCancellationSignature },
      async () => ({ ok: true })
    );
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    vi.clearAllMocks();
  });

  it("verifies wallet ownership for cancellation using signed orderId+nonce+timestamp+userAddress message", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/orders/${orderId}/cancel`,
      headers: headers(),
      payload: { userAddress },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });

  it("returns 401 for an invalid/missing signature (documented auth failure)", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/orders/${orderId}/cancel`,
      headers: {
        "x-timestamp": String(Date.now()),
        "x-nonce": NONCE,
        // missing x-signature
      },
      payload: { userAddress },
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().error).toContain("x-signature");
  });
});
