import { describe, it, expect, beforeEach } from "vitest";
import {
  incrementOrdersShed,
  setCurrentLag,
  setShedState,
  getMetrics,
  resetMetrics,
  LAG_HISTOGRAM_BUCKETS,
  DEFAULT_SHED_THRESHOLD,
} from "./lag-metrics.js";
import { metricsRegistry } from "./metrics.js";

describe("lag-metrics — histogram vs gauge for Grafana alerts (#981)", () => {
  beforeEach(() => {
    resetMetrics();
  });

  it("registers the lag signal as a Prometheus histogram, not only a gauge", async () => {
    // Type is declared even before any observation.
    expect(await metricsRegistry.metrics()).toContain(
      "# TYPE vatix_settlement_lag histogram"
    );

    // After observations, the derived series needed for
    // histogram_quantile()/rate() are exposed.
    setCurrentLag(42);
    const exposition = await metricsRegistry.metrics();
    expect(exposition).toContain("vatix_settlement_lag_bucket");
    expect(exposition).toContain("vatix_settlement_lag_sum");
    expect(exposition).toContain("vatix_settlement_lag_count");
  });

  it("also keeps an instantaneous gauge for dashboards", async () => {
    const exposition = await metricsRegistry.metrics();
    expect(exposition).toContain("# TYPE vatix_settlement_lag_current gauge");
  });

  it("exposes orders-shed as a counter and shedding as a 0/1 gauge", async () => {
    const exposition = await metricsRegistry.metrics();
    expect(exposition).toContain("# TYPE vatix_orders_shed_total counter");
    expect(exposition).toContain("# TYPE vatix_admission_shedding gauge");
  });

  it("uses buckets that straddle the default shed threshold", () => {
    expect(LAG_HISTOGRAM_BUCKETS).toContain(DEFAULT_SHED_THRESHOLD);
    expect(Math.min(...LAG_HISTOGRAM_BUCKETS)).toBeLessThan(
      DEFAULT_SHED_THRESHOLD
    );
    expect(Math.max(...LAG_HISTOGRAM_BUCKETS)).toBeGreaterThan(
      DEFAULT_SHED_THRESHOLD
    );
  });

  it("keeps LAG_HISTOGRAM_BUCKETS strictly ascending", () => {
    for (let i = 1; i < LAG_HISTOGRAM_BUCKETS.length; i++) {
      expect(LAG_HISTOGRAM_BUCKETS[i]).toBeGreaterThan(
        LAG_HISTOGRAM_BUCKETS[i - 1]
      );
    }
  });

  it("exposes a le=\"500\" bucket boundary on the registered histogram", async () => {
    setCurrentLag(DEFAULT_SHED_THRESHOLD);

    const exposition = await metricsRegistry.getSingleMetricAsString(
      "vatix_settlement_lag"
    );
    const bucketLine = exposition
      .split("\n")
      .find((line) =>
        line.startsWith("vatix_settlement_lag_bucket") &&
        line.includes(`le="${DEFAULT_SHED_THRESHOLD}"`)
      );
    expect(bucketLine).toBeDefined();
    const count = Number(bucketLine!.trim().split(/\s+/).pop());
    expect(count).toBeGreaterThan(0);
  });

  it("setCurrentLag records an observation in the histogram and sets the gauge", async () => {
    setCurrentLag(120);
    setCurrentLag(600);

    const exposition = await metricsRegistry.metrics();
    // Two observations recorded.
    expect(exposition).toMatch(/vatix_settlement_lag_count\{[^}]*\} 2/);
    // le="250" bucket has the 120 observation but not the 600 one.
    expect(exposition).toMatch(
      /vatix_settlement_lag_bucket\{le="250"[^}]*\} 1/
    );
    expect(exposition).toMatch(
      /vatix_settlement_lag_bucket\{le="1000"[^}]*\} 2/
    );
    // Instantaneous gauge reflects the most recent value.
    expect(exposition).toMatch(/vatix_settlement_lag_current\{[^}]*\} 600/);
  });

  it("setCurrentLag replaces the gauge value but accumulates into the histogram", async () => {
    setCurrentLag(120);
    setCurrentLag(600);

    // The in-process mirror holds only the latest sample, not a running total.
    expect(getMetrics().current_lag_gauge).toBe(600);

    // The histogram keeps every observation, so its sum is 120 + 600.
    const exposition = await metricsRegistry.getSingleMetricAsString(
      "vatix_settlement_lag"
    );
    expect(exposition).toMatch(/vatix_settlement_lag_sum(\{[^}]*\})? 720/);
  });

  it("incrementOrdersShed and setShedState update their series", async () => {
    incrementOrdersShed(3);
    setShedState(true);

    const exposition = await metricsRegistry.metrics();
    expect(exposition).toMatch(/vatix_orders_shed_total\{[^}]*\} 3/);
    expect(exposition).toMatch(/vatix_admission_shedding\{[^}]*\} 1/);
  });

  it("keeps the legacy getMetrics() shape working for existing callers", () => {
    incrementOrdersShed(2);
    setCurrentLag(42);
    setShedState(true);

    expect(getMetrics()).toEqual({
      orders_shed_total: 2,
      current_lag_gauge: 42,
      shed_state_gauge: 1,
    });
  });

  it("resetMetrics clears both the mirrors and the Prometheus series", async () => {
    incrementOrdersShed(5);
    setCurrentLag(300);
    setShedState(true);
    expect(await metricsRegistry.metrics()).toContain(
      "vatix_settlement_lag_bucket"
    );

    resetMetrics();

    expect(getMetrics()).toEqual({
      orders_shed_total: 0,
      current_lag_gauge: 0,
      shed_state_gauge: 0,
    });
    const exposition = await metricsRegistry.metrics();
    // Histogram observations are cleared (prom-client emits no derived
    // series until the next observation).
    expect(exposition).not.toContain("vatix_settlement_lag_bucket");
    expect(exposition).toMatch(/vatix_orders_shed_total\{[^}]*\} 0/);
    expect(exposition).toMatch(/vatix_settlement_lag_current\{[^}]*\} 0/);
  });
});
