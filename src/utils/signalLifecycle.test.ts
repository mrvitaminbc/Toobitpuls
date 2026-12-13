import assert from 'node:assert/strict';
import test from 'node:test';
import type { JournalEntry, PendingWatchSignal, ScannerOpportunity } from '../types/futures';
import {
  buildSignalExecutionAdvice,
  getSignalValidityDurationMs,
  hasPriceReachedSignalEntry,
  reconcilePendingSignalsAndTriggers,
  resolveSignalLifecycle,
  type SignalLifecycleRecord,
} from './signalLifecycle';

test('getSignalValidityDurationMs scales cleanly by timeframe', () => {
  assert.equal(getSignalValidityDurationMs('15m'), 3 * 60 * 60_000);
  assert.equal(getSignalValidityDurationMs('1h'), 8 * 60 * 60_000);
  assert.equal(getSignalValidityDurationMs('4h'), 24 * 60 * 60_000);
  assert.equal(getSignalValidityDurationMs('1d'), 72 * 60 * 60_000);
});

test('resolveSignalLifecycle locks issuedAt/validUntil across repeated scans until expiry or direction flip', () => {
  const map = new Map<string, SignalLifecycleRecord>();
  const t0 = 1_760_000_000_000;

  const first = resolveSignalLifecycle(map, 'BTC-SWAP-USDT', '1h', 'LONG', t0);
  assert.ok(first);
  assert.equal(first.issuedAt, t0);
  assert.equal(first.validUntil, t0 + 8 * 60 * 60_000);

  // 20s later, same setup keeps exact original issuedAt
  const second = resolveSignalLifecycle(map, 'BTC-SWAP-USDT', '1h', 'LONG', t0 + 20_000);
  assert.ok(second);
  assert.equal(second.issuedAt, t0);
  assert.equal(second.validUntil, first.validUntil);

  // Flipping to SHORT starts a fresh lifecycle
  const flipped = resolveSignalLifecycle(map, 'BTC-SWAP-USDT', '1h', 'SHORT', t0 + 40_000);
  assert.ok(flipped);
  assert.equal(flipped.issuedAt, t0 + 40_000);

  // Turning NEUTRAL clears active lifecycle
  const neutral = resolveSignalLifecycle(map, 'BTC-SWAP-USDT', '1h', 'NEUTRAL', t0 + 60_000);
  assert.equal(neutral, null);
});

test('buildSignalExecutionAdvice guides WAIT_PULLBACK when Buy price is above optimalEntry and ENTER_ZONE when aligned', () => {
  const pullback = buildSignalExecutionAdvice(
    {
      baseAsset: 'SOL',
      direction: 'LONG',
      lastPrice: 155,
      optimalEntry: 150,
      stopLoss: 145,
      tp1: 162,
      tp2: 168,
      tp3: 175,
      suggestedMaxLeverage: 5,
      timeframe: '1h',
    },
    'fa',
  );
  assert.equal(pullback.mode, 'WAIT_PULLBACK');
  assert.ok(pullback.gapPct > 3);
  assert.ok(pullback.steps.length >= 3);

  const inZone = buildSignalExecutionAdvice(
    {
      baseAsset: 'ETH',
      direction: 'LONG',
      lastPrice: 3005,
      optimalEntry: 3000,
      stopLoss: 2920,
      tp1: 3120,
      tp2: 3220,
      tp3: 3350,
      suggestedMaxLeverage: 6,
      timeframe: '1h',
    },
    'en',
  );
  assert.equal(inZone.mode, 'ENTER_ZONE');

  const shortPullback = buildSignalExecutionAdvice(
    {
      baseAsset: 'DOGE',
      direction: 'SHORT',
      lastPrice: 0.19,
      optimalEntry: 0.2,
      stopLoss: 0.208,
      tp1: 0.18,
      tp2: 0.17,
      tp3: 0.16,
      suggestedMaxLeverage: 4,
      timeframe: '4h',
    },
    'en',
  );
  assert.equal(shortPullback.mode, 'WAIT_PULLBACK');
});

