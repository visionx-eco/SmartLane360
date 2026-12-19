import {
  AlternativeRecommendation,
  EvaluatedFacility,
  ParkingFacility,
  VehicleType,
} from '../types/smartlane';
import {
  CATEGORY_SHORT_LABELS,
  evaluateFacilityForDriver,
  haversineKm,
  isWithinOperatingHours,
} from './availabilityEngine';

export interface AlternativeRecommendationParams {
  originFacility?: ParkingFacility | null;
  referenceLat: number;
  referenceLng: number;
  vehicleType: VehicleType;
  facilities: ParkingFacility[];
  freshnessLimitMin?: number;
  defaultLimitedThresholdPct?: number;
  maxResults?: number;
  arrivalIso?: string;
  nowMs?: number;
}

/**
 * Recommends legally verified, currently eligible alternative parking facilities.
 * Strictly excludes:
 *  - non-approved (draft, submitted, under_review, rejected, suspended)
 *  - expired authority approvals
 *  - CLOSED or FULL facilities
 *  - vehicle-incompatible facilities
 *  - UNKNOWN facilities (never promoted or represented as FREE)
 */
export function getAlternativeRecommendations(
  params: AlternativeRecommendationParams
): AlternativeRecommendation[] {
  const nowMs = params.nowMs ?? Date.now();
  const arrivalIso = params.arrivalIso ?? new Date(nowMs).toISOString();
  const maxResults = params.maxResults ?? 4;
  const originLat = params.originFacility
    ? params.originFacility.entranceLat || params.originFacility.lat
    : params.referenceLat;
  const originLng = params.originFacility
    ? params.originFacility.entranceLng || params.originFacility.lng
    : params.referenceLng;
  const originCategory = params.originFacility?.category;

  const candidates: AlternativeRecommendation[] = [];

  for (const rawFac of params.facilities) {
    if (params.originFacility && rawFac.id === params.originFacility.id) continue;

    // Evaluate strictly using existing canonical engine
    const evaluated: EvaluatedFacility = evaluateFacilityForDriver(
      rawFac,
      originLat,
      originLng,
      params.vehicleType,
      params.freshnessLimitMin,
      nowMs,
      params.defaultLimitedThresholdPct
    );

    // Hard safety exclusions — never recommend ineligible, closed, full, expired, or UNKNOWN-as-FREE
    if (evaluated.legalStatus !== 'approved') continue;
    if (evaluated.isApprovalExpired) continue;
    if (!evaluated.eligibleForVehicle) continue;
    if (evaluated.availabilityState !== 'FREE' && evaluated.availabilityState !== 'LIMITED') continue;

    const openNow = isWithinOperatingHours(evaluated.operatingHours, evaluated.is24x7, arrivalIso);
    if (!openNow) continue;

    // Compute entrance accessibility distance from origin & driver
    const distanceFromOriginKm = haversineKm(
      originLat,
      originLng,
      evaluated.entranceLat || evaluated.lat,
      evaluated.entranceLng || evaluated.lng
    );
    const distanceScore = Math.max(0, 35 - distanceFromOriginKm * 9); // 0–35
    const availabilityScore =
      evaluated.availabilityState === 'FREE'
        ? Math.min(25, 16 + evaluated.availableSpaces * 0.4)
        : 10; // 10–25
    const categoryScore = originCategory && evaluated.category === originCategory ? 8 : 4; // 4–8
    const vehicleScore = 8; // already guaranteed compatible
    const priceScore = Math.max(0, 10 - evaluated.effectiveRateInr * 0.18); // 0–10
    const hoursScore = evaluated.is24x7 ? 5 : 3; // 3–5
    const verificationScore = evaluated.approvalRef ? 5 : 2; // 2–5
    const entranceScore =
      evaluated.entranceLat && evaluated.entranceLng && evaluated.entryExitRestrictions !== 'Restricted'
        ? 4
        : 2; // 2–4

    const matchScore = Math.min(
      100,
      Math.round(
        distanceScore +
          availabilityScore +
          categoryScore +
          vehicleScore +
          priceScore +
          hoursScore +
          verificationScore +
          entranceScore
      )
    );

    const estimatedDriveMinutes = Math.max(2, Math.round((distanceFromOriginKm / 22) * 60 + 1));

    const reasons: string[] = [];
    reasons.push(
      evaluated.availabilityState === 'FREE'
        ? `${evaluated.availableSpaces} verified spaces FREE`
        : `${evaluated.availableSpaces} spaces left (LIMITED)`
    );
    reasons.push(`${distanceFromOriginKm.toFixed(2)} km away (~${estimatedDriveMinutes} min drive)`);
    reasons.push(`₹${evaluated.effectiveRateInr}/hr for ${params.vehicleType === 'two_wheeler' ? '2W' : params.vehicleType === 'car' ? 'car' : 'vehicle'}`);
    if (originCategory && evaluated.category === originCategory) {
      reasons.push(`Same category (${CATEGORY_SHORT_LABELS[evaluated.category]})`);
    }
    if (evaluated.reservationSupported) {
      reasons.push('Supports instant QR pass');
    }

    candidates.push({
      facility: {
        ...evaluated,
        distanceKm: Number(distanceFromOriginKm.toFixed(2)),
      },
      matchScore,
      estimatedDriveMinutes,
      reasons,
      factors: {
        distanceKm: Number(distanceFromOriginKm.toFixed(2)),
        availableSpaces: evaluated.availableSpaces,
        rateInr: evaluated.effectiveRateInr,
        operatingHours: evaluated.is24x7 ? '24x7' : evaluated.operatingHours || 'Standard hours',
        verificationRef: evaluated.approvalRef || 'Authority Approved',
        entranceAccess:
          evaluated.entryExitRestrictions && evaluated.entryExitRestrictions.trim()
            ? evaluated.entryExitRestrictions
            : 'Verified vehicle entrance pin',
      },
    });
  }

  return candidates
    .sort((a, b) => b.matchScore - a.matchScore || a.factors.distanceKm - b.factors.distanceKm)
    .slice(0, maxResults);
}
