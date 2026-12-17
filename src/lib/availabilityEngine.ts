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
  cctv_cv: 'Authorized CCTV / CV (Simulated Demo)',
  bay_sensors: 'Bay Occupancy Sensors (Simulated Demo)',
  gate_counter: 'Gate Entry/Exit Counter',
  owner_manual: 'Operator Live Update',
  driver_report: 'Driver Supporting Signal',
  simulated_demo: 'Demo Telemetry Feed (Simulated)',
};

export const DEFAULT_FRESHNESS_LIMIT_MIN = 15;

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

export function computeAvailabilityState(
  facility: ParkingFacility,
  freshnessLimitMin: number = DEFAULT_FRESHNESS_LIMIT_MIN,
  nowMs: number = Date.now()
): {
  state: AvailabilityState;
  availableSpaces: number;
  isStale: boolean;
  minutesSinceUpdate: number;
} {
  if (facility.isClosed) {
    return {
      state: 'CLOSED',
      availableSpaces: 0,
      isStale: false,
      minutesSinceUpdate: Math.max(0, Math.round((nowMs - facility.lastUpdatedMs) / 60000)),
    };
  }

  const minutesSinceUpdate = Math.max(0, Math.round((nowMs - facility.lastUpdatedMs) / 60000));
  const isStale = minutesSinceUpdate > freshnessLimitMin;

  // Critical SmartLane invariant: Stale or uncertain data MUST NEVER display as FREE
  if (isStale || (facility.availabilityConfidence !== undefined && facility.availabilityConfidence < 50)) {
    return {
      state: 'UNKNOWN',
      availableSpaces: Math.max(0, facility.totalCapacity - facility.occupiedSpaces),
      isStale: true,
      minutesSinceUpdate,
    };
  }

  const rawAvailable = Math.max(0, facility.totalCapacity - facility.occupiedSpaces);
  if (facility.temporaryFull || rawAvailable === 0) {
    return {
      state: 'FULL',
      availableSpaces: 0,
      isStale: false,
      minutesSinceUpdate,
    };
  }

  const ratio = rawAvailable / Math.max(1, facility.totalCapacity);
  if (rawAvailable <= 5 || ratio <= 0.15) {
    return {
      state: 'LIMITED',
      availableSpaces: rawAvailable,
      isStale: false,
      minutesSinceUpdate,
    };
  }

  return {
    state: 'FREE',
    availableSpaces: rawAvailable,
    isStale: false,
    minutesSinceUpdate,
  };
}

export function evaluateFacilityForDriver(
  facility: ParkingFacility,
  userLat: number,
  userLng: number,
  vehicleType: VehicleType = 'car',
  freshnessLimitMin: number = DEFAULT_FRESHNESS_LIMIT_MIN,
  nowMs: number = Date.now()
): EvaluatedFacility {
  const avail = computeAvailabilityState(facility, freshnessLimitMin, nowMs);
  const distanceKm = haversineKm(userLat, userLng, facility.entranceLat || facility.lat, facility.entranceLng || facility.lng);
  const walkingMinutes = Math.max(1, Math.round((distanceKm * 1000) / 75));

  const restrictions = facility.vehicleRestrictions ?? ['two_wheeler', 'car', 'other'];
  const eligibleForVehicle = restrictions.includes(vehicleType);

  const effectiveRateInr =
    vehicleType === 'two_wheeler'
      ? facility.twoWheelerRateInr ?? Math.round((facility.hourlyRateInr ?? 20) * 0.5)
      : facility.hourlyRateInr ?? 30;

  // Deterministic ranking: hard eligibility gate first
  let score = 0;
  let reason = 'Verified legal facility';

  if (facility.legalStatus !== 'approved') {
    score = -1000;
    reason = 'Excluded: not legally approved';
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
    reason = 'Nearby verified option, but availability is currently unknown (stale feed)';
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
    availableSpaces: avail.availableSpaces,
    isStale: avail.isStale,
    minutesSinceUpdate: avail.minutesSinceUpdate,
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
