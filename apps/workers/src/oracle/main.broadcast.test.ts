/**
 * Locks the documented behavior of `broadcastAndConfirm` (#1654): it
 * broadcasts the signed resolution, persists the tx hash the instant it is
 * known (before polling for confirmation), then polls until the tx is
 * confirmed or definitively fails.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const mocks = vi.hoisted(() => {
  // Importing main.ts runs bootstrap(); make it bail out immediately and
  // keep it from exiting the test process.
  vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  return {
    getAccount: vi.fn(),
    prepareTransaction: vi.fn(),
    sendTransaction: vi.fn(),
    getTransaction: vi.fn(),
    sign: vi.fn(),
    recordBroadcast: vi.fn(),
    recordConfirmed: vi.fn(),
    resetForRetry: vi.fn(),
    ambiguousInc: vi.fn(),
  };
});

vi.mock("dotenv/config", () => ({}));
vi.mock("@vatix/shared/config.js", () => ({
  loadOracleWorkerConfig: () => {
    throw new Error("bootstrap disabled in tests");
  },
}));
vi.mock("../../../../src/services/prisma.js", () => ({
  getPrismaClient: vi.fn(),
  disconnectPrisma: vi.fn(),
}));
vi.mock("../../../../src/services/redis.js", () => ({ redis: {} }));
vi.mock("./bullmq-submission-queue.js", () => ({
  BullMQSubmissionQueue: vi.fn(),
  createOracleSubmissionWorker: vi.fn(),
}));
vi.mock("../../../../src/services/metrics.js", () => ({
  oracleSubmissionAmbiguousTotal: { inc: mocks.ambiguousInc },
}));
vi.mock("./submission-reconciliation.js", () => ({
  checkOnChainStatus: vi.fn(),
  claimSubmissionIntent: vi.fn(),
  computePayloadHash: vi.fn(),
  reconcileInFlightSubmissions: vi.fn(),
  recordBroadcast: mocks.recordBroadcast,
  recordConfirmed: mocks.recordConfirmed,
  resetForRetry: mocks.resetForRetry,
}));
vi.mock("@stellar/stellar-sdk", () => ({
  Keypair: {
    fromSecret: vi.fn(() => ({ publicKey: () => "GORACLEPUBLICKEY" })),
  },
  Contract: vi.fn().mockImplementation(
    class {
      call = vi.fn((method: string) => ({ method }));
    }
  ),
  TransactionBuilder: vi.fn().mockImplementation(
    class {
      addOperation = vi.fn().mockReturnThis();
      setTimeout = vi.fn().mockReturnThis();
      build = vi.fn(() => ({}));
    }
  ),
  nativeToScVal: vi.fn((value: unknown) => value),
  rpc: {
    Server: vi.fn().mockImplementation(
      class {
        getAccount = mocks.getAccount;
        prepareTransaction = mocks.prepareTransaction;
        sendTransaction = mocks.sendTransaction;
        getTransaction = mocks.getTransaction;
      }
    ),
    Api: {
      GetTransactionStatus: {
        SUCCESS: "SUCCESS",
        FAILED: "FAILED",
        NOT_FOUND: "NOT_FOUND",
      },
    },
  },
  xdr: {},
}));

import { broadcastAndConfirm } from "./main.js";

const STELLAR = {
  rpcUrl: "https://rpc.test",
  contractId: "CCONTRACTTEST",
  networkPassphrase: "Test SDF Network ; September 2015",
  signerSecret: "SBTESTSECRETKEY",
};

const REPORT = {
  payload: { marketId: "market-1", outcome: true },
  signature: Buffer.from("sig").toString("base64"),
  publicKey: "GORACLEPUBLICKEY",
} as any;

const logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as any;
const prisma = {} as any;

function run() {
  return broadcastAndConfirm(REPORT, "hash-abc", 2, STELLAR as any, prisma, logger);
}

describe("broadcastAndConfirm (#1654)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.getAccount.mockResolvedValue({});
    mocks.prepareTransaction.mockResolvedValue({ sign: mocks.sign });
    mocks.sendTransaction.mockResolvedValue({ status: "PENDING", hash: "tx-1" });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("persists the tx hash before polling, then records confirmation", async () => {
    mocks.getTransaction
      .mockResolvedValueOnce({ status: "NOT_FOUND" })
      .mockResolvedValueOnce({ status: "SUCCESS", ledger: 42 });

    const promise = run();
    await vi.runAllTimersAsync();

    await expect(promise).resolves.toBe("tx-1");
    expect(mocks.sign).toHaveBeenCalledTimes(1);
    expect(mocks.recordBroadcast).toHaveBeenCalledWith(prisma, {
      marketId: "market-1",
      payloadHash: "hash-abc",
      txHash: "tx-1",
      attempts: 2,
    });
    // The hash is durable before the first confirmation poll.
    expect(mocks.recordBroadcast.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.getTransaction.mock.invocationCallOrder[0]
    );
    expect(mocks.getTransaction).toHaveBeenCalledTimes(2);
    expect(mocks.recordConfirmed).toHaveBeenCalledWith(prisma, {
      marketId: "market-1",
      payloadHash: "hash-abc",
      txHash: "tx-1",
    });
    expect(mocks.resetForRetry).not.toHaveBeenCalled();
  });

  it("throws without persisting when the broadcast itself errors", async () => {
    mocks.sendTransaction.mockResolvedValue({ status: "ERROR", hash: "tx-bad" });

    const assertion = expect(run()).rejects.toThrow(/status=ERROR/);
    await vi.runAllTimersAsync();
    await assertion;

    expect(mocks.recordBroadcast).not.toHaveBeenCalled();
    expect(mocks.getTransaction).not.toHaveBeenCalled();
  });

  it("resets the row for retry and throws when the tx fails on-chain", async () => {
    mocks.getTransaction.mockResolvedValue({ status: "FAILED" });

    const assertion = expect(run()).rejects.toThrow(/failed on-chain: hash=tx-1/);
    await vi.runAllTimersAsync();
    await assertion;

    expect(mocks.recordBroadcast).toHaveBeenCalledTimes(1);
    expect(mocks.resetForRetry).toHaveBeenCalledWith(prisma, {
      marketId: "market-1",
      payloadHash: "hash-abc",
      attempts: 2,
    });
    expect(mocks.recordConfirmed).not.toHaveBeenCalled();
  });

  it("treats a poll timeout as ambiguous, leaving the persisted hash in place", async () => {
    mocks.getTransaction.mockResolvedValue({ status: "NOT_FOUND" });

    const assertion = expect(run()).rejects.toMatchObject({
      name: "AmbiguousSubmissionError",
    });
    await vi.runAllTimersAsync();
    await assertion;

    expect(mocks.recordBroadcast).toHaveBeenCalledTimes(1);
    expect(mocks.getTransaction).toHaveBeenCalledTimes(30);
    expect(mocks.ambiguousInc).toHaveBeenCalledTimes(1);
    expect(mocks.recordConfirmed).not.toHaveBeenCalled();
    expect(mocks.resetForRetry).not.toHaveBeenCalled();
  });
});
