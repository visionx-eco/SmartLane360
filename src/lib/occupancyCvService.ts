import { OccupancyObservation, ParkingFacility } from '../types/smartlane';
import { DEFAULT_FRESHNESS_LIMIT_MIN } from './availabilityEngine';

export interface CameraSensorFeedAdapter {
  adapterName: string;
  sourceType: 'cctv_cv' | 'bay_sensors' | 'gate_counter' | 'simulated_demo';
  isLiveHardwareConnected: boolean;
  fetchLatestObservations(facility: ParkingFacility): Promise<OccupancyObservation[]>;
}

export interface ObservationValidationResult {
  accepted: boolean;
  reason: string;
  observation: OccupancyObservation;
}

export interface CameraBatchAggregation {
  facilityId: string;
  totalObservations: number;
  acceptedCount: number;
  rejectedCount: number;
  occupiedBays: number;
  availableBays: number;
  uncertainBays: number;
  averageConfidencePct: number;
  suggestedOccupiedCount: number | null;
  canUpdateAvailability: boolean;
  dataOriginLabel: string;
  rejections: Array<{ bayCode?: string; reason: string }>;
  results: ObservationValidationResult[];
}

export const MIN_CV_CONFIDENCE_PCT = 50;

/**
 * Validates an incoming camera/sensor observation before it can ever inform occupancy counts.
 * Rejects unapproved facilities, stale timestamps, low confidence (<50%), uncertain readings,
 * or malformed values.
 */
export function validateOccupancyObservation(
  observation: OccupancyObservation,
  facility: ParkingFacility,
  nowMs: number = Date.now()
): ObservationValidationResult {
  if (facility.legalStatus !== 'approved') {
    return {
      accepted: false,
      reason: `Facility ${facility.name} is not legally approved (${facility.legalStatus})`,
      observation,
    };
  }
  if (observation.facilityId !== facility.id) {
    return {
      accepted: false,
      reason: 'Observation facilityId does not match target facility',
      observation,
    };
  }
  if (!Number.isFinite(observation.confidencePct) || observation.confidencePct < 0 || observation.confidencePct > 100) {
    return {
      accepted: false,
      reason: `Invalid confidence value (${observation.confidencePct})`,
      observation,
    };
  }
  if (observation.confidencePct < MIN_CV_CONFIDENCE_PCT) {
    return {
      accepted: false,
      reason: `Confidence ${observation.confidencePct}% below ${MIN_CV_CONFIDENCE_PCT}% threshold`,
      observation,
    };
  }
  const tsMs = Date.parse(observation.observedAtIso);
  if (!Number.isFinite(tsMs) || tsMs > nowMs + 60_000) {
    return {
      accepted: false,
      reason: 'Invalid or future observation timestamp',
      observation,
    };
  }
  const maxAgeMin = facility.freshnessThresholdMin ?? DEFAULT_FRESHNESS_LIMIT_MIN;
  const ageMin = (nowMs - tsMs) / 60_000;
  if (ageMin > maxAgeMin) {
    return {
      accepted: false,
      reason: `Stale observation (${Math.round(ageMin)}m > ${maxAgeMin}m threshold)`,
      observation,
    };
  }
  if (observation.classification === 'uncertain') {
    return {
      accepted: false,
      reason: 'Frame/sensor classified bay as uncertain',
      observation,
    };
  }

  return {
    accepted: true,
    reason: 'Accepted (valid timestamp, approved facility, confidence >= 50%)',
    observation,
  };
}

