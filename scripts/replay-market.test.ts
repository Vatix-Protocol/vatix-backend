import { describe, expect, it, vi } from "vitest";

vi.mock("../src/services/prisma.js", () => ({ getPrismaClient: vi.fn() }));
vi.mock("../src/services/redis.js", () => ({ redis: { get: vi.fn(), disconnect: vi.fn() } }));
vi.mock("../src/services/metrics.js", () => ({ replayDivergenceTotal: { inc: vi.fn() } }));

import { buildReplayEvents } from "./replay-market.js";

const t0 = new Date("2026-01-01T00:00:00.000Z").getTime();
const at = (s: number) => new Date(t0 + s * 1000);

function order(
  id: string,
  createdSec: number,
  status = "OPEN",
  side: "BUY" | "SELL" = "BUY"
) {
  return {
    id,
    userAddress: `G${id.toUpperCase()}`,
    side,
    price: 0.5,
    quantity: 10,
    createdAt: at(createdSec),
    status,
  } as Parameters<typeof buildReplayEvents>[0][number];
}

function trade(buyOrderId: string, sellOrderId: string, tradedSec: number) {
  return { buyOrderId, sellOrderId, quantity: 1, price: "0.5", tradedAt: at(tradedSec) };
}

const seq = (events: ReturnType<typeof buildReplayEvents>["events"]) =>
  events.map((e) => `${e.type}:${e.id}`);

describe("buildReplayEvents — cancel anchoring", () => {
  it("orders create events by createdAt (id as tiebreak) and emits no cancels for non-cancelled orders", () => {
    const { events, ambiguous } = buildReplayEvents(
      [order("b", 2), order("a", 1), order("c", 2)],
      []
    );
    expect(seq(events)).toEqual(["create:a", "create:b", "create:c"]);
    expect(ambiguous).toEqual([]);
  });

  it("anchors a never-touched cancel immediately after its own create event and does not mark it ambiguous", () => {
    const { events, ambiguous } = buildReplayEvents(
      [order("a", 1, "CANCELLED"), order("b", 2), order("c", 3)],
      []
    );
    expect(seq(events)).toEqual(["create:a", "cancel:a", "create:b", "create:c"]);
    expect(ambiguous).toEqual([]);
  });

  it("anchors a filled-then-cancelled order after the last trade that touched it (later taker) and marks it ambiguous", () => {
    // a (maker, BUY) is hit first by b, then later by c; a is then cancelled.
    const { events, ambiguous } = buildReplayEvents(
      [
        order("a", 1, "CANCELLED", "BUY"),
        order("b", 2, "FILLED", "SELL"),
        order("c", 3, "FILLED", "SELL"),
        order("d", 4, "OPEN", "SELL"),
      ],
      [trade("a", "b", 2), trade("a", "c", 3)]
    );
    expect(seq(events)).toEqual([
      "create:a",
      "create:b",
      "create:c",
      "cancel:a",
      "create:d",
    ]);
    expect(ambiguous).toEqual(["a"]);
  });

  it("anchors after its own create when the cancelled order was itself the (later) taker", () => {
    const { events, ambiguous } = buildReplayEvents(
      [order("m", 1, "OPEN", "SELL"), order("t", 2, "CANCELLED", "BUY"), order("x", 3)],
      [trade("t", "m", 2)]
    );
    expect(seq(events)).toEqual(["create:m", "create:t", "cancel:t", "create:x"]);
    expect(ambiguous).toEqual(["t"]);
  });

  it("never anchors a cancel at the very start or the very end of the stream (failure path for naive guesses)", () => {
    const { events } = buildReplayEvents(
      [order("a", 1, "CANCELLED"), order("b", 2, "FILLED", "SELL"), order("z", 9)],
      [trade("a", "b", 2)]
    );
    const s = seq(events);
    expect(s.indexOf("cancel:a")).toBeGreaterThan(s.indexOf("create:b"));
    expect(s.indexOf("cancel:a")).toBeLessThan(s.indexOf("create:z"));
  });
});
