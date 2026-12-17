import {
  NavigationRouteResponse,
  NavigationRouteStep,
  RestrictedSegment,
} from '../types/smartlane';

export const ARRIVAL_RADIUS_METERS = 40;
export const OFF_ROUTE_THRESHOLD_METERS = 65;
export const ROUTE_RECALC_MIN_INTERVAL_MS = 10_000;
export const RESTRICTED_PROXIMITY_METERS = 45;

export interface GpsFix {
  lat: number;
  lng: number;
  accuracy: number;
  heading: number | null;
  speedMps: number | null;
  timestampMs: number;
}

export interface GpsFilterResult {
  accepted: boolean;
  shouldMoveMarker: boolean;
  isLowAccuracy: boolean;
  reason?: string;
}

export interface RestrictedWarning {
  segment: RestrictedSegment;
  minDistanceMeters: number;
}

export interface RouteProgressSnapshot {
  remainingDistanceMeters: number;
  remainingDurationSeconds: number;
  etaMs: number;
  distanceToEntranceMeters: number;
  offRouteDistanceMeters: number;
  isOffRoute: boolean;
  hasArrived: boolean;
  activeStepIndex: number;
  currentStep: NavigationRouteStep | null;
  nextStep: NavigationRouteStep | null;
  distanceToNextTurnMeters: number;
}

const DEG_TO_RAD = Math.PI / 180;
const EARTH_RADIUS_M = 6371000;

export function haversineDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLng = (lng2 - lng1) * DEG_TO_RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG_TO_RAD) *
      Math.cos(lat2 * DEG_TO_RAD) *
      Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function computeBearingDegrees(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number
): number {
  const phi1 = fromLat * DEG_TO_RAD;
  const phi2 = toLat * DEG_TO_RAD;
  const dLambda = (toLng - fromLng) * DEG_TO_RAD;
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  const theta = Math.atan2(y, x);
  return ((theta * 180) / Math.PI + 360) % 360;
}

export function pointToSegmentDistanceMeters(
  pLat: number,
  pLng: number,
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number
): { distanceMeters: number; projLat: number; projLng: number; t: number } {
  const refLatRad = ((aLat + bLat) * 0.5) * DEG_TO_RAD;
  const metersPerDegLat = 111132.92;
  const metersPerDegLng = 111412.84 * Math.cos(refLatRad);

  const ax = 0;
  const ay = 0;
  const bx = (bLng - aLng) * metersPerDegLng;
  const by = (bLat - aLat) * metersPerDegLat;
  const px = (pLng - aLng) * metersPerDegLng;
  const py = (pLat - aLat) * metersPerDegLat;

  const abLenSq = bx * bx + by * by;
  let t = 0;
  if (abLenSq > 1e-6) {
    t = Math.max(0, Math.min(1, ((px - ax) * bx + (py - ay) * by) / abLenSq));
  }
  const projX = ax + t * bx;
  const projY = ay + t * by;
  const dx = px - projX;
  const dy = py - projY;

  return {
    distanceMeters: Math.sqrt(dx * dx + dy * dy),
    projLat: aLat + t * (bLat - aLat),
    projLng: aLng + t * (bLng - aLng),
    t,
  };
}

export function computeDistanceToPolylineMeters(
  lat: number,
  lng: number,
  coords: Array<[number, number]>
): { distanceMeters: number; closestSegmentIndex: number; projLat: number; projLng: number } {
  if (!coords || coords.length === 0) {
    return { distanceMeters: Infinity, closestSegmentIndex: 0, projLat: lat, projLng: lng };
  }
  if (coords.length === 1) {
    return {
      distanceMeters: haversineDistanceMeters(lat, lng, coords[0][0], coords[0][1]),
      closestSegmentIndex: 0,
      projLat: coords[0][0],
      projLng: coords[0][1],
    };
  }

  let bestDist = Infinity;
  let bestIdx = 0;
  let bestProjLat = coords[0][0];
  let bestProjLng = coords[0][1];

  for (let i = 0; i < coords.length - 1; i++) {
    const res = pointToSegmentDistanceMeters(
      lat,
      lng,
      coords[i][0],
      coords[i][1],
      coords[i + 1][0],
      coords[i + 1][1]
    );
    if (res.distanceMeters < bestDist) {
      bestDist = res.distanceMeters;
      bestIdx = i;
      bestProjLat = res.projLat;
      bestProjLng = res.projLng;
    }
  }

  return {
    distanceMeters: bestDist,
    closestSegmentIndex: bestIdx,
    projLat: bestProjLat,
    projLng: bestProjLng,
  };
}

