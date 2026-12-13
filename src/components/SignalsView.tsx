import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Clock,
  Crosshair,
  HelpCircle,
  History,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import {
  getAdaptiveRegimeLabel,
  getDirectionLabel,
  getLtfTriggerLabel,
  getOiQuadrantLabel,
  getPhaseLabel,
  translations,
} from '../i18n/translations';
import type { Language, ScannerOpportunity, SignalQualificationSummary } from '../types/futures';
import {
  formatDateHourMinute,
  formatFunding,
  formatPercent,
  formatPrice,
  formatValidityRemaining,
} from '../utils/formatters';
import { getPairAssets } from '../utils/futuresContracts';
import {
  buildSignalExecutionAdvice,
  getSignalValidityDurationMs,
} from '../utils/signalLifecycle';
import { evaluateSignalQualification } from '../utils/signalQualification';

interface SignalsViewProps {
  opportunities: ScannerOpportunity[];
  minConfidence: number;
  requireConfirmedClose?: boolean;
  requireBtcMacroAlign?: boolean;
  lang: Language;
  loggedSymbols?: Set<string>;
  pendingSymbols?: Set<string>;
  onToggleConfirmedClose?: () => void;
  onToggleBtcMacroAlign?: () => void;
  onSelectSymbol: (symbol: string) => void;
  onSelectSymbolWithAi?: (symbol: string) => void;
  onLogSignal?: (opp: ScannerOpportunity) => void;
}

interface QualifiedEntry {
  opp: ScannerOpportunity;
  qual: SignalQualificationSummary;
}

