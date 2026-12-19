import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { FastifyInstance } from "fastify";
import { authRoutes } from "./auth.js";
import { errorHandler } from "../middleware/errorHandler.js";

const { mockIssueChallenge } = vi.hoisted(() => ({
  mockIssueChallenge: vi.fn(),
}));

vi.mock("../middleware/nonceStore.js", () => ({
  issueChallenge: mockIssueChallenge,
}));

describe("authRoutes (documented behavior)", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = Fastify({ logger: false });
    app.setErrorHandler(errorHandler);
    await app.register(authRoutes);
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await app.close();
  });

  it("issues a challenge nonce that must be echoed as x-nonce and expires after ttlSeconds", async () => {
    mockIssueChallenge.mockResolvedValue({
      nonce: "nonce-123",
      expiresAt: 1_700_000_000_000,
      ttlSeconds: 300,
    });

    const res = await app.inject({
      method: "POST",
      url: "/auth/challenge",
      payload: {
        userAddress: "GDOJST3RPQKJMPOAJ53CFV3ZUMZL3UX7TD53WQZCK7WJELWJIJH67CDP",
      },
    });

    expect(res.statusCode).toBe(201);
    expect(mockIssueChallenge).toHaveBeenCalledWith(
      "GDOJST3RPQKJMPOAJ53CFV3ZUMZL3UX7TD53WQZCK7WJELWJIJH67CDP"
    );
    expect(res.json()).toEqual({
      nonce: "nonce-123",
      expiresAt: new Date(1_700_000_000_000).toISOString(),
      ttlSeconds: 300,
    });
  });

  it("rejects an invalid userAddress (failure path)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/auth/challenge",
      payload: { userAddress: "not-a-stellar-address" },
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().error).toContain("Invalid userAddress");
    expect(mockIssueChallenge).not.toHaveBeenCalled();
  });
});
