import {
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { User } from 'firebase/auth';
import {
  auth,
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  handleFirestoreError,
  OperationType,
} from './firebase';
import {
  AppNotification,
  AvailabilitySource,
  Complaint,
  OccupancyLog,
  ParkingFacility,
  Reservation,
  RestrictedSegment,
  UserProfile,
  Vehicle,
  VehicleType,
  VerificationRecord,
} from '../types/smartlane';
import {
  buildDemoVerificationRecords,
  buildNagpurDemoFacilities,
  buildNagpurRestrictedSegments,
} from '../data/nagpurSeed';
import { isApprovalExpired, isWithinOperatingHours } from './availabilityEngine';

export const DEMO_OPERATOR_UID = 'demo_operator_nagpur';
export const DEMO_OPERATOR_NAME = 'Nagpur Demo Operator';

function makeId(prefix: string): string {
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  return `${prefix}_${Date.now()}_${rand}`;
}

export async function getExistingUserProfile(uid: string): Promise<UserProfile | null> {
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    return snap.exists() ? (snap.data() as UserProfile) : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export function isBootstrappedAuthorityUser(firebaseUser: User): boolean {
  return (
    firebaseUser.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase() &&
    firebaseUser.emailVerified
  );
}

export async function ensureUserProfile(
  firebaseUser: User,
  chosenRole: 'driver' | 'owner' = 'driver'
): Promise<UserProfile> {
  const path = `users/${firebaseUser.uid}`;
  try {
    const ref = doc(db, 'users', firebaseUser.uid);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      return snap.data() as UserProfile;
    }

    const now = new Date().toISOString();
    const isAdmin = isBootstrappedAuthorityUser(firebaseUser);

    const profile: UserProfile = {
      uid: firebaseUser.uid,
      name: firebaseUser.displayName || firebaseUser.email?.split('@')[0] || 'SmartLane User',
      email: firebaseUser.email || '',
      phone: firebaseUser.phoneNumber || '',
      role: isAdmin ? 'authority' : chosenRole,
      preferredLanguage: 'en',
      createdAt: now,
      updatedAt: now,
    };
    await setDoc(ref, profile);
    return profile;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateUserProfile(
  uid: string,
  updates: { name?: string; phone?: string; preferredLanguage?: string }
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      ...updates,
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function authorityAssignUserRole(params: {
  targetUid: string;
  nextRole: 'driver' | 'owner';
  actorUid: string;
}): Promise<void> {
  const path = `users/${params.targetUid}`;
  try {
    await updateDoc(doc(db, 'users', params.targetUid), {
      role: params.nextRole,
      updatedAt: new Date().toISOString(),
    });
    await writeAuditLog(
      params.actorUid,
      'authority',
      'ASSIGN_USER_ROLE',
      'user',
      params.targetUid,
      `Assigned role ${params.nextRole}`
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function authoritySetDemoFacilityAccess(params: {
  targetOperatorUid: string;
  grantAccess: boolean;
  actorUid: string;
}): Promise<number> {
  const path = 'facilities';
  try {
    const demoSnap = await getDocs(
      query(collection(db, 'facilities'), where('isDemo', '==', true), limit(30))
    );
    if (demoSnap.empty) {
      throw new Error('No seeded Nagpur demonstration facilities found in Firestore. Initialize demo data first.');
    }

    const batch = writeBatch(db);
    const isoNow = new Date().toISOString();
    demoSnap.docs.forEach((d) => {
      batch.update(d.ref, {
        authorizedOperatorUids: params.grantAccess
          ? arrayUnion(params.targetOperatorUid)
          : arrayRemove(params.targetOperatorUid),
        updatedAt: isoNow,
      });
    });
    await batch.commit();

    await writeAuditLog(
      params.actorUid,
      'authority',
      params.grantAccess ? 'GRANT_DEMO_FACILITY_ACCESS' : 'REVOKE_DEMO_FACILITY_ACCESS',
      'user',
      params.targetOperatorUid,
      `${params.grantAccess ? 'Granted' : 'Revoked'} delegated demo access across ${demoSnap.size} demo facilities`
    );
    return demoSnap.size;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('Missing or insufficient permissions')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function addVehicle(
  ownerId: string,
  payload: { plateNumber: string; vehicleType: VehicleType; label: string; isDefault?: boolean }
): Promise<Vehicle> {
  const id = makeId('veh');
  const path = `vehicles/${id}`;
  const now = new Date().toISOString();
  const vehicle: Vehicle = {
    id,
    ownerId,
    plateNumber: payload.plateNumber.toUpperCase().trim(),
    vehicleType: payload.vehicleType,
    label: payload.label.trim(),
    isDefault: Boolean(payload.isDefault),
    createdAt: now,
    updatedAt: now,
  };
  try {
    await setDoc(doc(db, 'vehicles', id), vehicle);
    return vehicle;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function removeVehicle(vehicleId: string): Promise<void> {
  const path = `vehicles/${vehicleId}`;
  try {
    await deleteDoc(doc(db, 'vehicles', vehicleId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function createNotification(
  userId: string,
  title: string,
  message: string,
  type: string,
  relatedId?: string
): Promise<void> {
  const id = makeId('notif');
  const path = `notifications/${id}`;
  const payload: AppNotification = {
    id,
    userId,
    title: title.slice(0, 140),
    message: message.slice(0, 400),
    type,
    ...(relatedId ? { relatedId } : {}),
    read: false,
    createdAt: new Date().toISOString(),
  };
  try {
    await setDoc(doc(db, 'notifications', id), payload);
  } catch (error) {
    // Do not block primary workflow if notification write is denied for cross-user target
    console.warn('Notification write skipped:', error, path);
  }
}

export async function markNotificationRead(notificationId: string): Promise<void> {
  const path = `notifications/${notificationId}`;
  try {
    await updateDoc(doc(db, 'notifications', notificationId), { read: true });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function writeAuditLog(
  actorUid: string,
  actorRole: string,
  action: string,
  targetType: string,
  targetId: string,
  details?: string
): Promise<void> {
  const id = makeId('aud');
  try {
    await setDoc(doc(db, 'auditLogs', id), {
      id,
      actorUid,
      actorRole,
      action,
      targetType,
      targetId,
      details: details?.slice(0, 400) || '',
      createdAt: new Date().toISOString(),
    });
  } catch (error) {
    console.warn('Audit log write skipped:', error);
  }
}

export async function bookReservationAtomic(params: {
  driverId: string;
  driverName: string;
  facility: ParkingFacility;
  vehicle: { id?: string; plateNumber: string; vehicleType: VehicleType };
  arrivalTime: string;
  durationHours: number;
}): Promise<Reservation> {
  const { driverId, driverName, facility, vehicle, arrivalTime, durationHours } = params;
  const reservationId = makeId('res');
  const facilityRef = doc(db, 'facilities', facility.id);
  const reservationRef = doc(db, 'reservations', reservationId);
  const nowMs = Date.now();
  const isoNow = new Date(nowMs).toISOString();

  const arrivalMs = new Date(arrivalTime).getTime();
  if (!Number.isFinite(arrivalMs) || arrivalMs < nowMs - 15 * 60000) {
    throw new Error('Arrival time cannot be in the past.');
  }
  if (!Number.isFinite(durationHours) || durationHours <= 0 || durationHours > 72) {
    throw new Error('Reservation duration must be between 1 and 72 hours.');
  }
  const baseMs = arrivalMs;
  const validFrom = new Date(baseMs - 15 * 60000).toISOString();
  const validUntil = new Date(baseMs + 45 * 60000).toISOString();
  const rate =
    vehicle.vehicleType === 'two_wheeler'
      ? facility.twoWheelerRateInr ?? Math.round((facility.hourlyRateInr ?? 20) * 0.5)
      : facility.hourlyRateInr ?? 30;
  const estimatedFeeInr = Math.round(rate * durationHours);
  const qrToken = `SL-${crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;

  const reservation: Reservation = {
    id: reservationId,
    driverId,
    driverName,
    facilityId: facility.id,
    facilityName: facility.name,
    facilityCategory: facility.category,
    facilityOwnerId: facility.ownerId,
    ...(vehicle.id ? { vehicleId: vehicle.id } : {}),
    vehiclePlate: vehicle.plateNumber,
    vehicleType: vehicle.vehicleType,
    arrivalTime,
    durationHours,
    estimatedFeeInr,
    status: 'confirmed',
    qrToken,
    validFrom,
    validUntil,
    qrUsedAt: null,
    validatedBy: null,
    createdAt: isoNow,
    updatedAt: isoNow,
  };

  const existingConfirmedSnap = await getDocs(
    query(
      collection(db, 'reservations'),
      where('driverId', '==', driverId),
      where('status', '==', 'confirmed'),
      limit(25)
    )
  );
  const normalizedPlate = vehicle.plateNumber.trim().toUpperCase();
  const duplicateActive = existingConfirmedSnap.docs.some((d) => {
    const r = d.data() as Reservation;
    return (
      r.facilityId === facility.id &&
      r.vehiclePlate.trim().toUpperCase() === normalizedPlate &&
      Date.parse(r.validUntil) > nowMs
    );
  });
  if (duplicateActive) {
    throw new Error(
      `Vehicle ${normalizedPlate} already has an active confirmed reservation at ${facility.name}.`
    );
  }

  try {
    await runTransaction(db, async (tx) => {
      const facSnap = await tx.get(facilityRef);
      if (!facSnap.exists()) {
        throw new Error('Selected facility does not exist.');
      }
      const liveFacility = facSnap.data() as ParkingFacility;
      if (liveFacility.legalStatus !== 'approved') {
        throw new Error('Facility is not legally approved for booking.');
      }
      if (isApprovalExpired(liveFacility.approvalValidUntil, nowMs)) {
        throw new Error('Facility authority approval period has expired.');
      }
      if (!liveFacility.reservationSupported) {
        throw new Error('Reservations are disabled for this facility.');
      }
      if (liveFacility.isClosed) {
        throw new Error('Facility is currently closed.');
      }
      if (
        liveFacility.vehicleRestrictions &&
        liveFacility.vehicleRestrictions.length > 0 &&
        !liveFacility.vehicleRestrictions.includes(vehicle.vehicleType)
      ) {
        throw new Error(
          `Vehicle class (${vehicle.vehicleType.replace('_', '-')}) is not permitted at ${liveFacility.name}.`
        );
      }
      if (!isWithinOperatingHours(liveFacility.operatingHours, liveFacility.is24x7, arrivalTime)) {
        throw new Error(
          `Arrival time falls outside facility operating hours (${liveFacility.operatingHours || 'scheduled hours'}).`
        );
      }
      if (liveFacility.temporaryFull || liveFacility.occupiedSpaces >= liveFacility.totalCapacity) {
        throw new Error('No bays remaining — atomic capacity check prevented overbooking.');
      }

      tx.update(facilityRef, {
        occupiedSpaces: liveFacility.occupiedSpaces + 1,
        lastReservationId: reservationId,
        lastUpdatedMs: nowMs,
        updatedAt: isoNow,
      });
      tx.set(reservationRef, reservation);
    });

    await createNotification(
      driverId,
      'Reservation Confirmed',
      `Bay reserved at ${facility.name} for ${vehicle.plateNumber}. QR Pass: ${qrToken}. Note: QR pass is entry verification only, not payment confirmation.`,
      'reservation_confirmed',
      reservationId
    );
    await writeAuditLog(
      driverId,
      'driver',
      'BOOK_RESERVATION',
      'reservation',
      reservationId,
      `Booked ${facility.id} (${vehicle.plateNumber})`
    );
    return reservation;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('Missing or insufficient permissions')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, `reservations/${reservationId}`);
  }
}

export async function cancelReservationAtomic(reservation: Reservation): Promise<void> {
  const reservationRef = doc(db, 'reservations', reservation.id);
  const facilityRef = doc(db, 'facilities', reservation.facilityId);
  const nowMs = Date.now();
  const isoNow = new Date(nowMs).toISOString();

  try {
    await runTransaction(db, async (tx) => {
      const resSnap = await tx.get(reservationRef);
      const facSnap = await tx.get(facilityRef);
      if (!resSnap.exists()) throw new Error('Reservation record not found.');
      const liveRes = resSnap.data() as Reservation;
      if (liveRes.status !== 'confirmed') {
        throw new Error(`Reservation cannot be cancelled (status: ${liveRes.status}).`);
      }

      tx.update(reservationRef, {
        status: 'cancelled',
        updatedAt: isoNow,
      });

      if (facSnap.exists()) {
        const liveFac = facSnap.data() as ParkingFacility;
        if (liveFac.occupiedSpaces > 0) {
          tx.update(facilityRef, {
            occupiedSpaces: liveFac.occupiedSpaces - 1,
            lastReservationId: reservation.id,
            lastUpdatedMs: nowMs,
            updatedAt: isoNow,
          });
        }
      }
    });

    await createNotification(
      reservation.driverId,
      'Reservation Cancelled',
      `Your reservation (${reservation.qrToken}) at ${reservation.facilityName || reservation.facilityId} was cancelled and the bay released.`,
      'reservation_cancelled',
      reservation.id
    );
    await writeAuditLog(
      auth.currentUser?.uid || reservation.driverId,
      'driver',
      'CANCEL_RESERVATION',
      'reservation',
      reservation.id,
      `Cancelled pass ${reservation.qrToken}`
    );
  } catch (error) {
    if (error instanceof Error && !error.message.includes('Missing or insufficient permissions')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `reservations/${reservation.id}`);
  }
}

export async function validateQrPassAtomic(params: {
  qrToken: string;
  validatorUid: string;
  isAuthorityUser: boolean;
  authorizedFacilityIds?: string[];
}): Promise<{ reservation: Reservation; message: string }> {
  const token = params.qrToken.trim().toUpperCase();
  if (!token) throw new Error('Enter or scan a QR pass token.');

  const path = 'reservations';
  let found: Reservation | null = null;
  try {
    const q = params.isAuthorityUser
      ? query(collection(db, 'reservations'), where('qrToken', '==', token), limit(1))
      : query(
          collection(db, 'reservations'),
          where('facilityOwnerId', '==', params.validatorUid),
          where('qrToken', '==', token),
          limit(1)
        );
    const snap = await getDocs(q);
    if (!snap.empty) {
      found = snap.docs[0].data() as Reservation;
    } else if (!params.isAuthorityUser && params.authorizedFacilityIds && params.authorizedFacilityIds.length > 0) {
      for (let i = 0; i < params.authorizedFacilityIds.length; i += 10) {
        const chunk = params.authorizedFacilityIds.slice(i, i + 10);
        const delSnap = await getDocs(
          query(
            collection(db, 'reservations'),
            where('facilityId', 'in', chunk),
            where('qrToken', '==', token),
            limit(1)
          )
        );
        if (!delSnap.empty) {
          found = delSnap.docs[0].data() as Reservation;
          break;
        }
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }

  if (!found) {
    throw new Error('Invalid QR pass token or you are not authorized to validate passes for this facility.');
  }

  const resRef = doc(db, 'reservations', found.id);
  const isoNow = new Date().toISOString();

  try {
    const updated = await runTransaction(db, async (tx) => {
      const snap = await tx.get(resRef);
      if (!snap.exists()) throw new Error('Reservation not found.');
      const live = snap.data() as Reservation;

      if (live.status === 'checked_in' || live.status === 'completed' || live.qrUsedAt) {
        throw new Error(`Rejected: QR pass was already used on ${new Date(live.qrUsedAt || live.updatedAt).toLocaleString()}. Single-use policy enforced.`);
      }
      if (live.status === 'cancelled') {
        throw new Error('Rejected: This reservation was cancelled.');
      }
      if (live.status === 'expired' || Date.now() > new Date(live.validUntil).getTime()) {
        throw new Error('Rejected: QR arrival validity window has expired.');
      }
      if (Date.now() < new Date(live.validFrom).getTime()) {
        throw new Error(
          `Not yet valid: arrival window opens at ${new Date(live.validFrom).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
        );
      }

      tx.update(resRef, {
        status: 'checked_in',
        qrUsedAt: isoNow,
        validatedBy: params.validatorUid,
        updatedAt: isoNow,
      });

      return {
        ...live,
        status: 'checked_in' as const,
        qrUsedAt: isoNow,
        validatedBy: params.validatorUid,
        updatedAt: isoNow,
      };
    });

    await writeAuditLog(
      params.validatorUid,
      params.isAuthorityUser ? 'authority' : 'owner',
      'VALIDATE_QR_PASS',
      'reservation',
      updated.id,
      `Checked in QR ${updated.qrToken} at ${updated.facilityName || updated.facilityId}`
    );

    return {
      reservation: updated,
      message: `Verified & checked in ${updated.vehiclePlate} (${updated.qrToken}). Pass is now marked used.`,
    };
  } catch (error) {
    if (error instanceof Error && !error.message.includes('Missing or insufficient permissions')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `reservations/${found.id}`);
  }
}

export async function registerOwnerFacility(params: {
  ownerId: string;
  ownerName: string;
  payload: Omit<
    ParkingFacility,
    'id' | 'ownerId' | 'ownerName' | 'occupiedSpaces' | 'legalStatus' | 'isClosed' | 'temporaryFull' | 'lastUpdatedMs' | 'isDemo' | 'createdAt' | 'updatedAt'
  >;
  submitImmediately: boolean;
}): Promise<ParkingFacility> {
  const id = makeId('fac');
  const nowMs = Date.now();
  const isoNow = new Date(nowMs).toISOString();
  const facility: ParkingFacility = {
    ...params.payload,
    id,
    ownerId: params.ownerId,
    ownerName: params.ownerName,
    occupiedSpaces: 0,
    legalStatus: params.submitImmediately ? 'submitted' : 'draft',
    isClosed: false,
    temporaryFull: false,
    lastUpdatedMs: nowMs,
    isDemo: false,
    createdAt: isoNow,
    updatedAt: isoNow,
  };

  try {
    await setDoc(doc(db, 'facilities', id), facility);
    await writeAuditLog(
      params.ownerId,
      'owner',
      params.submitImmediately ? 'SUBMIT_FACILITY' : 'SAVE_DRAFT_FACILITY',
      'facility',
      id,
      `${facility.name} (${facility.category})`
    );
    return facility;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `facilities/${id}`);
  }
}

export async function updateOwnerOccupancy(params: {
  facilityId: string;
  mode: 'in' | 'out' | 'exact' | 'toggle_full' | 'toggle_closed';
  exactCount?: number;
  source: AvailabilitySource;
  note?: string;
  actorUid: string;
  actorName: string;
}): Promise<{ previousCount: number; newCount: number }> {
  const facilityRef = doc(db, 'facilities', params.facilityId);
  const nowMs = Date.now();
  const isoNow = new Date(nowMs).toISOString();
  const logId = makeId('occ');

  try {
    const result = await runTransaction(db, async (tx) => {
      const snap = await tx.get(facilityRef);
      if (!snap.exists()) throw new Error('Facility not found.');
      const fac = snap.data() as ParkingFacility;
      const prev = fac.occupiedSpaces;
      let next = prev;
      let nextClosed = fac.isClosed;
      let nextFull = fac.temporaryFull;

      if (params.mode === 'in') {
        if (prev >= fac.totalCapacity) {
          throw new Error('Cannot record Vehicle IN: occupied spaces already equal total capacity.');
        }
        next = prev + 1;
      } else if (params.mode === 'out') {
        if (prev <= 0) {
          throw new Error('Cannot record Vehicle OUT: occupancy cannot be negative.');
        }
        next = prev - 1;
        nextFull = false;
      } else if (params.mode === 'exact') {
        const val = Math.round(Number(params.exactCount));
        if (!Number.isFinite(val) || val < 0 || val > fac.totalCapacity) {
          throw new Error(`Recount must be between 0 and ${fac.totalCapacity}.`);
        }
        next = val;
      } else if (params.mode === 'toggle_full') {
        nextFull = !fac.temporaryFull;
      } else if (params.mode === 'toggle_closed') {
        nextClosed = !fac.isClosed;
      }

      tx.update(facilityRef, {
        occupiedSpaces: next,
        isClosed: nextClosed,
        temporaryFull: nextFull,
        availabilitySource: params.source,
        lastUpdatedMs: nowMs,
        updatedAt: isoNow,
      });

      const log: OccupancyLog = {
        id: logId,
        facilityId: fac.id,
        facilityName: fac.name,
        facilityOwnerId: fac.ownerId,
        previousCount: prev,
        newCount: next,
        source: params.source,
        note: params.note || params.mode,
        actorUid: params.actorUid,
        actorName: params.actorName,
        createdAt: isoNow,
      };
      tx.set(doc(db, 'occupancyLogs', logId), log);

      return { previousCount: prev, newCount: next };
    });

    return result;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('Missing or insufficient permissions')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `facilities/${params.facilityId}`);
  }
}

export async function authorityVerifyFacility(params: {
  facility: ParkingFacility;
  authorityUid: string;
  authorityName: string;
  decision: 'approved' | 'rejected' | 'requested_docs' | 'suspended' | 'revoked';
  reason: string;
  approvalRef?: string;
  validUntil?: string;
}): Promise<void> {
  const facRef = doc(db, 'facilities', params.facility.id);
  const recId = makeId('ver');
  const recRef = doc(db, 'verificationRecords', recId);
  const isoNow = new Date().toISOString();

  const nextStatus =
    params.decision === 'approved'
      ? 'approved'
      : params.decision === 'rejected'
      ? 'rejected'
      : params.decision === 'requested_docs'
      ? 'under_review'
      : 'suspended';

  const record: VerificationRecord = {
    id: recId,
    facilityId: params.facility.id,
    facilityName: params.facility.name,
    facilityOwnerId: params.facility.ownerId,
    authorityUid: params.authorityUid,
    authorityName: params.authorityName,
    decision: params.decision,
    reason: params.reason.trim(),
    ...(params.approvalRef ? { approvalRef: params.approvalRef.trim() } : {}),
    ...(params.validUntil ? { validUntil: params.validUntil } : {}),
    isDemo: params.facility.isDemo,
    createdAt: isoNow,
  };

  try {
    const batch = writeBatch(db);
    batch.update(facRef, {
      legalStatus: nextStatus,
      isClosed: nextStatus !== 'approved' ? true : false,
      ...(params.approvalRef ? { approvalRef: params.approvalRef.trim() } : {}),
      ...(params.validUntil ? { approvalValidUntil: params.validUntil } : {}),
      updatedAt: isoNow,
    });
    batch.set(recRef, record);
    await batch.commit();

    await createNotification(
      params.facility.ownerId,
      `Facility ${params.decision.replace('_', ' ').toUpperCase()}`,
      `${params.facility.name}: ${params.reason}`,
      'verification_decision',
      params.facility.id
    );
    await writeAuditLog(
      params.authorityUid,
      'authority',
      `VERIFY_${params.decision.toUpperCase()}`,
      'facility',
      params.facility.id,
      params.reason
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `facilities/${params.facility.id}`);
  }
}

export async function createRestrictedSegment(params: {
  roadName: string;
  restrictionType: RestrictedSegment['restrictionType'];
  reason: string;
  coordinates: Array<{ lat: number; lng: number }>;
  authorityUid: string;
}): Promise<RestrictedSegment> {
  const id = makeId('rest');
  const segment: RestrictedSegment = {
    id,
    roadName: params.roadName.trim(),
    restrictionType: params.restrictionType,
    reason: params.reason.trim(),
    coordinates: params.coordinates,
    createdBy: params.authorityUid,
    isDemo: false,
    createdAt: new Date().toISOString(),
  };

  try {
    await setDoc(doc(db, 'restrictedSegments', id), segment);
    await writeAuditLog(
      params.authorityUid,
      'authority',
      'ADD_RESTRICTED_SEGMENT',
      'restrictedSegment',
      id,
      segment.roadName
    );
    return segment;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `restrictedSegments/${id}`);
  }
}

export async function submitComplaint(params: {
  reporterId: string;
  reporterName: string;
  facilityId?: string;
  facilityName?: string;
  category: string;
  description: string;
}): Promise<Complaint> {
  const id = makeId('cmp');
  const isoNow = new Date().toISOString();
  const complaint: Complaint = {
    id,
    reporterId: params.reporterId,
    reporterName: params.reporterName,
    ...(params.facilityId ? { facilityId: params.facilityId } : {}),
    ...(params.facilityName ? { facilityName: params.facilityName } : {}),
    category: params.category,
    description: params.description.trim(),
    status: 'open',
    createdAt: isoNow,
    updatedAt: isoNow,
  };

  try {
    await setDoc(doc(db, 'complaints', id), complaint);
    return complaint;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `complaints/${id}`);
  }
}

export async function resolveComplaint(
  complaintId: string,
  status: 'investigating' | 'resolved',
  resolutionNote: string
): Promise<void> {
  const path = `complaints/${complaintId}`;
  try {
    await updateDoc(doc(db, 'complaints', complaintId), {
      status,
      resolutionNote: resolutionNote.trim(),
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export interface SeedNetworkResult {
  addedFacilities: number;
  skippedFacilities: number;
  addedSegments: number;
  addedVerifications: number;
}

export async function seedNagpurDemoNetwork(
  authorityUid: string,
  authorityName: string
): Promise<SeedNetworkResult> {
  // Demo facilities intentionally belong to a dedicated synthetic demo operator UID
  // so the Authority account does not automatically become an Operator of demo lots.
  const facilities = buildNagpurDemoFacilities(DEMO_OPERATOR_UID, DEMO_OPERATOR_NAME);
  const segments = buildNagpurRestrictedSegments(authorityUid);
  const verifications = buildDemoVerificationRecords(authorityUid, authorityName, DEMO_OPERATOR_UID);

  try {
    const [facExists, segExists, verExists] = await Promise.all([
      Promise.all(facilities.map((f) => getDoc(doc(db, 'facilities', f.id)).then((s) => s.exists()))),
      Promise.all(segments.map((s) => getDoc(doc(db, 'restrictedSegments', s.id)).then((d) => d.exists()))),
      Promise.all(verifications.map((v) => getDoc(doc(db, 'verificationRecords', v.id)).then((d) => d.exists()))),
    ]);

    const missingFacilities = facilities.filter((_, idx) => !facExists[idx]);
    const missingSegments = segments.filter((_, idx) => !segExists[idx]);
    const missingVerifications = verifications.filter((_, idx) => !verExists[idx]);

    const batch = writeBatch(db);
    missingFacilities.forEach((f) => {
      batch.set(doc(db, 'facilities', f.id), f);
    });
    missingSegments.forEach((s) => {
      batch.set(doc(db, 'restrictedSegments', s.id), s);
    });
    missingVerifications.forEach((v) => {
      batch.set(doc(db, 'verificationRecords', v.id), v);
    });

    if (missingFacilities.length > 0 || missingSegments.length > 0 || missingVerifications.length > 0) {
      await batch.commit();
      await writeAuditLog(
        authorityUid,
        'authority',
        'SEED_NAGPUR_DEMO_NETWORK',
        'system',
        'nagpur_demo',
        `Added ${missingFacilities.length} missing facilities (${facilities.length - missingFacilities.length} existing preserved), ${missingSegments.length} segments, ${missingVerifications.length} verifications`
      );
    }

    return {
      addedFacilities: missingFacilities.length,
      skippedFacilities: facilities.length - missingFacilities.length,
      addedSegments: missingSegments.length,
      addedVerifications: missingVerifications.length,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'facilities');
  }
}