export const SignalsView: React.FC<SignalsViewProps> = ({
  opportunities,
  minConfidence,
  requireConfirmedClose = false,
  requireBtcMacroAlign = false,
  lang,
  loggedSymbols,
  pendingSymbols,
  onToggleConfirmedClose,
  onToggleBtcMacroAlign,
  onSelectSymbol,
  onSelectSymbolWithAi,
  onLogSignal,
}) => {
  const t = translations[lang];
  const [sideFilter, setSideFilter] = useState<'ALL' | 'LONG' | 'SHORT'>('ALL');
  const [minCriteria, setMinCriteria] = useState<5 | 6>(5);
  const [confFloor, setConfFloor] = useState<number>(minConfidence);
  const [localConfirmClose, setLocalConfirmClose] = useState(requireConfirmedClose);
  const [localBtcMacro, setLocalBtcMacro] = useState(requireBtcMacroAlign);
  const [limit, setLimit] = useState(60);
  const [guideSignal, setGuideSignal] = useState<ScannerOpportunity | null>(null);

  useEffect(() => {
    if (!guideSignal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setGuideSignal(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [guideSignal]);

  const effectiveConfirmClose = onToggleConfirmedClose ? requireConfirmedClose : localConfirmClose;
  const effectiveBtcMacro = onToggleBtcMacroAlign ? requireBtcMacroAlign : localBtcMacro;

  const { qualifiedEntries, counts, filteredOutCount } = useMemo(() => {
    const passed: QualifiedEntry[] = [];
    let longCount = 0;
    let shortCount = 0;
    let rawDirectional = 0;

    for (const opp of opportunities) {
      if (opp.direction === 'NEUTRAL') continue;
      rawDirectional++;
      const qual = evaluateSignalQualification(opp, {
        minCriteriaRequired: minCriteria,
        minConfidence: confFloor,
        requireConfirmedClose: effectiveConfirmClose,
        requireBtcMacroAlign: effectiveBtcMacro,
      });
      if (!qual.qualified) continue;
      if (opp.direction === 'LONG') longCount++;
      else if (opp.direction === 'SHORT') shortCount++;
      passed.push({ opp, qual });
    }

    return {
      qualifiedEntries: passed,
      counts: { all: longCount + shortCount, long: longCount, short: shortCount },
      filteredOutCount: Math.max(0, rawDirectional - passed.length),
    };
  }, [opportunities, minCriteria, confFloor, effectiveConfirmClose, effectiveBtcMacro]);

  const signals = useMemo(() => {
    return qualifiedEntries
      .filter(({ opp }) => sideFilter === 'ALL' || opp.direction === sideFilter)
      .sort((a, b) => {
        const countDiff = b.qual.passedCount - a.qual.passedCount;
        if (countDiff !== 0) return countDiff;
        const scoreDiff = b.qual.compositeScore - a.qual.compositeScore;
        if (scoreDiff !== 0) return scoreDiff;
        return b.opp.riskReward2 - a.opp.riskReward2;
      });
  }, [qualifiedEntries, sideFilter]);

  const highCorrBtcCount = useMemo(
    () =>
      signals.filter(({ opp }) => (opp.macroContext?.corrWithBtc ?? 0) >= 0.78).length,
    [signals],
  );

  const visibleSignals = signals.slice(0, limit);

  return (
    <section className="space-y-5">
      {/* Header & Clean Full-Width Filter Toolbar */}
      <div className="flex flex-col gap-3.5">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100">
            {t.signalsTitle}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t.signalsSubtitle}
          </p>
        </div>

        {/* Segmented Direction, Criteria Gate & Confidence Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="tp-well flex items-center gap-1 p-1 rounded-xl">
            {([5, 6] as const).map((tier) => (
              <button
                key={tier}
                type="button"
                onClick={() => {
                  setMinCriteria(tier);
                  setLimit(60);
                }}
                data-testid={`signals-mode-${tier}`}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 min-h-[34px] ${
                  minCriteria === tier
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                <span>{tier === 5 ? t.signalsModeStandard : t.signalsModeSniper}</span>
              </button>
            ))}
          </div>

          <div className="tp-well flex items-center gap-1 p-1 rounded-xl">
            {(['ALL', 'LONG', 'SHORT'] as const).map((side) => {
              const count =
                side === 'ALL' ? counts.all : side === 'LONG' ? counts.long : counts.short;
              return (
                <button
                  key={side}
                  type="button"
                  onClick={() => {
                    setSideFilter(side);
                    setLimit(60);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 min-h-[34px] ${
                    sideFilter === side
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <span>
                    {side === 'ALL' ? t.allDirections : side === 'LONG' ? t.longOnly : t.shortOnly}
                  </span>
                  <span
                    className={`font-mono-num text-[11px] ${
                      sideFilter === side ? 'text-blue-100' : 'text-slate-400'
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="tp-panel rounded-xl px-3.5 py-2 flex items-center gap-3 text-xs text-slate-600 dark:text-slate-300 min-h-[44px]">
            <label htmlFor="signal-conf-range" className="whitespace-nowrap font-medium">
              {t.minConfLabel}:{' '}
              <span className="font-mono-num font-bold text-blue-600 dark:text-blue-400">
                {confFloor}%
              </span>
            </label>
            <input
              id="signal-conf-range"
              type="range"
              min={45}
              max={85}
              step={5}
              value={confFloor}
              onChange={(e) => {
                setConfFloor(Number(e.target.value));
                setLimit(60);
              }}
              className="w-24 sm:w-28 accent-blue-600 cursor-pointer"
            />
          </div>

          <div className="tp-well flex items-center gap-1 p-1 rounded-xl">
            <button
              type="button"
              data-testid="signals-toggle-closed-bar"
              onClick={() => {
                if (onToggleConfirmedClose) onToggleConfirmedClose();
                else setLocalConfirmClose((v) => !v);
                setLimit(60);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 min-h-[34px] ${
                effectiveConfirmClose
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <span>{t.signalsConfirmedCloseOnly}</span>
            </button>
            <button
              type="button"
              data-testid="signals-toggle-btc-macro"
              onClick={() => {
                if (onToggleBtcMacroAlign) onToggleBtcMacroAlign();
                else setLocalBtcMacro((v) => !v);
                setLimit(60);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 min-h-[34px] ${
                effectiveBtcMacro
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <span>{t.signalsBtcMacroGate}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Institutional Multi-Criteria Gate Banner */}
      <div
        data-testid="signals-gate-banner"
        className="tp-panel rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
      >
        <div className="flex items-center gap-2.5 text-slate-700 dark:text-slate-200 leading-relaxed">
          <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
          <span>{t.signalsGateBanner.replace('{min}', String(minCriteria))}</span>
        </div>
        {filteredOutCount > 0 && (
          <span className="tabular-nums text-[11px] font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
            {t.signalsFilteredCount.replace('{count}', String(filteredOutCount))}
          </span>
        )}
      </div>

      {highCorrBtcCount >= 3 && (
        <div
          data-testid="signals-corr-warning"
          className="tp-panel relative overflow-hidden rounded-xl border-amber-500/35 px-4 py-2.5 flex items-center gap-2.5 text-xs text-amber-700 dark:text-amber-300"
        >
          <span aria-hidden="true" className="absolute inset-x-0 top-0 h-[2px] bg-amber-500" />
          <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
          <span>{t.signalsCorrClusterWarn.replace('{count}', String(highCorrBtcCount))}</span>
        </div>
      )}

      {signals.length === 0 ? (
        <div className="tp-panel rounded-xl p-8 text-center">
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {t.signalsEmptyStrict
              .replace('{min}', String(minCriteria))
              .replace('{conf}', String(confFloor))}
          </p>
          <button
            type="button"
            onClick={() => {
              setSideFilter('ALL');
              setMinCriteria(5);
              setConfFloor(50);
              if (effectiveConfirmClose && onToggleConfirmedClose) onToggleConfirmedClose();
              else setLocalConfirmClose(false);
              if (effectiveBtcMacro && onToggleBtcMacroAlign) onToggleBtcMacroAlign();
              else setLocalBtcMacro(false);
            }}
            className="tp-btn-primary mt-4 px-4 py-2 rounded-lg text-xs font-semibold"
          >
            {t.resetFilters}
          </button>
        </div>
      ) : (
        /* Distinct Framed FinTech Signal Cards Grid */
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4" data-testid="signals-list">
          {visibleSignals.map(({ opp: sig, qual }) => {
            const isLong = sig.direction === 'LONG';
            const isLogged = loggedSymbols?.has(sig.symbol);
            const isPendingFill = !isLogged && pendingSymbols?.has(sig.symbol);
            const { quoteAsset } = getPairAssets(sig.symbol);
            const minLvl = Math.min(sig.stopLoss, sig.tp3);
            const maxLvl = Math.max(sig.stopLoss, sig.tp3);
            const span = Math.max(1e-9, maxLvl - minLvl);
            const entryPct = Math.max(6, Math.min(94, ((sig.optimalEntry - minLvl) / span) * 100));
            const livePct = Math.max(2, Math.min(98, ((sig.lastPrice - minLvl) / span) * 100));
            const patternText = lang === 'fa' ? sig.topPatternFa : sig.topPatternEn;
            const issuedAt = sig.issuedAt || sig.analyzedAt;
            const validUntil =
              sig.validUntil || issuedAt + getSignalValidityDurationMs(sig.timeframe);
            const nowMs = Date.now();
            const isExpired = validUntil <= nowMs;
            const advice = buildSignalExecutionAdvice(sig, lang);

            return (
              <article
                key={sig.symbol}
                data-testid="signal-card"
                className={`tp-panel relative overflow-hidden rounded-xl transition-colors duration-150 flex flex-col justify-between ${
                  isLong
                    ? 'hover:border-emerald-500/55'
                    : 'hover:border-rose-500/55'
                }`}
              >
                {/* Top Directional Accent Hairline */}
                <div
                  aria-hidden="true"
                  className={`h-[2px] w-full ${
                    isLong ? 'bg-emerald-500' : 'bg-rose-500'
                  }`}
                />

                {/* Card Header Band */}
                <div className="px-4 py-3 border-b border-slate-200/80 dark:border-slate-800/70 bg-slate-50/70 dark:bg-[#0B0F16] space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        {isLong ? (
                          <ArrowUpRight className="w-4 h-4 text-emerald-500 shrink-0" />
                        ) : (
                          <ArrowDownRight className="w-4 h-4 text-rose-500 shrink-0" />
                        )}
                        <button
                          type="button"
                          onClick={() => onSelectSymbol(sig.symbol)}
                          className="text-base font-extrabold tracking-tight text-slate-900 dark:text-slate-100 hover:text-blue-500 transition-colors"
                        >
                          {sig.baseAsset}
                          <span className="text-xs font-normal text-slate-400">/{quoteAsset}</span>
                        </button>
                        <span
                          className={`text-xs font-bold whitespace-nowrap ${
                            isLong
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {getDirectionLabel(sig.direction, lang)}
                        </span>
                        <span className="text-slate-400" aria-hidden="true">·</span>
                        <span className="text-xs font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {getPhaseLabel(sig.phase, lang)}
                        </span>
                      </div>

                      <div className="mt-1 flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                        <span dir="ltr" className="font-mono-num font-semibold text-slate-800 dark:text-slate-200 shrink-0">
                          ${formatPrice(sig.lastPrice)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span
                          dir="ltr"
                          className={`font-mono-num font-semibold shrink-0 ${
                            sig.priceChangePct >= 0 ? 'text-emerald-500' : 'text-rose-500'
                          }`}
                        >
                          {formatPercent(sig.priceChangePct)}
                        </span>
                        {typeof sig.alignedTimeframes === 'number' && sig.alignedTimeframes > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span dir="ltr" className="font-mono-num font-semibold text-blue-600 dark:text-blue-400 shrink-0">
                              MTF {sig.alignedTimeframes}/3
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Reliability Grade + Confidence + ? Help Guide Button */}
                    <div className="flex items-start gap-2.5 shrink-0">
                      <div className="text-end">
                        <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {t.alertsGradeLabel}
                        </div>
                        <div
                          data-testid="signal-grade-score"
                          className="font-mono-num text-sm font-extrabold text-amber-500 leading-tight"
                        >
                          {qual.grade}{' '}
                          <span className="text-xs text-emerald-500">
                            {qual.passedCount}/{qual.totalCount}
                          </span>
                        </div>
                      </div>

                      <div className="text-end">
                        <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {t.confidence}
                        </div>
                        <div
                          className={`text-lg font-extrabold font-mono-num leading-tight ${
                            isLong
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {sig.confidence}%
                        </div>
                      </div>

                      <button
                        type="button"
                        data-testid="signal-help-btn"
                        onClick={() => setGuideSignal(sig)}
                        aria-label={t.signalsGuideAria}
                        title={t.signalsGuideAria}
                        className="tp-well inline-flex items-center justify-center rounded-lg text-blue-600 dark:text-blue-400 hover:border-blue-500/60 hover:bg-blue-500/10 transition-colors min-h-[36px] min-w-[36px]"
                      >
                        <HelpCircle className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Full-width Signal Issued Timestamp & Validity Deadline */}
                  <div
                    data-testid="signal-timestamps"
                    className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400"
                  >
                    <span className="inline-flex items-center gap-1 whitespace-nowrap">
                      <Clock className="w-3 h-3 text-blue-500 shrink-0" />
                      <span>{t.signalsIssuedLabel}:</span>
                      <span dir="ltr" className="font-mono-num font-medium text-slate-700 dark:text-slate-300">
                        {formatDateHourMinute(issuedAt, lang)}
                      </span>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1 whitespace-nowrap">
                      <span>{t.signalsValidUntilLabel}:</span>
                      <span dir="ltr" className="font-mono-num font-medium text-slate-700 dark:text-slate-300">
                        {formatDateHourMinute(validUntil, lang)}
                      </span>
                      <span
                        className={`font-semibold ${
                          isExpired ? 'text-rose-500' : 'text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        ({formatValidityRemaining(validUntil, nowMs, lang)})
                      </span>
                    </span>
                  </div>

                  {patternText && (
                    <p className="text-[11px] text-slate-600 dark:text-slate-300 line-clamp-1">
                      {patternText}
                    </p>
                  )}
                </div>

                {/* Card Body: Live vs Entry Well + Trade Plan + Geometry Track + 7-Criteria Scorecard */}
                <div className="px-4 py-3.5 space-y-3">
                  {/* Recessed Live Price vs Exact Entry & History Queue Strip */}
                  <div
                    data-testid="signal-price-comparison"
                    className="tp-well rounded-lg grid grid-cols-3 divide-x rtl:divide-x-reverse divide-slate-200/80 dark:divide-slate-800/70 text-xs"
                  >
                    <div className="px-3 py-2 min-w-0">
                      <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 truncate">
                        {t.colPrice}
                      </div>
                      <div dir="ltr" className="mt-0.5 font-mono-num font-bold text-slate-900 dark:text-slate-100 truncate">
                        ${formatPrice(sig.lastPrice)}
                      </div>
                    </div>

                    <div className="px-3 py-2 min-w-0">
                      <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 truncate">
                        {t.historyEntryPriceLabel}
                      </div>
                      <div dir="ltr" className="mt-0.5 font-mono-num font-bold text-blue-600 dark:text-blue-400 truncate">
                        ${formatPrice(sig.optimalEntry)}
                      </div>
                    </div>

                    <div className="px-3 py-2 min-w-0">
                      <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400 truncate">
                        {isLogged
                          ? t.signalsFilledInHistoryLabel
                          : isPendingFill
                            ? t.signalsPendingFillLabel
                            : lang === 'fa'
                              ? 'فاصله تا ورود'
                              : 'To Entry'}
                      </div>
                      <div
                        dir="ltr"
                        className={`mt-0.5 font-mono-num font-bold truncate ${
                          isLogged
                            ? 'text-emerald-500'
                            : isPendingFill
                              ? 'text-amber-500'
                              : advice.mode === 'ENTER_ZONE' || advice.mode === 'DISCOUNT_ZONE'
                                ? 'text-emerald-500'
                                : 'text-amber-500'
                        }`}
                      >
                        {advice.gapPct >= 0 ? `+${advice.gapPct}%` : `${advice.gapPct}%`}
                      </div>
                    </div>
                  </div>

                  {/* Trade Levels Ledger */}
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-y-2.5 sm:gap-y-0 sm:divide-x rtl:sm:divide-x-reverse divide-slate-200/80 dark:divide-slate-800/70">
                    <div className="col-span-2 sm:col-span-1 sm:pe-2.5 min-w-0 flex items-center justify-between sm:block pb-2 border-b border-slate-100 dark:border-slate-800/70 sm:pb-0 sm:border-b-0">
                      <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                        {t.entry}
                      </div>
                      <div className="sm:mt-0.5 text-xs sm:text-[13px] font-bold text-blue-600 dark:text-blue-400 truncate">
                        <span className="font-mono-num">${formatPrice(sig.optimalEntry)}</span>
                      </div>
                    </div>
                    <div className="sm:px-2.5 min-w-0">
                      <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                        {t.stopLoss}
                      </div>
                      <div className="mt-0.5 text-xs sm:text-[13px] font-bold text-rose-600 dark:text-rose-400 truncate">
                        <span className="font-mono-num">${formatPrice(sig.stopLoss)}</span>
                      </div>
                    </div>
                    <div className="sm:px-2.5 min-w-0">
                      <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                        {t.tp1}
                      </div>
                      <div className="mt-0.5 text-xs sm:text-[13px] font-bold text-emerald-600 dark:text-emerald-400 truncate">
                        <span className="font-mono-num">${formatPrice(sig.tp1)}</span>
                      </div>
                    </div>
                    <div className="sm:px-2.5 min-w-0">
                      <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                        {t.tp2}
                      </div>
                      <div className="mt-0.5 text-xs sm:text-[13px] font-bold text-emerald-500 truncate">
                        <span className="font-mono-num">${formatPrice(sig.tp2)}</span>
                      </div>
                    </div>
                    <div className="sm:ps-2.5 min-w-0">
                      <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                        {t.tp3}
                      </div>
                      <div className="mt-0.5 text-xs sm:text-[13px] font-bold text-emerald-400 truncate">
                        <span className="font-mono-num">${formatPrice(sig.tp3)}</span>
                      </div>
                    </div>
                  </div>

                  {/* Proportional SL <-> Entry <-> TP3 Geometry Track with Live Price Dot */}
                  <div
                    className="relative h-1.5 rounded-full bg-slate-100 dark:bg-slate-800/90 overflow-visible"
                    dir="ltr"
                  >
                    <div className="absolute inset-0 rounded-full overflow-hidden">
                      <div
                        className="absolute inset-y-0 bg-rose-500/45"
                        style={{
                          left: isLong ? '0%' : `${entryPct}%`,
                          width: isLong ? `${entryPct}%` : `${100 - entryPct}%`,
                        }}
                      />
                      <div
                        className="absolute inset-y-0 bg-emerald-500/65"
                        style={{
                          left: isLong ? `${entryPct}%` : '0%',
                          width: isLong ? `${100 - entryPct}%` : `${entryPct}%`,
                        }}
                      />
                      <div
                        className="absolute top-0 bottom-0 w-1 bg-blue-400"
                        style={{ left: `calc(${entryPct}% - 2px)` }}
                      />
                    </div>
                    <div
                      title={`$${formatPrice(sig.lastPrice)}`}
                      className="absolute top-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full bg-white border-2 border-blue-500 shadow"
                      style={{ left: `calc(${livePct}% - 5px)` }}
                    />
                  </div>

                  {/* Inline Entry Mode Guidance Bar */}
                  <div
                    data-testid="signal-entry-cue"
                    className="flex items-center justify-between gap-2 text-[11px]"
                  >
                    <span
                      className={`font-semibold ${
                        advice.mode === 'ENTER_ZONE' || advice.mode === 'DISCOUNT_ZONE'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : advice.mode === 'WAIT_PULLBACK'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-rose-500'
                      }`}
                    >
                      {advice.shortLabel}
                    </span>
                    <button
                      type="button"
                      onClick={() => setGuideSignal(sig)}
                      className="text-blue-600 dark:text-blue-400 font-semibold hover:underline whitespace-nowrap shrink-0"
                    >
                      {lang === 'fa' ? 'راهنمای ورود ؟' : 'Entry Guide ?'}
                    </button>
                  </div>

                  {/* Compact 7-Criteria Verification Matrix (Zero Pills) */}
                  <div
                    data-testid="signal-criteria-matrix"
                    className="pt-2.5 border-t border-slate-100 dark:border-slate-800/70 grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-1.5 text-[11px]"
                  >
                    {qual.criteria.map((c) => (
                      <div
                        key={c.id}
                        title={lang === 'fa' ? c.detailFa : c.detailEn}
                        className="flex items-center gap-1 min-w-0"
                      >
                        {c.passed ? (
                          <CheckCircle2 className="w-3 h-3 text-emerald-500 shrink-0" />
                        ) : (
                          <XCircle className="w-3 h-3 text-slate-400 dark:text-slate-600 shrink-0" />
                        )}
                        <span
                          className={`truncate ${
                            c.passed
                              ? 'text-slate-700 dark:text-slate-200 font-medium'
                              : 'text-slate-400 dark:text-slate-500 line-through'
                          }`}
                        >
                          {lang === 'fa' ? c.labelFa : c.labelEn}
                        </span>
                      </div>
                    ))}
                  </div>

                  {/* Institutional Precision Telemetry Line (Zero Pills) */}
                  {(sig.adaptiveRegime ||
                    typeof sig.calibratedWinProb === 'number' ||
                    sig.executionTiming ||
                    sig.derivativesContext ||
                    sig.macroContext ||
                    sig.spoofWarning) && (
                    <div
                      data-testid="signal-institutional-telemetry"
                      className="pt-2 border-t border-slate-100 dark:border-slate-800/70 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400"
                    >
                      {sig.adaptiveRegime && (
                        <span className="font-semibold text-slate-700 dark:text-slate-200">
                          {getAdaptiveRegimeLabel(sig.adaptiveRegime, lang)}
                        </span>
                      )}
                      {typeof sig.calibratedWinProb === 'number' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1">
                            <span>{lang === 'fa' ? 'احتمال کالیبره:' : 'Cal:'}</span>
                            <strong dir="ltr" className="font-mono-num text-blue-600 dark:text-blue-400">
                              {sig.calibratedWinProb}%
                            </strong>
                          </span>
                        </>
                      )}
                      {sig.executionTiming && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span
                            className={`font-medium ${
                              sig.executionTiming.ltf15mTrigger === 'CONFIRMED_TRIGGER'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : sig.executionTiming.ltf15mTrigger === 'COUNTER_LTF'
                                  ? 'text-rose-500'
                                  : 'text-amber-500'
                            }`}
                          >
                            {getLtfTriggerLabel(sig.executionTiming.ltf15mTrigger, lang)}
                          </span>
                        </>
                      )}
                      {sig.derivativesContext && sig.derivativesContext.oiPriceQuadrant !== 'NEUTRAL' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            {getOiQuadrantLabel(sig.derivativesContext.oiPriceQuadrant, lang)}
                          </span>
                        </>
                      )}
                      {typeof sig.macroContext?.relStrengthVsBtcPct === 'number' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1">
                            <span>RS:</span>
                            <span
                              dir="ltr"
                              className={`font-mono-num font-semibold ${
                                sig.macroContext.relStrengthVsBtcPct >= 0
                                  ? 'text-emerald-500'
                                  : 'text-rose-500'
                              }`}
                            >
                              {sig.macroContext.relStrengthVsBtcPct >= 0 ? '+' : ''}
                              {sig.macroContext.relStrengthVsBtcPct}%
                            </span>
                          </span>
                        </>
                      )}
                      {sig.spoofWarning && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-bold text-amber-500">{t.spoofAlertLabel}</span>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* Card Footer: Risk Telemetry + Action Buttons */}
                <div className="px-4 py-2.5 border-t border-slate-200/80 dark:border-slate-800/70 bg-slate-50/70 dark:bg-[#0B0F16] flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                    <span>
                      {t.rr}:{' '}
                      <strong dir="ltr" className="font-mono-num text-slate-800 dark:text-slate-200">
                        1:{sig.riskReward2.toFixed(1)}
                      </strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {t.leverage}:{' '}
                      <strong dir="ltr" className="font-mono-num text-slate-800 dark:text-slate-200">
                        {sig.suggestedMaxLeverage}x
                      </strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span dir="ltr" className="font-mono-num">
                      FR {formatFunding(sig.fundingRate)}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 ms-auto">
                    {onSelectSymbolWithAi && (
                      <button
                        type="button"
                        onClick={() => onSelectSymbolWithAi(sig.symbol)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-blue-500/35 bg-blue-500/10 text-blue-600 dark:text-blue-400 text-xs font-semibold hover:bg-blue-500/20 transition-colors whitespace-nowrap shrink-0 min-h-[34px]"
                      >
                        <Bot className="w-3.5 h-3.5" />
                        <span>{t.signalsAiAnalyzeBtn}</span>
                      </button>
                    )}

                    {onLogSignal && (
                      <button
                        type="button"
                        onClick={() => onLogSignal(sig)}
                        disabled={isLogged}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 min-h-[34px] ${
                          isLogged
                            ? 'border border-emerald-500/40 bg-emerald-500/10 text-emerald-500'
                            : 'tp-well text-slate-700 dark:text-slate-200 hover:border-blue-500/60 hover:text-blue-500'
                        }`}
                      >
                        <History className="w-3.5 h-3.5" />
                        <span>{isLogged ? t.loggedDone : t.logToJournal}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onSelectSymbol(sig.symbol)}
                      className="tp-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 min-h-[34px]"
                    >
                      <Crosshair className="w-3.5 h-3.5" />
                      <span>{t.analyzeBtn}</span>
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {signals.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs text-slate-500 dark:text-slate-400">
          <span className="font-mono-num">
            {t.showingRows} {visibleSignals.length} {t.ofRows} {signals.length}
          </span>
          {visibleSignals.length < signals.length && (
            <button
              type="button"
              onClick={() => setLimit((prev) => prev + 60)}
              className="tp-panel px-4 py-2 rounded-lg text-slate-700 dark:text-slate-200 font-semibold hover:border-blue-500 hover:text-blue-500 transition-colors min-h-[38px]"
            >
              {t.loadMore} ({signals.length - visibleSignals.length})
            </button>
          )}
        </div>
      )}

      {/* Signal Execution Guide Modal (? button) */}
      {guideSignal && (() => {
        const isLong = guideSignal.direction === 'LONG';
        const { quoteAsset } = getPairAssets(guideSignal.symbol);
        const advice = buildSignalExecutionAdvice(guideSignal, lang);
        const issuedAt = guideSignal.issuedAt || guideSignal.analyzedAt;
        const validUntil =
          guideSignal.validUntil || issuedAt + getSignalValidityDurationMs(guideSignal.timeframe);

        return (
          <div
            data-testid="signal-help-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="signal-guide-heading"
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/75 backdrop-blur-sm p-0 sm:p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) setGuideSignal(null);
            }}
          >
            <div className="tp-panel w-full sm:max-w-lg max-h-[88vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl shadow-2xl">
              {/* Top Accent Hairline */}
              <div
                aria-hidden="true"
                className={`h-[2px] w-full ${isLong ? 'bg-emerald-500' : 'bg-rose-500'}`}
              />

              {/* Modal Header */}
              <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800/70 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-blue-600 dark:text-blue-400">
                    {t.signalsGuideTitle}
                  </div>
                  <h2
                    id="signal-guide-heading"
                    className="mt-0.5 text-base font-extrabold text-slate-900 dark:text-slate-100 flex items-center gap-2"
                  >
                    <span>
                      {guideSignal.baseAsset}/{quoteAsset}
                    </span>
                    <span className={isLong ? 'text-emerald-500' : 'text-rose-500'}>
                      · {getDirectionLabel(guideSignal.direction, lang)}
                    </span>
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setGuideSignal(null)}
                  aria-label={t.close}
                  className="tp-well inline-flex items-center justify-center rounded-lg p-2 text-slate-500 hover:text-slate-900 dark:hover:text-white min-h-[36px] min-w-[36px]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Modal Body */}
              <div className="p-5 space-y-4 text-xs sm:text-[13px] leading-relaxed">
                {/* Live vs Entry Comparison Strip */}
                <div className="tp-well rounded-xl grid grid-cols-3 divide-x rtl:divide-x-reverse divide-slate-200 dark:divide-slate-800/70">
                  <div className="p-3">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {t.colPrice}
                    </div>
                    <div dir="ltr" className="mt-0.5 font-mono-num font-bold text-slate-900 dark:text-slate-100">
                      ${formatPrice(guideSignal.lastPrice)}
                    </div>
                  </div>
                  <div className="p-3">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {t.historyEntryPriceLabel}
                    </div>
                    <div dir="ltr" className="mt-0.5 font-mono-num font-bold text-blue-600 dark:text-blue-400">
                      ${formatPrice(guideSignal.optimalEntry)}
                    </div>
                  </div>
                  <div className="p-3">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {lang === 'fa' ? 'اختلاف' : 'Spread'}
                    </div>
                    <div
                      dir="ltr"
                      className={`mt-0.5 font-mono-num font-bold ${
                        advice.mode === 'ENTER_ZONE' || advice.mode === 'DISCOUNT_ZONE'
                          ? 'text-emerald-500'
                          : 'text-amber-500'
                      }`}
                    >
                      {advice.gapPct >= 0 ? `+${advice.gapPct}%` : `${advice.gapPct}%`}
                    </div>
                  </div>
                </div>

                {/* Why Entry Differs Answer */}
                <div className="space-y-1.5">
                  <div className="font-bold text-slate-900 dark:text-slate-100">
                    {t.signalsGuideEntryQuestion}
                  </div>
                  <p className="font-semibold text-amber-600 dark:text-amber-400">
                    {advice.headline}
                  </p>
                  <p className="text-slate-600 dark:text-slate-300">
                    {advice.whyEntryDiffers}
                  </p>
                </div>

                {/* Step-by-Step Execution */}
                <div className="space-y-2 pt-2 border-t border-slate-200/80 dark:border-slate-800/70">
                  <div className="font-bold text-slate-900 dark:text-slate-100">
                    {t.signalsGuideStepsTitle}
                  </div>
                  <ul className="space-y-1.5 text-slate-700 dark:text-slate-300">
                    {advice.steps.map((step, idx) => (
                      <li key={idx} className="leading-relaxed">
                        {step}
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Validity Window Box */}
                <div className="tp-well rounded-xl p-3 space-y-1">
                  <div className="font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                    <span>{t.signalsGuideValidityTitle}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                    <span>
                      {t.signalsIssuedLabel}:{' '}
                      <strong dir="ltr" className="font-mono-num">
                        {formatDateHourMinute(issuedAt, lang)}
                      </strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {t.signalsValidUntilLabel}:{' '}
                      <strong dir="ltr" className="font-mono-num">
                        {formatDateHourMinute(validUntil, lang)}
                      </strong>
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {lang === 'fa'
                      ? 'اگر تا پایان این زمان سفارش لیمیت فعال نشد یا ساختار کندلی برعکس شد، سفارش لیمیت را لغو کرده و منتظر اسکن جدید بمانید.'
                      : 'If the limit order is not filled before this deadline or structure flips, cancel the pending order and wait for a fresh scan.'}
                  </p>
                </div>
              </div>

              {/* Modal Footer */}
              <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800/70 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setGuideSignal(null)}
                  className="tp-btn-primary px-4 py-2 rounded-lg text-xs font-semibold min-h-[38px]"
                >
                  {t.signalsGuideClose}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </section>
  );
};
