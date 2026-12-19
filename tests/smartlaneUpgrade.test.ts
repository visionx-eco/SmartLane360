import assert from 'node:assert/strict';
import {
  classifyDemandLevel,
  predictFacilityDemand,
  predictNetworkDemand,
} from '../src/lib/demandPredictionEngine';
import { getAlternativeRecommendations } from '../src/lib/alternativeRecommendationEngine';
import { analyzeParkingToTrafficHotspots } from '../src/lib/trafficIntelligenceEngine';
import {
  aggregateValidatedObservations,
  generateSyntheticCameraBatch,
  validateOccupancyObservation,
} from '../src/lib/occupancyCvService';
import { parseVoiceParkingCommand } from '../src/lib/voiceAssistant';
import type { Complaint, OccupancyLog, ParkingFacility, RestrictedSegment } from '../src/types/smartlane';

const NOW = Date.parse('2027-06-15T12:00:00Z');

function makeFacility(overrides: Partial<ParkingFacility> = {}): ParkingFacility {
  return {
    id: 'fac_base',
    name: 'Central Plaza Parking',
    category: 'commercial_building',
    ownerId: 'owner_1',
    address: 'Sitabuldi, Nagpur',
    area: 'Sitabuldi',
    roadName: 'Central Avenue',
    lat: 21.1458,
    lng: 79.0882,
    entranceLat: 21.1459,
    entranceLng: 79.0883,
    totalCapacity: 100,
    occupiedSpaces: 40,
    vehicleRestrictions: ['two_wheeler', 'car'],
    operatingHours: '07:00 - 23:00',
    is24x7: true,
    hourlyRateInr: 30,
    twoWheelerRateInr: 15,
    reservationSupported: true,
    legalStatus: 'approved',
    isClosed: false,
    temporaryFull: false,
    availabilitySource: 'owner_manual',
    availabilityConfidence: 95,
    lastUpdatedMs: NOW - 2 * 60_000,
    lastVerifiedAt: new Date(NOW - 2 * 60_000).toISOString(),
    approvalRef: 'NMC-2027-001',
    approvalValidUntil: '2028-12-31',
    isDemo: false,
    createdAt: new Date(NOW - 86_400_000).toISOString(),
    updatedAt: new Date(NOW - 2 * 60_000).toISOString(),
    ...overrides,
  };
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test('Demand prediction classifies levels and uses demo_baseline without >=5 logs', () => {
  assert.equal(classifyDemandLevel(20), 'LOW');
  assert.equal(classifyDemandLevel(55), 'MODERATE');
  assert.equal(classifyDemandLevel(80), 'HIGH');
  assert.equal(classifyDemandLevel(95), 'VERY HIGH');

  const fac = makeFacility({ isDemo: true, occupiedSpaces: 65 });
  const fc = predictFacilityDemand({ facility: fac, occupancyLogs: [], nowMs: NOW });
  assert.equal(fc.dataOrigin, 'demo_baseline');
  assert.equal(fc.points.length, 3);
  assert.deepEqual(
    fc.points.map((p) => p.horizonMinutes),
    [30, 60, 120]
  );
  assert.ok(fc.dataSourceLabel.includes('DEMO PREDICTION'));
});

test('Demand prediction switches to observed_history when >=5 logs exist', () => {
  const fac = makeFacility({ id: 'fac_hist', occupiedSpaces: 72 });
  const logs: OccupancyLog[] = Array.from({ length: 6 }, (_, i) => ({
    id: `log_${i}`,
    facilityId: 'fac_hist',
    facilityOwnerId: 'owner_1',
    previousCount: 50 + i * 3,
    newCount: 54 + i * 3,
    source: 'gate_counter',
    actorUid: 'owner_1',
    createdAt: new Date(NOW - (6 - i) * 30 * 60_000).toISOString(),
  }));
  const fc = predictFacilityDemand({ facility: fac, occupancyLogs: logs, nowMs: NOW });
  assert.equal(fc.dataOrigin, 'observed_history');
  assert.equal(fc.historySamplesCount, 6);

  const net = predictNetworkDemand({ facilities: [fac], occupancyLogs: logs, nowMs: NOW });
  assert.equal(net.observedCount, 1);
  assert.equal(net.horizonSummary.length, 3);
});

test('Alternative recommendations exclude rejected, suspended, expired, closed, full, and UNKNOWN facilities', () => {
  const originFull = makeFacility({ id: 'origin', occupiedSpaces: 100 });
  const goodFree = makeFacility({ id: 'good_free', name: 'Safe Lot', occupiedSpaces: 30, lat: 21.148, lng: 79.090 });
  const goodLimited = makeFacility({ id: 'good_ltd', name: 'Tight Lot', occupiedSpaces: 94, lat: 21.147, lng: 79.089 });
  const rejected = makeFacility({ id: 'rej', legalStatus: 'rejected', occupiedSpaces: 0 });
  const suspended = makeFacility({ id: 'susp', legalStatus: 'suspended', occupiedSpaces: 0 });
  const expired = makeFacility({ id: 'exp', approvalValidUntil: '2025-01-01', occupiedSpaces: 0 });
  const closed = makeFacility({ id: 'cls', isClosed: true, occupiedSpaces: 0 });
  const staleUnknown = makeFacility({
    id: 'unk',
    occupiedSpaces: 0,
    lastVerifiedAt: new Date(NOW - 60 * 60_000).toISOString(),
    lastUpdatedMs: NOW - 60 * 60_000,
  });

  const recs = getAlternativeRecommendations({
    originFacility: originFull,
    referenceLat: 21.1458,
    referenceLng: 79.0882,
    vehicleType: 'car',
    facilities: [originFull, goodFree, goodLimited, rejected, suspended, expired, closed, staleUnknown],
    nowMs: NOW,
  });

  const ids = recs.map((r) => r.facility.id);
  assert.deepEqual(ids, ['good_free', 'good_ltd']);
  assert.ok(recs[0].matchScore >= recs[1].matchScore);
});

test('Traffic intelligence correlates restricted roads and obstruction reports with honest labels', () => {
  const demoFull = makeFacility({ id: 'f_demo', occupiedSpaces: 100, isDemo: true, availabilitySource: 'simulated_demo' });
  const liveHigh = makeFacility({
    id: 'f_live',
    name: 'Live Lot',
    occupiedSpaces: 85,
    lat: 21.155,
    lng: 79.095,
    isDemo: false,
    availabilitySource: 'owner_manual',
  });
  const segments: RestrictedSegment[] = [
    {
      id: 'seg_1',
      roadName: 'Central Avenue',
      restrictionType: 'no_parking',
      reason: 'Busy junction',
      coordinates: [
        { lat: 21.1552, lng: 79.0951 },
        { lat: 21.1555, lng: 79.0954 },
      ],
      createdBy: 'auth_1',
      isDemo: false,
      createdAt: new Date(NOW).toISOString(),
    },
  ];
  const complaints: Complaint[] = [
    {
      id: 'cmp_1',
      reporterId: 'drv_1',
      facilityId: 'f_live',
      category: 'blocked_entrance',
      description: 'Double parked van blocking entrance gate',
      status: 'submitted',
      createdAt: new Date(NOW).toISOString(),
      updatedAt: new Date(NOW).toISOString(),
    },
  ];

  const hotspots = analyzeParkingToTrafficHotspots({
    facilities: [demoFull, liveHigh],
    restrictedSegments: segments,
    complaints,
    nowMs: NOW,
  });

  assert.equal(hotspots.length, 2);
  const liveHs = hotspots.find((h) => h.facilityId === 'f_live');
  const demoHs = hotspots.find((h) => h.facilityId === 'f_demo');
  assert.equal(liveHs?.labelKind, 'Estimated');
  assert.equal(liveHs?.obstructionReportCount, 1);
  assert.equal(demoHs?.labelKind, 'Simulated');
});

test('CV occupancy validation rejects stale, low-confidence, uncertain, and unapproved observations', () => {
  const approved = makeFacility({ id: 'fac_cv', totalCapacity: 20, occupiedSpaces: 10 });
  const unapproved = makeFacility({ id: 'fac_cv_bad', legalStatus: 'under_review' });

  const batch = generateSyntheticCameraBatch(approved, true, NOW);
  const agg = aggregateValidatedObservations(approved, batch, NOW);
  assert.ok(agg.acceptedCount > 0);
  assert.equal(agg.rejectedCount, 2); // low-conf (34%) + stale (45m)
  assert.ok(agg.dataOriginLabel.includes('SYNTHETIC DEMO'));

  const unapprovedCheck = validateOccupancyObservation(batch[0], unapproved, NOW);
  assert.equal(unapprovedCheck.accepted, false);

  const uncertainCheck = validateOccupancyObservation(
    { ...batch[0], classification: 'uncertain' },
    approved,
    NOW
  );
  assert.equal(uncertainCheck.accepted, false);
});

test('Voice assistant parses EN/HI/TA commands and never auto-books', () => {
  const en = parseVoiceParkingCommand('Find cheapest bike parking near Sitabuldi', 'en-IN');
  assert.equal(en.vehicleType, 'two_wheeler');
  assert.equal(en.sortBy, 'lowest_price');
  assert.equal(en.neverAutoBooks, true);

  const hi = parseVoiceParkingCommand('पास में सस्ता बाइक पार्किंग', 'hi-IN');
  assert.equal(hi.vehicleType, 'two_wheeler');
  assert.equal(hi.sortBy, 'lowest_price');
  assert.equal(hi.neverAutoBooks, true);

  const ta = parseVoiceParkingCommand('அருகில் கார் காலி பார்க்கிங்', 'ta-IN');
  assert.equal(ta.vehicleType, 'car');
  assert.equal(ta.availableOnly, true);
  assert.equal(ta.neverAutoBooks, true);

  const passCmd = parseVoiceParkingCommand('Open my QR pass', 'en-IN');
  assert.equal(passCmd.action, 'open_active_pass');
  assert.equal(passCmd.neverAutoBooks, true);
});

console.log(`\nALL ${passed}/${passed} SMARTLANE UPGRADE TESTS PASSED`);
