/**
 * Locks the documented behavior of `reconcileBeforeResubmit` (#1737): a
 * submission left SUBMITTED by a previous process is reconciled against the
 * chain before anything is resubmitted — a confirmed tx is recorded as
 * confirmed, a definitively failed tx is cleared for retry, and an ambiguous
 * one keeps its durable row and stops the job.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

const mocks = vi.hoisted(() => {
  // Importing main.ts runs bootstrap(); make it bail out immediately and
  // keep it from exiting the test process.
  vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  return {
    checkOnChainStatus: vi.fn(),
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
  checkOnChainStatus: mocks.checkOnChainStatus,
  claimSubmissionIntent: vi.fn(),
  computePayloadHash: vi.fn(),
  reconcileInFlightSubmissions: vi.fn(),
  recordBroadcast: vi.fn(),
  recordConfirmed: mocks.recordConfirmed,
  resetForRetry: mocks.resetForRetry,
}));
vi.mock("@stellar/stellar-sdk", () => ({
  Keypair: {
    fromSecret: vi.fn(() => ({ publicKey: () => "GORACLEPUBLICKEY" })),
  },
  Contract: vi.fn(),
  TransactionBuilder: vi.fn(),
  nativeToScVal: vi.fn(),
  rpc: {
    Server: vi.fn().mockImplementation(
      class {
        getAccount = vi.fn();
        prepareTransaction = vi.fn();
        sendTransaction = vi.fn();
        getTransaction = vi.fn();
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

import { reconcileBeforeResubmit } from "./main.js";

const STELLAR = {
  rpcUrl: "https://rpc.test",
  contractId: "CCONTRACTTEST",
  networkPassphrase: "Test SDF Network ; September 2015",
  signerSecret: "SBTESTSECRETKEY",
} as any;

const logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as any;

const prisma = {} as any;

const INTENT = {
  marketId: "market-1",
  payloadHash: "hash-abc",
  txHash: "tx-1",
  attempts: 2,
  status: "SUBMITTED",
  broadcastAt: new Date("2026-12-23T00:00:00.000Z"),
} as any;

function run() {
  return reconcileBeforeResubmit(
    "market-1",
    "hash-abc",
    INTENT,
    STELLAR,
    prisma,
    logger
  );
}

describe("reconcileBeforeResubmit (#1737)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rechecks the prior tx on the chain with its broadcast time", async () => {
    mocks.checkOnChainStatus.mockResolvedValue("CONFIRMED");

    await run();

    expect(mocks.checkOnChainStatus).toHaveBeenCalledWith(
      expect.anything(),
      "tx-1",
      INTENT.broadcastAt
    );
  });

  it("records the confirmation instead of resubmitting when the prior tx is on-chain", async () => {
    mocks.checkOnChainStatus.mockResolvedValue("CONFIRMED");

    await run();

    expect(mocks.recordConfirmed).toHaveBeenCalledWith(prisma, {
      marketId: "market-1",
      payloadHash: "hash-abc",
      txHash: "tx-1",
    });
    expect(mocks.resetForRetry).not.toHaveBeenCalled();
    expect(mocks.ambiguousInc).not.toHaveBeenCalled();
  });

  it("clears the row for retry and throws when the prior tx is definitively not included", async () => {
    mocks.checkOnChainStatus.mockResolvedValue("FAILED");

    await expect(run()).rejects.toThrow(
      /previous resolve_market tx tx-1 not included, cleared for resubmission/
    );

    expect(mocks.resetForRetry).toHaveBeenCalledWith(prisma, {
      marketId: "market-1",
      payloadHash: "hash-abc",
      attempts: 2,
    });
    expect(mocks.recordConfirmed).not.toHaveBeenCalled();
    expect(mocks.ambiguousInc).not.toHaveBeenCalled();
  });

  it("counts the submission as ambiguous and leaves the durable row untouched when the chain cannot say", async () => {
    mocks.checkOnChainStatus.mockResolvedValue("AMBIGUOUS");

    await expect(run()).rejects.toMatchObject({
      name: "AmbiguousSubmissionError",
    });

    expect(mocks.ambiguousInc).toHaveBeenCalledTimes(1);
    expect(mocks.recordConfirmed).not.toHaveBeenCalled();
    expect(mocks.resetForRetry).not.toHaveBeenCalled();
  });
});
