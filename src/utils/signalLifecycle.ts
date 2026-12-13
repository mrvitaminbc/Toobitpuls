import type {
  JournalEntry,
  Language,
  PendingWatchSignal,
  ScannerOpportunity,
  SignalDirection,
  Timeframe,
} from '../types/futures';
import { formatPrice } from './formatters';

export interface SignalLifecycleRecord {
  issuedAt: number;
  validUntil: number;
}

export type EntryTriggerEvaluation = 'TRIGGERED' | 'WAITING' | 'INVALIDATED';

export const ENTRY_REACH_TOLERANCE = 0.0015; // 0.15% bid/ask limit touch cushion

export type SignalExecutionMode = 'ENTER_ZONE' | 'WAIT_PULLBACK' | 'DISCOUNT_ZONE' | 'INVALIDATED';

export interface SignalExecutionAdvice {
  mode: SignalExecutionMode;
  gapPct: number;
  absGapPct: number;
  shortLabel: string;
  headline: string;
  whyEntryDiffers: string;
  steps: string[];
}

const TIMEFRAME_VALIDITY_MS: Record<Timeframe, number> = {
  '1m': 30 * 60_000,
  '5m': 90 * 60_000,
  '15m': 3 * 60 * 60_000,
  '30m': 5 * 60 * 60_000,
  '1h': 8 * 60 * 60_000,
  '4h': 24 * 60 * 60_000,
  '1d': 72 * 60 * 60_000,
  '1w': 7 * 24 * 60 * 60_000,
  '1M': 15 * 24 * 60 * 60_000,
};

export function getSignalValidityDurationMs(timeframe: Timeframe): number {
  return TIMEFRAME_VALIDITY_MS[timeframe] ?? 8 * 60 * 60_000;
}

export function resolveSignalLifecycle(
  lifecycleMap: Map<string, SignalLifecycleRecord>,
  symbol: string,
  timeframe: Timeframe,
  direction: SignalDirection,
  now: number = Date.now(),
): SignalLifecycleRecord | null {
  if (direction === 'NEUTRAL') {
    lifecycleMap.delete(`${symbol}:${timeframe}:LONG`);
    lifecycleMap.delete(`${symbol}:${timeframe}:SHORT`);
    return null;
  }

  const opposite: SignalDirection = direction === 'LONG' ? 'SHORT' : 'LONG';
  lifecycleMap.delete(`${symbol}:${timeframe}:${opposite}`);

  const key = `${symbol}:${timeframe}:${direction}`;
  const existing = lifecycleMap.get(key);
  if (existing && existing.validUntil > now) {
    return existing;
  }

  const record: SignalLifecycleRecord = {
    issuedAt: now,
    validUntil: now + getSignalValidityDurationMs(timeframe),
  };
  lifecycleMap.set(key, record);

  if (lifecycleMap.size > 2500) {
    for (const [k, v] of lifecycleMap.entries()) {
      if (v.validUntil <= now) lifecycleMap.delete(k);
    }
    while (lifecycleMap.size > 2000) {
      const oldest = lifecycleMap.keys().next().value;
      if (!oldest) break;
      lifecycleMap.delete(oldest);
    }
  }

  return record;
}

export function hasPriceReachedSignalEntry(params: {
  direction: 'LONG' | 'SHORT';
  optimalEntry: number;
  stopLoss: number;
  tp1: number;
  livePrice: number;
  prevObservedPrice?: number;
}): EntryTriggerEvaluation {
  const { direction, optimalEntry, stopLoss, tp1, livePrice, prevObservedPrice } = params;
  if (!Number.isFinite(optimalEntry) || optimalEntry <= 0 || !Number.isFinite(livePrice) || livePrice <= 0) {
    return 'INVALIDATED';
  }

  if (direction === 'LONG') {
    if (stopLoss > 0 && livePrice <= stopLoss) return 'INVALIDATED';
    if (tp1 > optimalEntry && livePrice >= tp1) return 'INVALIDATED';
    if (livePrice <= optimalEntry * (1 + ENTRY_REACH_TOLERANCE)) return 'TRIGGERED';
    if (
      typeof prevObservedPrice === 'number' &&
      prevObservedPrice > optimalEntry &&
      livePrice <= optimalEntry
    ) {
      return 'TRIGGERED';
    }
    return 'WAITING';
  }

  // SHORT
  if (stopLoss > 0 && livePrice >= stopLoss) return 'INVALIDATED';
  if (tp1 > 0 && tp1 < optimalEntry && livePrice <= tp1) return 'INVALIDATED';
  if (livePrice >= optimalEntry * (1 - ENTRY_REACH_TOLERANCE)) return 'TRIGGERED';
  if (
    typeof prevObservedPrice === 'number' &&
    prevObservedPrice < optimalEntry &&
    livePrice >= optimalEntry
  ) {
    return 'TRIGGERED';
  }
  return 'WAITING';
}

