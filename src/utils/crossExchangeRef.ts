import type { CrossExchangeDerivativesContext } from '../types/futures';

export interface CrossExchangeFetchTransport {
  getJson: <T>(url: string) => Promise<T>;
}

const DEFAULT_TIMEOUT_MS = 3500;

async function defaultGetJson<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export function toBinanceSymbol(toobitSymbol: string): string {
  // BTC-SWAP-USDT -> BTCUSDT
  const parts = toobitSymbol.toUpperCase().split('-');
  if (parts.length >= 3) return `${parts[0]}${parts[2]}`;
  return toobitSymbol.replace(/-SWAP-/gi, '');
}

export function toOkxInstId(toobitSymbol: string): string {
  // BTC-SWAP-USDT -> BTC-USDT-SWAP
  const parts = toobitSymbol.toUpperCase().split('-');
  if (parts.length >= 3) return `${parts[0]}-${parts[2]}-SWAP`;
  return toobitSymbol;
}

export function toOkxBaseCcy(toobitSymbol: string): string {
  const parts = toobitSymbol.toUpperCase().split('-');
  return parts[0].replace(/^1000/, '') || 'BTC';
}

export class CrossExchangeReferenceService {
  private cache = new Map<
    string,
    { data: Partial<CrossExchangeDerivativesContext>; expiresAt: number }
  >();
  private transport: CrossExchangeFetchTransport;

  constructor(transport?: CrossExchangeFetchTransport) {
    this.transport = transport ?? { getJson: defaultGetJson };
  }

