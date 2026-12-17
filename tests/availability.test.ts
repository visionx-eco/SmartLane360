import {
  computeAvailabilityState,
  DEFAULT_FRESHNESS_LIMIT_MIN,
  DEFAULT_LIMITED_THRESHOLD_PCT,
  EVALUATION_INTERVAL_MS,
  evaluateFacilityForDriver,
  getSourceClassification,
  hasMeaningfulEvaluationChange,
  isApprovalExpired,
  LEASE_EXECUTION_TTL_MS,
} from '../src/lib/availabilityEngine';
import {
  evaluateLeaseTransition,
  filterAuthorizedFacilitiesForCoordinator,
} from '../src/lib/availabilityCoordinator';
import type { ParkingFacility, SchedulerLease } from '../src/types/smartlane';

let passed = 0;
let failed = 0;

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `Assertion failed (${message}): expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    );
  }
}

async function runTest(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${name}`);
    console.error(err instanceof Error ? err.stack || err.message : err);
  }
}

function makeFacility(overrides: Partial<ParkingFacility> = {}): ParkingFacility {
  const nowMs = Date.UTC(2027, 2, 15, 10, 0, 0);
  const iso = new Date(nowMs).toISOString();
  return {
    id: 'fac_test_1',
    name: 'Sitabuldi Test Plaza',
    category: 'municipal_lot',
    address: 'Sitabuldi, Nagpur',
    lat: 21.1458,
    lng: 79.0882,
    entranceLat: 21.1459,
    entranceLng: 79.0883,
    totalCapacity: 100,
    occupiedSpaces: 50,
    hourlyRateInr: 30,
    legalStatus: 'approved',
    isClosed: false,
    temporaryFull: false,
    reservationSupported: true,
    availabilitySource: 'gate_counter',
    availabilityConfidence: 96,
    lastUpdatedMs: nowMs,
    lastVerifiedAt: iso,
    ownerId: 'owner_1',
    ownerName: 'Nagpur Operator',
    authorizedOperatorUids: [],
    isDemo: false,
    createdAt: iso,
    updatedAt: iso,
    ...overrides,
  };
}