export function buildPendingSignalFromOpportunity(
  opp: ScannerOpportunity,
  now: number = Date.now(),
): PendingWatchSignal | null {
  if (opp.direction === 'NEUTRAL') return null;
  const issuedAt = opp.issuedAt && opp.issuedAt > 0 ? opp.issuedAt : opp.analyzedAt || now;
  const validUntil =
    opp.validUntil && opp.validUntil > issuedAt
      ? opp.validUntil
      : issuedAt + getSignalValidityDurationMs(opp.timeframe);
  const optimalEntry = opp.optimalEntry > 0 ? opp.optimalEntry : opp.lastPrice;
  const live = opp.lastPrice > 0 ? opp.lastPrice : optimalEntry;

  return {
    key: `${opp.symbol}-${opp.timeframe}-${opp.direction}-${issuedAt}`,
    symbol: opp.symbol,
    baseAsset: opp.baseAsset,
    timeframe: opp.timeframe,
    direction: opp.direction,
    phase: opp.phase,
    confidence: opp.confidence,
    issuedAt,
    validUntil,
    issuedPrice: live,
    optimalEntry,
    stopLoss: opp.stopLoss,
    tp1: opp.tp1,
    tp2: opp.tp2,
    tp3: opp.tp3,
    suggestedMaxLeverage: opp.suggestedMaxLeverage,
    summaryEn: opp.summaryEn,
    summaryFa: opp.summaryFa,
    lastObservedPrice: live,
    updatedAt: now,
  };
}

export function buildFilledHistoryEntryFromPending(
  pending: PendingWatchSignal,
  now: number = Date.now(),
): JournalEntry {
  return {
    id: `${pending.symbol}-${pending.timeframe}-${pending.issuedAt}-fill-${now}`,
    createdAt: now,
    updatedAt: now,
    issuedAt: pending.issuedAt,
    filledAt: now,
    validUntil: pending.validUntil,
    symbol: pending.symbol,
    baseAsset: pending.baseAsset,
    timeframe: pending.timeframe,
    direction: pending.direction,
    phase: pending.phase,
    confidence: pending.confidence,
    signalPrice: pending.issuedPrice,
    entryPrice: pending.optimalEntry,
    stopLoss: pending.stopLoss,
    tp1: pending.tp1,
    tp2: pending.tp2,
    tp3: pending.tp3,
    leverage: pending.suggestedMaxLeverage,
    capitalUsd: 1000,
    riskPct: 2,
    status: 'OPEN',
    notes: pending.summaryEn,
    autoLogged: true,
  };
}