  public async fetchReferenceDerivatives(
    toobitSymbol: string,
    toobitLastPrice?: number,
  ): Promise<Partial<CrossExchangeDerivativesContext>> {
    const now = Date.now();
    const cached = this.cache.get(toobitSymbol);
    if (cached && cached.expiresAt > now) {
      return cached.data;
    }

    const binanceSym = toBinanceSymbol(toobitSymbol);
    const okxInst = toOkxInstId(toobitSymbol);
    const okxCcy = toOkxBaseCcy(toobitSymbol);

    const [bnTicker, bnTopRatio, bnOiHist, bybitRatio, okxRatio] = await Promise.allSettled([
      this.transport.getJson<{ lastPrice?: string }>(
        `https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=${encodeURIComponent(binanceSym)}`,
      ),
      this.transport.getJson<Array<{ longAccount?: string; longShortRatio?: string }>>(
        `https://fapi.binance.com/futures/data/topLongShortPositionRatio?symbol=${encodeURIComponent(binanceSym)}&period=1h&limit=2`,
      ),
      this.transport.getJson<Array<{ sumOpenInterest?: string; sumOpenInterestValue?: string }>>(
        `https://fapi.binance.com/futures/data/openInterestHist?symbol=${encodeURIComponent(binanceSym)}&period=1h&limit=2`,
      ),
      this.transport.getJson<{
        retCode?: number;
        result?: { list?: Array<{ buyRatio?: string; sellRatio?: string }> };
      }>(
        `https://api.bybit.com/v5/market/account-ratio?category=linear&symbol=${encodeURIComponent(binanceSym)}&period=1h&limit=1`,
      ),
      this.transport.getJson<{ code?: string; data?: Array<[string, string]> }>(
        `https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=${encodeURIComponent(okxCcy)}&period=1H`,
      ),
    ]);

    const sourcesUsed: string[] = ['Toobit'];
    let binanceOiDeltaPct: number | null = null;
    let binanceTopTraderLongRatio: number | null = null;
    let bybitBuyRatio: number | null = null;
    let okxLongShortRatio: number | null = null;
    let referenceSpreadBps: number | null = null;

    if (bnTicker.status === 'fulfilled' && bnTicker.value?.lastPrice && toobitLastPrice && toobitLastPrice > 0) {
      const refPrice = Number(bnTicker.value.lastPrice);
      if (Number.isFinite(refPrice) && refPrice > 0) {
        referenceSpreadBps = Number((((toobitLastPrice - refPrice) / refPrice) * 10_000).toFixed(1));
        sourcesUsed.push('Binance');
      }
    }

    if (bnTopRatio.status === 'fulfilled' && Array.isArray(bnTopRatio.value) && bnTopRatio.value.length > 0) {
      const latest = bnTopRatio.value[bnTopRatio.value.length - 1];
      const longAcc = Number(latest?.longAccount);
      if (Number.isFinite(longAcc) && longAcc > 0 && longAcc < 1) {
        binanceTopTraderLongRatio = Number((longAcc * 100).toFixed(1));
        if (!sourcesUsed.includes('Binance')) sourcesUsed.push('Binance');
      }
    }

    if (bnOiHist.status === 'fulfilled' && Array.isArray(bnOiHist.value) && bnOiHist.value.length >= 2) {
      const prevOi = Number(bnOiHist.value[0]?.sumOpenInterest);
      const curOi = Number(bnOiHist.value[bnOiHist.value.length - 1]?.sumOpenInterest);
      if (Number.isFinite(prevOi) && Number.isFinite(curOi) && prevOi > 0) {
        binanceOiDeltaPct = Number((((curOi - prevOi) / prevOi) * 100).toFixed(2));
        if (!sourcesUsed.includes('Binance')) sourcesUsed.push('Binance');
      }
    }

    if (bybitRatio.status === 'fulfilled' && bybitRatio.value?.retCode === 0) {
      const row = bybitRatio.value.result?.list?.[0];
      const buyR = Number(row?.buyRatio);
      if (Number.isFinite(buyR) && buyR > 0 && buyR < 1) {
        bybitBuyRatio = Number((buyR * 100).toFixed(1));
        sourcesUsed.push('Bybit');
      }
    }

    if (okxRatio.status === 'fulfilled' && okxRatio.value?.code === '0') {
      const latest = okxRatio.value.data?.[0];
      const ratioVal = Number(latest?.[1]);
      if (Number.isFinite(ratioVal) && ratioVal > 0) {
        okxLongShortRatio = Number(ratioVal.toFixed(2));
        // Confirm OKX inst lookup tag cleanly without extra call
        if (okxInst) sourcesUsed.push('OKX');
      }
    }

    // Cross-exchange consensus score (-100..+100): blends OI flow & smart-trader positioning
    // Note: extreme retail crowding (>72% long) lowers bullish score to prevent crowded squeeze traps,
    // while balanced smart positioning (54–66% top traders) + rising Binance OI provides bullish confirmation.
    const signals: number[] = [];
    if (binanceOiDeltaPct !== null) {
      signals.push(Math.max(-45, Math.min(45, binanceOiDeltaPct * 12)));
    }
    if (binanceTopTraderLongRatio !== null) {
      if (binanceTopTraderLongRatio >= 54 && binanceTopTraderLongRatio <= 68) {
        signals.push((binanceTopTraderLongRatio - 50) * 1.8);
      } else if (binanceTopTraderLongRatio > 72) {
        signals.push(-18); // Crowded retail long warning
      } else if (binanceTopTraderLongRatio <= 46 && binanceTopTraderLongRatio >= 32) {
        signals.push((binanceTopTraderLongRatio - 50) * 1.8);
      } else if (binanceTopTraderLongRatio < 28) {
        signals.push(18); // Crowded short squeeze fuel
      }
    }
    if (bybitBuyRatio !== null) {
      if (bybitBuyRatio >= 53 && bybitBuyRatio <= 68) signals.push((bybitBuyRatio - 50) * 1.4);
      else if (bybitBuyRatio > 73) signals.push(-15);
      else if (bybitBuyRatio <= 47 && bybitBuyRatio >= 32) signals.push((bybitBuyRatio - 50) * 1.4);
    }

    const crossExchangeConsensusScore =
      signals.length > 0
        ? Math.round(Math.max(-100, Math.min(100, signals.reduce((s, v) => s + v, 0))))
        : null;

    const result: Partial<CrossExchangeDerivativesContext> = {
      binanceOiDeltaPct,
      binanceTopTraderLongRatio,
      bybitBuyRatio,
      okxLongShortRatio,
      crossExchangeConsensusScore,
      referenceSpreadBps,
      sourcesUsed,
    };

    this.cache.set(toobitSymbol, { data: result, expiresAt: now + 3 * 60_000 });
    return result;
  }
}
