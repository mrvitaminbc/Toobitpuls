import type {
  AlertAccuracySummary,
  AlertEvent,
  AlertOutcomeRecord,
  AlertOutcomeStatus,
  AlertQualityGrade,
  GradeAccuracyStat,
  SelfCalibrationSummary,
} from '../types/futures';
import { classifyAlertSide, estimateAlertFallbackMove } from './alerts';

export function initializeOutcomeFromAlert(alert: AlertEvent): AlertOutcomeRecord {
  const side = classifyAlertSide(alert);
  const entryPrice =
    alert.optimalEntry && alert.optimalEntry > 0 ? alert.optimalEntry : alert.price;
  const fallbackMove = estimateAlertFallbackMove(alert);
  const horizonMax = alert.expectedHorizonHoursMax ?? fallbackMove.expectedHorizonHoursMax;
  const defaultSl =
    side === 'PUMP' ? Number((entryPrice * 0.975).toFixed(6)) : Number((entryPrice * 1.025).toFixed(6));

  return {
    alertId: alert.id,
    symbol: alert.symbol,
    baseAsset: alert.baseAsset,
    side,
    qualityGrade: alert.qualityGrade ?? 'B',
    timeframe: alert.timeframe,
    entryPrice,
    stopLoss: alert.stopLoss && alert.stopLoss > 0 ? alert.stopLoss : defaultSl,
    expectedMoveMinPct: Math.abs(fallbackMove.expectedMoveMinPct),
    expectedMoveMaxPct: Math.abs(fallbackMove.expectedMoveMaxPct),
    startedAt: alert.timestamp,
    expiresAt: alert.timestamp + Math.max(4, horizonMax) * 3_600_000,
    lastPrice: alert.price,
    mfePct: 0,
    maePct: 0,
    status: 'TRACKING',
    lastEvaluatedAt: alert.timestamp,
  };
}

export function evaluateAlertOutcomeWithPrice(
  record: AlertOutcomeRecord,
  livePrice: number | undefined,
  now = Date.now(),
): AlertOutcomeRecord {
  if (record.status !== 'TRACKING') {
    return record;
  }
  if (!livePrice || !Number.isFinite(livePrice) || livePrice <= 0 || record.entryPrice <= 0) {
    return record;
  }

  const isPump = record.side === 'PUMP';
  const signedMovePct = isPump
    ? ((livePrice - record.entryPrice) / record.entryPrice) * 100
    : ((record.entryPrice - livePrice) / record.entryPrice) * 100;

  const nextMfe = Number(Math.max(record.mfePct, Math.max(0, signedMovePct)).toFixed(2));
  const nextMae = Number(Math.max(record.maePct, Math.max(0, -signedMovePct)).toFixed(2));

  const hitSl = isPump ? livePrice <= record.stopLoss : livePrice >= record.stopLoss;
  const hitTarget = nextMfe >= record.expectedMoveMinPct;

  let status: AlertOutcomeStatus = record.status;
  let closedAt: number | undefined = record.closedAt;

  if (hitTarget) {
    status = 'HIT_TARGET';
    closedAt = now;
  } else if (hitSl) {
    status = 'INVALIDATED';
    closedAt = now;
  } else if (now >= record.expiresAt) {
    status = nextMfe >= Math.max(1.2, record.expectedMoveMinPct * 0.45) && signedMovePct > 0
      ? 'EXPIRED_PROFIT'
      : 'INVALIDATED';
    closedAt = now;
  }

  return {
    ...record,
    lastPrice: livePrice,
    mfePct: nextMfe,
    maePct: nextMae,
    status,
    closedAt,
    lastEvaluatedAt: now,
  };
}

export function computeAlertAccuracySummary(records: AlertOutcomeRecord[]): AlertAccuracySummary {
  const grades: AlertQualityGrade[] = ['A+', 'A', 'B'];
  const resolved = records.filter((r) => r.status !== 'TRACKING');
  const wins = resolved.filter((r) => r.status === 'HIT_TARGET' || r.status === 'EXPIRED_PROFIT');

  const avgMfePct =
    records.length > 0
      ? Number((records.reduce((acc, r) => acc + r.mfePct, 0) / records.length).toFixed(2))
      : 0;
  const avgMaePct =
    records.length > 0
      ? Number((records.reduce((acc, r) => acc + r.maePct, 0) / records.length).toFixed(2))
      : 0;

  const byGrade: GradeAccuracyStat[] = grades.map((grade) => {
    const group = records.filter((r) => r.qualityGrade === grade);
    const gResolved = group.filter((r) => r.status !== 'TRACKING');
    const gWins = gResolved.filter((r) => r.status === 'HIT_TARGET' || r.status === 'EXPIRED_PROFIT');
    return {
      grade,
      total: group.length,
      resolved: gResolved.length,
      wins: gWins.length,
      winRatePct: gResolved.length > 0 ? Math.round((gWins.length / gResolved.length) * 100) : 0,
      avgMfePct:
        group.length > 0
          ? Number((group.reduce((acc, r) => acc + r.mfePct, 0) / group.length).toFixed(2))
          : 0,
      avgMaePct:
        group.length > 0
          ? Number((group.reduce((acc, r) => acc + r.maePct, 0) / group.length).toFixed(2))
          : 0,
    };
  });

  const summaryWithoutCal: AlertAccuracySummary = {
    totalTracked: records.length,
    resolvedCount: resolved.length,
    trackingCount: records.length - resolved.length,
    winsCount: wins.length,
    overallWinRatePct: resolved.length > 0 ? Math.round((wins.length / resolved.length) * 100) : 0,
    avgMfePct,
    avgMaePct,
    byGrade,
  };

  return {
    ...summaryWithoutCal,
    calibration: computeSelfCalibrationSummary(records, summaryWithoutCal),
  };
}