export function isGpsReadingAcceptable(
  prev: GpsFix | null,
  candidate: GpsFix
): GpsFilterResult {
  if (
    !Number.isFinite(candidate.lat) ||
    !Number.isFinite(candidate.lng) ||
    Math.abs(candidate.lat) > 90 ||
    Math.abs(candidate.lng) > 180
  ) {
    return {
      accepted: false,
      shouldMoveMarker: false,
      isLowAccuracy: true,
      reason: 'Invalid GPS coordinates received.',
    };
  }

  const isLowAccuracy = !Number.isFinite(candidate.accuracy) || candidate.accuracy > 55;

  if (!prev) {
    return {
      accepted: candidate.accuracy <= 500 || !Number.isFinite(candidate.accuracy),
      shouldMoveMarker: true,
      isLowAccuracy,
    };
  }

  if (candidate.accuracy > 120 && prev.accuracy <= 60) {
    return {
      accepted: false,
      shouldMoveMarker: false,
      isLowAccuracy: true,
      reason: `Ignored low-accuracy GPS spike (±${Math.round(candidate.accuracy)}m).`,
    };
  }

  const distMeters = haversineDistanceMeters(prev.lat, prev.lng, candidate.lat, candidate.lng);
  const dtSec = Math.max(0.25, (candidate.timestampMs - prev.timestampMs) / 1000);
  const impliedSpeedMps = distMeters / dtSec;

  if (impliedSpeedMps > 60 && candidate.accuracy > prev.accuracy * 0.4) {
    return {
      accepted: false,
      shouldMoveMarker: false,
      isLowAccuracy: true,
      reason: 'Filtered unrealistic GPS jump.',
    };
  }

  const shouldMoveMarker =
    distMeters >= 2.5 || (candidate.accuracy < prev.accuracy * 0.7 && distMeters >= 1);

  return {
    accepted: true,
    shouldMoveMarker,
    isLowAccuracy,
  };
}

export function findRestrictedCorridorWarnings(
  routeCoords: Array<[number, number]>,
  entranceLat: number,
  entranceLng: number,
  restrictedSegments: RestrictedSegment[],
  thresholdMeters: number = RESTRICTED_PROXIMITY_METERS
): RestrictedWarning[] {
  const warnings: RestrictedWarning[] = [];

  for (const seg of restrictedSegments) {
    if (!seg.coordinates || seg.coordinates.length < 2) continue;
    const segCoords = seg.coordinates.map((c) => [c.lat, c.lng] as [number, number]);

    let minDist = computeDistanceToPolylineMeters(entranceLat, entranceLng, segCoords).distanceMeters;

    if (routeCoords.length > 0) {
      // Sample route points + check restricted endpoints against route polyline
      const step = Math.max(1, Math.floor(routeCoords.length / 40));
      for (let i = 0; i < routeCoords.length; i += step) {
        const d = computeDistanceToPolylineMeters(
          routeCoords[i][0],
          routeCoords[i][1],
          segCoords
        ).distanceMeters;
        if (d < minDist) minDist = d;
      }
      for (const sc of segCoords) {
        const d = computeDistanceToPolylineMeters(sc[0], sc[1], routeCoords).distanceMeters;
        if (d < minDist) minDist = d;
      }
    }

    if (minDist <= thresholdMeters) {
      warnings.push({
        segment: seg,
        minDistanceMeters: Math.round(minDist),
      });
    }
  }

  return warnings.sort((a, b) => a.minDistanceMeters - b.minDistanceMeters);
}