export function aggregateValidatedObservations(
  facility: ParkingFacility,
  observations: OccupancyObservation[],
  nowMs: number = Date.now()
): CameraBatchAggregation {
  const results = observations.map((obs) => validateOccupancyObservation(obs, facility, nowMs));
  const accepted = results.filter((r) => r.accepted);
  const rejected = results.filter((r) => !r.accepted);

  const occupiedBays = accepted.filter((r) => r.observation.classification === 'occupied').length;
  const availableBays = accepted.filter((r) => r.observation.classification === 'available').length;
  const uncertainBays = observations.filter((o) => o.classification === 'uncertain').length;
  const averageConfidencePct =
    accepted.length > 0
      ? Math.round(
          accepted.reduce((sum, r) => sum + r.observation.confidencePct, 0) / accepted.length
        )
      : 0;

  const isSynthetic = observations.some((o) => o.isSyntheticDemo);
  const safeCap = Math.max(1, facility.totalCapacity);
  const validTotal = occupiedBays + availableBays;
  const suggestedOccupiedCount =
    validTotal > 0
      ? Math.min(safeCap, Math.round((occupiedBays / validTotal) * safeCap))
      : null;

  return {
    facilityId: facility.id,
    totalObservations: observations.length,
    acceptedCount: accepted.length,
    rejectedCount: rejected.length,
    occupiedBays,
    availableBays,
    uncertainBays,
    averageConfidencePct,
    suggestedOccupiedCount,
    canUpdateAvailability: accepted.length > 0 && facility.legalStatus === 'approved' && !facility.isClosed,
    dataOriginLabel: isSynthetic
      ? 'SYNTHETIC DEMO SIMULATION — No live CCTV hardware connected'
      : 'Authorized CV/Sensor Feed',
    rejections: rejected.map((r) => ({
      bayCode: r.observation.bayCode,
      reason: r.reason,
    })),
    results,
  };
}

/**
 * Generates a clearly marked synthetic demo batch (including realistic edge cases like
 * low-confidence and stale readings) to validate the Operator CV pipeline safely without
 * claiming live camera hardware integration.
 */
export function generateSyntheticCameraBatch(
  facility: ParkingFacility,
  includeInvalidSamples: boolean = true,
  nowMs: number = Date.now()
): OccupancyObservation[] {
  const sampleCount = Math.min(12, Math.max(6, facility.totalCapacity));
  const occRatio = Math.min(0.95, Math.max(0.1, facility.occupiedSpaces / Math.max(1, facility.totalCapacity)));
  const observations: OccupancyObservation[] = [];

  for (let i = 1; i <= sampleCount; i++) {
    const code = `B-${String(i).padStart(2, '0')}`;
    // Deterministic spread seeded by index and current occupied ratio
    const isOccupied = i / sampleCount <= occRatio;
    const confidencePct = 78 + ((i * 7 + facility.name.length) % 21); // 78–98%
    observations.push({
      id: `syn_${facility.id}_${i}_${nowMs}`,
      facilityId: facility.id,
      bayCode: code,
      source: 'simulated_demo',
      classification: isOccupied ? 'occupied' : 'available',
      confidencePct,
      observedAtIso: new Date(nowMs - ((i % 4) * 45_000)).toISOString(),
      adapterName: 'SyntheticDemoCameraAdapter (No Hardware)',
      isSyntheticDemo: true,
    });
  }

  if (includeInvalidSamples) {
    // Low-confidence frame (must be rejected)
    observations.push({
      id: `syn_low_${facility.id}_${nowMs}`,
      facilityId: facility.id,
      bayCode: 'B-X1',
      source: 'simulated_demo',
      classification: 'occupied',
      confidencePct: 34,
      observedAtIso: new Date(nowMs - 30_000).toISOString(),
      adapterName: 'SyntheticDemoCameraAdapter (No Hardware)',
      isSyntheticDemo: true,
    });
    // Stale frame (must be rejected)
    observations.push({
      id: `syn_stale_${facility.id}_${nowMs}`,
      facilityId: facility.id,
      bayCode: 'B-X2',
      source: 'simulated_demo',
      classification: 'available',
      confidencePct: 91,
      observedAtIso: new Date(nowMs - 45 * 60_000).toISOString(),
      adapterName: 'SyntheticDemoCameraAdapter (No Hardware)',
      isSyntheticDemo: true,
    });
  }

  return observations;
}

export const syntheticDemoCameraAdapter: CameraSensorFeedAdapter = {
  adapterName: 'SyntheticDemoCameraAdapter (No Hardware)',
  sourceType: 'simulated_demo',
  isLiveHardwareConnected: false,
  async fetchLatestObservations(facility: ParkingFacility): Promise<OccupancyObservation[]> {
    return generateSyntheticCameraBatch(facility, true);
  },
};