export function computeSelfCalibrationSummary(
  records: AlertOutcomeRecord[],
  precomputed?: AlertAccuracySummary,
): SelfCalibrationSummary {
  const grades: AlertQualityGrade[] = ['A+', 'A', 'B'];
  const recentResolved = records
    .filter((r) => r.status !== 'TRACKING')
    .slice(-30);

  const gradePenalties: Record<AlertQualityGrade, number> = {
    'A+': 0,
    A: 0,
    B: 0,
  };
  const activePenaltyGrades: AlertQualityGrade[] = [];

  for (const grade of grades) {
    const gRows = recentResolved.filter((r) => r.qualityGrade === grade);
    if (gRows.length >= 4) {
      const gWins = gRows.filter((r) => r.status === 'HIT_TARGET' || r.status === 'EXPIRED_PROFIT').length;
      const gWinRate = (gWins / gRows.length) * 100;
      if (gWinRate < 45) {
        activePenaltyGrades.push(grade);
        gradePenalties[grade] = gWinRate < 30 ? 8 : 5;
      }
    }
  }

  let rSum = 0;
  for (const r of recentResolved) {
    const isWin = r.status === 'HIT_TARGET' || r.status === 'EXPIRED_PROFIT';
    const riskDenom = Math.max(1.0, r.maePct > 0.4 ? r.maePct : 2.0);
    if (isWin) {
      rSum += Math.min(3.5, Math.max(0.6, r.mfePct / riskDenom));
    } else {
      rSum -= 1.0;
    }
  }
  const observedExpectancyR =
    recentResolved.length > 0 ? Number((rSum / recentResolved.length).toFixed(2)) : 0;

  const overallResolved = precomputed?.resolvedCount ?? recentResolved.length;
  const overallWinRate =
    precomputed?.overallWinRatePct ??
    (recentResolved.length > 0
      ? Math.round(
          (recentResolved.filter((r) => r.status === 'HIT_TARGET' || r.status === 'EXPIRED_PROFIT').length /
            recentResolved.length) *
            100,
        )
      : 0);

  let adjustedMinConfidence = 64;
  if (overallResolved >= 6 && overallWinRate < 38) {
    adjustedMinConfidence = 70;
  } else if (overallResolved >= 6 && overallWinRate < 48) {
    adjustedMinConfidence = 68;
  } else if (overallResolved >= 8 && overallWinRate >= 72 && observedExpectancyR >= 0.4) {
    adjustedMinConfidence = 62;
  }

  let noteEn = 'Baseline institutional calibration active (min confidence 64%).';
  let noteFa = 'کالیبراسیون پایه نهادی فعال است (حداقل اطمینان ۶۴٪).';

  if (overallResolved < 4) {
    noteEn = 'Collecting resolved alert outcomes (4+ needed for adaptive calibration).';
    noteFa = 'در حال جمع‌آوری نتایج هشدارها (حداقل ۴ نتیجه بسته برای خود-کالیبراسیون لازم است).';
  } else if (activePenaltyGrades.length > 0 || adjustedMinConfidence > 64) {
    noteEn = `Strict tightening active: min confidence raised to ${adjustedMinConfidence}%${activePenaltyGrades.length > 0 ? `, penalized grades: ${activePenaltyGrades.join(', ')}` : ''}.`;
    noteFa = `سخت‌گیری خودکار فعال: حداقل اطمینان به ${adjustedMinConfidence}٪ افزایش یافت${activePenaltyGrades.length > 0 ? ` (جریمه روی گریدهای ${activePenaltyGrades.join('، ')})` : ''}.`;
  } else if (adjustedMinConfidence < 64) {
    noteEn = `Strong realized expectancy (${observedExpectancyR >= 0 ? '+' : ''}${observedExpectancyR}R, ${overallWinRate}% WR) — calibration unlocked to ${adjustedMinConfidence}%.`;
    noteFa = `نرخ برد و بازدهی مطلوب (${overallWinRate}٪ · ${observedExpectancyR >= 0 ? '+' : ''}${observedExpectancyR}R) — آستانه روی ${adjustedMinConfidence}٪ تنظیم شد.`;
  }

  return {
    adjustedMinConfidence,
    activePenaltyGrades,
    observedExpectancyR,
    gradePenalties,
    noteEn,
    noteFa,
  };
}
