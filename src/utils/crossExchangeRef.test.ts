import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CrossExchangeReferenceService,
  toBinanceSymbol,
  toOkxBaseCcy,
  toOkxInstId,
} from './crossExchangeRef';

test('symbol mapping converts Toobit perp format cleanly for Binance and OKX', () => {
  assert.equal(toBinanceSymbol('BTC-SWAP-USDT'), 'BTCUSDT');
  assert.equal(toOkxInstId('SOL-SWAP-USDT'), 'SOL-USDT-SWAP');
  assert.equal(toOkxBaseCcy('1000PEPE-SWAP-USDT'), 'PEPE');
});

test('CrossExchangeReferenceService blends Binance/Bybit/OKX telemetry, caches 3m, and handles partial failures', async () => {
  let calls = 0;
  const service = new CrossExchangeReferenceService({
    getJson: async <T>(url: string): Promise<T> => {
      calls++;
      if (url.includes('ticker/24hr')) {
        return { lastPrice: '100.0' } as T;
      }
      if (url.includes('topLongShortPositionRatio')) {
        return [{ longAccount: '0.62', longShortRatio: '1.63' }] as T;
      }
      if (url.includes('openInterestHist')) {
        return [
          { sumOpenInterest: '10000' },
          { sumOpenInterest: '10240' },
        ] as T;
      }
      if (url.includes('bybit.com')) {
        return {
          retCode: 0,
          result: { list: [{ buyRatio: '0.58', sellRatio: '0.42' }] },
        } as T;
      }
      if (url.includes('okx.com')) {
        throw new Error('OKX timeout');
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const first = await service.fetchReferenceDerivatives('SOL-SWAP-USDT', 100.12);
  assert.equal(calls, 5);
  assert.equal(first.binanceOiDeltaPct, 2.4);
  assert.equal(first.binanceTopTraderLongRatio, 62);
  assert.equal(first.bybitBuyRatio, 58);
  assert.equal(first.okxLongShortRatio, null);
  assert.equal(first.referenceSpreadBps, 12);
  assert.ok(first.sourcesUsed?.includes('Binance'));
  assert.ok(first.sourcesUsed?.includes('Bybit'));
  assert.ok((first.crossExchangeConsensusScore ?? 0) > 25);

  // Cached hit should not call transport again
  const second = await service.fetchReferenceDerivatives('SOL-SWAP-USDT', 100.12);
  assert.equal(calls, 5);
  assert.equal(second.binanceTopTraderLongRatio, 62);
});
