import type {
  AdaptiveMarketRegime,
  BtcMacroRegime,
  Candle,
  CrossExchangeDerivativesContext,
  ExecutionTimingContext,
  LtfTriggerState,
  MacroRegimeContext,
  OiPriceQuadrant,
  OrderBookLevel,
  OrderBookSnapshot,
  SignalDirection,
} from '../types/futures';
import {
  calcADX,
  calcATR,
  calcCVDSeries,
  calcEMA,
  calcSuperTrend,
  calcVWAPSeries,
  clamp,
} from './indicators';

export interface BtcMacroSnapshot {
  btcRegime: BtcMacroRegime;
  btcScore: number;
  btcCandles1h: Candle[];
  vwapDistPct: number;
  move3Pct: number;
}

/**
 * Evaluates BTCUSDT macro structure (1H/4H EMA stack, SuperTrend, VWAP anchor, 3-bar impulse)
 * so altcoin signals can enforce macro alignment and relative strength gating.
 */
export function computeBtcMacroSnapshot(
  btcCandles1h: Candle[],
  btcCandles4h?: Candle[],
): BtcMacroSnapshot | null {
  if (!btcCandles1h || btcCandles1h.length < 30) return null;

  const closes = btcCandles1h.map((c) => c.close);
  const lastIdx = closes.length - 1;
  const lastPrice = closes[lastIdx];
  const ema21 = calcEMA(closes, 21)[lastIdx] ?? lastPrice;
  const ema50 = calcEMA(closes, Math.min(50, Math.max(21, Math.floor(closes.length * 0.7))))[lastIdx] ?? ema21;
  const superTrend1h = calcSuperTrend(btcCandles1h, 10, 3);
  const vwapArr = calcVWAPSeries(btcCandles1h, 48);
  const vwap = vwapArr[lastIdx] ?? lastPrice;
  const vwapDistPct = vwap > 0 ? ((lastPrice - vwap) / vwap) * 100 : 0;

  const prev3 = closes[Math.max(0, lastIdx - 3)];
  const move3Pct = prev3 > 0 ? ((lastPrice - prev3) / prev3) * 100 : 0;

  let score = 0;
  score += ema21 > ema50 ? 22 : -22;
  score += superTrend1h.direction === 'BULLISH' ? 24 : -24;
  score += vwapDistPct >= 0.15 ? 16 : vwapDistPct <= -0.15 ? -16 : 0;
  score += clamp(move3Pct * 11, -20, 20);

  if (btcCandles4h && btcCandles4h.length >= 25) {
    const c4 = btcCandles4h.map((c) => c.close);
    const e21_4 = calcEMA(c4, 21)[c4.length - 1] ?? c4[c4.length - 1];
    const st4 = calcSuperTrend(btcCandles4h, 10, 3);
    score += c4[c4.length - 1] > e21_4 ? 9 : -9;
    score += st4.direction === 'BULLISH' ? 9 : -9;
  }

  const btcScore = Math.round(clamp(score, -100, 100));

  let btcRegime: BtcMacroRegime = 'RANGE_CHOP';
  if (btcScore >= 42 && vwapDistPct > -0.2 && move3Pct >= -0.3) {
    btcRegime = 'BULL_EXPANSION';
  } else if (btcScore >= 16) {
    btcRegime = 'BULL_PULLBACK';
  } else if (btcScore <= -42 && vwapDistPct < 0.2 && move3Pct <= 0.3) {
    btcRegime = 'BEAR_SELLOFF';
  } else if (btcScore <= -16) {
    btcRegime = 'BEAR_PULLBACK';
  }

  return {
    btcRegime,
    btcScore,
    btcCandles1h,
    vwapDistPct: Number(vwapDistPct.toFixed(2)),
    move3Pct: Number(move3Pct.toFixed(2)),
  };
}

/**
 * Computes Pearson return correlation and 12-bar Relative Strength (ALT - BTC)
 * across overlapping timestamps.
 */
