import { describe, it, expect, vi } from "vitest";
import { createPositions } from "./seed.js";

describe("createPositions (documented behavior)", () => {
  it("maps fields and sets isSettled only for RESOLVED markets (CANCELLED/ACTIVE unsettled)", async () => {
    const createManyAndReturn = vi.fn(async ({ data }: { data: any[] }) => data);
    const prisma = {
      userPosition: { createManyAndReturn },
    } as any;

    const markets = [
      { id: "m-active", status: "ACTIVE" },
      { id: "m-resolved", status: "RESOLVED" },
      { id: "m-cancelled", status: "CANCELLED" },
    ];

    const result = await createPositions(prisma, markets);

    expect(createManyAndReturn).toHaveBeenCalledTimes(1);
    const data = createManyAndReturn.mock.calls[0][0].data;

    // one position batch per market (5 users each) = 15
    expect(data).toHaveLength(15);
    expect(result).toHaveLength(15);

    // Field mapping / types as documented
    for (const row of data) {
      expect(typeof row.yesShares).toBe("number");
      expect(typeof row.noShares).toBe("number");
      expect(typeof row.lockedCollateral).toBe("string"); // Decimal(20,8) passed as string
      expect(row.lockedCollateral).toMatch(/^\d+\.\d{8}$/);
      expect(typeof row.isSettled).toBe("boolean");
    }

    const byMarket = (id: string) => data.filter((r: any) => r.marketId === id);
    expect(byMarket("m-resolved").every((r: any) => r.isSettled === true)).toBe(true);
    expect(byMarket("m-active").every((r: any) => r.isSettled === false)).toBe(true);
    // CANCELLED markets are not settled (documented failure/negative case)
    expect(byMarket("m-cancelled").every((r: any) => r.isSettled === false)).toBe(true);
  });
});