export function advanceRouteProgress(
  lat: number,
  lng: number,
  entranceLat: number,
  entranceLng: number,
  route: NavigationRouteResponse | null,
  prevActiveStepIndex: number,
  nowMs: number = Date.now()
): RouteProgressSnapshot {
  const distanceToEntranceMeters = Math.round(
    haversineDistanceMeters(lat, lng, entranceLat, entranceLng)
  );
  const hasArrived = distanceToEntranceMeters <= ARRIVAL_RADIUS_METERS;

  if (!route || route.coordinates.length < 2) {
    const fallbackDuration = Math.round(distanceToEntranceMeters / 7.5);
    return {
      remainingDistanceMeters: distanceToEntranceMeters,
      remainingDurationSeconds: fallbackDuration,
      etaMs: nowMs + fallbackDuration * 1000,
      distanceToEntranceMeters,
      offRouteDistanceMeters: 0,
      isOffRoute: false,
      hasArrived,
      activeStepIndex: 0,
      currentStep: null,
      nextStep: null,
      distanceToNextTurnMeters: distanceToEntranceMeters,
    };
  }

  const snap = computeDistanceToPolylineMeters(lat, lng, route.coordinates);
  const offRouteDistanceMeters = Math.round(snap.distanceMeters);
  const isOffRoute = !hasArrived && offRouteDistanceMeters > OFF_ROUTE_THRESHOLD_METERS;

  // Remaining distance from snapped projection along the route polyline
  let remainingDistanceMeters = haversineDistanceMeters(
    snap.projLat,
    snap.projLng,
    route.coordinates[snap.closestSegmentIndex + 1][0],
    route.coordinates[snap.closestSegmentIndex + 1][1]
  );
  for (let i = snap.closestSegmentIndex + 1; i < route.coordinates.length - 1; i++) {
    remainingDistanceMeters += haversineDistanceMeters(
      route.coordinates[i][0],
      route.coordinates[i][1],
      route.coordinates[i + 1][0],
      route.coordinates[i + 1][1]
    );
  }
  remainingDistanceMeters = Math.max(
    hasArrived ? 0 : Math.min(distanceToEntranceMeters, Math.round(remainingDistanceMeters)),
    Math.round(remainingDistanceMeters)
  );

  const ratio =
    route.distanceMeters > 0
      ? Math.min(1.2, remainingDistanceMeters / route.distanceMeters)
      : 1;
  const remainingDurationSeconds = hasArrived
    ? 0
    : Math.max(0, Math.round(route.durationSeconds * ratio));

  // Determine step progression monotonically
  const steps = route.steps || [];
  let activeStepIndex = Math.min(Math.max(0, prevActiveStepIndex), Math.max(0, steps.length - 1));

  if (steps.length > 0) {
    // Look ahead from current step: advance when within 28m of the next step maneuver
    for (let i = activeStepIndex + 1; i < steps.length; i++) {
      const distToManeuver = haversineDistanceMeters(
        lat,
        lng,
        steps[i].location[0],
        steps[i].location[1]
      );
      if (distToManeuver <= 28) {
        activeStepIndex = i;
      } else {
        break;
      }
    }

    if (hasArrived) {
      activeStepIndex = steps.length - 1;
    }
  }

  const currentStep = steps[activeStepIndex] || null;
  const nextStep =
    activeStepIndex + 1 < steps.length ? steps[activeStepIndex + 1] : currentStep;

  const distanceToNextTurnMeters = nextStep
    ? Math.round(
        haversineDistanceMeters(lat, lng, nextStep.location[0], nextStep.location[1])
      )
    : distanceToEntranceMeters;

  return {
    remainingDistanceMeters: hasArrived ? 0 : remainingDistanceMeters,
    remainingDurationSeconds,
    etaMs: nowMs + remainingDurationSeconds * 1000,
    distanceToEntranceMeters,
    offRouteDistanceMeters,
    isOffRoute,
    hasArrived,
    activeStepIndex,
    currentStep,
    nextStep,
    distanceToNextTurnMeters,
  };
}

export function formatDistanceShort(meters: number): string {
  const clean = Math.max(0, Math.round(meters));
  if (clean < 1000) return `${clean} m`;
  return `${(clean / 1000).toFixed(1)} km`;
}

export function formatDurationShort(seconds: number): string {
  const mins = Math.max(0, Math.round(seconds / 60));
  if (mins <= 1) return `${Math.max(1, mins)} min`;
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs} hr ${rem} min` : `${hrs} hr`;
}