export function evaluateAltVsBtcContext(params: {
  symbol: string;
  direction: SignalDirection;
  altCandles: Candle[];
  btcMacro: BtcMacroSnapshot | null;
}): MacroRegimeContext | undefined {
  const { symbol, direction, altCandles, btcMacro } = params;
  if (!btcMacro) return undefined;

  const isBtcSelf = symbol.startsWith('BTC-') || symbol === 'BTCUSDT';
  if (isBtcSelf) {
    const aligned =
      direction === 'NEUTRAL' ||
      (direction === 'LONG' && btcMacro.btcScore >= -10) ||
      (direction === 'SHORT' && btcMacro.btcScore <= 10);
    return {
      btcRegime: btcMacro.btcRegime,
      btcScore: btcMacro.btcScore,
      corrWithBtc: 1,
      relStrengthVsBtcPct: 0,
      btcMacroAligned: aligned,
    };
  }

  const btcByTime = new Map<number, number>();
  for (const c of btcMacro.btcCandles1h) {
    btcByTime.set(c.time, c.close);
  }

  const altRets: number[] = [];
  const btcRets: number[] = [];
  const pairedCloses: { alt: number; btc: number }[] = [];

  for (let i = 1; i < altCandles.length; i++) {
    const currAlt = altCandles[i];
    const prevAlt = altCandles[i - 1];
    const currBtc = btcByTime.get(currAlt.time);
    const prevBtc = btcByTime.get(prevAlt.time);
    if (currBtc && prevBtc && prevAlt.close > 0 && prevBtc > 0) {
      altRets.push((currAlt.close - prevAlt.close) / prevAlt.close);
      btcRets.push((currBtc - prevBtc) / prevBtc);
      pairedCloses.push({ alt: currAlt.close, btc: currBtc });
    }
  }

  let corrWithBtc: number | null = null;
  if (altRets.length >= 16) {
    const n = altRets.length;
    const meanA = altRets.reduce((s, v) => s + v, 0) / n;
    const meanB = btcRets.reduce((s, v) => s + v, 0) / n;
    let num = 0;
    let denA = 0;
    let denB = 0;
    for (let i = 0; i < n; i++) {
      const da = altRets[i] - meanA;
      const db = btcRets[i] - meanB;
      num += da * db;
      denA += da * da;
      denB += db * db;
    }
    const denom = Math.sqrt(denA * denB);
    if (denom > 1e-12) {
      corrWithBtc = Number(clamp(num / denom, -1, 1).toFixed(2));
    }
  }

  let relStrengthVsBtcPct: number | null = null;
  if (pairedCloses.length >= 12) {
    const start = pairedCloses[Math.max(0, pairedCloses.length - 12)];
    const end = pairedCloses[pairedCloses.length - 1];
    const altMove = start.alt > 0 ? ((end.alt - start.alt) / start.alt) * 100 : 0;
    const btcMove = start.btc > 0 ? ((end.btc - start.btc) / start.btc) * 100 : 0;
    relStrengthVsBtcPct = Number((altMove - btcMove).toFixed(2));
  }

  let btcMacroAligned = true;
  if (direction === 'LONG') {
    if (btcMacro.btcRegime === 'BEAR_SELLOFF') {
      btcMacroAligned = (relStrengthVsBtcPct ?? 0) >= 3.0;
    } else if (btcMacro.btcRegime === 'BEAR_PULLBACK') {
      btcMacroAligned = (relStrengthVsBtcPct ?? 0) >= 1.2 || btcMacro.btcScore >= -22;
    }
  } else if (direction === 'SHORT') {
    if (btcMacro.btcRegime === 'BULL_EXPANSION') {
      btcMacroAligned = (relStrengthVsBtcPct ?? 0) <= -3.0;
    } else if (btcMacro.btcRegime === 'BULL_PULLBACK') {
      btcMacroAligned = (relStrengthVsBtcPct ?? 0) <= -1.2 || btcMacro.btcScore <= 22;
    }
  }

  return {
    btcRegime: btcMacro.btcRegime,
    btcScore: btcMacro.btcScore,
    corrWithBtc,
    relStrengthVsBtcPct,
    btcMacroAligned,
  };
}

/**
 * Evaluates closed-bar confirmation (excluding live ticking candle), anti-wick rejection filter,
 * 15m Lower-Timeframe execution trigger, and sweep-reclaim quality.
 */
