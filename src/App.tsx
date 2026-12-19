import React, { useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, User } from 'firebase/auth';
import { collection, doc, limit, onSnapshot, query, where } from 'firebase/firestore';
import { Bell, LogIn, LogOut, ShieldCheck } from 'lucide-react';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
  testFirestoreConnection,
} from './lib/firebase';
import {
  addVehicle,
  authorityAssignUserRole,
  authoritySetDemoFacilityAccess,
  authorityVerifyFacility,
  bookReservationAtomic,
  cancelReservationAtomic,
  checkoutReservationAtomic,
  createRestrictedSegment,
  DEMO_OPERATOR_NAME,
  DEMO_OPERATOR_UID,
  ensureUserProfile,
  getExistingUserProfile,
  isBootstrappedAuthorityUser,
  markNotificationRead,
  refreshSimulatedDemoTelemetry,
  registerOwnerFacility,
  removeVehicle,
  resolveComplaint,
  reviewCommunityReport,
  seedNagpurDemoNetwork,
  SeedNetworkResult,
  submitComplaint,
  updateFacilityAvailabilityPolicy,
  updateOwnerOccupancy,
  updateUserProfile,
  validateQrPassAtomic,
} from './lib/smartlaneApi';
import {
  buildNagpurDemoFacilities,
  buildNagpurRestrictedSegments,
} from './data/nagpurSeed';
import {
  AppNotification,
  AuditLog,
  Complaint,
  DataSourceMode,
  OccupancyLog,
  ParkingFacility,
  Reservation,
  RestrictedSegment,
  SchedulerLease,
  UserProfile,
  Vehicle,
  VerificationRecord,
} from './types/smartlane';
import {
  DEFAULT_FRESHNESS_LIMIT_MIN,
  DEFAULT_LIMITED_THRESHOLD_PCT,
  EVALUATION_INTERVAL_MS,
} from './lib/availabilityEngine';
import {
  filterAuthorizedFacilitiesForCoordinator,
  releaseSchedulerLease,
  resolveLeaseStartedAtMs,
  resolveLeaseUpdatedAtMs,
  runScheduledAvailabilityCycle,
  SCHEDULER_LOCK_COLLECTION,
  SCHEDULER_LOCK_DOC_ID,
} from './lib/availabilityCoordinator';
import { LandingSection } from './components/LandingSection';
import { DriverDiscoveryView } from './components/DriverDiscoveryView';
import { RoadsideIntelligenceView } from './components/RoadsideIntelligenceView';
import { OwnerPortalView } from './components/OwnerPortalView';
import { AuthorityPortalView } from './components/AuthorityPortalView';
import { AnalyticsView } from './components/AnalyticsView';
import { NotificationsSettingsView } from './components/NotificationsSettingsView';
import { QrPassModal } from './components/QrPassModal';
import { LiveNavigationOverlay } from './components/LiveNavigationOverlay';

type ActiveSection =
  | 'home'
  | 'discover'
  | 'roadside'
  | 'owner'
  | 'authority'
  | 'analytics'
  | 'notifications';

const SECTION_HASHES: Record<ActiveSection, string> = {
  home: '#overview',
  discover: '#discover',
  roadside: '#roadside',
  owner: '#operator',
  authority: '#authority',
  analytics: '#analytics',
  notifications: '#alerts',
};

function parseSectionFromLocation(): ActiveSection {
  if (typeof window === 'undefined') return 'home';
  const token = (window.location.hash || window.location.pathname || '').toLowerCase();
  if (token.includes('discover')) return 'discover';
  if (token.includes('roadside')) return 'roadside';
  if (token.includes('operator') || token.includes('owner')) return 'owner';
  if (token.includes('authority') || token.includes('admin')) return 'authority';
  if (token.includes('analytics')) return 'analytics';
  if (token.includes('alert') || token.includes('notification') || token.includes('setting')) {
    return 'notifications';
  }
  return 'home';
}