async function main() {
  const baseMs = Date.UTC(2027, 2, 15, 10, 0, 0);

  await runTest('Priority 1: CLOSED overrides stale timestamp, low confidence, and occupancy', () => {
    const staleOldMs = baseMs - 180 * 60_000;
    const facClosed = makeFacility({
      isClosed: true,
      occupiedSpaces: 10,
      availabilityConfidence: 20,
      lastUpdatedMs: staleOldMs,
      lastVerifiedAt: new Date(staleOldMs).toISOString(),
    });
    const resClosed = computeAvailabilityState(facClosed, DEFAULT_FRESHNESS_LIMIT_MIN, baseMs);
    assertEqual(resClosed.state, 'CLOSED', 'isClosed flag');
    assertEqual(resClosed.availableSpaces, 0, 'closed availableSpaces must be 0');

    const facSuspended = makeFacility({ legalStatus: 'suspended', occupiedSpaces: 10 });
    assertEqual(
      computeAvailabilityState(facSuspended, 15, baseMs).state,
      'CLOSED',
      'suspended maps to CLOSED'
    );

    const facRejected = makeFacility({ legalStatus: 'rejected', occupiedSpaces: 10 });
    assertEqual(
      computeAvailabilityState(facRejected, 15, baseMs).state,
      'CLOSED',
      'rejected maps to CLOSED'
    );
  });

  await runTest('Priority 2: UNKNOWN on stale feed, missing timestamps, low confidence, or invalid counts', () => {
    const staleFac = makeFacility({
      lastUpdatedMs: baseMs - 16 * 60_000,
      lastVerifiedAt: new Date(baseMs - 16 * 60_000).toISOString(),
      occupiedSpaces: 10,
    });
    const staleRes = computeAvailabilityState(staleFac, 15, baseMs);
    assertEqual(staleRes.state, 'UNKNOWN', 'stale > 15m');
    assertEqual(staleRes.isStale, true, 'isStale flag');
    assertEqual(staleRes.availableSpaces, 0, 'stale hides capacity as 0');

    const missingTs = makeFacility({ lastUpdatedMs: 0, lastVerifiedAt: undefined });
    assertEqual(computeAvailabilityState(missingTs, 15, baseMs).state, 'UNKNOWN', 'missing timestamp');

    const lowConf = makeFacility({ availabilityConfidence: 49 });
    assertEqual(computeAvailabilityState(lowConf, 15, baseMs).state, 'UNKNOWN', 'confidence < 50');

    const overCap = makeFacility({ totalCapacity: 50, occupiedSpaces: 65 });
    assertEqual(computeAvailabilityState(overCap, 15, baseMs).state, 'UNKNOWN', 'occupied > capacity');

    const negativeOcc = makeFacility({ occupiedSpaces: -2 });
    assertEqual(computeAvailabilityState(negativeOcc, 15, baseMs).state, 'UNKNOWN', 'negative occupancy');
  });

  await runTest('Priority 3-5: FULL, configurable LIMITED threshold (default 10%), and FREE', () => {
    const zeroLeft = makeFacility({ totalCapacity: 100, occupiedSpaces: 100 });
    assertEqual(computeAvailabilityState(zeroLeft, 15, baseMs).state, 'FULL', '0 available');

    const tempFull = makeFacility({ totalCapacity: 100, occupiedSpaces: 20, temporaryFull: true });
    assertEqual(computeAvailabilityState(tempFull, 15, baseMs).state, 'FULL', 'temporaryFull override');

    // Default 10% threshold: 10 free of 100 = 10.0% -> LIMITED; 11 free = 11.0% -> FREE
    const exact10 = makeFacility({ totalCapacity: 100, occupiedSpaces: 90 });
    assertEqual(
      computeAvailabilityState(exact10, 15, baseMs, DEFAULT_LIMITED_THRESHOLD_PCT).state,
      'LIMITED',
      'exact 10% free is LIMITED'
    );

    const above10 = makeFacility({ totalCapacity: 100, occupiedSpaces: 89 });
    assertEqual(
      computeAvailabilityState(above10, 15, baseMs, DEFAULT_LIMITED_THRESHOLD_PCT).state,
      'FREE',
      '11% free is FREE'
    );

    // Custom per-facility threshold 25% -> 20 free of 100 is LIMITED
    const customThresh = makeFacility({
      totalCapacity: 100,
      occupiedSpaces: 80,
      limitedThresholdPct: 25,
    });
    assertEqual(
      computeAvailabilityState(customThresh, 15, baseMs, 10).state,
      'LIMITED',
      'per-facility 25% threshold triggers LIMITED at 20%'
    );
  });

  await runTest('hasMeaningfulEvaluationChange prevents redundant writes & scheduled sweep preserves lastVerifiedAt', () => {
    const freshIso = new Date(baseMs).toISOString();
    const fac = makeFacility({
      totalCapacity: 100,
      occupiedSpaces: 40,
      lastUpdatedMs: baseMs,
      lastVerifiedAt: freshIso,
    });

    const evalAt0 = computeAvailabilityState(fac, 15, baseMs, 10);
    assertEqual(hasMeaningfulEvaluationChange(fac, evalAt0), true, 'unset evaluatedStatus triggers write');

    const persistedAt0: ParkingFacility = {
      ...fac,
      evaluatedStatus: evalAt0.state,
      lastEvaluatedAt: freshIso,
      lastStatusReason: evalAt0.statusReason,
      lastEvaluationOrigin: 'scheduled_coordinator',
    };
    const evalAt2Min = computeAvailabilityState(persistedAt0, 15, baseMs + 120_000, 10);
    // Steady state: no status or reason change -> zero Firestore writes!
    assertEqual(hasMeaningfulEvaluationChange(persistedAt0, evalAt2Min), false, 'steady state skips write');

    // Cross freshness threshold at +16 min -> status flips FREE -> UNKNOWN without modifying lastVerifiedAt
    const evalAt16Min = computeAvailabilityState(persistedAt0, 15, baseMs + 16 * 60_000, 10);
    assertEqual(evalAt16Min.state, 'UNKNOWN', 'stale transition after 16m');
    assertEqual(hasMeaningfulEvaluationChange(persistedAt0, evalAt16Min), true, 'FREE->UNKNOWN triggers update');
    assertEqual(evalAt16Min.verifiedAtMs, baseMs, 'lastVerifiedAt timestamp must remain untouched');
  });

  await runTest('Concurrent lease contention: strictly 1 coordinator acquires each 120s cycle', async () => {
    let sharedLease: SchedulerLease | null = null;
    let storeVersion = 0;

    // Simulated atomic CAS Firestore transaction on sharedLease
    const tryAcquireInTx = async (uid: string, role: 'authority' | 'owner', sessionId: string, nowMs: number) => {
      const readVersion = storeVersion;
      const snapshot = sharedLease ? { ...sharedLease } : null;
      await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 5)));
      const decision = evaluateLeaseTransition(snapshot, { uid, role, sessionId }, nowMs);
      if (!decision.canAcquire || !decision.nextCycleNumber) {
        return { acquired: false, reason: decision.reason };
      }
      if (readVersion !== storeVersion) {
        // Optimistic concurrency conflict (transaction retry sees new lease and rejects)
        const latestDecision = evaluateLeaseTransition(sharedLease, { uid, role, sessionId }, nowMs);
        return { acquired: false, reason: latestDecision.reason || 'active_execution' };
      }
      storeVersion += 1;
      sharedLease = {
        id: 'availabilityScheduler',
        holderUid: uid,
        holderRole: role,
        holderSessionId: sessionId,
        scope: role === 'authority' ? 'network_all' : 'operator_authorized',
        cycleNumber: decision.nextCycleNumber,
        cycleIntervalSec: 120,
        acquiredAtMs: nowMs,
        leaseExpiresAtMs: nowMs + LEASE_EXECUTION_TTL_MS,
        nextCycleAtMs: nowMs + EVALUATION_INTERVAL_MS,
        lastEvaluatedCount: 0,
        lastUpdatedCount: 0,
        status: 'running',
        updatedAt: new Date(nowMs).toISOString(),
      };
      return { acquired: true, cycleNumber: decision.nextCycleNumber };
    };

    const contenders = [
      tryAcquireInTx('auth_1', 'authority', 'tab_a', baseMs),
      tryAcquireInTx('auth_2', 'authority', 'tab_b', baseMs),
      tryAcquireInTx('owner_1', 'owner', 'tab_c', baseMs),
      tryAcquireInTx('owner_2', 'owner', 'tab_d', baseMs),
      tryAcquireInTx('owner_3', 'owner', 'tab_e', baseMs),
    ];
    const results = await Promise.all(contenders);
    const winners = results.filter((r) => r.acquired);
    assertEqual(winners.length, 1, 'exactly one coordinator must win cycle 1');
    assertEqual(winners[0].cycleNumber, 1, 'winning cycle must be 1');

    // Finish cycle 1 cleanly -> status idle
    assert(sharedLease !== null, 'lease must exist');
    sharedLease = {
      ...sharedLease!,
      status: 'idle',
      lastCompletedAtMs: baseMs + 1200,
    };

    // At +60s and +119s, cooldown must block acquisition
    const earlyCheck = evaluateLeaseTransition(
      sharedLease,
      { uid: 'auth_2', role: 'authority', sessionId: 'tab_b' },
      baseMs + 119_000
    );
    assertEqual(earlyCheck.canAcquire, false, 'blocked before 120s');
    assertEqual(earlyCheck.reason, 'cooldown_active', 'reason cooldown_active');

    // At +120s, cycle 2 is permitted
    const dueCheck = evaluateLeaseTransition(
      sharedLease,
      { uid: 'owner_1', role: 'owner', sessionId: 'tab_c' },
      baseMs + EVALUATION_INTERVAL_MS
    );
    assertEqual(dueCheck.canAcquire, true, 'permitted at >= 120s');
    assertEqual(dueCheck.nextCycleNumber, 2, 'nextCycleNumber increments to 2');
  });

  await runTest('Expired lease / crashed coordinator recovery after 25s TTL', () => {
    const crashedLease: SchedulerLease = {
      id: 'availabilityScheduler',
      holderUid: 'auth_1',
      holderRole: 'authority',
      holderSessionId: 'crashed_tab',
      scope: 'network_all',
      cycleNumber: 4,
      cycleIntervalSec: 120,
      acquiredAtMs: baseMs,
      leaseExpiresAtMs: baseMs + LEASE_EXECUTION_TTL_MS,
      nextCycleAtMs: baseMs + EVALUATION_INTERVAL_MS,
      lastEvaluatedCount: 7,
      lastUpdatedCount: 2,
      status: 'running',
      updatedAt: new Date(baseMs).toISOString(),
    };

    const beforeExpiry = evaluateLeaseTransition(
      crashedLease,
      { uid: 'owner_1', role: 'owner', sessionId: 'tab_2' },
      baseMs + 15_000
    );
    assertEqual(beforeExpiry.canAcquire, false, 'cannot steal active lease before 25s');
    assertEqual(beforeExpiry.reason, 'active_execution', 'blocked as active_execution');

    const afterExpiry = evaluateLeaseTransition(
      crashedLease,
      { uid: 'owner_1', role: 'owner', sessionId: 'tab_2' },
      baseMs + LEASE_EXECUTION_TTL_MS + 100
    );
    assertEqual(afterExpiry.canAcquire, true, 'recovers expired running lease after 25s');
    assertEqual(afterExpiry.recoveringExpiredLease, true, 'flagged as expired recovery');
    assertEqual(afterExpiry.nextCycleNumber, 5, 'increments cycle number on recovery');
  });

  await runTest('Authorization & scope separation: Driver blocked, Operator scoped, Authority network-wide', () => {
    const driverDecision = evaluateLeaseTransition(
      null,
      { uid: 'driver_99', role: 'driver', sessionId: 'tab_drv' },
      baseMs
    );
    assertEqual(driverDecision.canAcquire, false, 'drivers must never acquire coordinator lease');
    assertEqual(driverDecision.reason, 'unauthorized_role', 'reason unauthorized_role');

    const facOwned = makeFacility({ id: 'f_owned', ownerId: 'op_a' });
    const facDelegated = makeFacility({
      id: 'f_delegated',
      ownerId: 'demo_op',
      authorizedOperatorUids: ['op_a'],
    });
    const facOther = makeFacility({ id: 'f_other', ownerId: 'op_b', authorizedOperatorUids: ['op_b'] });
    const allFacs = [facOwned, facDelegated, facOther];

    assertEqual(
      filterAuthorizedFacilitiesForCoordinator(allFacs, 'driver_99', 'driver').length,
      0,
      'drivers have zero coordinator scope'
    );

    const ownerScope = filterAuthorizedFacilitiesForCoordinator(allFacs, 'op_a', 'owner').map((f) => f.id);
    assertEqual(ownerScope.length, 2, 'operator sees owned + delegated only');
    assert(ownerScope.includes('f_owned') && ownerScope.includes('f_delegated'), 'exact operator facilities');
    assert(!ownerScope.includes('f_other'), 'unowned facility excluded');

    const authorityScope = filterAuthorizedFacilitiesForCoordinator(allFacs, 'auth_1', 'authority');
    assertEqual(authorityScope.length, 3, 'authority covers full network');
  });

  await runTest('Source provenance classification, persisted drift, and approval expiry handling', () => {
    const demoSrc = getSourceClassification('bay_sensors', true);
    assertEqual(demoSrc.kind, 'simulated_demo', 'isDemo forces simulated_demo classification');

    const realSensorSrc = getSourceClassification('cctv_cv', false);
    assertEqual(realSensorSrc.kind, 'sensor_telemetry', 'live CCTV CV classified as sensor_telemetry');

    const manualSrc = getSourceClassification('owner_manual', false);
    assertEqual(manualSrc.kind, 'operator_reported', 'owner_manual classified as operator_reported');

    const staleWithPersistedFree = makeFacility({
      lastUpdatedMs: baseMs - 20 * 60_000,
      lastVerifiedAt: new Date(baseMs - 20 * 60_000).toISOString(),
      evaluatedStatus: 'FREE',
    });
    const evalDriver = evaluateFacilityForDriver(
      staleWithPersistedFree,
      21.1458,
      79.0882,
      'car',
      15,
      baseMs,
      10
    );
    assertEqual(evalDriver.availabilityState, 'UNKNOWN', 'local UI shows UNKNOWN when stale');
    assertEqual(evalDriver.persistedStatus, 'FREE', 'retains persisted DB status for transparency');
    assertEqual(evalDriver.statusDiffersFromPersisted, true, 'distinguishes local UI vs persisted status');

    assertEqual(isApprovalExpired('2027-03-14', baseMs), true, 'expired date flagged');
    assertEqual(isApprovalExpired('2027-03-16', baseMs), false, 'future date valid');
  });

  console.log(`\nAvailability Test Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    throw new Error(`${failed} test(s) failed`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