export function reconcilePendingSignalsAndTriggers(params: {
  pendingList: PendingWatchSignal[];
  candidates: ScannerOpportunity[];
  livePriceMap: Map<string, number>;
  existingJournal: JournalEntry[];
  dismissedSet: Set<string>;
  now?: number;
}): {
  nextPending: PendingWatchSignal[];
  triggeredEntries: JournalEntry[];
} {
  const { pendingList, candidates, livePriceMap, existingJournal, dismissedSet } = params;
  const now = params.now ?? Date.now();

  const openBaseKeys = new Set(
    existingJournal
      .filter((e) => e.status === 'OPEN')
      .map((e) => `${e.symbol}-${e.timeframe}-${e.direction}`),
  );
  const existingIssuedKeys = new Set(
    existingJournal.map((e) => `${e.symbol}-${e.timeframe}-${e.direction}-${e.issuedAt ?? e.createdAt}`),
  );

  const pendingMap = new Map<string, PendingWatchSignal>();
  const triggeredEntries: JournalEntry[] = [];
  const triggeredBaseKeys = new Set<string>();

  // 1. Evaluate already-pending watch signals against newest live prices
  for (const p of pendingList) {
    if (now >= p.validUntil) continue;
    const baseKey = `${p.symbol}-${p.timeframe}-${p.direction}`;
    if (openBaseKeys.has(baseKey) || existingIssuedKeys.has(p.key)) continue;
    if (dismissedSet.has(p.key) || dismissedSet.has(`${baseKey}-active`)) continue;

    const livePrice = livePriceMap.get(p.symbol) ?? p.lastObservedPrice;
    const check = hasPriceReachedSignalEntry({
      direction: p.direction,
      optimalEntry: p.optimalEntry,
      stopLoss: p.stopLoss,
      tp1: p.tp1,
      livePrice,
      prevObservedPrice: p.lastObservedPrice,
    });

    if (check === 'INVALIDATED') {
      continue;
    }

    if (check === 'TRIGGERED') {
      triggeredEntries.push(buildFilledHistoryEntryFromPending(p, now));
      triggeredBaseKeys.add(baseKey);
      openBaseKeys.add(baseKey);
      existingIssuedKeys.add(p.key);
      continue;
    }

    pendingMap.set(baseKey, {
      ...p,
      lastObservedPrice: livePrice,
      updatedAt: livePrice !== p.lastObservedPrice ? now : p.updatedAt,
    });
  }

  // 2. Process newly scanned qualified opportunities
  for (const opp of candidates) {
    if (opp.direction === 'NEUTRAL') continue;
    const pendingCandidate = buildPendingSignalFromOpportunity(opp, now);
    if (!pendingCandidate) continue;
    if (now >= pendingCandidate.validUntil) continue;

    const baseKey = `${pendingCandidate.symbol}-${pendingCandidate.timeframe}-${pendingCandidate.direction}`;
    if (
      openBaseKeys.has(baseKey) ||
      triggeredBaseKeys.has(baseKey) ||
      existingIssuedKeys.has(pendingCandidate.key) ||
      dismissedSet.has(pendingCandidate.key) ||
      dismissedSet.has(`${baseKey}-active`)
    ) {
      continue;
    }

    const existingPending = pendingMap.get(baseKey);
    const livePrice = livePriceMap.get(opp.symbol) ?? opp.lastPrice;
    const check = hasPriceReachedSignalEntry({
      direction: pendingCandidate.direction,
      optimalEntry: pendingCandidate.optimalEntry,
      stopLoss: pendingCandidate.stopLoss,
      tp1: pendingCandidate.tp1,
      livePrice,
      prevObservedPrice: existingPending?.lastObservedPrice ?? opp.lastPrice,
    });

    if (check === 'INVALIDATED') {
      pendingMap.delete(baseKey);
      continue;
    }

    if (check === 'TRIGGERED') {
      const filledFrom = existingPending
        ? { ...existingPending, optimalEntry: pendingCandidate.optimalEntry, stopLoss: pendingCandidate.stopLoss, tp1: pendingCandidate.tp1, tp2: pendingCandidate.tp2, tp3: pendingCandidate.tp3 }
        : pendingCandidate;
      triggeredEntries.push(buildFilledHistoryEntryFromPending(filledFrom, now));
      pendingMap.delete(baseKey);
      triggeredBaseKeys.add(baseKey);
      openBaseKeys.add(baseKey);
      existingIssuedKeys.add(filledFrom.key);
      continue;
    }

    // Still WAITING to reach optimalEntry: keep/update in pending watch queue (NOT in History)
    if (existingPending) {
      pendingMap.set(baseKey, {
        ...existingPending,
        confidence: pendingCandidate.confidence,
        optimalEntry: pendingCandidate.optimalEntry,
        stopLoss: pendingCandidate.stopLoss,
        tp1: pendingCandidate.tp1,
        tp2: pendingCandidate.tp2,
        tp3: pendingCandidate.tp3,
        validUntil: Math.max(existingPending.validUntil, pendingCandidate.validUntil),
        lastObservedPrice: livePrice,
        updatedAt: now,
      });
    } else {
      pendingMap.set(baseKey, { ...pendingCandidate, lastObservedPrice: livePrice });
    }
  }

  return {
    nextPending: Array.from(pendingMap.values())
      .sort((a, b) => b.issuedAt - a.issuedAt)
      .slice(0, 120),
    triggeredEntries,
  };
}

