import assert from 'node:assert/strict';
import test from 'node:test';
import type { Candle, OrderBookSnapshot } from '../types/futures';
import {
  classifyOiPriceQuadrant,
  computeBtcMacroSnapshot,
  detectAdaptiveRegime,
  evaluateAltVsBtcContext,
  evaluateExecutionTiming,
  OrderBookSpoofTracker,
} from './institutionalQuant';

function makeCandles(
  count: number,
  stepDelta: number,
  stepMs = 3_600_000,
  startPrice = 100,
  takerBuyShare = 0.62,
): Candle[] {
  const out: Candle[] = [];
  let p = startPrice;
  const startTime = 1_760_000_000_000;
  for (let i = 0; i < count; i++) {
    const open = p;
    const close = Math.max(1, p + stepDelta);
    const high = Math.max(open, close) + Math.abs(stepDelta) * 0.4 + 0.15;
    const low = Math.min(open, close) - Math.abs(stepDelta) * 0.4 - 0.15;
    const qVol = 120_000;
    out.push({
      time: startTime + i * stepMs,
      open,
      high,
      low,
      close,
      volume: qVol / close,
      quoteVolume: qVol,
      tradesCount: 450,
      takerBuyBaseVol: (qVol * takerBuyShare) / close,
      takerBuyQuoteVol: qVol * takerBuyShare,
    });
    p = close;
  }
  return out;
}

test('computeBtcMacroSnapshot classifies strong BTC uptrend vs selloff accurately', () => {
  const bull1h = makeCandles(70, 0.85, 3_600_000, 60_000, 0.66);
  const bull4h = makeCandles(40, 2.5, 14_400_000, 60_000, 0.66);
  const bullMacro = computeBtcMacroSnapshot(bull1h, bull4h);
  assert.ok(bullMacro);
  assert.equal(bullMacro.btcRegime, 'BULL_EXPANSION');
  assert.ok(bullMacro.btcScore >= 42);

  const bear1h = makeCandles(70, -0.95, 3_600_000, 65_000, 0.34);
  const bear4h = makeCandles(40, -2.5, 14_400_000, 65_000, 0.34);
  const bearMacro = computeBtcMacroSnapshot(bear1h, bear4h);
  assert.ok(bearMacro);
  assert.equal(bearMacro.btcRegime, 'BEAR_SELLOFF');
  assert.ok(bearMacro.btcScore <= -42);
});

test('evaluateAltVsBtcContext suppresses weak LONG during BTC BEAR_SELLOFF but exempts high-alpha RS outlier', () => {
  const bearBtc1h = makeCandles(70, -0.95, 3_600_000, 65_000, 0.34);
  const bearMacro = computeBtcMacroSnapshot(bearBtc1h)!;

  // Mild alt move (~ +0.8%) -> not enough alpha against BTC selloff
  const weakAlt = makeCandles(70, 0.08, 3_600_000, 100, 0.54);
  const weakCtx = evaluateAltVsBtcContext({
    symbol: 'ALT-SWAP-USDT',
    direction: 'LONG',
    altCandles: weakAlt,
    btcMacro: bearMacro,
  })!;
  assert.equal(weakCtx.btcMacroAligned, false);

  // Strong relative strength outlier (+6%+ vs BTC drop) -> exempted
  const strongAlt = makeCandles(70, 0.9, 3_600_000, 100, 0.7);
  const strongCtx = evaluateAltVsBtcContext({
    symbol: 'ALPHA-SWAP-USDT',
    direction: 'LONG',
    altCandles: strongAlt,
    btcMacro: bearMacro,
  })!;
  assert.ok((strongCtx.relStrengthVsBtcPct ?? 0) >= 3);
  assert.equal(strongCtx.btcMacroAligned, true);
});

test('evaluateExecutionTiming detects closed-bar confirmation, 15m LTF trigger, and anti-wick rejection', () => {
  const c1h = makeCandles(60, 0.5, 3_600_000, 100, 0.65);
  const c15m = makeCandles(45, 0.25, 900_000, 120, 0.68);
  const timing = evaluateExecutionTiming({
    candles: c1h,
    candles15m: c15m,
    direction: 'LONG',
  });
  assert.equal(timing.closedBarConfirmed, true);
  assert.equal(timing.ltf15mTrigger, 'CONFIRMED_TRIGGER');
  assert.equal(timing.antiWickBlocked, false);

  // Inject huge upper-wick bearish exhaustion candle on live bar
  const last = c1h[c1h.length - 1];
  const wicked = [
    ...c1h.slice(0, -1),
    {
      ...last,
      open: 130,
      close: 128.5,
      high: 136, // huge upper wick
      low: 128,
    },
  ];
  const wickTiming = evaluateExecutionTiming({
    candles: wicked,
    candles15m: c15m,
    direction: 'LONG',
  });
  assert.equal(wickTiming.antiWickBlocked, true);
  assert.ok(wickTiming.wickRejectionRatio >= 0.48);
});