test('hasPriceReachedSignalEntry enforces limit-entry arrival before triggering LONG or SHORT', () => {
  assert.equal(
    hasPriceReachedSignalEntry({
      direction: 'LONG',
      optimalEntry: 100,
      stopLoss: 96,
      tp1: 110,
      livePrice: 105,
    }),
    'WAITING',
  );
  assert.equal(
    hasPriceReachedSignalEntry({
      direction: 'LONG',
      optimalEntry: 100,
      stopLoss: 96,
      tp1: 110,
      livePrice: 100.1,
    }),
    'TRIGGERED',
  );
  assert.equal(
    hasPriceReachedSignalEntry({
      direction: 'LONG',
      optimalEntry: 100,
      stopLoss: 96,
      tp1: 110,
      livePrice: 110.5,
    }),
    'INVALIDATED',
  );
  assert.equal(
    hasPriceReachedSignalEntry({
      direction: 'SHORT',
      optimalEntry: 100,
      stopLoss: 104,
      tp1: 90,
      livePrice: 95,
    }),
    'WAITING',
  );
  assert.equal(
    hasPriceReachedSignalEntry({
      direction: 'SHORT',
      optimalEntry: 100,
      stopLoss: 104,
      tp1: 90,
      livePrice: 99.9,
    }),
    'TRIGGERED',
  );
});

test('reconcilePendingSignalsAndTriggers queues un-entered signals and records them only upon reaching optimalEntry', () => {
  const t0 = 1_760_000_000_000;
  const opp = {
    symbol: 'SOL-SWAP-USDT',
    baseAsset: 'SOL',
    timeframe: '1h',
    lastPrice: 155,
    optimalEntry: 150,
    stopLoss: 144,
    tp1: 162,
    tp2: 168,
    tp3: 174,
    direction: 'LONG',
    phase: 'PRE_PUMP',
    confidence: 82,
    suggestedMaxLeverage: 5,
    summaryEn: 'Pullback setup',
    summaryFa: 'ستاپ پولبک',
    issuedAt: t0,
    validUntil: t0 + 8 * 60 * 60_000,
    analyzedAt: t0,
  } as ScannerOpportunity;

  // Step 1: price is 155 > 150 -> NOT triggered into History yet, stays in pending watch
  const step1 = reconcilePendingSignalsAndTriggers({
    pendingList: [],
    candidates: [opp],
    livePriceMap: new Map([['SOL-SWAP-USDT', 155]]),
    existingJournal: [] as JournalEntry[],
    dismissedSet: new Set(),
    now: t0 + 5_000,
  });
  assert.equal(step1.triggeredEntries.length, 0);
  assert.equal(step1.nextPending.length, 1);
  assert.equal(step1.nextPending[0].optimalEntry, 150);

  // Step 2: live tick pulls back to 150.10 -> triggers entry into History at exact entryPrice 150
  const step2 = reconcilePendingSignalsAndTriggers({
    pendingList: step1.nextPending,
    candidates: [],
    livePriceMap: new Map([['SOL-SWAP-USDT', 150.1]]),
    existingJournal: [] as JournalEntry[],
    dismissedSet: new Set(),
    now: t0 + 120_000,
  });
  assert.equal(step2.triggeredEntries.length, 1);
  assert.equal(step2.nextPending.length, 0);
  assert.equal(step2.triggeredEntries[0].entryPrice, 150);
  assert.equal(step2.triggeredEntries[0].signalPrice, 155);
  assert.equal(step2.triggeredEntries[0].filledAt, t0 + 120_000);

  // Step 3: pending signal hitting TP1 before pullback is discarded without entering History
  const missedPending: PendingWatchSignal = {
    ...step1.nextPending[0],
    key: 'BTC-SWAP-USDT-1h-LONG-1',
    symbol: 'BTC-SWAP-USDT',
    baseAsset: 'BTC',
    optimalEntry: 90_000,
    stopLoss: 88_000,
    tp1: 94_000,
    lastObservedPrice: 92_000,
  };
  const step3 = reconcilePendingSignalsAndTriggers({
    pendingList: [missedPending],
    candidates: [],
    livePriceMap: new Map([['BTC-SWAP-USDT', 94_500]]),
    existingJournal: [] as JournalEntry[],
    dismissedSet: new Set(),
    now: t0 + 180_000,
  });
  assert.equal(step3.triggeredEntries.length, 0);
  assert.equal(step3.nextPending.length, 0);
});