export default function App() {
  const [section, setSectionState] = useState<ActiveSection>(() => parseSectionFromLocation());
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [pendingOnboardingUser, setPendingOnboardingUser] = useState<User | null>(null);
  const [onboardingBusy, setOnboardingBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [dbError, setDbError] = useState<string | null>(null);

  const [publicFacilities, setPublicFacilities] = useState<ParkingFacility[]>([]);
  const [directOwnedFacilities, setDirectOwnedFacilities] = useState<ParkingFacility[]>([]);
  const [delegatedFacilities, setDelegatedFacilities] = useState<ParkingFacility[]>([]);
  const [allAdminFacilities, setAllAdminFacilities] = useState<ParkingFacility[]>([]);
  const [adminFacilitiesLoaded, setAdminFacilitiesLoaded] = useState(false);
  const [facilitiesLoaded, setFacilitiesLoaded] = useState(false);

  const [restrictedSegments, setRestrictedSegments] = useState<RestrictedSegment[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [driverReservations, setDriverReservations] = useState<Reservation[]>([]);
  const [directOwnerReservations, setDirectOwnerReservations] = useState<Reservation[]>([]);
  const [delegatedResByFac, setDelegatedResByFac] = useState<Record<string, Reservation[]>>({});
  const [directOccupancyLogs, setDirectOccupancyLogs] = useState<OccupancyLog[]>([]);
  const [delegatedLogsByFac, setDelegatedLogsByFac] = useState<Record<string, OccupancyLog[]>>({});
  const [verificationRecords, setVerificationRecords] = useState<VerificationRecord[]>([]);
  const [complaints, setComplaints] = useState<Complaint[]>([]);
  const [operatorOwnedComplaints, setOperatorOwnedComplaints] = useState<Complaint[]>([]);
  const [delegatedComplaintsByFac, setDelegatedComplaintsByFac] = useState<Record<string, Complaint[]>>({});
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [managedUsers, setManagedUsers] = useState<UserProfile[]>([]);

  const [freshnessLimitMin, setFreshnessLimitMin] = useState<number>(DEFAULT_FRESHNESS_LIMIT_MIN);
  const [defaultLimitedThresholdPct, setDefaultLimitedThresholdPct] = useState<number>(DEFAULT_LIMITED_THRESHOLD_PCT);
  const [uiClockMs, setUiClockMs] = useState<number>(() => Date.now());
  const [schedulerLease, setSchedulerLease] = useState<SchedulerLease | null>(null);
  const [leaseLoaded, setLeaseLoaded] = useState(false);

  const coordinatorSessionIdRef = useRef<string>(
    `tab_${typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '').slice(0, 12) : Math.random().toString(36).slice(2, 12)}`
  );
  const coordinatorTimerRef = useRef<number | null>(null);
  const coordinatorAbortRef = useRef<AbortController | null>(null);
  const isRunningCycleRef = useRef(false);

  const [activeQrReservation, setActiveQrReservation] = useState<Reservation | null>(null);
  const [activeNavSession, setActiveNavSession] = useState<{
    reservation: Reservation;
    facility: ParkingFacility;
  } | null>(null);
  const [seedingBusy, setSeedingBusy] = useState(false);
  const [seedSummaryMsg, setSeedSummaryMsg] = useState<string | null>(null);

  const setSection = (next: ActiveSection) => {
    setSectionState(next);
    if (typeof window !== 'undefined') {
      const targetHash = SECTION_HASHES[next];
      if (window.location.hash !== targetHash) {
        window.history.pushState(null, '', targetHash);
      }
    }
  };

  useEffect(() => {
    const onHashChange = () => setSectionState(parseSectionFromLocation());
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('popstate', onHashChange);
    return () => {
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('popstate', onHashChange);
    };
  }, []);

  // Startup connection test & auth listener
  useEffect(() => {
    testFirestoreConnection();
    const unsub = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      if (user) {
        try {
          const existing = await getExistingUserProfile(user.uid);
          if (existing) {
            setUserProfile(existing);
            setPendingOnboardingUser(null);
          } else if (isBootstrappedAuthorityUser(user)) {
            const adminProfile = await ensureUserProfile(user);
            setUserProfile(adminProfile);
            setPendingOnboardingUser(null);
          } else {
            // Require explicit non-privileged role choice (Driver vs Parking Operator)
            setUserProfile(null);
            setPendingOnboardingUser(user);
          }
          setAuthError(null);
        } catch (err) {
          setAuthError(err instanceof Error ? err.message : 'Unable to load user profile.');
        }
      } else {
        setUserProfile(null);
        setPendingOnboardingUser(null);
      }
      setAuthReady(true);
    });
    return unsub;
  }, []);

  // Public approved facilities & restricted segments listeners
  useEffect(() => {
    const qFac = query(
      collection(db, 'facilities'),
      where('legalStatus', '==', 'approved'),
      limit(60)
    );
    const unsubFac = onSnapshot(
      qFac,
      (snap) => {
        setPublicFacilities(snap.docs.map((d) => d.data() as ParkingFacility));
        setFacilitiesLoaded(true);
        setDbError(null);
      },
      (err) => {
        setDbError('Unable to read live Firestore parking facilities. Check Firestore connection or security rules.');
        setFacilitiesLoaded(true);
        console.error('Firestore facilities listener error:', err);
      }
    );

    const qRest = query(collection(db, 'restrictedSegments'), limit(50));
    const unsubRest = onSnapshot(
      qRest,
      (snap) => {
        setRestrictedSegments(snap.docs.map((d) => d.data() as RestrictedSegment));
      },
      (err) => {
        console.error('Firestore restrictedSegments listener error:', err);
      }
    );

    return () => {
      unsubFac();
      unsubRest();
    };
  }, []);

  // Authenticated user-scoped listeners
  useEffect(() => {
    if (!authReady || !firebaseUser || !userProfile) {
      setDirectOwnedFacilities([]);
      setDelegatedFacilities([]);
      setAllAdminFacilities([]);
      setAdminFacilitiesLoaded(false);
      setVehicles([]);
      setDriverReservations([]);
      setDirectOwnerReservations([]);
      setDelegatedResByFac({});
      setDirectOccupancyLogs([]);
      setDelegatedLogsByFac({});
      setVerificationRecords([]);
      setComplaints([]);
      setOperatorOwnedComplaints([]);
      setDelegatedComplaintsByFac({});
      setNotifications([]);
      setAuditLogs([]);
      setManagedUsers([]);
      setSchedulerLease(null);
      setLeaseLoaded(false);
      return;
    }

    const uid = firebaseUser.uid;
    const isAuthAdmin = userProfile.role === 'authority';
    const unsubs: Array<() => void> = [];

    if (isAuthAdmin) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'facilities'), limit(100)),
          (snap) => {
            setAllAdminFacilities(snap.docs.map((d) => d.data() as ParkingFacility));
            setAdminFacilitiesLoaded(true);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'facilities')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'auditLogs'), limit(60)),
          (snap) => setAuditLogs(snap.docs.map((d) => d.data() as AuditLog)),
          (err) => handleFirestoreError(err, OperationType.LIST, 'auditLogs')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'users'), limit(100)),
          (snap) => setManagedUsers(snap.docs.map((d) => d.data() as UserProfile)),
          (err) => handleFirestoreError(err, OperationType.LIST, 'users')
        )
      );
    } else {
      setAdminFacilitiesLoaded(true);
      unsubs.push(
        onSnapshot(
          query(collection(db, 'facilities'), where('ownerId', '==', uid), limit(50)),
          (snap) => setDirectOwnedFacilities(snap.docs.map((d) => d.data() as ParkingFacility)),
          (err) => handleFirestoreError(err, OperationType.LIST, 'facilities')
        )
      );
      if (userProfile.role === 'owner') {
        unsubs.push(
          onSnapshot(
            query(
              collection(db, 'facilities'),
              where('authorizedOperatorUids', 'array-contains', uid),
              limit(30)
            ),
            (snap) => setDelegatedFacilities(snap.docs.map((d) => d.data() as ParkingFacility)),
            (err) => handleFirestoreError(err, OperationType.LIST, 'facilities')
          )
        );
      } else {
        setDelegatedFacilities([]);
      }
    }

    unsubs.push(
      onSnapshot(
        query(collection(db, 'vehicles'), where('ownerId', '==', uid), limit(25)),
        (snap) => setVehicles(snap.docs.map((d) => d.data() as Vehicle)),
        (err) => handleFirestoreError(err, OperationType.LIST, 'vehicles')
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'reservations'), where('driverId', '==', uid), limit(50)),
        (snap) =>
          setDriverReservations(
            snap.docs
              .map((d) => d.data() as Reservation)
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          ),
        (err) => handleFirestoreError(err, OperationType.LIST, 'reservations')
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'reservations'), where('facilityOwnerId', '==', uid), limit(50)),
        (snap) =>
          setDirectOwnerReservations(
            snap.docs
              .map((d) => d.data() as Reservation)
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          ),
        (err) => handleFirestoreError(err, OperationType.LIST, 'reservations')
      )
    );

    unsubs.push(
      onSnapshot(
        isAuthAdmin
          ? query(collection(db, 'occupancyLogs'), limit(50))
          : query(collection(db, 'occupancyLogs'), where('facilityOwnerId', '==', uid), limit(50)),
        (snap) =>
          setDirectOccupancyLogs(
            snap.docs
              .map((d) => d.data() as OccupancyLog)
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          ),
        (err) => handleFirestoreError(err, OperationType.LIST, 'occupancyLogs')
      )
    );

    unsubs.push(
      onSnapshot(
        isAuthAdmin
          ? query(collection(db, 'verificationRecords'), limit(50))
          : query(collection(db, 'verificationRecords'), where('facilityOwnerId', '==', uid), limit(50)),
        (snap) =>
          setVerificationRecords(
            snap.docs
              .map((d) => d.data() as VerificationRecord)
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          ),
        (err) => handleFirestoreError(err, OperationType.LIST, 'verificationRecords')
      )
    );

    unsubs.push(
      onSnapshot(
        isAuthAdmin
          ? query(collection(db, 'complaints'), limit(50))
          : query(collection(db, 'complaints'), where('reporterId', '==', uid), limit(50)),
        (snap) =>
          setComplaints(
            snap.docs
              .map((d) => d.data() as Complaint)
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          ),
        (err) => handleFirestoreError(err, OperationType.LIST, 'complaints')
      )
    );

    if (!isAuthAdmin && userProfile.role === 'owner') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'complaints'), where('facilityOwnerId', '==', uid), limit(50)),
          (snap) => setOperatorOwnedComplaints(snap.docs.map((d) => d.data() as Complaint)),
          (err) => console.warn('Operator owned complaints listener skipped:', err)
        )
      );
    }

    unsubs.push(
      onSnapshot(
        query(collection(db, 'notifications'), where('userId', '==', uid), limit(50)),
        (snap) =>
          setNotifications(
            snap.docs
              .map((d) => d.data() as AppNotification)
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          ),
        (err) => handleFirestoreError(err, OperationType.LIST, 'notifications')
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, SCHEDULER_LOCK_COLLECTION, SCHEDULER_LOCK_DOC_ID),
        (snap) => {
          setSchedulerLease(snap.exists() ? (snap.data() as SchedulerLease) : null);
          setLeaseLoaded(true);
        },
        (err) => {
          console.warn('Scheduler lease listener unavailable:', err);
          setLeaseLoaded(true);
        }
      )
    );

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [authReady, firebaseUser?.uid, userProfile?.role]);

  const delegatedFacilityIds = useMemo(
    () => delegatedFacilities.map((f) => f.id).sort(),
    [delegatedFacilities]
  );
  const delegatedIdsKey = delegatedFacilityIds.join(',');

  // Delegated operator listeners for reservations & occupancyLogs (1 facilityId per listener to respect Firestore get() budget)
  useEffect(() => {
    if (!authReady || !firebaseUser || userProfile?.role !== 'owner' || delegatedFacilityIds.length === 0) {
      setDelegatedResByFac({});
      setDelegatedLogsByFac({});
      setDelegatedComplaintsByFac({});
      return;
    }

    const unsubs: Array<() => void> = [];
    delegatedFacilityIds.forEach((fid) => {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'reservations'), where('facilityId', '==', fid), limit(25)),
          (snap) => {
            const list = snap.docs.map((d) => d.data() as Reservation);
            setDelegatedResByFac((prev) => ({ ...prev, [fid]: list }));
          },
          (err) => console.warn(`Delegated reservations listener skipped for ${fid}:`, err)
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'occupancyLogs'), where('facilityId', '==', fid), limit(25)),
          (snap) => {
            const list = snap.docs.map((d) => d.data() as OccupancyLog);
            setDelegatedLogsByFac((prev) => ({ ...prev, [fid]: list }));
          },
          (err) => console.warn(`Delegated occupancyLogs listener skipped for ${fid}:`, err)
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'complaints'), where('facilityId', '==', fid), limit(25)),
          (snap) => {
            const list = snap.docs.map((d) => d.data() as Complaint);
            setDelegatedComplaintsByFac((prev) => ({ ...prev, [fid]: list }));
          },
          (err) => console.warn(`Delegated complaints listener skipped for ${fid}:`, err)
        )
      );
    });

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [authReady, firebaseUser?.uid, userProfile?.role, delegatedIdsKey]);

  const mergedComplaints = useMemo(() => {
    const map = new Map<string, Complaint>();
    complaints.forEach((c) => map.set(c.id, c));
    operatorOwnedComplaints.forEach((c) => map.set(c.id, c));
    Object.values(delegatedComplaintsByFac)
      .flat()
      .forEach((c) => map.set(c.id, c));
    return Array.from(map.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [complaints, operatorOwnedComplaints, delegatedComplaintsByFac]);

  const ownedFacilities = useMemo(() => {
    const map = new Map<string, ParkingFacility>();
    directOwnedFacilities.forEach((f) => map.set(f.id, f));
    delegatedFacilities.forEach((f) => map.set(f.id, f));
    return Array.from(map.values());
  }, [directOwnedFacilities, delegatedFacilities]);

  const ownerReservations = useMemo(() => {
    const map = new Map<string, Reservation>();
    directOwnerReservations.forEach((r) => map.set(r.id, r));
    Object.values(delegatedResByFac)
      .flat()
      .forEach((r) => map.set(r.id, r));
    return Array.from(map.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [directOwnerReservations, delegatedResByFac]);

  const occupancyLogs = useMemo(() => {
    const map = new Map<string, OccupancyLog>();
    directOccupancyLogs.forEach((l) => map.set(l.id, l));
    Object.values(delegatedLogsByFac)
      .flat()
      .forEach((l) => map.set(l.id, l));
    return Array.from(map.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [directOccupancyLogs, delegatedLogsByFac]);

  // Merge Firestore facilities, falling back to read-only demo preview ONLY when DB is unseeded
  const dbFacilities = useMemo(() => {
    if (userProfile?.role === 'authority' && adminFacilitiesLoaded && allAdminFacilities.length > 0) {
      return allAdminFacilities;
    }
    const map = new Map<string, ParkingFacility>();
    publicFacilities.forEach((f) => map.set(f.id, f));
    ownedFacilities.forEach((f) => map.set(f.id, f));
    return Array.from(map.values());
  }, [publicFacilities, ownedFacilities, allAdminFacilities, adminFacilitiesLoaded, userProfile?.role]);

  const dataMode: DataSourceMode = useMemo(() => {
    if (dbError) return 'error';
    if (!facilitiesLoaded) return 'loading';
    if (dbFacilities.length === 0) return 'uninitialized_preview';
    const allDemo = dbFacilities.every((f) => f.isDemo);
    return allDemo ? 'live_seeded' : 'live_custom';
  }, [dbError, facilitiesLoaded, dbFacilities]);

  const isDemoPreviewOnly = dataMode === 'uninitialized_preview';

  const effectiveFacilities = useMemo(() => {
    if (!isDemoPreviewOnly) return dbFacilities;
    return buildNagpurDemoFacilities(DEMO_OPERATOR_UID, DEMO_OPERATOR_NAME);
  }, [dbFacilities, isDemoPreviewOnly]);

  const effectiveRestrictedSegments = useMemo(() => {
    if (restrictedSegments.length > 0) return restrictedSegments;
    if (isDemoPreviewOnly) return buildNagpurRestrictedSegments('demo_authority');
    return [];
  }, [restrictedSegments, isDemoPreviewOnly]);

  const approvedCount = effectiveFacilities.filter((f) => f.legalStatus === 'approved').length;
  const totalApprovedCap = effectiveFacilities
    .filter((f) => f.legalStatus === 'approved')
    .reduce((s, f) => s + f.totalCapacity, 0);
  const unreadNotifCount = notifications.filter((n) => !n.read).length;

  const dbFacilitiesRef = useRef<ParkingFacility[]>(dbFacilities);
  dbFacilitiesRef.current = dbFacilities;
  const policyRef = useRef({ freshnessLimitMin, defaultLimitedThresholdPct });
  policyRef.current = { freshnessLimitMin, defaultLimitedThresholdPct };

  // Local 15s freshness UI tick (re-evaluates stale UNKNOWN status cleanly across all 4 portals without writing to Firestore)
  useEffect(() => {
    const id = window.setInterval(() => {
      setUiClockMs(Date.now());
    }, 15_000);
    return () => window.clearInterval(id);
  }, []);

  const schedulerLeaseRef = useRef<SchedulerLease | null>(schedulerLease);
  schedulerLeaseRef.current = schedulerLease;
  const attemptCoordinatorCycleRef = useRef<(() => Promise<void>) | null>(null);

  // Effect 1: Coordinator lifecycle & AbortController (aborts ONLY on auth/role change, preview switch, or unmount — never on lease snapshot updates)
  useEffect(() => {
    const clearCoordinatorTimer = () => {
      if (coordinatorTimerRef.current !== null) {
        window.clearTimeout(coordinatorTimerRef.current);
        coordinatorTimerRef.current = null;
      }
    };

    if (
      !authReady ||
      !firebaseUser ||
      !userProfile ||
      !leaseLoaded ||
      isDemoPreviewOnly ||
      (userProfile.role !== 'authority' && userProfile.role !== 'owner')
    ) {
      clearCoordinatorTimer();
      coordinatorAbortRef.current?.abort();
      coordinatorAbortRef.current = null;
      attemptCoordinatorCycleRef.current = null;
      return;
    }

    const uid = firebaseUser.uid;
    const role = userProfile.role;
    let disposed = false;

    const scheduleNextRun = (delayMs: number) => {
      clearCoordinatorTimer();
      if (disposed) return;
      coordinatorTimerRef.current = window.setTimeout(() => {
        void attemptCoordinatorCycle();
      }, Math.max(250, delayMs));
    };

    const computeWaitMs = (lease: SchedulerLease | null): number => {
      const now = Date.now();
      const jitter = 200 + Math.floor(Math.random() * 450);
      if (!lease) return 400 + jitter;
      if (lease.status === 'running') {
        const updatedMs = resolveLeaseUpdatedAtMs(lease);
        const exp = Math.min(lease.leaseExpiresAtMs || updatedMs + 25_000, updatedMs + 25_000);
        return Math.max(500, exp - now) + jitter;
      }
      // Anchor cooldown to server cycleStartedAtServer so we stay aligned with firestore.rules 115s guard
      const cycleStartMs = resolveLeaseStartedAtMs(lease);
      const nextAt = Math.max(lease.nextCycleAtMs || 0, cycleStartMs + EVALUATION_INTERVAL_MS);
      return Math.max(0, nextAt - now) + jitter;
    };

    const attemptCoordinatorCycle = async () => {
      if (disposed || isRunningCycleRef.current) return;

      const liveAuthorized = filterAuthorizedFacilitiesForCoordinator(
        dbFacilitiesRef.current,
        uid,
        role
      );
      if (liveAuthorized.length === 0) {
        scheduleNextRun(15_000);
        return;
      }

      isRunningCycleRef.current = true;
      const abortController = new AbortController();
      coordinatorAbortRef.current = abortController;

      try {
        const { freshnessLimitMin: freshMin, defaultLimitedThresholdPct: threshPct } =
          policyRef.current;
        const report = await runScheduledAvailabilityCycle({
          uid,
          role,
          sessionId: coordinatorSessionIdRef.current,
          facilities: dbFacilitiesRef.current,
          policyFreshnessMin: freshMin,
          policyLimitedThresholdPct: threshPct,
          abortSignal: abortController.signal,
        });

        if (report.error) {
          console.error(
            '[SmartLane Coordinator] Cycle failed:',
            report.reason || 'execution_error',
            report.error
          );
        }

        if (!disposed) {
          if (report.acquired && report.updatedCount > 0) {
            setUiClockMs(Date.now());
          }
          if (report.reason === 'active_execution') {
            scheduleNextRun(8_000);
          } else if (report.reason === 'cooldown_active') {
            scheduleNextRun(computeWaitMs(schedulerLeaseRef.current));
          } else if (!report.acquired && report.error) {
            scheduleNextRun(20_000);
          } else {
            scheduleNextRun(EVALUATION_INTERVAL_MS + 1_200);
          }
        }
      } catch (err) {
        console.error('[SmartLane Coordinator] Unexpected cycle exception:', err);
        if (!disposed) {
          scheduleNextRun(20_000);
        }
      } finally {
        isRunningCycleRef.current = false;
        if (coordinatorAbortRef.current === abortController) {
          coordinatorAbortRef.current = null;
        }
      }
    };

    attemptCoordinatorCycleRef.current = attemptCoordinatorCycle;
    scheduleNextRun(computeWaitMs(schedulerLeaseRef.current));

    const handlePageHide = () => {
      coordinatorAbortRef.current?.abort();
    };
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      disposed = true;
      window.removeEventListener('pagehide', handlePageHide);
      clearCoordinatorTimer();
      coordinatorAbortRef.current?.abort();
      coordinatorAbortRef.current = null;
      attemptCoordinatorCycleRef.current = null;
    };
  }, [authReady, firebaseUser?.uid, userProfile?.role, leaseLoaded, isDemoPreviewOnly]);

  // Effect 2: Re-arm timer on remote lease updates WITHOUT aborting any active in-flight cycle
  useEffect(() => {
    if (isRunningCycleRef.current || !attemptCoordinatorCycleRef.current || !schedulerLease) {
      return;
    }
    if (schedulerLease.holderSessionId === coordinatorSessionIdRef.current) {
      return;
    }
    if (coordinatorTimerRef.current !== null) {
      window.clearTimeout(coordinatorTimerRef.current);
      coordinatorTimerRef.current = null;
    }
    const now = Date.now();
    const jitter = 200 + Math.floor(Math.random() * 450);
    const delayMs =
      schedulerLease.status === 'running'
        ? Math.max(
            500,
            Math.min(
              schedulerLease.leaseExpiresAtMs || resolveLeaseUpdatedAtMs(schedulerLease) + 25_000,
              resolveLeaseUpdatedAtMs(schedulerLease) + 25_000
            ) - now
          ) + jitter
        : Math.max(0, resolveLeaseStartedAtMs(schedulerLease) + EVALUATION_INTERVAL_MS - now) + jitter;
    coordinatorTimerRef.current = window.setTimeout(() => {
      void attemptCoordinatorCycleRef.current?.();
    }, Math.max(250, delayMs));
  }, [
    schedulerLease?.cycleNumber,
    schedulerLease?.status,
    schedulerLease?.nextCycleAtMs,
    schedulerLease?.leaseExpiresAtMs,
    schedulerLease?.holderSessionId,
  ]);

  const handleSignIn = async () => {
    try {
      setAuthError(null);
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in cancelled or failed.');
    }
  };

  const handleCompleteOnboarding = async (chosenRole: 'driver' | 'owner') => {
    if (!pendingOnboardingUser) return;
    setOnboardingBusy(true);
    try {
      const created = await ensureUserProfile(pendingOnboardingUser, chosenRole);
      setUserProfile(created);
      setPendingOnboardingUser(null);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to save selected account role.');
    } finally {
      setOnboardingBusy(false);
    }
  };

  const handleSignOut = async () => {
    setActiveNavSession(null);
    setActiveQrReservation(null);
    if (coordinatorTimerRef.current !== null) {
      window.clearTimeout(coordinatorTimerRef.current);
      coordinatorTimerRef.current = null;
    }
    coordinatorAbortRef.current?.abort();
    coordinatorAbortRef.current = null;
    if (
      firebaseUser &&
      userProfile &&
      (userProfile.role === 'authority' || userProfile.role === 'owner')
    ) {
      await releaseSchedulerLease({
        uid: firebaseUser.uid,
        sessionId: coordinatorSessionIdRef.current,
        evaluatedCount: 0,
        updatedCount: 0,
        errorMessage: 'Coordinator signed out cleanly',
      });
    }
    await signOut(auth);
  };

  const startNavigationForReservation = (res: Reservation) => {
    if (res.status !== 'confirmed') {
      setAuthError('Navigation is available only for active confirmed reservations.');
      return;
    }
    const targetFacility = effectiveFacilities.find((f) => f.id === res.facilityId);
    if (!targetFacility || targetFacility.legalStatus !== 'approved') {
      setAuthError('Cannot start navigation: reserved facility is not currently verified/approved.');
      return;
    }
    setActiveNavSession((prev) => {
      if (prev && prev.reservation.id === res.id) {
        return prev; // Prevent duplicate navigation session for same reservation
      }
      return { reservation: res, facility: targetFacility };
    });
  };

  const liveActiveQrReservation = activeQrReservation
    ? driverReservations.find((r) => r.id === activeQrReservation.id) || activeQrReservation
    : null;

  const liveActiveNavReservation = activeNavSession
    ? driverReservations.find((r) => r.id === activeNavSession.reservation.id) || activeNavSession.reservation
    : null;

  const handleSeedDemo = async (): Promise<SeedNetworkResult> => {
    if (!firebaseUser || !userProfile) {
      return { addedFacilities: 0, skippedFacilities: 0, addedSegments: 0, addedVerifications: 0 };
    }
    setSeedingBusy(true);
    setSeedSummaryMsg(null);
    try {
      const res = await seedNagpurDemoNetwork(firebaseUser.uid, userProfile.name);
      setSeedSummaryMsg(
        res.addedFacilities === 0 && res.addedSegments === 0
          ? `All ${res.skippedFacilities} Nagpur demo facilities already exist in Firestore; existing operational records were preserved.`
          : `Initialized ${res.addedFacilities} missing demo facilities and ${res.addedSegments} restricted segments into live Firestore.`
      );
      return res;
    } finally {
      setSeedingBusy(false);
    }
  };

  const navItems: Array<{ id: ActiveSection; label: string; mobileLabel: string }> = [
    { id: 'home', label: 'Overview', mobileLabel: 'Overview' },
    { id: 'discover', label: 'Find Parking', mobileLabel: 'Discover' },
    { id: 'roadside', label: 'Roadside Bays', mobileLabel: 'Roadside' },
    ...(userProfile?.role === 'owner'
      ? [{ id: 'owner' as const, label: 'Operator', mobileLabel: 'Operator' }]
      : []),
    ...(userProfile?.role === 'authority'
      ? [{ id: 'authority' as const, label: 'Authority', mobileLabel: 'Authority' }]
      : []),
  ];

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 overflow-x-hidden">
      {/* Top Bar Contract: 3 clean zones (Wordmark — 5 nav links — 1 primary action) */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setSection('home')}
            className="text-xl font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 font-display"
          >
            SmartLane
          </button>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 ${
                  section === item.id
                    ? 'text-emerald-700 font-semibold border-b-2 border-emerald-600'
                    : 'hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            {firebaseUser ? (
              <button
                type="button"
                onClick={handleSignOut}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSignIn}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <LogIn className="w-3.5 h-3.5" />
                Sign In
              </button>
            )}
          </div>
        </div>

        {/* Workspace Secondary Bar (Mobile nav + Analytics & Notifications/Settings) */}
        <div className="bg-slate-50 border-t border-slate-200">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="flex md:hidden flex-wrap items-center gap-1">
                {navItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSection(item.id)}
                    className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap ${
                      section === item.id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {item.mobileLabel}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setSection('analytics')}
                className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap ${
                  section === 'analytics'
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-600 hover:bg-slate-200'
                }`}
              >
                Analytics & Insights
              </button>
              <button
                type="button"
                onClick={() => setSection('notifications')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium whitespace-nowrap ${
                  section === 'notifications'
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-600 hover:bg-slate-200'
                }`}
              >
                <Bell className="w-3.5 h-3.5" />
                Alerts & Settings{unreadNotifCount > 0 ? ` (${unreadNotifCount})` : ''}
              </button>
            </div>

            {userProfile && (
              <div className="text-slate-600 flex items-center gap-2">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                <span className="truncate max-w-[200px]">{userProfile.name}</span>
                <span aria-hidden="true">·</span>
                <span className="uppercase font-semibold text-slate-900">{userProfile.role}</span>
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 space-y-5">
        {authError && (
          <div className="bg-rose-50 border border-rose-200 text-rose-900 rounded-xl px-4 py-3 text-xs">
            {authError}
          </div>
        )}

        {dbError && (
          <div className="bg-rose-50 border border-rose-200 text-rose-900 rounded-xl px-4 py-3 text-xs">
            <strong>Database Status:</strong> {dbError}
          </div>
        )}

        {seedSummaryMsg && (
          <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-xl px-4 py-3 text-xs flex items-center justify-between gap-2">
            <span>{seedSummaryMsg}</span>
            <button type="button" onClick={() => setSeedSummaryMsg(null)} className="underline shrink-0">
              Dismiss
            </button>
          </div>
        )}

        {dataMode === 'uninitialized_preview' && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-950">
            <div>
              <strong>Nagpur Demo Network (Preview Mode · DB Not Initialized):</strong> Live Firestore has no seeded facilities yet, so read-only simulated demo facilities are displayed.{' '}
              {userProfile?.role === 'authority'
                ? 'Click "Initialize Firestore Demo Data" to safely insert missing Nagpur demo records into Firestore.'
                : 'Sign in with an Authority account to initialize live Firestore records for bookings and occupancy updates.'}
            </div>
            {userProfile?.role === 'authority' && (
              <button
                type="button"
                disabled={seedingBusy}
                onClick={handleSeedDemo}
                className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-lg whitespace-nowrap shrink-0"
              >
                {seedingBusy ? 'Initializing...' : 'Initialize Firestore Demo Data'}
              </button>
            )}
          </div>
        )}

        {dataMode === 'live_seeded' && (
          <div className="bg-slate-100 border border-slate-200 rounded-xl px-4 py-2.5 text-xs text-slate-700 flex flex-wrap items-center justify-between gap-2">
            <span>
              <strong>Live Firestore Connected:</strong> Displaying seeded Nagpur demonstration records (explicitly marked SIMULATED).
            </span>
            <span className="font-mono text-[11px] text-slate-500">DATABASE INITIALIZED</span>
          </div>
        )}

        {section === 'home' && (
          <LandingSection
            approvedCount={approvedCount}
            totalCapacity={totalApprovedCap}
            onExploreParking={() => setSection('discover')}
            onOpenRoadside={() => setSection('roadside')}
            onOpenOwnerPortal={() => setSection('owner')}
          />
        )}

        {section === 'discover' && (
          <DriverDiscoveryView
            facilities={effectiveFacilities}
            restrictedSegments={effectiveRestrictedSegments}
            reservations={driverReservations}
            vehicles={vehicles}
            occupancyLogs={occupancyLogs}
            userProfile={userProfile}
            freshnessLimitMin={freshnessLimitMin}
            defaultLimitedThresholdPct={defaultLimitedThresholdPct}
            uiClockMs={uiClockMs}
            isDemoPreviewOnly={isDemoPreviewOnly}
            onRequireAuth={handleSignIn}
            onBookReservation={async (params) => {
              if (!firebaseUser || !userProfile) throw new Error('Sign in required.');
              return bookReservationAtomic({
                driverId: firebaseUser.uid,
                driverName: userProfile.name,
                ...params,
              });
            }}
            onOpenQrPass={(res) => setActiveQrReservation(res)}
            onStartNavigation={startNavigationForReservation}
            onAddVehicle={async (payload) => {
              if (!firebaseUser) return;
              await addVehicle(firebaseUser.uid, payload);
            }}
            onRemoveVehicle={removeVehicle}
            onSubmitComplaint={async (payload) => {
              if (!firebaseUser || !userProfile) return;
              await submitComplaint({
                reporterId: firebaseUser.uid,
                reporterName: userProfile.name,
                ...payload,
              });
            }}
          />
        )}

        {section === 'roadside' && (
          <RoadsideIntelligenceView
            facilities={effectiveFacilities}
            restrictedSegments={effectiveRestrictedSegments}
            freshnessLimitMin={freshnessLimitMin}
            defaultLimitedThresholdPct={defaultLimitedThresholdPct}
            uiClockMs={uiClockMs}
            onJumpToBooking={() => setSection('discover')}
          />
        )}

        {section === 'owner' && (
          <OwnerPortalView
            userProfile={userProfile}
            facilities={effectiveFacilities}
            reservations={ownerReservations}
            occupancyLogs={occupancyLogs}
            complaints={mergedComplaints}
            freshnessLimitMin={freshnessLimitMin}
            defaultLimitedThresholdPct={defaultLimitedThresholdPct}
            uiClockMs={uiClockMs}
            schedulerLease={schedulerLease}
            onRequireAuth={handleSignIn}
            onRegisterFacility={async ({ payload, submitImmediately }) => {
              if (!firebaseUser || !userProfile) throw new Error('Sign in required.');
              return registerOwnerFacility({
                ownerId: firebaseUser.uid,
                ownerName: userProfile.name,
                payload,
                submitImmediately,
              });
            }}
            onUpdateOccupancy={async (params) => {
              if (!firebaseUser || !userProfile) throw new Error('Sign in required.');
              return updateOwnerOccupancy({
                ...params,
                actorUid: firebaseUser.uid,
                actorName: userProfile.name,
              });
            }}
            onUpdateFacilityPolicy={async (params) => {
              if (!firebaseUser || !userProfile) throw new Error('Sign in required.');
              await updateFacilityAvailabilityPolicy({
                ...params,
                actorUid: firebaseUser.uid,
                actorRole: userProfile.role === 'authority' ? 'authority' : 'owner',
              });
            }}
            onValidateQr={async (qrToken) => {
              if (!firebaseUser || !userProfile) throw new Error('Sign in required.');
              return validateQrPassAtomic({
                qrToken,
                validatorUid: firebaseUser.uid,
                isAuthorityUser: userProfile.role === 'authority',
                authorizedFacilityIds: delegatedFacilityIds,
              });
            }}
            onCheckoutReservation={async (res) => {
              if (!firebaseUser || !userProfile) throw new Error('Sign in required.');
              return checkoutReservationAtomic({
                reservation: res,
                actorUid: firebaseUser.uid,
                actorRole: userProfile.role === 'authority' ? 'authority' : 'owner',
                actorName: userProfile.name,
              });
            }}
          />
        )}

        {section === 'authority' && (
          <AuthorityPortalView
            userProfile={userProfile}
            facilities={effectiveFacilities}
            verificationRecords={verificationRecords}
            restrictedSegments={effectiveRestrictedSegments}
            complaints={mergedComplaints}
            auditLogs={auditLogs}
            managedUsers={managedUsers}
            occupancyLogs={occupancyLogs}
            reservations={Array.from(
              new Map([...driverReservations, ...ownerReservations].map((r) => [r.id, r])).values()
            )}
            dataMode={dataMode}
            freshnessLimitMin={freshnessLimitMin}
            defaultLimitedThresholdPct={defaultLimitedThresholdPct}
            uiClockMs={uiClockMs}
            schedulerLease={schedulerLease}
            onSeedDemoNetwork={handleSeedDemo}
            onRefreshDemoTelemetry={async () => {
              if (!firebaseUser || !userProfile || userProfile.role !== 'authority') {
                throw new Error('Authority sign-in required.');
              }
              const res = await refreshSimulatedDemoTelemetry({
                uid: firebaseUser.uid,
                role: 'authority',
                facilities: dbFacilitiesRef.current,
                policyFreshnessMin: freshnessLimitMin,
                policyLimitedThresholdPct: defaultLimitedThresholdPct,
              });
              setUiClockMs(Date.now());
              return res;
            }}
            onAssignUserRole={async (targetUid, nextRole) => {
              if (!firebaseUser) throw new Error('Authority sign-in required.');
              await authorityAssignUserRole({ targetUid, nextRole, actorUid: firebaseUser.uid });
            }}
            onSetDemoFacilityAccess={async (targetOperatorUid, grantAccess) => {
              if (!firebaseUser) throw new Error('Authority sign-in required.');
              return authoritySetDemoFacilityAccess({
                targetOperatorUid,
                grantAccess,
                actorUid: firebaseUser.uid,
              });
            }}
            onUpdateFacilityPolicy={async (params) => {
              if (!firebaseUser) throw new Error('Authority sign-in required.');
              await updateFacilityAvailabilityPolicy({
                ...params,
                actorUid: firebaseUser.uid,
                actorRole: 'authority',
              });
            }}
            onVerifyFacility={async (params) => {
              if (!firebaseUser || !userProfile) throw new Error('Authority sign-in required.');
              await authorityVerifyFacility({
                ...params,
                authorityUid: firebaseUser.uid,
                authorityName: userProfile.name,
              });
            }}
            onCreateRestrictedSegment={async (params) => {
              if (!firebaseUser) throw new Error('Authority sign-in required.');
              await createRestrictedSegment({
                ...params,
                authorityUid: firebaseUser.uid,
              });
            }}
            onResolveComplaint={resolveComplaint}
            onReviewComplaint={async (params) => {
              if (!firebaseUser || !userProfile) throw new Error('Authority sign-in required.');
              await reviewCommunityReport({
                ...params,
                reviewerUid: firebaseUser.uid,
                reviewerName: userProfile.name,
              });
            }}
          />
        )}

        {section === 'analytics' && (
          <AnalyticsView
            facilities={effectiveFacilities}
            reservations={Array.from(
              new Map([...driverReservations, ...ownerReservations].map((r) => [r.id, r])).values()
            )}
            restrictedSegments={effectiveRestrictedSegments}
            complaints={mergedComplaints}
            occupancyLogs={occupancyLogs}
            freshnessLimitMin={freshnessLimitMin}
            defaultLimitedThresholdPct={defaultLimitedThresholdPct}
            uiClockMs={uiClockMs}
            schedulerLease={schedulerLease}
            dataMode={dataMode}
          />
        )}

        {section === 'notifications' && (
          <NotificationsSettingsView
            userProfile={userProfile}
            notifications={notifications}
            freshnessLimitMin={freshnessLimitMin}
            defaultLimitedThresholdPct={defaultLimitedThresholdPct}
            onChangeFreshnessLimit={setFreshnessLimitMin}
            onChangeDefaultLimitedThresholdPct={setDefaultLimitedThresholdPct}
            onMarkNotificationRead={markNotificationRead}
            onUpdateProfile={async (updates) => {
              if (!firebaseUser) return;
              await updateUserProfile(firebaseUser.uid, updates);
              const refreshed = await ensureUserProfile(firebaseUser);
              setUserProfile(refreshed);
            }}
          />
        )}
      </main>

      <footer className="bg-white border-t border-slate-200 mt-8">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-5 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500">
          <div>SmartLane · Unified Smart Parking Network · Team NEXORA · Junction 2027</div>
          <div>Nagpur demonstration dataset simulated; not an official municipal partnership.</div>
        </div>
      </footer>

      {pendingOnboardingUser && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <h2 className="text-lg font-bold text-slate-900">Select Your SmartLane Account Type</h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              Signed in as <strong>{pendingOnboardingUser.email}</strong>. Choose whether you are joining as a Driver or a Parking Facility Operator. Administrator / Authority privileges cannot be self-assigned.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-left">
              <button
                type="button"
                disabled={onboardingBusy}
                onClick={() => handleCompleteOnboarding('driver')}
                className="p-4 rounded-xl border border-slate-200 hover:border-emerald-600 hover:bg-emerald-50/40 transition-colors space-y-1"
              >
                <div className="text-sm font-bold text-slate-900">Driver</div>
                <div className="text-xs text-slate-600">
                  Discover legal parking, navigate to entrances, save vehicles, and book QR passes.
                </div>
              </button>
              <button
                type="button"
                disabled={onboardingBusy}
                onClick={() => handleCompleteOnboarding('owner')}
                className="p-4 rounded-xl border border-slate-200 hover:border-emerald-600 hover:bg-emerald-50/40 transition-colors space-y-1"
              >
                <div className="text-sm font-bold text-slate-900">Parking Operator</div>
                <div className="text-xs text-slate-600">
                  Register parking lots for authority verification, manage occupancy, and scan QR passes.
                </div>
              </button>
            </div>
          </div>
        </div>
      )}

      {activeNavSession && liveActiveNavReservation && (
        <LiveNavigationOverlay
          key={activeNavSession.reservation.id}
          reservation={liveActiveNavReservation}
          facility={
            effectiveFacilities.find((f) => f.id === activeNavSession.facility.id) ||
            activeNavSession.facility
          }
          restrictedSegments={effectiveRestrictedSegments}
          onClose={() => setActiveNavSession(null)}
          onOpenQrPass={(res) => setActiveQrReservation(res)}
        />
      )}

      {liveActiveQrReservation && (
        <QrPassModal
          reservation={liveActiveQrReservation}
          onClose={() => setActiveQrReservation(null)}
          onNavigate={
            activeNavSession
              ? undefined
              : (res) => {
                  setActiveQrReservation(null);
                  startNavigationForReservation(res);
                }
          }
          onCancel={async (res) => {
            await cancelReservationAtomic(res);
            setActiveQrReservation((prev) => (prev ? { ...prev, status: 'cancelled' } : null));
          }}
        />
      )}
    </div>
  );
}
