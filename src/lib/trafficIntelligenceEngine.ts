import {
  Complaint,
  ParkingFacility,
  RestrictedSegment,
  TrafficHotspotInsight,
} from '../types/smartlane';
import { computeAvailabilityState, DEFAULT_FRESHNESS_LIMIT_MIN, DEFAULT_LIMITED_THRESHOLD_PCT, haversineKm } from './availabilityEngine';

const OBSTRUCTION_CATEGORIES = new Set([
  'blocked_entrance',
  'unauthorized_parking',
  'road_obstruction',
  'inaccessible_facility',
]);

function getSegmentCentroid(segment: RestrictedSegment): { lat: number; lng: number } | null {
  const coords = segment.coordinates;
  if (!coords || coords.length === 0) return null;
  const lat = coords.reduce((sum, c) => sum + c.lat, 0) / coords.length;
  const lng = coords.reduce((sum, c) => sum + c.lng, 0) / coords.length;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng };
}

/**
 * Correlates parking occupancy pressure with nearby authority-restricted road segments
 * and community obstruction reports to highlight estimated parking-related traffic risk.
 *
 * IMPORTANT: Parking occupancy alone does NOT prove live road traffic congestion.
 * Every returned insight explicitly carries a labelKind ('Observed' | 'Reported' | 'Estimated' | 'Simulated').
 */
export function analyzeParkingToTrafficHotspots(params: {
  facilities: ParkingFacility[];
  restrictedSegments: RestrictedSegment[];
  complaints: Complaint[];
  nowMs?: number;
}): TrafficHotspotInsight[] {
  const nowMs = params.nowMs ?? Date.now();
  const approved = params.facilities.filter((f) => f.legalStatus === 'approved');
  const activeReports = params.complaints.filter(
    (c) => c.status !== 'resolved' && c.status !== 'rejected' && OBSTRUCTION_CATEGORIES.has(c.category)
  );

  const hotspots: TrafficHotspotInsight[] = [];

  for (const fac of approved) {
    const avail = computeAvailabilityState(
      fac,
      DEFAULT_FRESHNESS_LIMIT_MIN,
      nowMs,
      DEFAULT_LIMITED_THRESHOLD_PCT
    );
    const currentOccupancyPct =
      avail.state === 'UNKNOWN' || avail.state === 'CLOSED'
        ? null
        : Math.round((Math.min(fac.occupiedSpaces, fac.totalCapacity) / Math.max(1, fac.totalCapacity)) * 100);

    const nearbyRestricted = params.restrictedSegments.filter((seg) => {
      const centroid = getSegmentCentroid(seg);
      if (centroid) {
        return haversineKm(fac.lat, fac.lng, centroid.lat, centroid.lng) <= 0.75;
      }
      // Fallback road-name proximity check only if coordinates absent
      const roadKey = (fac.roadName || fac.area || '').toLowerCase().trim();
      return roadKey.length > 3 && seg.roadName.toLowerCase().includes(roadKey);
    });

    const facReports = activeReports.filter(
      (r) => r.facilityId === fac.id || (fac.area && r.locationLabel?.toLowerCase().includes(fac.area.toLowerCase()))
    );

    const pressureScore =
      (avail.state === 'FULL' ? 40 : avail.state === 'LIMITED' ? 28 : currentOccupancyPct && currentOccupancyPct >= 75 ? 18 : 0) +
      Math.min(30, nearbyRestricted.length * 12) +
      Math.min(35, facReports.length * 18);

    if (pressureScore < 24 && facReports.length === 0) continue;

    const severity: 'moderate' | 'high' | 'critical' =
      pressureScore >= 60 ? 'critical' : pressureScore >= 40 ? 'high' : 'moderate';

    // Strict honesty labeling: demo feeds remain 'Simulated', unverified reports 'Reported', correlations 'Estimated'
    const labelKind: TrafficHotspotInsight['labelKind'] =
      fac.isDemo || fac.availabilitySource === 'simulated_demo'
        ? 'Simulated'
        : facReports.length > 0 && currentOccupancyPct === null
        ? 'Reported'
        : nearbyRestricted.length === 0 && facReports.length === 0 && currentOccupancyPct !== null
        ? 'Observed'
        : 'Estimated';

    const reasons: string[] = [];
    if (avail.state === 'FULL') reasons.push('facility currently FULL (spillover risk)');
    else if (avail.state === 'LIMITED') reasons.push(`LIMITED capacity (${currentOccupancyPct}% occupied)`);
    else if (currentOccupancyPct !== null) reasons.push(`${currentOccupancyPct}% occupied`);
    if (nearbyRestricted.length > 0) reasons.push(`${nearbyRestricted.length} nearby no-parking corridor(s)`);
    if (facReports.length > 0) reasons.push(`${facReports.length} open obstruction/unauthorized report(s)`);

    const recommendation =
      facReports.length > 0
        ? 'Inspect active obstruction reports and coordinate enforcement near entrance lane.'
        : avail.state === 'FULL' || avail.state === 'LIMITED'
        ? 'Route incoming drivers to nearest FREE verified facility to reduce cruising.'
        : 'Monitor curb compliance along adjacent restricted road segments during peak hours.';

    hotspots.push({
      id: `hs_${fac.id}`,
      areaLabel: fac.area || fac.roadName || fac.name,
      facilityId: fac.id,
      facilityName: fac.name,
      lat: fac.lat,
      lng: fac.lng,
      severity,
      labelKind,
      nearbyRestrictedCount: nearbyRestricted.length,
      obstructionReportCount: facReports.length,
      currentOccupancyPct,
      summary: `Estimated parking-to-road risk near ${fac.name}: ${reasons.join(' · ')}. Note: parking occupancy alone does not prove live traffic speed.`,
      recommendation,
    });
  }

  return hotspots.sort((a, b) => {
    const rank = { critical: 3, high: 2, moderate: 1 };
    return (
      rank[b.severity] - rank[a.severity] ||
      b.obstructionReportCount - a.obstructionReportCount ||
      (b.currentOccupancyPct ?? 0) - (a.currentOccupancyPct ?? 0)
    );
  });
}
