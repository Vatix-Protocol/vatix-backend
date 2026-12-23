import { describe, it, expect, vi, afterEach } from "vitest";
import {
  PriceFetcher,
  PriceProviderNotAllowedError,
  PriceProviderAllowlistInvalidError,
  PRICE_PROVIDER_ALLOWLIST_ENV_VAR,
} from "./price-fetcher.js";

/**
 * resolveProviderAllowlist: "An explicit config list wins when both are
 * present; the environment is the operator-facing switch (see .env.example)."
 *
 * The helper is module-private, so it is exercised through the PriceFetcher
 * constructor, which is its only caller.
 */
describe("resolveProviderAllowlist precedence", () => {
  const makeLogger = () =>
    ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) as any;

  const build = (providerName: string, allowedProviders?: string[]) =>
    new PriceFetcher(makeLogger(), {
      assetId: "BTC",
      timeoutMs: 1000,
      primaryProvider: { name: providerName, fetchFn: async () => 42_000 },
      allowedProviders,
    });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("explicit config list wins over the environment allowlist", () => {
    vi.stubEnv(PRICE_PROVIDER_ALLOWLIST_ENV_VAR, "pyth");

    // Allowed by config only.
    expect(() => build("coingecko", ["coingecko"])).not.toThrow();
    // Allowed by env only -> rejected because config takes precedence.
    expect(() => build("pyth", ["coingecko"])).toThrow(
      PriceProviderNotAllowedError
    );
  });

  it("falls back to the environment allowlist when no config list is given", () => {
    vi.stubEnv(PRICE_PROVIDER_ALLOWLIST_ENV_VAR, "pyth");

    expect(() => build("pyth")).not.toThrow();
    expect(() => build("coingecko")).toThrow(PriceProviderNotAllowedError);
  });

  it("does not merge the two lists", () => {
    vi.stubEnv(PRICE_PROVIDER_ALLOWLIST_ENV_VAR, "pyth");

    expect(() => build("pyth", ["coingecko"])).toThrow(
      PriceProviderNotAllowedError
    );
  });

  it("an explicit config list is not affected by a broken environment value", () => {
    vi.stubEnv(PRICE_PROVIDER_ALLOWLIST_ENV_VAR, " , ,");

    expect(() => build("coingecko", ["coingecko"])).not.toThrow();
  });

  it("fails closed on a broken environment value when no config list is given", () => {
    vi.stubEnv(PRICE_PROVIDER_ALLOWLIST_ENV_VAR, " , ,");

    expect(() => build("coingecko")).toThrow(
      PriceProviderAllowlistInvalidError
    );
  });
});
