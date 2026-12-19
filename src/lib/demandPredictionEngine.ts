import {
  DemandLevel,
  DemandPredictionPoint,
  FacilityDemandForecast,
  OccupancyLog,
  ParkingCategory,
  ParkingFacility,
  Reservation,
} from '../types/smartlane';
import { computeAvailabilityState, DEFAULT_FRESHNESS_LIMIT_MIN, DEFAULT_LIMITED_THRESHOLD_PCT } from './availabilityEngine';

const MIN_OBSERVED_SAMPLES = 5;

const HORIZONS: Array<{ minutes: 30 | 60 | 120; label: '+30 min' | '+1 hr' | '+2 hrs' }> = [
  { minutes: 30, label: '+30 min' },
  { minutes: 60, label: '+1 hr' },
  { minutes: 120, label: '+2 hrs' },
];

// Deterministic Nagpur diurnal demand baselines used ONLY when insufficient historical samples exist.
// Explicitly surfaced as `demo_baseline` ("DEMO PREDICTION") — never disguised as live historical AI training.
const CATEGORY_HOURLY_CURVE: Record<ParkingCategory, number[]> = {
  // Hour: 0  1  2  3  4  5  6  7  8  9 10 11 12 13 14 15 16 17 18 19 20 21 22 23
  commercial_building: [10, 8, 6, 5, 5, 8, 14, 24, 38, 56, 72, 82, 85, 80, 76, 78, 86, 92, 95, 88, 72, 48, 28, 16],
  municipal_lot:       [12, 10, 8, 8, 10, 16, 26, 40, 58, 74, 82, 86, 82, 74, 72, 76, 84, 90, 88, 74, 52, 34, 22, 14],
  roadside_bay:        [10, 8, 6, 6, 8, 12, 22, 36, 52, 68, 78, 84, 82, 72, 66, 70, 82, 92, 94, 84, 62, 40, 24, 14],
  side_lane:           [14, 12, 10, 10, 12, 18, 28, 42, 54, 66, 74, 78, 74, 66, 64, 68, 78, 86, 84, 70, 50, 34, 24, 18],
  vacant_plot:         [8, 6, 6, 6, 8, 14, 20, 32, 48, 64, 76, 80, 78, 72, 70, 72, 78, 82, 80, 68, 46, 28, 16, 10],
  private_institutional:[15, 12, 10, 10, 14, 22, 36, 54, 74, 86, 88, 84, 78, 76, 72, 66, 58, 48, 38, 30, 24, 20, 18, 16],
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function classifyDemandLevel(occupancyPct: number): DemandLevel {
  if (occupancyPct >= 90) return 'VERY HIGH';
  if (occupancyPct >= 75) return 'HIGH';
  if (occupancyPct >= 45) return 'MODERATE';
  return 'LOW';
}

function getBaselineCurveValue(category: ParkingCategory, targetDate: Date): number {
  const curve = CATEGORY_HOURLY_CURVE[category] || CATEGORY_HOURLY_CURVE.municipal_lot;
  const hour = targetDate.getHours();
  const nextHour = (hour + 1) % 24;
  const frac = targetDate.getMinutes() / 60;
  const interpolated = curve[hour] * (1 - frac) + curve[nextHour] * frac;
  const day = targetDate.getDay();
  const isWeekend = day === 0 || day === 6;

  // Weekends slightly lift commercial/roadside demand, soften institutional/office demand
  let weekendFactor = 1;
  if (isWeekend) {
    if (category === 'commercial_building' || category === 'roadside_bay') {
      weekendFactor = 1.07;
    } else if (category === 'private_institutional') {
      weekendFactor = 0.72;
    } else {
      weekendFactor = 0.96;
    }
  }

  return clamp(interpolated * weekendFactor, 4, 98);
}

function getFacilityHistorySamples(
  facility: ParkingFacility,
  occupancyLogs: OccupancyLog[]
): Array<{ tsMs: number; occupancyPct: number }> {
  const cap = Math.max(1, facility.totalCapacity);
  return occupancyLogs
    .filter((l) => l.facilityId === facility.id)
    .map((l) => ({
      tsMs: Date.parse(l.createdAt),
      occupancyPct: clamp((Math.max(0, l.newCount) / cap) * 100, 0, 100),
    }))
    .filter((s) => Number.isFinite(s.tsMs))
    .sort((a, b) => a.tsMs - b.tsMs);
}

function getScheduledReservationDelta(
  facilityId: string,
  reservations: Reservation[],
  nowMs: number,
  targetMs: number
): number {
  let activeAtTarget = 0;
  let activeNow = 0;
  for (const res of reservations) {
    if (res.facilityId !== facilityId) continue;
    if (res.status !== 'confirmed' && res.status !== 'checked_in') continue;
    const startMs = Date.parse(res.validFrom || res.arrivalTime);
    const endMs = Date.parse(res.validUntil);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
    if (nowMs >= startMs && nowMs <= endMs) activeNow += 1;
    if (targetMs >= startMs && targetMs <= endMs) activeAtTarget += 1;
  }
  return activeAtTarget - activeNow;
}

export function predictFacilityDemand(params: {
  facility: ParkingFacility;
  occupancyLogs?: OccupancyLog[];
  reservations?: Reservation[];
  nowMs?: number;
}): FacilityDemandForecast {
  const nowMs = params.nowMs ?? Date.now();
  const facility = params.facility;
  const occupancyLogs = params.occupancyLogs ?? [];
  const reservations = params.reservations ?? [];
  const safeCap = Math.max(1, facility.totalCapacity);
  const avail = computeAvailabilityState(
    facility,
    DEFAULT_FRESHNESS_LIMIT_MIN,
    nowMs,
    DEFAULT_LIMITED_THRESHOLD_PCT
  );

  const currentOccupancyPct =
    avail.state === 'UNKNOWN'
      ? Math.round(getBaselineCurveValue(facility.category, new Date(nowMs)))
      : Math.round(clamp((facility.occupiedSpaces / safeCap) * 100, 0, 100));

  const samples = getFacilityHistorySamples(facility, occupancyLogs);
  const hasObservedHistory = samples.length >= MIN_OBSERVED_SAMPLES;
  const dataOrigin: 'observed_history' | 'demo_baseline' = hasObservedHistory
    ? 'observed_history'
    : 'demo_baseline';

  // Compute observed velocity (pct per hour) from most recent logs if available
  let recentTrendPctPerHour = 0;
  if (hasObservedHistory) {
    const windowSamples = samples.slice(-10);
    const first = windowSamples[0];
    const last = windowSamples[windowSamples.length - 1];
    const dtHours = (last.tsMs - first.tsMs) / 3_600_000;
    if (dtHours >= 0.08) {
      recentTrendPctPerHour = clamp((last.occupancyPct - first.occupancyPct) / dtHours, -25, 25);
    }
  }

  const nowDate = new Date(nowMs);
  const baseNowCurve = getBaselineCurveValue(facility.category, nowDate);
  const points: DemandPredictionPoint[] = HORIZONS.map((horizon) => {
    const targetMs = nowMs + horizon.minutes * 60_000;
    const targetDate = new Date(targetMs);
    const curveAtTarget = getBaselineCurveValue(facility.category, targetDate);
    const diurnalDelta = curveAtTarget - baseNowCurve;

    let predictedPct: number;
    let confidencePct: number;
    let dataSource: string;

    if (hasObservedHistory) {
      const hoursAhead = horizon.minutes / 60;
      const trendComponent = recentTrendPctPerHour * hoursAhead * 0.55;
      // Blend current observed occupancy + trend + diurnal shift + upcoming reservation delta
      const resDelta = getScheduledReservationDelta(facility.id, reservations, nowMs, targetMs);
      const resDeltaPct = (resDelta / safeCap) * 100;
      const anchorPct = avail.state === 'UNKNOWN' ? samples[samples.length - 1].occupancyPct : currentOccupancyPct;
      predictedPct = clamp(anchorPct + trendComponent + diurnalDelta * 0.45 + resDeltaPct, 0, 100);
      // Higher confidence with more samples and shorter horizon
      const sampleBonus = Math.min(20, Math.round(samples.length * 1.4));
      const horizonPenalty = horizon.minutes === 30 ? 0 : horizon.minutes === 60 ? 7 : 15;
      confidencePct = clamp(62 + sampleBonus - horizonPenalty, 42, 89);
      dataSource = `Observed history (${samples.length} logs) + active reservation deltas`;
    } else {
      // Pure demo diurnal baseline anchored mildly toward current reading when fresh
      const resDelta = getScheduledReservationDelta(facility.id, reservations, nowMs, targetMs);
      const resDeltaPct = (resDelta / safeCap) * 100;
      if (avail.state === 'UNKNOWN' || facility.isDemo) {
        const anchorWeight = horizon.minutes === 30 ? 0.55 : horizon.minutes === 60 ? 0.35 : 0.2;
        predictedPct = clamp(
          currentOccupancyPct * anchorWeight + curveAtTarget * (1 - anchorWeight) + resDeltaPct,
          5,
          99
        );
      } else {
        predictedPct = clamp(currentOccupancyPct + diurnalDelta * 0.75 + resDeltaPct, 0, 100);
      }
      confidencePct = horizon.minutes === 30 ? 58 : horizon.minutes === 60 ? 50 : 42;
      dataSource = 'DEMO PREDICTION · Diurnal Nagpur baseline (insufficient historical logs)';
    }

    const roundedPct = Math.round(predictedPct);
    const predictedOccupied = Math.min(safeCap, Math.round((roundedPct / 100) * safeCap));
    const demandLevel = classifyDemandLevel(roundedPct);
    const willLikelyFill =
      roundedPct >= 90 || predictedOccupied >= safeCap || (facility.limitedThresholdPct ? 100 - roundedPct <= facility.limitedThresholdPct : 100 - roundedPct <= DEFAULT_LIMITED_THRESHOLD_PCT);

    const headline =
      facility.isClosed
        ? 'Facility currently closed'
        : willLikelyFill
        ? `Expected to fill / reach peak within ${horizon.label.replace('+', '')}`
        : demandLevel === 'HIGH'
        ? `High demand forecast (${roundedPct}%) in ${horizon.label.replace('+', '')}`
        : demandLevel === 'MODERATE'
        ? `Moderate occupancy (${roundedPct}%) forecast`
        : `Low demand (${roundedPct}%) forecast`;

    return {
      horizonMinutes: horizon.minutes,
      horizonLabel: horizon.label,
      predictedForIso: targetDate.toISOString(),
      predictedOccupied,
      predictedOccupancyPct: roundedPct,
      demandLevel,
      willLikelyFill,
      confidencePct,
      dataSource,
      dataOrigin,
      headline,
    };
  });

  const soonestFill = points.find((p) => p.willLikelyFill);
  const advisoryText = facility.isClosed
    ? 'Closed — predictions suppressed until facility reopens.'
    : soonestFill
    ? dataOrigin === 'demo_baseline'
      ? `DEMO PREDICTION: Expected to fill within ${soonestFill.horizonLabel.replace('+', '')} based on typical ${facility.category.replace(/_/g, ' ')} demand curve.`
      : `Forecast indicates tight capacity within ${soonestFill.horizonLabel.replace('+', '')} based on ${samples.length} recent occupancy logs.`
    : dataOrigin === 'demo_baseline'
    ? `DEMO PREDICTION: Steady availability expected over the next 2 hours (${points[2].predictedOccupancyPct}% peak).`
    : `Based on ${samples.length} logs, capacity should remain available over the next 2 hours (${points[2].predictedOccupancyPct}% forecast).`;

  return {
    facilityId: facility.id,
    facilityName: facility.name,
    category: facility.category,
    currentOccupancyPct,
    dataOrigin,
    dataSourceLabel: hasObservedHistory
      ? `Observed History (${samples.length} logs)`
      : 'DEMO PREDICTION · Baseline Pattern',
    historySamplesCount: samples.length,
    generatedAtIso: new Date(nowMs).toISOString(),
    advisoryText,
    points,
  };
}

export function predictNetworkDemand(params: {
  facilities: ParkingFacility[];
  occupancyLogs?: OccupancyLog[];
  reservations?: Reservation[];
  nowMs?: number;
}): {
  forecasts: FacilityDemandForecast[];
  horizonSummary: Array<{
    horizonMinutes: 30 | 60 | 120;
    horizonLabel: '+30 min' | '+1 hr' | '+2 hrs';
    avgOccupancyPct: number;
    demandLevel: DemandLevel;
    highRiskCount: number;
    dataOrigin: 'mixed' | 'observed_history' | 'demo_baseline';
  }>;
  observedCount: number;
  demoBaselineCount: number;
} {
  const approved = params.facilities.filter((f) => f.legalStatus === 'approved' && !f.isClosed);
  const forecasts = approved.map((facility) =>
    predictFacilityDemand({
      facility,
      occupancyLogs: params.occupancyLogs,
      reservations: params.reservations,
      nowMs: params.nowMs,
    })
  );

  const observedCount = forecasts.filter((f) => f.dataOrigin === 'observed_history').length;
  const demoBaselineCount = forecasts.length - observedCount;
  const overallOrigin: 'mixed' | 'observed_history' | 'demo_baseline' =
    observedCount === 0
      ? 'demo_baseline'
      : demoBaselineCount === 0
      ? 'observed_history'
      : 'mixed';

  const horizonSummary = HORIZONS.map((h) => {
    const pts = forecasts.map((fc) => fc.points.find((p) => p.horizonMinutes === h.minutes)!).filter(Boolean);
    const avgOccupancyPct =
      pts.length > 0 ? Math.round(pts.reduce((acc, p) => acc + p.predictedOccupancyPct, 0) / pts.length) : 0;
    const highRiskCount = pts.filter((p) => p.demandLevel === 'HIGH' || p.demandLevel === 'VERY HIGH').length;
    return {
      horizonMinutes: h.minutes,
      horizonLabel: h.label,
      avgOccupancyPct,
      demandLevel: classifyDemandLevel(avgOccupancyPct),
      highRiskCount,
      dataOrigin: overallOrigin,
    };
  });

  return { forecasts, horizonSummary, observedCount, demoBaselineCount };
}
