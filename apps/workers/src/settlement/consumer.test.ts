import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { bootstrap } from './consumer';

describe('settlement consumer bootstrap', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('quarantines a tradeId after repeated permanent failures', async () => {
    const quarantine = vi.fn();
    const handle = vi.fn().mockRejectedValue(new Error('permanent failure'));

    const consumer = bootstrap({
      handle,
      quarantine,
      maxPermanentFailures: 3,
    });

    await consumer.process({ tradeId: 'trade-1' });
    await consumer.process({ tradeId: 'trade-1' });
    expect(quarantine).not.toHaveBeenCalled();

    await consumer.process({ tradeId: 'trade-1' });
    expect(quarantine).toHaveBeenCalledWith('trade-1');
  });

  it('does not quarantine a tradeId that has not exceeded the permanent failure threshold', async () => {
    const quarantine = vi.fn();
    const handle = vi.fn().mockRejectedValue(new Error('permanent failure'));

    const consumer = bootstrap({
      handle,
      quarantine,
      maxPermanentFailures: 3,
    });

    await consumer.process({ tradeId: 'trade-2' });
    await consumer.process({ tradeId: 'trade-2' });

    expect(quarantine).not.toHaveBeenCalled();
  });
});