export function buildSignalExecutionAdvice(
  sig: Pick<
    ScannerOpportunity,
    | 'baseAsset'
    | 'direction'
    | 'lastPrice'
    | 'optimalEntry'
    | 'stopLoss'
    | 'tp1'
    | 'tp2'
    | 'tp3'
    | 'suggestedMaxLeverage'
    | 'timeframe'
  >,
  lang: Language,
): SignalExecutionAdvice {
  const isLong = sig.direction !== 'SHORT';
  const entry = sig.optimalEntry > 0 ? sig.optimalEntry : sig.lastPrice;
  const current = sig.lastPrice > 0 ? sig.lastPrice : entry;
  const gapPct = entry > 0 ? Number((((current - entry) / entry) * 100).toFixed(2)) : 0;
  const absGapPct = Number(Math.abs(gapPct).toFixed(2));

  const slBroken = isLong ? current <= sig.stopLoss : current >= sig.stopLoss;
  const tp1Passed = isLong ? current >= sig.tp1 : current <= sig.tp1;

  let mode: SignalExecutionMode = 'ENTER_ZONE';
  if (slBroken || tp1Passed) {
    mode = 'INVALIDATED';
  } else if (absGapPct <= 0.35) {
    mode = 'ENTER_ZONE';
  } else if (isLong) {
    mode = current > entry ? 'WAIT_PULLBACK' : 'DISCOUNT_ZONE';
  } else {
    mode = current < entry ? 'WAIT_PULLBACK' : 'DISCOUNT_ZONE';
  }

  const entryStr = `$${formatPrice(entry)}`;
  const liveStr = `$${formatPrice(current)}`;
  const slStr = `$${formatPrice(sig.stopLoss)}`;
  const tp1Str = `$${formatPrice(sig.tp1)}`;
  const tp2Str = `$${formatPrice(sig.tp2)}`;
  const tp3Str = `$${formatPrice(sig.tp3)}`;

  if (lang === 'fa') {
    if (mode === 'WAIT_PULLBACK') {
      return {
        mode,
        gapPct,
        absGapPct,
        shortLabel: isLong
          ? `سفارش لیمیت (منتظر پولبک ${absGapPct}%)`
          : `سفارش لیمیت (منتظر برگشت +${absGapPct}%)`,
        headline: isLong
          ? `قیمت فعلی (${liveStr}) حدود ${absGapPct}% بالاتر از ورود بهینه (${entryStr}) است — عجله نکنید و سفارش Limit بگذارید.`
          : `قیمت فعلی (${liveStr}) حدود ${absGapPct}% پایین‌تر از ورود بهینه (${entryStr}) است — در کف شورت نکنید و سفارش Limit بگذارید.`,
        whyEntryDiffers: isLong
          ? `نقطه ورود ${entryStr} بر اساس محدوده حمایتی، EMA/VWAP و نسبت ریسک به ریوارد بهینه محاسبه شده است. خرید عجولانه در قیمت فعلی (${liveStr}) فاصله تا حد ضرر (${slStr}) را زیاد و نسبت سود به ضرر را خراب می‌کند؛ بنابراین بهتر است منتظر اصلاح قیمت (پولبک) به ${entryStr} بمانید یا صرفاً بخش کوچکی را وارد شده و سفارش لیمیت اصلی را روی ${entryStr} بگذارید.`
          : `نقطه ورود ${entryStr} بر اساس مقاومت ساختاری و ناحیه پرعرضه محاسبه شده است. فروش شورت در قیمت فعلی (${liveStr}) احتمال لیکوئید شدن با شدوی برگشتی را بالا می‌برد؛ سفارش لیمیت شورت را روی ${entryStr} ثبت کنید.`,
        steps: [
          `۱. سفارش ${isLong ? 'خرید (Buy Limit)' : 'فروش (Sell Limit)'} را دقیقاً روی ${entryStr} ثبت کنید (نهایتا با اختلاف ±۰.۳٪ محدوده).`,
          `۲. بلافاصله حد ضرر (Stop Loss) را روی ${slStr} تنظیم کنید و اهرم را از ${sig.suggestedMaxLeverage}x بیشتر نگیرید.`,
          `۳. اگر قبل از رسیدن به نقطه ورود، قیمت بدون اصلاح مستقیم به تارگت ۱ (${tp1Str}) رسید، دیگر دنبال قیمت نروید و سفارش لیمیت را لغو کنید.`,
          `۴. پس از فعال شدن معامله و رسیدن به تارگت ۱ (${tp1Str})، ۳۰٪ تا ۵۰٪ سود را ذخیره کرده و حد ضرر بقیه پوزیشن را به نقطه ورود (${entryStr}) منتقل (ریسک‌فری) کنید و تا ${tp2Str} و ${tp3Str} نگهداری کنید.`,
        ],
      };
    }

    if (mode === 'ENTER_ZONE') {
      return {
        mode,
        gapPct,
        absGapPct,
        shortLabel: `در محدوده ورود — آماده پوزیشن`,
        headline: `قیمت فعلی (${liveStr}) دقیقاً در محدوده ورود بهینه (${entryStr}) قرار دارد.`,
        whyEntryDiffers: `اختلاف قیمت فعلی با نقطه ورود فقط ${absGapPct}% است؛ یعنی قیمت هم‌اکنون روی سطح بهینه پلن قرار دارد و نیازی به انتظار طولانی نیست.`,
        steps: [
          `۱. می‌توانید هم‌اکنون در محدوده ${entryStr} (${liveStr}) پوزیشن ${isLong ? 'لانگ (خرید)' : 'شورت (فروش)'} باز کنید.`,
          `۲. حد ضرر الزامی را روی ${slStr} بگذارید و حداکثر اهرم ${sig.suggestedMaxLeverage}x را رعایت کنید.`,
          `۳. با رسیدن قیمت به تارگت ۱ (${tp1Str}) بخشی از سود را برداشت و حد ضرر را ریسک‌فری (روی ورود) کنید؛ تارگت‌های بعدی ${tp2Str} و ${tp3Str} هستند.`,
        ],
      };
    }

    if (mode === 'DISCOUNT_ZONE') {
      return {
        mode,
        gapPct,
        absGapPct,
        shortLabel: isLong
          ? `قیمت در تخفیف (${absGapPct}% زیر ورود)`
          : `قیمت در محدوده بالایی (+${absGapPct}%)`,
        headline: isLong
          ? `قیمت فعلی (${liveStr}) ${absGapPct}% پایین‌تر از ورود پیشنهادی (${entryStr}) اما هنوز بالاتر از حد ضرر (${slStr}) است.`
          : `قیمت فعلی (${liveStr}) ${absGapPct}% بالاتر از ورود پیشنهادی (${entryStr}) اما هنوز زیر حد ضرر (${slStr}) است.`,
        whyEntryDiffers: isLong
          ? `قیمت در ناحیه تخفیف بهتری نسبت به نقطه ورود اولیه قرار گرفته و هنوز حد ضرر (${slStr}) نشکسته است. فقط مطمئن شوید کندل تایم‌فریم ${sig.timeframe} زیر حد ضرر بسته نشده باشد.`
          : `قیمت کمی بالاتر به سمت محدوده مقاومت حرکت کرده و ریسک به ریوارد شورت تا حد ضرر (${slStr}) حتی بهتر شده است؛ با تایید برگشت کندلی می‌توانید وارد شوید.`,
        steps: [
          `۱. اگر کندل زیر/بالای حد ضرر (${slStr}) ابطال نشده، ورود پله‌ای در قیمت فعلی (${liveStr}) ریسک به ریوارد بهتری می‌دهد.`,
          `۲. حد ضرر را بدون تغییر روی ${slStr} نگه دارید و اهرم را حداکثر ${sig.suggestedMaxLeverage}x انتخاب کنید.`,
          `۳. در تارگت ۱ (${tp1Str}) بخشی از سود را سیو کرده و معامله را ریسک‌فری کنید (تارگت‌های بعدی: ${tp2Str} و ${tp3Str}).`,
        ],
      };
    }

    return {
      mode,
      gapPct,
      absGapPct,
      shortLabel: slBroken ? 'عبور از حد ضرر (نامعتبر)' : 'رسیده به تارگت ۱ (دیر شده)',
      headline: slBroken
        ? `قیمت (${liveStr}) از حد ضرر (${slStr}) عبور کرده — این سیگنال دیگر معتبر نیست.`
        : `قیمت (${liveStr}) از تارگت اول (${tp1Str}) عبور کرده — ورود جدید توصیه نمی‌شود.`,
      whyEntryDiffers: slBroken
        ? `شرط ابطال سیگنال فعال شده است؛ وارد معامله نشوید و منتظر سیگنال تازه در اسکن بعدی بمانید.`
        : `حرکت اصلی انجام شده و ورود دیرهنگام پس از TP1 ریسک اصلاح دارد.`,
      steps: [
        `۱. در این وضعیت پوزیشن جدید باز نکنید.`,
        `۲. اگر از قبل در نقطه ورود (${entryStr}) وارد شده‌اید، بخشی از سود را برداشت و حد ضرر را روی ورود بگذارید.`,
      ],
    };
  }

  // English version
  if (mode === 'WAIT_PULLBACK') {
    return {
      mode,
      gapPct,
      absGapPct,
      shortLabel: isLong
        ? `Limit Order (Wait Pullback -${absGapPct}%)`
        : `Limit Order (Wait Bounce +${absGapPct}%)`,
      headline: isLong
        ? `Live price (${liveStr}) is ${absGapPct}% above Optimal Entry (${entryStr}) — place a Limit Buy and wait for pullback.`
        : `Live price (${liveStr}) is ${absGapPct}% below Optimal Entry (${entryStr}) — do not chase the low; place a Limit Sell.`,
      whyEntryDiffers: `Optimal Entry (${entryStr}) is anchored near structural support/EMA/VWAP to preserve asymmetric Risk:Reward against Stop Loss (${slStr}). Chasing at ${liveStr} widens SL risk.`,
      steps: [
        `1. Place a ${isLong ? 'Buy Limit' : 'Sell Limit'} order around ${entryStr} instead of market chasing.`,
        `2. Set Stop Loss strictly at ${slStr} with leverage capped at ${sig.suggestedMaxLeverage}x.`,
        `3. If price reaches TP1 (${tp1Str}) before pulling back to ${entryStr}, cancel the pending order — never chase.`,
        `4. Once filled and TP1 (${tp1Str}) hits, lock partial profits, move Stop Loss to Entry (break-even), and trail toward ${tp2Str} / ${tp3Str}.`,
      ],
    };
  }

  if (mode === 'ENTER_ZONE') {
    return {
      mode,
      gapPct,
      absGapPct,
      shortLabel: `In Entry Zone — Ready`,
      headline: `Live price (${liveStr}) sits right inside the Optimal Entry zone (${entryStr}).`,
      whyEntryDiffers: `Spread between live price and Optimal Entry is only ${absGapPct}%, so execution can occur immediately in the zone.`,
      steps: [
        `1. Enter ${isLong ? 'LONG' : 'SHORT'} around ${entryStr} (${liveStr}).`,
        `2. Attach Stop Loss at ${slStr} and keep leverage <= ${sig.suggestedMaxLeverage}x.`,
        `3. Take partial profit at TP1 (${tp1Str}), move SL to break-even, and target ${tp2Str} / ${tp3Str}.`,
      ],
    };
  }

  if (mode === 'DISCOUNT_ZONE') {
    return {
      mode,
      gapPct,
      absGapPct,
      shortLabel: isLong
        ? `Discount Zone (${absGapPct}% below entry)`
        : `Premium Bounce (+${absGapPct}% above entry)`,
      headline: isLong
        ? `Live price (${liveStr}) is ${absGapPct}% below Optimal Entry (${entryStr}) while still above SL (${slStr}).`
        : `Live price (${liveStr}) is ${absGapPct}% above Optimal Entry (${entryStr}) while still below SL (${slStr}).`,
      whyEntryDiffers: `Price is offering an even tighter distance to Stop Loss (${slStr}); verify candle stability before scaling in.`,
      steps: [
        `1. Scale into ${isLong ? 'LONG' : 'SHORT'} near ${liveStr} only if SL (${slStr}) holds.`,
        `2. Keep Stop Loss fixed at ${slStr} and leverage <= ${sig.suggestedMaxLeverage}x.`,
        `3. Scale out at ${tp1Str}, move SL to entry, and trail to ${tp2Str} / ${tp3Str}.`,
      ],
    };
  }

  return {
    mode,
    gapPct,
    absGapPct,
    shortLabel: slBroken ? 'Stop Loss Breached' : 'TP1 Already Reached',
    headline: slBroken
      ? `Live price (${liveStr}) crossed SL (${slStr}) — setup invalidated.`
      : `Live price (${liveStr}) already reached TP1 (${tp1Str}) — avoid late entry.`,
    whyEntryDiffers: `Setup trigger has already played out or invalidated.`,
    steps: [
      `1. Do not open a fresh position here.`,
      `2. Wait for the next qualified setup on the scanner.`,
    ],
  };
}
