import {
  AvailabilitySource,
  AvailabilityState,
  EvaluatedFacility,
  ParkingCategory,
  ParkingFacility,
  VehicleType,
} from '../types/smartlane';

export const CATEGORY_LABELS: Record<ParkingCategory, string> = {
  side_lane: 'Authority-Approved Side Lane',
  municipal_lot: 'Municipal Parking Lot',
  commercial_building: 'Commercial Building Parking',
  vacant_plot: 'Authorized Vacant Plot',
  roadside_bay: 'Designated Roadside Bay',
  private_institutional: 'Private Institutional Parking',
};

export const CATEGORY_SHORT_LABELS: Record<ParkingCategory, string> = {
  side_lane: 'Side Lane',
  municipal_lot: 'Municipal Lot',
  commercial_building: 'Commercial',
  vacant_plot: 'Vacant Plot',
  roadside_bay: 'Roadside Bay',
  private_institutional: 'Institutional',
};

export const SOURCE_LABELS: Record<AvailabilitySource, string> = {
  cctv_cv: 'Authorized CCTV / CV Integration',
  bay_sensors: 'Authorized Bay Sensors',
  gate_counter: 'Gate Entry/Exit Counter',
  owner_manual: 'Operator Manual Update',
  authorized_integration: 'Authorized Occupancy API Integration',
  driver_report: 'Driver Supporting Signal',
  simulated_demo: 'Demo Telemetry Feed (Simulated)',
};

export const AVAILABILITY_STATUS_DESCRIPTIONS: Record<AvailabilityState, string> = {
  FREE: 'Parking available',
  LIMITED: 'Few spaces available',
  FULL: 'No available spaces',
  UNKNOWN: 'Availability cannot be verified',
  CLOSED: 'Facility is closed',
};

export const EVALUATION_INTERVAL_MS = 120_000;
export const DEMO_TELEMETRY_REFRESH_MIN_AGE_MS = 110_000;
export const LEASE_EXECUTION_TTL_MS = 25_000;
export const DEFAULT_FRESHNESS_LIMIT_MIN = 15;
export const DEFAULT_LIMITED_THRESHOLD_PCT = 10;

export function getSourceClassification(
  source: AvailabilitySource,
  isDemo: boolean
): {
  kind: 'simulated_demo' | 'operator_reported' | 'sensor_telemetry' | 'driver_signal';
  badgeLabel: string;
} {
  if (isDemo || source === 'simulated_demo') {
    return {
      kind: 'simulated_demo',
      badgeLabel: 'SIMULATED DEMO AVAILABILITY',
    };
  }
  if (source === 'owner_manual') {
    return {
      kind: 'operator_reported',
      badgeLabel: 'Operator Reported',
    };
  }
  if (source === 'driver_report') {
    return {
      kind: 'driver_signal',
      badgeLabel: 'Driver Signal (Unverified)',
    };
  }
  return {
    kind: 'sensor_telemetry',
    badgeLabel: SOURCE_LABELS[source],
  };
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function isApprovalExpired(
  approvalValidUntil: string | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!approvalValidUntil || !approvalValidUntil.trim()) return false;
  const trimmed = approvalValidUntil.trim();
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? Date.parse(`${trimmed}T23:59:59Z`)
    : Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return false;
  return parsed < nowMs;
}

export function isWithinOperatingHours(
  operatingHours: string | undefined,
  is24x7: boolean | undefined,
  targetIso: string
): boolean {
  if (is24x7) return true;
  const raw = (operatingHours || '').trim().toLowerCase();
  if (!raw || raw.includes('24x7') || raw.includes('24/7')) return true;

  const match = raw.match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
  if (!match) return true;

  const targetDate = new Date(targetIso);
  if (!Number.isFinite(targetDate.getTime())) return false;

  const openMin = Number(match[1]) * 60 + Number(match[2]);
  const closeMin = Number(match[3]) * 60 + Number(match[4]);
  const arrivalMin = targetDate.getHours() * 60 + targetDate.getMinutes();

  if (closeMin >= openMin) {
    return arrivalMin >= openMin && arrivalMin <= closeMin;
  }
  return arrivalMin >= openMin || arrivalMin <= closeMin;
}

function normalizeEpochMs(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  // Normalize legacy Unix-seconds timestamps (approx 2001..33658) into milliseconds
  if (raw > 1e9 && raw < 1e12) {
    return Math.round(raw * 1000);
  }
  return raw;
}