test('detectAdaptiveRegime distinguishes Trending, Range Mean-Revert, Squeeze Expansion, and Volatile Extreme', () => {
  const sq = detectAdaptiveRegime({
    adx14: 17,
    ttmSqueeze: true,
    atrExpansionRatio: 0.62,
    bbWidthPercentile: 18,
    priceChangePct: 1.4,
  });
  assert.equal(sq.regime, 'SQUEEZE_EXPANSION');
  assert.ok(sq.weightMultipliers.ttm_squeeze_vcp > 1.3);

  const range = detectAdaptiveRegime({
    adx14: 15,
    ttmSqueeze: false,
    atrExpansionRatio: 0.95,
    bbWidthPercentile: 55,
    priceChangePct: 1.1,
  });
  assert.equal(range.regime, 'RANGING_MEAN_REVERT');
  assert.ok(range.weightMultipliers.trend_ichimoku_supertrend < 0.7);
  assert.ok(range.weightMultipliers.momentum_macd_rsi > 1.2);

  const vol = detectAdaptiveRegime({
    adx14: 34,
    ttmSqueeze: false,
    atrExpansionRatio: 1.9,
    bbWidthPercentile: 95,
    priceChangePct: 22,
  });
  assert.equal(vol.regime, 'VOLATILE_EXTREME');
});

test('classifyOiPriceQuadrant maps all 4 futures positioning quadrants cleanly', () => {
  assert.equal(classifyOiPriceQuadrant(2.4, 3.8, 0.6), 'NEW_LONG_BUILDUP');
  assert.equal(classifyOiPriceQuadrant(2.4, -2.5, 0.58), 'SHORT_COVERING_SQUEEZE');
  assert.equal(classifyOiPriceQuadrant(-2.4, 3.8, 0.4), 'NEW_SHORT_BUILDUP');
  assert.equal(classifyOiPriceQuadrant(-2.4, -3.1, 0.35), 'LONG_LIQUIDATION_FLUSH');
});

test('OrderBookSpoofTracker flags fleeting spoof walls and rewards persistent walls', () => {
  const tracker = new OrderBookSpoofTracker();
  const baseBook = (t: number, bidPrice: number, bidUsd: number, askPrice = 101, askUsd = 40_000): OrderBookSnapshot => ({
    bids: [{ price: bidPrice, qty: bidUsd / bidPrice, totalUsd: bidUsd }],
    asks: [{ price: askPrice, qty: askUsd / askPrice, totalUsd: askUsd }],
    bidDepthUsd: bidUsd + 20_000,
    askDepthUsd: askUsd + 20_000,
    imbalanceRatio: 1.2,
    spreadPct: 0.02,
    largestBidWall: { price: bidPrice, qty: bidUsd / bidPrice, totalUsd: bidUsd },
    largestAskWall: { price: askPrice, qty: askUsd / askPrice, totalUsd: askUsd },
    updatedAt: t,
  });

  // Persistent stable wall across 3 snapshots
  tracker.annotate('ETH-SWAP-USDT', baseBook(1000, 99, 80_000));
  tracker.annotate('ETH-SWAP-USDT', baseBook(15_000, 99, 79_000));
  const clean = tracker.annotate('ETH-SWAP-USDT', baseBook(30_000, 99, 81_000))!;
  assert.equal(clean.spoofWarning, false);
  assert.ok((clean.wallPersistencePct ?? 0) >= 85);

  // Fleeting spoof wall that disappears & shifts rapidly
  const spoofTracker = new OrderBookSpoofTracker();
  spoofTracker.annotate('SPOOF-SWAP-USDT', baseBook(1000, 98, 250_000, 102, 220_000));
  spoofTracker.annotate('SPOOF-SWAP-USDT', baseBook(15_000, 95, 250_000, 105, 220_000));
  const spoofed = spoofTracker.annotate('SPOOF-SWAP-USDT', baseBook(30_000, 99.5, 12_000, 100.5, 11_000))!;
  assert.equal(spoofed.spoofWarning, true);
  assert.ok((spoofed.spoofRiskPct ?? 0) >= 55);
});