export function evaluateExecutionTiming(params: {
  candles: Candle[];
  candles15m?: Candle[];
  direction: SignalDirection;
}): ExecutionTimingContext {
  const { candles, candles15m, direction } = params;

  // 1. Confirmed Bar-Close check (uses prior completed bar so intra-bar spikes don't mislead)
  let closedBarDirection: SignalDirection = 'NEUTRAL';
  if (candles.length >= 26) {
    const closed = candles.slice(0, -1);
    const closes = closed.map((c) => c.close);
    const lastIdx = closes.length - 1;
    const e9 = calcEMA(closes, 9)[lastIdx] ?? closes[lastIdx];
    const e21 = calcEMA(closes, 21)[lastIdx] ?? closes[lastIdx];
    const st = calcSuperTrend(closed, 10, 3);
    const lastClosed = closed[lastIdx];

    if (e9 > e21 && st.direction === 'BULLISH' && lastClosed.close >= lastClosed.open * 0.996) {
      closedBarDirection = 'LONG';
    } else if (e9 < e21 && st.direction === 'BEARISH' && lastClosed.close <= lastClosed.open * 1.004) {
      closedBarDirection = 'SHORT';
    }
  }

  const closedBarConfirmed =
    direction === 'NEUTRAL' ? false : closedBarDirection === direction;

  // 2. Anti-Wick Rejection filter on the live bar
  const liveBar = candles[candles.length - 1];
  let wickRejectionRatio = 0;
  let antiWickBlocked = false;
  if (liveBar && liveBar.high > liveBar.low) {
    const range = liveBar.high - liveBar.low;
    const upperWick = liveBar.high - Math.max(liveBar.open, liveBar.close);
    const lowerWick = Math.min(liveBar.open, liveBar.close) - liveBar.low;
    if (direction === 'LONG') {
      wickRejectionRatio = Number((upperWick / range).toFixed(2));
      antiWickBlocked = wickRejectionRatio >= 0.48 && liveBar.close < liveBar.open;
    } else if (direction === 'SHORT') {
      wickRejectionRatio = Number((lowerWick / range).toFixed(2));
      antiWickBlocked = wickRejectionRatio >= 0.48 && liveBar.close > liveBar.open;
    }
  }

  // 3. 15m LTF Execution Trigger (BOS / EMA9>EMA21 / SuperTrend / Taker Flow)
  let ltf15mTrigger: LtfTriggerState = 'UNAVAILABLE';
  let ltf15mScore = 0;

  if (candles15m && candles15m.length >= 30) {
    const c15 = candles15m.map((c) => c.close);
    const idx = c15.length - 1;
    const e9 = calcEMA(c15, 9)[idx] ?? c15[idx];
    const e21 = calcEMA(c15, 21)[idx] ?? c15[idx];
    const st15 = calcSuperTrend(candles15m, 10, 3);
    const cvd15 = calcCVDSeries(candles15m);
    const prevHigh10 = Math.max(...candles15m.slice(-11, -1).map((c) => c.high));
    const prevLow10 = Math.min(...candles15m.slice(-11, -1).map((c) => c.low));
    const curPrice = c15[idx];

    let s = 0;
    s += e9 > e21 ? 28 : -28;
    s += st15.direction === 'BULLISH' ? 32 : -32;
    s += cvd15.takerBuyRatio >= 0.525 ? 24 : cvd15.takerBuyRatio <= 0.475 ? -24 : 0;
    if (curPrice > prevHigh10 * 0.998) s += 16;
    else if (curPrice < prevLow10 * 1.002) s -= 16;

    ltf15mScore = Math.round(clamp(s, -100, 100));

    if (direction === 'LONG') {
      ltf15mTrigger =
        ltf15mScore >= 42 ? 'CONFIRMED_TRIGGER' : ltf15mScore <= -25 ? 'COUNTER_LTF' : 'WATCH_FORMING';
    } else if (direction === 'SHORT') {
      ltf15mTrigger =
        ltf15mScore <= -42 ? 'CONFIRMED_TRIGGER' : ltf15mScore >= 25 ? 'COUNTER_LTF' : 'WATCH_FORMING';
    } else {
      ltf15mTrigger = Math.abs(ltf15mScore) >= 30 ? 'WATCH_FORMING' : 'WATCH_FORMING';
    }
  }

  // 4. Liquidity Sweep + Reclaim Quality (stop-hunt wick followed by strong reclaim & taker flow)
  let sweepQualityScore = 0;
  if (candles.length >= 25) {
    const window = candles.slice(-22, -2);
    const swingLow = Math.min(...window.map((c) => c.low));
    const swingHigh = Math.max(...window.map((c) => c.high));
    const recent2 = candles.slice(-2);
    const cvdInfo = calcCVDSeries(candles);

    for (const bar of recent2) {
      const range = Math.max(1e-12, bar.high - bar.low);
      const lowerWick = Math.min(bar.open, bar.close) - bar.low;
      const upperWick = bar.high - Math.max(bar.open, bar.close);
      if (direction === 'LONG' && bar.low < swingLow && bar.close > swingLow) {
        const wickPct = (lowerWick / range) * 100;
        if (wickPct >= 38) {
          sweepQualityScore = Math.round(
            clamp(48 + wickPct * 0.4 + (cvdInfo.takerBuyRatio >= 0.52 ? 16 : 0), 0, 98),
          );
        }
      } else if (direction === 'SHORT' && bar.high > swingHigh && bar.close < swingHigh) {
        const wickPct = (upperWick / range) * 100;
        if (wickPct >= 38) {
          sweepQualityScore = Math.round(
            clamp(48 + wickPct * 0.4 + (cvdInfo.takerBuyRatio <= 0.48 ? 16 : 0), 0, 98),
          );
        }
      }
    }
  }

  return {
    closedBarConfirmed,
    closedBarDirection,
    antiWickBlocked,
    wickRejectionRatio,
    ltf15mTrigger,
    ltf15mScore,
    sweepQualityScore,
  };
}