export function getFacilityVerifiedAtMs(facility: ParkingFacility): number {
  if (facility.lastVerifiedAt !== undefined && facility.lastVerifiedAt !== null) {
    if (typeof facility.lastVerifiedAt === 'number') {
      const normalized = normalizeEpochMs(facility.lastVerifiedAt);
      if (normalized > 0) return normalized;
    } else if (typeof facility.lastVerifiedAt === 'string' && facility.lastVerifiedAt.trim()) {
      const numeric = Number(facility.lastVerifiedAt.trim());
      if (Number.isFinite(numeric) && numeric > 0) {
        return normalizeEpochMs(numeric);
      }
      const parsed = Date.parse(facility.lastVerifiedAt);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }
  return normalizeEpochMs(facility.lastUpdatedMs);
}

/**
 * Returns true for intentionally stale demo records (e.g., Civil Lines Secretariat Annexe Lot)
 * that exist solely to demonstrate honest UNKNOWN handling when a feed stops reporting.
 * Never auto-refresh these facilities.
 */
export function isIntentionallyStaleDemoFacility(facility: ParkingFacility): boolean {
  if (!facility.isDemo) return false;
  return (
    facility.id === 'demo_civil_lines_stale' ||
    facility.name.toLowerCase().includes('stale feed')
  );
}

export interface SimulatedDemoTelemetryUpdate {
  occupiedSpaces: number;
  availabilitySource: 'simulated_demo';
  availabilityConfidence: number;
  lastUpdatedMs: number;
  lastVerifiedAt: string;
}

function hashStringDeterministic(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Deterministic simulated demo telemetry generator for active, approved, non-closed `isDemo` facilities.
 * - NEVER runs for real operator facilities (`isDemo === false`).
 * - NEVER runs for suspended, pending, rejected, or closed facilities.
 * - NEVER runs for the intentionally stale demo lot (`demo_civil_lines_stale`).
 * - Uses deterministic 10-minute time buckets (never `Math.random()`).
 */
export function computeSimulatedDemoTelemetry(
  facility: ParkingFacility,
  nowMs: number = Date.now()
): SimulatedDemoTelemetryUpdate | null {
  if (
    !facility.isDemo ||
    facility.legalStatus !== 'approved' ||
    facility.isClosed ||
    isIntentionallyStaleDemoFacility(facility)
  ) {
    return null;
  }

  const safeCap = Math.max(1, Math.round(facility.totalCapacity));
  const isoNow = new Date(nowMs).toISOString();

  // Preserve operator's temporaryFull flag without altering occupancy counts
  if (facility.temporaryFull) {
    const safeOcc = Math.min(Math.max(0, Math.round(facility.occupiedSpaces)), safeCap);
    return {
      occupiedSpaces: safeOcc,
      availabilitySource: 'simulated_demo',
      availabilityConfidence: 92,
      lastUpdatedMs: nowMs,
      lastVerifiedAt: isoNow,
    };
  }

  // Deterministic 10-minute bucket so repeated evaluations in the same window are identical
  const bucket = Math.floor(nowMs / 600_000);
  const seed = hashStringDeterministic(`${facility.id}:${bucket}`);
  const wave = (seed % 5) - 2; // deterministic integer in [-2, 2]

  let nextOccupied: number;
  if (facility.id === 'demo_ramdaspeth_hospital') {
    // Keep hospital demo facility realistically FULL
    nextOccupied = safeCap;
  } else if (facility.id === 'demo_eternity_commercial') {
    // Keep commercial plaza demo facility realistically LIMITED (<= 10% free, >= 1 free)
    const maxLimitedFree = Math.max(1, Math.floor((safeCap * DEFAULT_LIMITED_THRESHOLD_PCT) / 100));
    const freeCount = 1 + (seed % maxLimitedFree);
    nextOccupied = Math.max(0, safeCap - freeCount);
  } else {
    // Other approved active demo lots oscillate gently in a realistic FREE band
    const baseOccById: Record<string, number> = {
      demo_sitabuldi_municipal: Math.round(safeCap * 0.58),
      demo_dharampeth_roadside: Math.round(safeCap * 0.62),
      demo_sadar_sidelane: Math.round(safeCap * 0.4),
      demo_wardha_vacant_plot: Math.round(safeCap * 0.32),
    };
    const fallbackBase =
      facility.occupiedSpaces > 0 && facility.occupiedSpaces < safeCap
        ? Math.round(facility.occupiedSpaces)
        : Math.round(safeCap * 0.5);
    const baseline = baseOccById[facility.id] ?? fallbackBase;
    const minFreeForBand = Math.max(
      1,
      Math.floor((safeCap * (DEFAULT_LIMITED_THRESHOLD_PCT + 5)) / 100)
    );
    const maxOcc = Math.max(0, safeCap - minFreeForBand);
    nextOccupied = Math.min(maxOcc, Math.max(0, baseline + wave));
  }

  return {
    occupiedSpaces: Math.min(safeCap, Math.max(0, Math.round(nextOccupied))),
    availabilitySource: 'simulated_demo',
    availabilityConfidence: 92,
    lastUpdatedMs: nowMs,
    lastVerifiedAt: isoNow,
  };
}

/**
 * Checks whether an approved, active demo facility is eligible for a scheduled simulated telemetry refresh.
 * Always returns false for real facilities, closed facilities, and intentionally stale demo lots.
 */
export function shouldRefreshSimulatedDemoTelemetry(
  facility: ParkingFacility,
  nowMs: number = Date.now(),
  minAgeMs: number = DEMO_TELEMETRY_REFRESH_MIN_AGE_MS
): boolean {
  if (
    !facility.isDemo ||
    facility.legalStatus !== 'approved' ||
    facility.isClosed ||
    isIntentionallyStaleDemoFacility(facility)
  ) {
    return false;
  }
  if (facility.availabilitySource !== 'simulated_demo') {
    return true;
  }
  const verifiedAtMs = getFacilityVerifiedAtMs(facility);
  if (verifiedAtMs <= 0) {
    return true;
  }
  return nowMs - verifiedAtMs >= minAgeMs;
}

export function getEffectiveLimitedThresholdPct(
  facility: ParkingFacility,
  policyThresholdPct: number = DEFAULT_LIMITED_THRESHOLD_PCT
): number {
  const raw =
    typeof facility.limitedThresholdPct === 'number' && Number.isFinite(facility.limitedThresholdPct)
      ? facility.limitedThresholdPct
      : policyThresholdPct;
  return Math.min(50, Math.max(1, Math.round(raw)));
}

export function getEffectiveFreshnessMin(
  facility: ParkingFacility,
  policyFreshnessMin: number = DEFAULT_FRESHNESS_LIMIT_MIN
): number {
  const raw =
    typeof facility.freshnessThresholdMin === 'number' && Number.isFinite(facility.freshnessThresholdMin)
      ? facility.freshnessThresholdMin
      : policyFreshnessMin;
  return Math.min(120, Math.max(1, Math.round(raw)));
}

export interface ComputedAvailabilityResult {
  state: AvailabilityState;
  availableSpaces: number;
  isStale: boolean;
  minutesSinceUpdate: number;
  verifiedAtMs: number;
  effectiveThresholdPct: number;
  effectiveFreshnessMin: number;
  statusReason: string;
}

/**
 * Core deterministic availability evaluator.
 * Strict evaluation priority: CLOSED > UNKNOWN > FULL > LIMITED > FREE.
 * Formula: availableSpaces = max(0, totalCapacity - occupiedSpaces - reservedSpaces).
 * Note: SmartLane atomic bookings already fold active reservations into `occupiedSpaces`,
 * so `reservedSpaces` defaults to 0 to prevent double-counting.
 */
export function computeAvailabilityState(
  facility: ParkingFacility,
  freshnessLimitMin: number = DEFAULT_FRESHNESS_LIMIT_MIN,
  nowMs: number = Date.now(),
  defaultLimitedThresholdPct: number = DEFAULT_LIMITED_THRESHOLD_PCT,
  reservedSpacesOverride?: number
): ComputedAvailabilityResult {
  const effectiveFreshnessMin = getEffectiveFreshnessMin(facility, freshnessLimitMin);
  const effectiveThresholdPct = getEffectiveLimitedThresholdPct(facility, defaultLimitedThresholdPct);
  const verifiedAtMs = getFacilityVerifiedAtMs(facility);
  const minutesSinceUpdate =
    verifiedAtMs > 0 ? Math.max(0, Math.round((nowMs - verifiedAtMs) / 60000)) : 9999;

  // Priority 1: CLOSED (operator gate closure or authority suspension/rejection)
  if (
    facility.isClosed ||
    facility.legalStatus === 'suspended' ||
    facility.legalStatus === 'rejected'
  ) {
    return {
      state: 'CLOSED',
      availableSpaces: 0,
      isStale: false,
      minutesSinceUpdate,
      verifiedAtMs,
      effectiveThresholdPct,
      effectiveFreshnessMin,
      statusReason:
        facility.legalStatus === 'suspended'
          ? 'Facility suspended by Authority'
          : facility.legalStatus === 'rejected'
          ? 'Facility authorization rejected'
          : 'Gate closed by operator or authority',
    };
  }

  const rawReserved =
    reservedSpacesOverride !== undefined
      ? reservedSpacesOverride
      : facility.reservedSpaces !== undefined
      ? facility.reservedSpaces
      : 0;

  // Validate occupancy integrity before trusting counts
  const hasInvalidCounts =
    !Number.isFinite(facility.totalCapacity) ||
    facility.totalCapacity < 1 ||
    !Number.isFinite(facility.occupiedSpaces) ||
    facility.occupiedSpaces < 0 ||
    facility.occupiedSpaces > facility.totalCapacity ||
    !Number.isFinite(rawReserved) ||
    rawReserved < 0;

  const hasInvalidTimestamp = !Number.isFinite(verifiedAtMs) || verifiedAtMs <= 0;
  const lowConfidence =
    facility.availabilityConfidence !== undefined &&
    (!Number.isFinite(facility.availabilityConfidence) || facility.availabilityConfidence < 50);
  const isStale = hasInvalidTimestamp || minutesSinceUpdate > effectiveFreshnessMin;

  // Priority 2: UNKNOWN (stale, missing, low-confidence, or contradictory telemetry; never shown as FREE)
  if (hasInvalidCounts || hasInvalidTimestamp || lowConfidence || isStale) {
    const reason = hasInvalidCounts
      ? 'Contradictory or invalid occupancy reading'
      : lowConfidence
      ? `Low source confidence (${facility.availabilityConfidence ?? 0}%)`
      : `Stale feed (${minutesSinceUpdate}m > ${effectiveFreshnessMin}m freshness threshold)`;

    return {
      state: 'UNKNOWN',
      availableSpaces: 0,
      isStale: true,
      minutesSinceUpdate,
      verifiedAtMs,
      effectiveThresholdPct,
      effectiveFreshnessMin,
      statusReason: reason,
    };
  }

  const safeCap = Math.max(1, facility.totalCapacity);
  const safeOcc = Math.min(Math.max(0, facility.occupiedSpaces), safeCap);
  const safeReserved = Math.max(0, rawReserved);
  const rawAvailable = Math.max(0, safeCap - safeOcc - safeReserved);

  // Priority 3: FULL
  if (facility.temporaryFull || rawAvailable === 0) {
    return {
      state: 'FULL',
      availableSpaces: 0,
      isStale: false,
      minutesSinceUpdate,
      verifiedAtMs,
      effectiveThresholdPct,
      effectiveFreshnessMin,
      statusReason: facility.temporaryFull
        ? 'Marked temporary full by operator'
        : 'All bays occupied (0 available)',
    };
  }

  // Priority 4: LIMITED (at or below configurable threshold %, e.g. 10% default)
  const ratioPct = (rawAvailable / safeCap) * 100;
  if (ratioPct <= effectiveThresholdPct) {
    return {
      state: 'LIMITED',
      availableSpaces: rawAvailable,
      isStale: false,
      minutesSinceUpdate,
      verifiedAtMs,
      effectiveThresholdPct,
      effectiveFreshnessMin,
      statusReason: `${rawAvailable} of ${safeCap} bays free (${ratioPct.toFixed(1)}% <= ${effectiveThresholdPct}% threshold)`,
    };
  }

  // Priority 5: FREE
  return {
    state: 'FREE',
    availableSpaces: rawAvailable,
    isStale: false,
    minutesSinceUpdate,
    verifiedAtMs,
    effectiveThresholdPct,
    effectiveFreshnessMin,
    statusReason: `${rawAvailable} of ${safeCap} bays free (${ratioPct.toFixed(1)}% > ${effectiveThresholdPct}% threshold)`,
  };
}

export function hasMeaningfulEvaluationChange(
  facility: ParkingFacility,
  computed: ComputedAvailabilityResult
): boolean {
  if (!facility.evaluatedStatus || !facility.lastEvaluatedAt) {
    return true;
  }
  if (facility.evaluatedStatus !== computed.state) {
    return true;
  }
  if ((facility.lastStatusReason || '') !== computed.statusReason) {
    return true;
  }
  return false;
}

export function evaluateFacilityForDriver(
  facility: ParkingFacility,
  userLat: number,
  userLng: number,
  vehicleType: VehicleType = 'car',
  freshnessLimitMin: number = DEFAULT_FRESHNESS_LIMIT_MIN,
  nowMs: number = Date.now(),
  defaultLimitedThresholdPct: number = DEFAULT_LIMITED_THRESHOLD_PCT
): EvaluatedFacility {
  const avail = computeAvailabilityState(
    facility,
    freshnessLimitMin,
    nowMs,
    defaultLimitedThresholdPct
  );
  const approvalExpired = isApprovalExpired(facility.approvalValidUntil, nowMs);
  const distanceKm = haversineKm(
    userLat,
    userLng,
    facility.entranceLat || facility.lat,
    facility.entranceLng || facility.lng
  );
  const walkingMinutes = Math.max(1, Math.round((distanceKm * 1000) / 75));

  const restrictions = facility.vehicleRestrictions ?? ['two_wheeler', 'car', 'other'];
  const eligibleForVehicle = restrictions.includes(vehicleType);

  const effectiveRateInr =
    vehicleType === 'two_wheeler'
      ? facility.twoWheelerRateInr ?? Math.round((facility.hourlyRateInr ?? 20) * 0.5)
      : facility.hourlyRateInr ?? 30;

  let score = 0;
  let reason = 'Verified legal facility';

  if (facility.legalStatus !== 'approved') {
    score = -1000;
    reason = 'Excluded: not legally approved';
  } else if (approvalExpired) {
    score = -900;
    reason = 'Excluded: authority approval period expired';
  } else if (!eligibleForVehicle) {
    score = -500;
    reason = `Not eligible for ${vehicleType.replace('_', '-')}`;
  } else if (avail.state === 'CLOSED') {
    score = -200;
    reason = 'Facility is currently closed';
  } else if (avail.state === 'FULL') {
    score = -100;
    reason = 'Currently at full capacity';
  } else if (avail.state === 'UNKNOWN') {
    score = 10 - distanceKm * 3;
    reason = `Nearby verified option, but availability is currently unknown (${avail.statusReason})`;
  } else {
    const distanceScore = Math.max(0, 45 - distanceKm * 10);
    const availabilityBonus = avail.state === 'FREE' ? 25 : 12;
    const priceScore = Math.max(0, 20 - effectiveRateInr * 0.4);
    const reservationBonus = facility.reservationSupported ? 8 : 0;
    score = Math.round(distanceScore + availabilityBonus + priceScore + reservationBonus);

    if (facility.category === 'roadside_bay') {
      reason = 'Suitable designated roadside parking zone';
    } else if (distanceKm < 1.2 && avail.state === 'FREE') {
      reason = 'Closest verified parking with recent availability';
    } else if (effectiveRateInr <= 20) {
      reason = 'Lower-cost verified option a short walk away';
    } else if (facility.reservationSupported) {
      reason = 'Verified parking with instant QR bay reservation';
    } else {
      reason = 'Verified legal facility with reliable availability';
    }
  }

  return {
    ...facility,
    availabilityState: avail.state,
    persistedStatus: facility.evaluatedStatus,
    statusDiffersFromPersisted: Boolean(
      facility.evaluatedStatus && facility.evaluatedStatus !== avail.state
    ),
    availableSpaces: avail.availableSpaces,
    isStale: avail.isStale,
    isApprovalExpired: approvalExpired,
    minutesSinceUpdate: avail.minutesSinceUpdate,
    verifiedAtMs: avail.verifiedAtMs,
    effectiveThresholdPct: avail.effectiveThresholdPct,
    effectiveFreshnessMin: avail.effectiveFreshnessMin,
    statusReason: avail.statusReason,
    distanceKm: Number(distanceKm.toFixed(2)),
    walkingMinutes,
    effectiveRateInr,
    eligibleForVehicle,
    recommendationScore: score,
    recommendationReason: reason,
  };
}

export function formatMinutesAgo(minutes: number): string {
  if (minutes <= 0) return 'Just now';
  if (minutes === 1) return '1 min ago';
  if (minutes < 60) return `${minutes} mins ago`;
  const hrs = Math.floor(minutes / 60);
  return hrs === 1 ? '1 hr ago' : `${hrs} hrs ago`;
}

export function formatSourceTimestamp(verifiedAtMs: number): string {
  if (!Number.isFinite(verifiedAtMs) || verifiedAtMs <= 0) return 'Unavailable';
  const date = new Date(verifiedAtMs);
  if (!Number.isFinite(date.getTime())) return 'Unavailable';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
