/**
 * parseCollateralDepositedEvents (#1659): a batch parse skips
 * non-collateral-deposited events silently (no deposit, no error), while
 * malformed collateral events are reported in `errors`.
 */
import { describe, it, expect, vi } from "vitest";
import { nativeToScVal } from "@stellar/stellar-sdk";
import {
  parseCollateralDepositedEvents,
  CollateralDepositedErrorCode,
} from "./collateralDepositedParser.js";
import { CollateralDepositedParseError } from "./types.js";
import type { RawChainEvent } from "./types.js";
import type { Telemetry } from "./telemetry.js";

const COLLATERAL_TOPIC = nativeToScVal("collateral_deposited", {
  type: "symbol",
}).toXDR("base64");
const TRADE_TOPIC = nativeToScVal("trade_executed", { type: "symbol" }).toXDR(
  "base64"
);

function event(id: string, overrides: Partial<RawChainEvent> = {}): RawChainEvent {
  return {
    id,
    ledger: 100,
    ledgerClosedAt: "2024-10-01T00:00:00Z",
    contractId: "CDEPOSIT",
    type: "contract",
    pagingToken: `token-${id}`,
    eventIndex: 0,
    valueXdr: nativeToScVal(["GACCOUNT1234", 7, 500_000_000n]).toXDR("base64"),
    topicsXdr: [COLLATERAL_TOPIC],
    ...overrides,
  };
}

describe("parseCollateralDepositedEvents", () => {
  it("returns empty results for an empty batch", () => {
    expect(parseCollateralDepositedEvents([])).toEqual({ deposits: [], errors: [] });
  });

  it("silently skips other topics, empty topics and undecodable topics", () => {
    const result = parseCollateralDepositedEvents(
      [
        event("other", { topicsXdr: [TRADE_TOPIC] }),
        event("none", { topicsXdr: [] }),
        event("garbage", { topicsXdr: ["!!not-xdr!!"] }),
      ],
      { nodeEnv: "test" }
    );
    expect(result.deposits).toEqual([]);
    expect(result.errors).toEqual([]);
  });

  it("keeps only collateral deposits from a mixed batch, in order", () => {
    const result = parseCollateralDepositedEvents(
      [
        event("d1"),
        event("skip", { topicsXdr: [TRADE_TOPIC] }),
        event("d2", {
          valueXdr: nativeToScVal(["GACCOUNT5678", 9, 10_000_000n]).toXDR("base64"),
        }),
      ],
      { nodeEnv: "test" }
    );
    expect(result.errors).toEqual([]);
    expect(result.deposits.map((d) => d.eventId)).toEqual(["d1", "d2"]);
    expect(result.deposits[1]).toMatchObject({
      account: "GACCOUNT5678",
      marketId: "9",
      amountRaw: 10_000_000n,
    });
  });

  it("records skipped events only as unknown_topics telemetry", () => {
    const record = vi.fn();
    const telemetry = { record } as unknown as Telemetry;
    parseCollateralDepositedEvents([event("skip", { topicsXdr: [TRADE_TOPIC] })], {
      telemetry,
      nodeEnv: "test",
    });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0]).toBe("indexer.parser.unknown_topics");
  });

  it("does not skip malformed collateral events: they land in errors", () => {
    const result = parseCollateralDepositedEvents(
      [
        event("bad-xdr", { valueXdr: "!!not-xdr!!" }),
        event("zero", {
          valueXdr: nativeToScVal(["GACCOUNT1234", 7, 0n]).toXDR("base64"),
        }),
        event("ok"),
      ],
      { nodeEnv: "test" }
    );
    expect(result.deposits.map((d) => d.eventId)).toEqual(["ok"]);
    expect(result.errors).toHaveLength(2);
    expect(result.errors.every((e) => e instanceof CollateralDepositedParseError)).toBe(
      true
    );
    expect(result.errors.map((e) => e.errorCode)).toEqual([
      CollateralDepositedErrorCode.BAD_VALUE_XDR,
      CollateralDepositedErrorCode.ZERO_AMOUNT,
    ]);
  });
});