/**
 * Adaptive Market Regime Classification & Dynamic Factor Weight Table.
 * Prevents trend indicators from whipsawing in flat ranges, and boosts compression/flow weights in squeezes.
 */
export function detectAdaptiveRegime(params: {
  adx14: number;
  ttmSqueeze: boolean;
  atrExpansionRatio: number;
  bbWidthPercentile: number;
  priceChangePct: number;
}): {
  regime: AdaptiveMarketRegime;
  weightMultipliers: Record<string, number>;
} {
  const { adx14, ttmSqueeze, atrExpansionRatio, bbWidthPercentile, priceChangePct } = params;

  if (Math.abs(priceChangePct) >= 16 || atrExpansionRatio >= 1.65) {
    return {
      regime: 'VOLATILE_EXTREME',
      weightMultipliers: {
        mtf_confluence: 1.05,
        trend_ichimoku_supertrend: 0.9,
        ttm_squeeze_vcp: 0.7,
        smc_structure: 1.15,
        chart_candle_patterns: 0.95,
        volume_anomaly: 1.25,
        cvd_orderflow: 1.35,
        momentum_macd_rsi: 1.15,
        breakout_proximity: 0.95,
        derivatives_oi: 1.3,
        orderbook_depth: 1.25,
        volatility_expansion: 1.5,
      },
    };
  }

  if (ttmSqueeze || bbWidthPercentile <= 25 || atrExpansionRatio <= 0.68) {
    return {
      regime: 'SQUEEZE_EXPANSION',
      weightMultipliers: {
        mtf_confluence: 1.05,
        trend_ichimoku_supertrend: 0.85,
        ttm_squeeze_vcp: 1.65,
        smc_structure: 1.1,
        chart_candle_patterns: 1.1,
        volume_anomaly: 1.35,
        cvd_orderflow: 1.35,
        momentum_macd_rsi: 0.85,
        breakout_proximity: 1.2,
        derivatives_oi: 1.25,
        orderbook_depth: 1.15,
        volatility_expansion: 1.2,
      },
    };
  }

  if (adx14 >= 23) {
    return {
      regime: 'TRENDING',
      weightMultipliers: {
        mtf_confluence: 1.25,
        trend_ichimoku_supertrend: 1.35,
        ttm_squeeze_vcp: 0.85,
        smc_structure: 1.1,
        chart_candle_patterns: 0.95,
        volume_anomaly: 1.05,
        cvd_orderflow: 1.1,
        momentum_macd_rsi: 0.8,
        breakout_proximity: 1.25,
        derivatives_oi: 1.0,
        orderbook_depth: 0.95,
        volatility_expansion: 0.95,
      },
    };
  }

  return {
    regime: 'RANGING_MEAN_REVERT',
    weightMultipliers: {
      mtf_confluence: 0.9,
      trend_ichimoku_supertrend: 0.55, // Mute lagging trend indicators in range chop
      ttm_squeeze_vcp: 1.15,
      smc_structure: 1.35,
      chart_candle_patterns: 1.2,
      volume_anomaly: 1.05,
      cvd_orderflow: 1.35,
      momentum_macd_rsi: 1.45, // Boost mean-reversion oscillators
      breakout_proximity: 1.1,
      derivatives_oi: 1.15,
      orderbook_depth: 1.35,
      volatility_expansion: 0.85,
    },
  };
}

/**
 * Classifies the 4-Quadrant OI × Price derivatives flow regime.
 */
export function classifyOiPriceQuadrant(
  priceMovePct: number,
  oiDeltaPct: number,
  takerBuyRatio = 0.5,
): OiPriceQuadrant {
  if (Math.abs(oiDeltaPct) < 0.35 && Math.abs(priceMovePct) < 0.35) {
    return 'NEUTRAL';
  }
  const priceUp = priceMovePct > 0.25 || (Math.abs(priceMovePct) <= 0.25 && takerBuyRatio >= 0.52);
  const priceDown = priceMovePct < -0.25 || (Math.abs(priceMovePct) <= 0.25 && takerBuyRatio <= 0.48);

  if (oiDeltaPct >= 0.35) {
    if (priceUp) return 'NEW_LONG_BUILDUP';
    if (priceDown) return 'NEW_SHORT_BUILDUP';
  } else if (oiDeltaPct <= -0.35) {
    if (priceUp) return 'SHORT_COVERING_SQUEEZE';
    if (priceDown) return 'LONG_LIQUIDATION_FLUSH';
  }
  return 'NEUTRAL';
}

