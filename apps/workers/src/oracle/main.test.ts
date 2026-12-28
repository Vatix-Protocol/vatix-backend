import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getTransaction: vi.fn(),
  getBlockHeight: vi.fn(),
  getLatestBlockhash: vi.fn(),
  sendRawTransaction: vi.fn(),
  clearPendingTx: vi.fn(),
  markPendingTx: vi.fn(),
}));

vi.mock('@solana/web3.js', () => ({
  Connection: vi.fn().mockImplementation(() => ({
    getTransaction: mocks.getTransaction,
    getBlockHeight: mocks.getBlockHeight,
    getLatestBlockhash: mocks.getLatestBlockhash,
    sendRawTransaction: mocks.sendRawTransaction,
  })),
  Keypair: { fromSecretKey: vi.fn() },
}));

vi.mock('./pendingTx', () => ({
  clearPendingTx: mocks.clearPendingTx,
  markPendingTx: mocks.markPendingTx,
}));

import { reconcileBeforeResubmit } from './main';

describe('reconcileBeforeResubmit', () => {
  it('reconciles a previously-broadcast unconfirmed tx against the chain instead of resubmitting', async () => {
    mocks.getTransaction.mockResolvedValue({ slot: 100, meta: { err: null } });
    mocks.sendRawTransaction.mockResolvedValue('sig');

    const result = await reconcileBeforeResubmit({
      signature: 'sig-1',
      lastValidBlockHeight: 200,
      rawTx: Buffer.from('tx'),
    } as any);

    expect(mocks.getTransaction).toHaveBeenCalledWith('sig-1', expect.anything());
    expect(mocks.sendRawTransaction).not.toHaveBeenCalled();
    expect(mocks.clearPendingTx).not.toHaveBeenCalled();
    expect(result).toBeTruthy();
  });

  it('does not clear the row when the tx is still unconfirmed but not timebound-expired', async () => {
    mocks.getTransaction.mockResolvedValue(null);
    mocks.getBlockHeight.mockResolvedValue(150);

    await reconcileBeforeResubmit({
      signature: 'sig-2',
      lastValidBlockHeight: 200,
      rawTx: Buffer.from('tx'),
    } as any);

    expect(mocks.clearPendingTx).not.toHaveBeenCalled();
    expect(mocks.sendRawTransaction).not.toHaveBeenCalled();
  });

  it('clears the row for a fresh broadcast only on definite timebound-expired non-inclusion', async () => {
    mocks.getTransaction.mockResolvedValue(null);
    mocks.getBlockHeight.mockResolvedValue(250);

    await reconcileBeforeResubmit({
      signature: 'sig-3',
      lastValidBlockHeight: 200,
      rawTx: Buffer.from('tx'),
    } as any);

    expect(mocks.clearPendingTx).toHaveBeenCalledWith('sig-3');
  });
});
