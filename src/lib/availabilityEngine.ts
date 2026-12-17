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

export const EVALUATION_INTERVAL_MS = 120_000;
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
      badgeLabel: `Simulated Demo (${SOURCE_LABELS[source]})`,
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

export function getFacilityVerifiedAtMs(facility: ParkingFacility): number {
  if (facility.lastVerifiedAt) {
    const parsed = Date.parse(facility.lastVerifiedAt);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return Number.isFinite(facility.lastUpdatedMs) ? facility.lastUpdatedMs : 0;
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
 */
export function computeAvailabilityState(
  facility: ParkingFacility,
  freshnessLimitMin: number = DEFAULT_FRESHNESS_LIMIT_MIN,
  nowMs: number = Date.now(),
  defaultLimitedThresholdPct: number = DEFAULT_LIMITED_THRESHOLD_PCT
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

  // Validate occupancy integrity before trusting counts
  const hasInvalidCounts =
    !Number.isFinite(facility.totalCapacity) ||
    facility.totalCapacity < 1 ||
    !Number.isFinite(facility.occupiedSpaces) ||
    facility.occupiedSpaces < 0 ||
    facility.occupiedSpaces > facility.totalCapacity;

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
  const rawAvailable = Math.max(0, safeCap - safeOcc);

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
