import {
  doc,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import { db } from './firebase';
import {
  computeAvailabilityState,
  computeSimulatedDemoTelemetry,
  DEFAULT_FRESHNESS_LIMIT_MIN,
  DEFAULT_LIMITED_THRESHOLD_PCT,
  EVALUATION_INTERVAL_MS,
  hasMeaningfulEvaluationChange,
  LEASE_EXECUTION_TTL_MS,
  shouldRefreshSimulatedDemoTelemetry,
} from './availabilityEngine';
import {
  AuditLog,
  ParkingFacility,
  SchedulerLease,
  UserRole,
} from '../types/smartlane';

export const SCHEDULER_LOCK_COLLECTION = 'systemLocks';
export const SCHEDULER_LOCK_DOC_ID = 'availabilityScheduler';

export type LeaseAcquireBlockReason =
  | 'unauthorized_role'
  | 'no_authorized_facilities'
  | 'active_execution'
  | 'cooldown_active'
  | 'permission_denied'
  | 'aborted';

export interface LeaseCandidate {
  uid: string;
  role: UserRole;
  sessionId: string;
}

export interface LeaseEvaluationDecision {
  canAcquire: boolean;
  reason?: LeaseAcquireBlockReason;
  nextCycleNumber?: number;
  recoveringExpiredLease?: boolean;
  waitMs?: number;
}

export function resolveLeaseStartedAtMs(lease: SchedulerLease): number {
  const srv = lease.cycleStartedAtServer as { toMillis?: () => number } | undefined;
  if (srv && typeof srv.toMillis === 'function') {
    const ms = srv.toMillis();
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return lease.acquiredAtMs;
}

export function resolveLeaseUpdatedAtMs(lease: SchedulerLease): number {
  const srv = lease.updatedAtServer as { toMillis?: () => number } | undefined;
  if (srv && typeof srv.toMillis === 'function') {
    const ms = srv.toMillis();
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return lease.acquiredAtMs;
}

/**
 * Pure lease state-machine evaluator (shared between runtime coordinator and unit tests).
 * Enforces single coordinator per 120s cycle + 25s expired execution recovery.
 */
export function evaluateLeaseTransition(
  existingLease: SchedulerLease | null,
  candidate: LeaseCandidate,
  nowMs: number
): LeaseEvaluationDecision {
  if (candidate.role !== 'authority' && candidate.role !== 'owner') {
    return { canAcquire: false, reason: 'unauthorized_role' };
  }

  if (!existingLease) {
    return { canAcquire: true, nextCycleNumber: 1, recoveringExpiredLease: false };
  }

  if (existingLease.status === 'running') {
    const updatedMs = resolveLeaseUpdatedAtMs(existingLease);
    const expiresAtMs = Math.min(
      existingLease.leaseExpiresAtMs || updatedMs + LEASE_EXECUTION_TTL_MS,
      updatedMs + LEASE_EXECUTION_TTL_MS
    );
    if (nowMs < expiresAtMs) {
      return {
        canAcquire: false,
        reason: 'active_execution',
        waitMs: Math.max(250, expiresAtMs - nowMs),
      };
    }
    // Previous coordinator crashed or lost connectivity mid-execution
    return {
      canAcquire: true,
      nextCycleNumber: existingLease.cycleNumber + 1,
      recoveringExpiredLease: true,
    };
  }

  // Lease is idle or error -> enforce 120s interval anchored to cycle start
  const cycleStartMs = resolveLeaseStartedAtMs(existingLease);
  const elapsedMs = nowMs - cycleStartMs;
  if (elapsedMs < EVALUATION_INTERVAL_MS) {
    return {
      canAcquire: false,
      reason: 'cooldown_active',
      waitMs: Math.max(250, EVALUATION_INTERVAL_MS - elapsedMs),
    };
  }

  return {
    canAcquire: true,
    nextCycleNumber: existingLease.cycleNumber + 1,
    recoveringExpiredLease: false,
  };
}

export function filterAuthorizedFacilitiesForCoordinator(
  facilities: ParkingFacility[],
  uid: string,
  role: UserRole
): ParkingFacility[] {
  if (role === 'authority') return facilities;
  if (role === 'owner') {
    return facilities.filter(
      (f) => f.ownerId === uid || (f.authorizedOperatorUids?.includes(uid) ?? false)
    );
  }
  return [];
}

export interface CoordinatorCycleReport {
  acquired: boolean;
  reason?: LeaseAcquireBlockReason;
  cycleNumber?: number;
  scope?: 'network_all' | 'operator_authorized';
  evaluatedCount: number;
  updatedCount: number;
  statusChanges: Array<{
    facilityId: string;
    facilityName: string;
    fromStatus: string;
    toStatus: string;
    reason: string;
  }>;
  error?: string;
}

export async function runScheduledAvailabilityCycle(params: {
  uid: string;
  role: UserRole;
  sessionId: string;
  facilities: ParkingFacility[];
  policyFreshnessMin?: number;
  policyLimitedThresholdPct?: number;
  refreshDemoTelemetry?: boolean;
  abortSignal?: AbortSignal;
}): Promise<CoordinatorCycleReport> {
  if (params.role !== 'authority' && params.role !== 'owner') {
    return {
      acquired: false,
      reason: 'unauthorized_role',
      evaluatedCount: 0,
      updatedCount: 0,
      statusChanges: [],
    };
  }

  const authorizedFacilities = filterAuthorizedFacilitiesForCoordinator(
    params.facilities,
    params.uid,
    params.role
  );
  if (authorizedFacilities.length === 0) {
    return {
      acquired: false,
      reason: 'no_authorized_facilities',
      evaluatedCount: 0,
      updatedCount: 0,
      statusChanges: [],
    };
  }

  if (params.abortSignal?.aborted) {
    return {
      acquired: false,
      reason: 'aborted',
      evaluatedCount: 0,
      updatedCount: 0,
      statusChanges: [],
    };
  }

  const lockRef = doc(db, SCHEDULER_LOCK_COLLECTION, SCHEDULER_LOCK_DOC_ID);
  const scope: 'network_all' | 'operator_authorized' =
    params.role === 'authority' ? 'network_all' : 'operator_authorized';
  const acquireNowMs = Date.now();
  const acquireIso = new Date(acquireNowMs).toISOString();

  let acquiredCycle = 0;
  try {
    const acquireResult = await runTransaction(db, async (tx) => {
      const snap = await tx.get(lockRef);
      const existingLease = snap.exists() ? (snap.data() as SchedulerLease) : null;
      const decision = evaluateLeaseTransition(
        existingLease,
        { uid: params.uid, role: params.role, sessionId: params.sessionId },
        acquireNowMs
      );
      if (!decision.canAcquire || !decision.nextCycleNumber) {
        return { acquired: false as const, reason: decision.reason || 'cooldown_active' };
      }

      const nextLease: SchedulerLease = {
        id: SCHEDULER_LOCK_DOC_ID,
        holderUid: params.uid,
        holderRole: params.role === 'authority' ? 'authority' : 'owner',
        holderSessionId: params.sessionId,
        scope,
        cycleNumber: decision.nextCycleNumber,
        cycleIntervalSec: 120,
        acquiredAtMs: acquireNowMs,
        leaseExpiresAtMs: acquireNowMs + LEASE_EXECUTION_TTL_MS,
        nextCycleAtMs: acquireNowMs + EVALUATION_INTERVAL_MS,
        ...(existingLease?.lastCompletedAtMs !== undefined
          ? { lastCompletedAtMs: existingLease.lastCompletedAtMs }
          : {}),
        lastEvaluatedCount: existingLease?.lastEvaluatedCount ?? 0,
        lastUpdatedCount: existingLease?.lastUpdatedCount ?? 0,
        status: 'running',
        lastError: '',
        cycleStartedAtServer: serverTimestamp(),
        updatedAtServer: serverTimestamp(),
        updatedAt: acquireIso,
      };

      if (!existingLease) {
        tx.set(lockRef, nextLease);
      } else {
        tx.update(lockRef, nextLease as unknown as Record<string, unknown>);
      }
      return { acquired: true as const, cycleNumber: decision.nextCycleNumber };
    });

    if (!acquireResult.acquired) {
      return {
        acquired: false,
        reason: acquireResult.reason,
        evaluatedCount: 0,
        updatedCount: 0,
        statusChanges: [],
      };
    }
    acquiredCycle = acquireResult.cycleNumber;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isPerm = msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('insufficient');
    return {
      acquired: false,
      reason: isPerm ? 'permission_denied' : undefined,
      evaluatedCount: 0,
      updatedCount: 0,
      statusChanges: [],
      error: msg,
    };
  }

  let evaluatedCount = 0;
  let updatedCount = 0;
  const statusChanges: CoordinatorCycleReport['statusChanges'] = [];
  let runError: string | undefined;

  const freshnessMin = params.policyFreshnessMin ?? DEFAULT_FRESHNESS_LIMIT_MIN;
  const thresholdPct = params.policyLimitedThresholdPct ?? DEFAULT_LIMITED_THRESHOLD_PCT;
  const allowDemoRefresh = params.refreshDemoTelemetry !== false;
  const facilityErrors: string[] = [];

  try {
    for (const candidateFac of authorizedFacilities) {
      if (params.abortSignal?.aborted) {
        runError = 'Coordinator aborted (sign-out or unmount)';
        break;
      }
      evaluatedCount += 1;

      const evalMs = Date.now();
      const preShouldRefreshDemo =
        allowDemoRefresh && shouldRefreshSimulatedDemoTelemetry(candidateFac, evalMs);
      const preComputed = computeAvailabilityState(
        candidateFac,
        freshnessMin,
        evalMs,
        thresholdPct
      );
      if (!preShouldRefreshDemo && !hasMeaningfulEvaluationChange(candidateFac, preComputed)) {
        continue;
      }

      const facRef = doc(db, 'facilities', candidateFac.id);
      let txResult: CoordinatorCycleReport['statusChanges'][number] | null = null;
      try {
        txResult = await runTransaction(db, async (tx) => {
          const facSnap = await tx.get(facRef);
          if (!facSnap.exists()) return null;
          const liveFac = facSnap.data() as ParkingFacility;

          // Re-check authorization inside transaction
          if (
            params.role === 'owner' &&
            liveFac.ownerId !== params.uid &&
            !(liveFac.authorizedOperatorUids?.includes(params.uid) ?? false)
          ) {
            return null;
          }

          const txNowMs = Date.now();
          const txIso = new Date(txNowMs).toISOString();
          const demoTelemetry =
            allowDemoRefresh && shouldRefreshSimulatedDemoTelemetry(liveFac, txNowMs)
              ? computeSimulatedDemoTelemetry(liveFac, txNowMs)
              : null;

          if (demoTelemetry) {
            // Controlled simulated telemetry refresh for eligible active approved `isDemo` facilities ONLY.
            // Real (`isDemo === false`), closed, suspended, rejected, and intentionally stale demo lots never enter this branch.
            const postDemoFac: ParkingFacility = {
              ...liveFac,
              occupiedSpaces: demoTelemetry.occupiedSpaces,
              availabilitySource: demoTelemetry.availabilitySource,
              availabilityConfidence: demoTelemetry.availabilityConfidence,
              lastUpdatedMs: demoTelemetry.lastUpdatedMs,
              lastVerifiedAt: demoTelemetry.lastVerifiedAt,
            };
            const liveComputed = computeAvailabilityState(
              postDemoFac,
              freshnessMin,
              txNowMs,
              thresholdPct
            );
            const previousStatus = liveFac.evaluatedStatus || 'UNSET';

            tx.update(facRef, {
              occupiedSpaces: demoTelemetry.occupiedSpaces,
              availabilitySource: demoTelemetry.availabilitySource,
              availabilityConfidence: demoTelemetry.availabilityConfidence,
              lastUpdatedMs: demoTelemetry.lastUpdatedMs,
              lastVerifiedAt: demoTelemetry.lastVerifiedAt,
              evaluatedStatus: liveComputed.state,
              lastEvaluatedAt: txIso,
              lastStatusReason: `[Simulated Demo] ${liveComputed.statusReason}`.slice(0, 240),
              lastEvaluationOrigin: 'scheduled_coordinator',
              updatedAt: txIso,
            });

            if (liveFac.evaluatedStatus !== liveComputed.state) {
              const auditId = `aud_${txNowMs}_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
              const auditEntry: AuditLog = {
                id: auditId,
                actorUid: params.uid,
                actorRole: params.role,
                action: 'AUTO_AVAILABILITY_EVALUATION',
                targetType: 'facility',
                targetId: liveFac.id,
                details: `[SIMULATED DEMO] ${liveFac.name}: ${previousStatus} -> ${liveComputed.state} (${liveComputed.statusReason})`.slice(0, 400),
                createdAt: txIso,
              };
              tx.set(doc(db, 'auditLogs', auditId), auditEntry);
            }

            return {
              facilityId: liveFac.id,
              facilityName: liveFac.name,
              fromStatus: previousStatus,
              toStatus: liveComputed.state,
              reason: liveComputed.statusReason,
            };
          }

          const liveComputed = computeAvailabilityState(liveFac, freshnessMin, txNowMs, thresholdPct);

          if (!hasMeaningfulEvaluationChange(liveFac, liveComputed)) {
            return null;
          }

          const previousStatus = liveFac.evaluatedStatus || 'UNSET';
          // CRITICAL: Never advance lastVerifiedAt or lastUpdatedMs for real or intentionally stale facilities on scheduled evaluation sweeps
          tx.update(facRef, {
            evaluatedStatus: liveComputed.state,
            lastEvaluatedAt: txIso,
            lastStatusReason: liveComputed.statusReason.slice(0, 240),
            lastEvaluationOrigin: 'scheduled_coordinator',
            updatedAt: txIso,
          });

          if (liveFac.evaluatedStatus !== liveComputed.state) {
            const auditId = `aud_${txNowMs}_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
            const auditEntry: AuditLog = {
              id: auditId,
              actorUid: params.uid,
              actorRole: params.role,
              action: 'AUTO_AVAILABILITY_EVALUATION',
              targetType: 'facility',
              targetId: liveFac.id,
              details: `${liveFac.name}: ${previousStatus} -> ${liveComputed.state} (${liveComputed.statusReason})`.slice(0, 400),
              createdAt: txIso,
            };
            tx.set(doc(db, 'auditLogs', auditId), auditEntry);
          }

          return {
            facilityId: liveFac.id,
            facilityName: liveFac.name,
            fromStatus: previousStatus,
            toStatus: liveComputed.state,
            reason: liveComputed.statusReason,
          };
        });
      } catch (facErr) {
        const facMsg = facErr instanceof Error ? facErr.message : String(facErr);
        console.error(`[SmartLane Coordinator] Transaction failed for ${candidateFac.id}:`, facMsg);
        facilityErrors.push(`${candidateFac.id}: ${facMsg.slice(0, 120)}`);
      }

      if (txResult) {
        updatedCount += 1;
        statusChanges.push(txResult);
      }
    }

    if (!runError && facilityErrors.length > 0) {
      runError = `${facilityErrors.length} facility update(s) failed: ${facilityErrors[0]}`.slice(0, 220);
    }
  } catch (err) {
    runError = err instanceof Error ? err.message.slice(0, 220) : 'Scheduled evaluation failed';
  } finally {
    await releaseSchedulerLease({
      uid: params.uid,
      sessionId: params.sessionId,
      evaluatedCount,
      updatedCount,
      errorMessage: runError,
    });
  }

  return {
    acquired: true,
    cycleNumber: acquiredCycle,
    scope,
    evaluatedCount,
    updatedCount,
    statusChanges,
    ...(runError ? { error: runError } : {}),
  };
}

export async function releaseSchedulerLease(params: {
  uid: string;
  sessionId: string;
  evaluatedCount: number;
  updatedCount: number;
  errorMessage?: string;
}): Promise<void> {
  const lockRef = doc(db, SCHEDULER_LOCK_COLLECTION, SCHEDULER_LOCK_DOC_ID);
  const nowMs = Date.now();
  const isoNow = new Date(nowMs).toISOString();

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(lockRef);
      if (!snap.exists()) return;
      const live = snap.data() as SchedulerLease;
      if (
        live.status !== 'running' ||
        live.holderUid !== params.uid ||
        live.holderSessionId !== params.sessionId
      ) {
        return;
      }

      tx.update(lockRef, {
        status: params.errorMessage ? 'error' : 'idle',
        lastCompletedAtMs: nowMs,
        lastEvaluatedCount: params.evaluatedCount,
        lastUpdatedCount: params.updatedCount,
        lastError: params.errorMessage ? params.errorMessage.slice(0, 240) : '',
        updatedAtServer: serverTimestamp(),
        updatedAt: isoNow,
      });
    });
  } catch (releaseErr) {
    // Best-effort release; if network or auth already dropped, 25s execution TTL allows clean recovery.
    console.warn('[SmartLane Coordinator] Lease release failed:', releaseErr);
  }
}