export interface OrderBookWallRecord {
  bidPrice: number;
  bidUsd: number;
  askPrice: number;
  askUsd: number;
  time: number;
}

/**
 * Tracks largest bid/ask walls across sequential snapshots to detect fleeting spoof walls.
 */
export class OrderBookSpoofTracker {
  private history = new Map<string, OrderBookWallRecord[]>();

  public annotate(symbol: string, snapshot: OrderBookSnapshot | null): OrderBookSnapshot | null {
    if (!snapshot) return null;

    const record: OrderBookWallRecord = {
      bidPrice: snapshot.largestBidWall?.price ?? 0,
      bidUsd: snapshot.largestBidWall?.totalUsd ?? 0,
      askPrice: snapshot.largestAskWall?.price ?? 0,
      askUsd: snapshot.largestAskWall?.totalUsd ?? 0,
      time: snapshot.updatedAt || Date.now(),
    };

    const arr = this.history.get(symbol) ?? [];
    // Compute persistence against previous snapshots if within last 8 minutes
    const recent = arr.filter((r) => record.time - r.time <= 8 * 60_000);

    let wallPersistencePct = 100;
    let spoofRiskPct = 0;

    if (recent.length >= 2) {
      let persistentChecks = 0;
      let totalChecks = 0;
      let vanishedLargeWalls = 0;

      for (const prev of recent) {
        if (prev.bidPrice > 0 && record.bidPrice > 0) {
          totalChecks++;
          const diff = Math.abs(record.bidPrice - prev.bidPrice) / prev.bidPrice;
          if (diff <= 0.0025 && record.bidUsd >= prev.bidUsd * 0.45) {
            persistentChecks++;
          } else if (prev.bidUsd > snapshot.bidDepthUsd * 0.28 && record.bidUsd < prev.bidUsd * 0.3) {
            vanishedLargeWalls++;
          }
        }
        if (prev.askPrice > 0 && record.askPrice > 0) {
          totalChecks++;
          const diff = Math.abs(record.askPrice - prev.askPrice) / prev.askPrice;
          if (diff <= 0.0025 && record.askUsd >= prev.askUsd * 0.45) {
            persistentChecks++;
          } else if (prev.askUsd > snapshot.askDepthUsd * 0.28 && record.askUsd < prev.askUsd * 0.3) {
            vanishedLargeWalls++;
          }
        }
      }

      if (totalChecks > 0) {
        wallPersistencePct = Math.round((persistentChecks / totalChecks) * 100);
        spoofRiskPct = Math.round(
          clamp(100 - wallPersistencePct + vanishedLargeWalls * 18, 0, 100),
        );
      }
    }

    recent.push(record);
    if (recent.length > 5) recent.shift();
    this.history.set(symbol, recent);

    return {
      ...snapshot,
      wallPersistencePct,
      spoofRiskPct,
      spoofWarning: spoofRiskPct >= 55 && recent.length >= 3,
    };
  }
}

export function buildCrossExchangeContext(params: {
  priceMove3Pct: number;
  oiDeltaPct: number;
  takerBuyRatio: number;
  external?: Partial<CrossExchangeDerivativesContext> | null;
}): CrossExchangeDerivativesContext {
  const oiPriceQuadrant = classifyOiPriceQuadrant(
    params.priceMove3Pct,
    params.oiDeltaPct,
    params.takerBuyRatio,
  );
  const ext = params.external;
  return {
    oiPriceQuadrant,
    binanceOiDeltaPct: ext?.binanceOiDeltaPct ?? null,
    binanceTopTraderLongRatio: ext?.binanceTopTraderLongRatio ?? null,
    bybitBuyRatio: ext?.bybitBuyRatio ?? null,
    okxLongShortRatio: ext?.okxLongShortRatio ?? null,
    crossExchangeConsensusScore: ext?.crossExchangeConsensusScore ?? null,
    referenceSpreadBps: ext?.referenceSpreadBps ?? null,
    sourcesUsed: ext?.sourcesUsed ?? ['Toobit'],
  };
}

export function summarizeOrderBookWall(level: OrderBookLevel | null): number {
  return level ? level.totalUsd : 0;
}
