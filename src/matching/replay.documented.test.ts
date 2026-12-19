import { describe, it, expect } from "vitest";
import { replayEvents, type ReplayEvent } from "./replay.js";

/**
 * Locks the documented contract of `replayEvents`:
 *  - events are applied strictly in the order given (no re-sorting)
 *  - each `create` runs through the real matching engine against the book
 *  - each `cancel` removes the order with no trade side effects
 *  - a `cancel` for an unknown id throws an Error naming that id
 */
const MARKET = "market-doc";
const A = "GAAAA0000000000000000000000000000000000000000000000000001";
const B = "GBBBB0000000000000000000000000000000000000000000000000002";

function create(
  id: string,
  user: string,
  side: "BUY" | "SELL",
  price: number,
  quantity: number,
  timestamp: number
): ReplayEvent {
  return { type: "create", id, userAddress: user, side, price, quantity, timestamp };
}

describe("replayEvents (documented contract)", () => {
  it("matches crossing creates through the engine and tracks fills", () => {
    const { trades, orders, book } = replayEvents(MARKET, "YES", [
      create("ask-1", A, "SELL", 0.5, 100, 1),
      create("bid-1", B, "BUY", 0.5, 40, 2),
    ]);

    expect(trades).toHaveLength(1);
    expect(trades[0].buyOrderId).toBe("bid-1");
    expect(trades[0].sellOrderId).toBe("ask-1");
    expect(trades[0].quantity).toBe(40);

    expect(orders.get("bid-1")).toMatchObject({ filledQuantity: 40, remaining: 0 });
    expect(orders.get("ask-1")).toMatchObject({ filledQuantity: 40, remaining: 60 });
    expect(book.getBestAsk()?.id).toBe("ask-1");
    expect(book.getBestBid()).toBeNull();
  });

  it("applies events in the given order, not by timestamp", () => {
    // The BUY arrives first in the stream despite a later timestamp, so it
    // rests and the SELL becomes the taker.
    const { trades } = replayEvents(MARKET, "YES", [
      create("bid-1", B, "BUY", 0.6, 10, 200),
      create("ask-1", A, "SELL", 0.6, 10, 100),
    ]);
    expect(trades).toHaveLength(1);
    expect(trades[0].buyOrderId).toBe("bid-1");
    expect(trades[0].sellOrderId).toBe("ask-1");
  });

  it("cancel removes the order without producing trades", () => {
    const { trades, orders, book } = replayEvents(MARKET, "YES", [
      create("ask-1", A, "SELL", 0.5, 10, 1),
      { type: "cancel", id: "ask-1", timestamp: 2 },
      create("bid-1", B, "BUY", 0.5, 10, 3),
    ]);
    expect(trades).toHaveLength(0);
    expect(orders.get("ask-1")).toMatchObject({ filledQuantity: 0, remaining: 0 });
    expect(book.getBestAsk()).toBeNull();
    expect(book.getBestBid()?.id).toBe("bid-1");
  });

  it("throws naming the id when a cancel references an unknown order", () => {
    expect(() =>
      replayEvents(MARKET, "YES", [{ type: "cancel", id: "ghost-9", timestamp: 1 }])
    ).toThrow(/ghost-9/);
  });
});
