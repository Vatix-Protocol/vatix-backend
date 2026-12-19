import { describe, it, expect } from "vitest";
import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import {
  parseCollateralDepositedEvent,
  CollateralDepositedErrorCode,
} from "./collateralDepositedParser.js";
import { CollateralDepositedParseError } from "./types.js";
import type { RawChainEvent } from "./types.js";

/**
 * Locks the documented contract of `parseCollateralDepositedEvent`:
 * "Parse a single RawChainEvent into a NormalizedCollateralDeposit.
 *  Expected on-chain value: Vec [ account: str, market_id: u32, amount: i128 ]"
 * and its documented @throws on wrong topic / malformed payload / bad scale.
 */

const TOPIC = nativeToScVal("collateral_deposited", { type: "symbol" }).toXDR(
  "base64"
);

/** Encode exactly the documented on-chain shape with explicit ScVal types. */
function onChainValue(account: string, marketId: number, amount: bigint): string {
  return xdr.ScVal.scvVec([
    nativeToScVal(account, { type: "string" }),
    nativeToScVal(marketId, { type: "u32" }),
    nativeToScVal(amount, { type: "i128" }),
  ]).toXDR("base64");
}

function event(overrides: Partial<RawChainEvent> = {}): RawChainEvent {
  return {
    id: "0000000200-0000000002-0000000000",
    ledger: 200,
    ledgerClosedAt: "2025-01-01T00:00:00Z",
    contractId: "CVAULT",
    type: "contract",
    pagingToken: "pt-200",
    eventIndex: 0,
    valueXdr: onChainValue("GDEPOSITOR", 42, 12_345_678n),
    topicsXdr: [TOPIC],
    ...overrides,
  };
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(CollateralDepositedParseError);
    return (err as CollateralDepositedParseError).errorCode;
  }
  throw new Error("expected parseCollateralDepositedEvent to throw");
}

describe("parseCollateralDepositedEvent (documented contract)", () => {
  it("maps Vec[str, u32, i128] onto a NormalizedCollateralDeposit", () => {
    const e = event();
    expect(parseCollateralDepositedEvent(e, { nodeEnv: "production" })).toEqual({
      eventId: e.id,
      ledger: 200,
      ledgerClosedAt: "2025-01-01T00:00:00Z",
      contractId: "CVAULT",
      account: "GDEPOSITOR",
      marketId: "42",
      amountRaw: 12_345_678n,
    });
  });

  it("keeps the i128 amount as an exact bigint", () => {
    const amount = 9_999_999_999_999_999_999n; // > Number.MAX_SAFE_INTEGER
    const d = parseCollateralDepositedEvent(
      event({ valueXdr: onChainValue("GBIG", 1, amount) })
    );
    expect(typeof d.amountRaw).toBe("bigint");
    expect(d.amountRaw).toBe(amount);
  });

  it("throws WRONG_TOPIC when the topic is not collateral_deposited", () => {
    const other = nativeToScVal("trade_executed", { type: "symbol" }).toXDR(
      "base64"
    );
    expect(
      codeOf(() => parseCollateralDepositedEvent(event({ topicsXdr: [other] })))
    ).toBe(CollateralDepositedErrorCode.WRONG_TOPIC);
  });

  it("throws VALUE_NOT_TUPLE when the payload is not a 3-element Vec", () => {
    const twoFields = xdr.ScVal.scvVec([
      nativeToScVal("GDEPOSITOR", { type: "string" }),
      nativeToScVal(1, { type: "u32" }),
    ]).toXDR("base64");
    expect(
      codeOf(() => parseCollateralDepositedEvent(event({ valueXdr: twoFields })))
    ).toBe(CollateralDepositedErrorCode.VALUE_NOT_TUPLE);
  });

  it("throws BAD_ACCOUNT when the account field is not a string", () => {
    const badAccount = xdr.ScVal.scvVec([
      nativeToScVal(7, { type: "u32" }),
      nativeToScVal(1, { type: "u32" }),
      nativeToScVal(10n, { type: "i128" }),
    ]).toXDR("base64");
    expect(
      codeOf(() => parseCollateralDepositedEvent(event({ valueXdr: badAccount })))
    ).toBe(CollateralDepositedErrorCode.BAD_ACCOUNT);
  });

  it("throws on a zero i128 amount", () => {
    expect(
      codeOf(() =>
        parseCollateralDepositedEvent(
          event({ valueXdr: onChainValue("GDEPOSITOR", 1, 0n) })
        )
      )
    ).toBe(CollateralDepositedErrorCode.ZERO_AMOUNT);
  });
});
