import React, { useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, User } from 'firebase/auth';
import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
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
  authorityVerifyFacility,
  bookReservationAtomic,
  cancelReservationAtomic,
  createRestrictedSegment,
  ensureUserProfile,
  markNotificationRead,
  registerOwnerFacility,
  removeVehicle,
  resolveComplaint,
  seedNagpurDemoNetwork,
  submitComplaint,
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
  OccupancyLog,
  ParkingFacility,
  Reservation,
  RestrictedSegment,
  UserProfile,
  Vehicle,
  VerificationRecord,
} from './types/smartlane';
import { DEFAULT_FRESHNESS_LIMIT_MIN } from './lib/availabilityEngine';
import { LandingSection } from './components/LandingSection';
import { DriverDiscoveryView } from './components/DriverDiscoveryView';
import { RoadsideIntelligenceView } from './components/RoadsideIntelligenceView';
import { OwnerPortalView } from './components/OwnerPortalView';
import { AuthorityPortalView } from './components/AuthorityPortalView';
import { AnalyticsView } from './components/AnalyticsView';
import { NotificationsSettingsView } from './components/NotificationsSettingsView';
import { QrPassModal } from './components/QrPassModal';

type ActiveSection =
  | 'home'
  | 'discover'
  | 'roadside'
  | 'owner'
  | 'authority'
  | 'analytics'
  | 'notifications';

export default function App() {
  const [section, setSection] = useState<ActiveSection>('home');
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const [publicFacilities, setPublicFacilities] = useState<ParkingFacility[]>([]);
  const [ownedFacilities, setOwnedFacilities] = useState<ParkingFacility[]>([]);
  const [allAdminFacilities, setAllAdminFacilities] = useState<ParkingFacility[]>([]);
  const [facilitiesLoaded, setFacilitiesLoaded] = useState(false);

  const [restrictedSegments, setRestrictedSegments] = useState<RestrictedSegment[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [driverReservations, setDriverReservations] = useState<Reservation[]>([]);
  const [ownerReservations, setOwnerReservations] = useState<Reservation[]>([]);
  const [occupancyLogs, setOccupancyLogs] = useState<OccupancyLog[]>([]);
  const [verificationRecords, setVerificationRecords] = useState<VerificationRecord[]>([]);
  const [complaints, setComplaints] = useState<Complaint[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);

  const [freshnessLimitMin, setFreshnessLimitMin] = useState<number>(DEFAULT_FRESHNESS_LIMIT_MIN);
  const [activeQrReservation, setActiveQrReservation] = useState<Reservation | null>(null);
  const [seedingBusy, setSeedingBusy] = useState(false);

  // Startup connection test & auth listener
  useEffect(() => {
    testFirestoreConnection();
    const unsub = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      if (user) {
        try {
          const profile = await ensureUserProfile(user);
          setUserProfile(profile);
          setAuthError(null);
        } catch (err) {
          setAuthError(err instanceof Error ? err.message : 'Unable to load user profile.');
        }
      } else {
        setUserProfile(null);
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
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'facilities')
    );

    const qRest = query(collection(db, 'restrictedSegments'), limit(50));
    const unsubRest = onSnapshot(
      qRest,
      (snap) => {
        setRestrictedSegments(snap.docs.map((d) => d.data() as RestrictedSegment));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'restrictedSegments')
    );

    return () => {
      unsubFac();
      unsubRest();
    };
  }, []);

  // Authenticated user-scoped listeners
  useEffect(() => {
    if (!authReady || !firebaseUser || !userProfile) {
      setOwnedFacilities([]);
      setAllAdminFacilities([]);
      setVehicles([]);
      setDriverReservations([]);
      setOwnerReservations([]);
      setOccupancyLogs([]);
      setVerificationRecords([]);
      setComplaints([]);
      setNotifications([]);
      setAuditLogs([]);
      return;
    }

    const uid = firebaseUser.uid;
    const isAuthAdmin = userProfile.role === 'authority';
    const unsubs: Array<() => void> = [];

    if (isAuthAdmin) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'facilities'), limit(100)),
          (snap) => setAllAdminFacilities(snap.docs.map((d) => d.data() as ParkingFacility)),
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
    } else {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'facilities'), where('ownerId', '==', uid), limit(50)),
          (snap) => setOwnedFacilities(snap.docs.map((d) => d.data() as ParkingFacility)),
          (err) => handleFirestoreError(err, OperationType.LIST, 'facilities')
        )
      );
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
          setOwnerReservations(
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
          setOccupancyLogs(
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

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [authReady, firebaseUser?.uid, userProfile?.role]);

  // Merge Firestore facilities, falling back to read-only demo preview ONLY when DB is unseeded
  const dbFacilities = useMemo(() => {
    if (userProfile?.role === 'authority' && allAdminFacilities.length > 0) {
      return allAdminFacilities;
    }
    const map = new Map<string, ParkingFacility>();
    publicFacilities.forEach((f) => map.set(f.id, f));
    ownedFacilities.forEach((f) => map.set(f.id, f));
    return Array.from(map.values());
  }, [publicFacilities, ownedFacilities, allAdminFacilities, userProfile?.role]);

  const isDemoPreviewOnly = facilitiesLoaded && dbFacilities.length === 0;

  const effectiveFacilities = useMemo(() => {
    if (!isDemoPreviewOnly) return dbFacilities;
    return buildNagpurDemoFacilities('demo_authority', 'Nagpur Demo Operator');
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

  const handleSignIn = async () => {
    try {
      setAuthError(null);
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in cancelled or failed.');
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
  };

  const handleSeedDemo = async () => {
    if (!firebaseUser || !userProfile) return 0;
    setSeedingBusy(true);
    try {
      return await seedNagpurDemoNetwork(firebaseUser.uid, userProfile.name);
    } finally {
      setSeedingBusy(false);
    }
  };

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
            {[
              { id: 'home', label: 'Overview' },
              { id: 'discover', label: 'Find Parking' },
              { id: 'roadside', label: 'Roadside Bays' },
              { id: 'owner', label: 'Operator' },
              { id: 'authority', label: 'Authority' },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id as ActiveSection)}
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
                {[
                  { id: 'home', label: 'Overview' },
                  { id: 'discover', label: 'Discover' },
                  { id: 'roadside', label: 'Roadside' },
                  { id: 'owner', label: 'Operator' },
                  { id: 'authority', label: 'Authority' },
                ].map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSection(item.id as ActiveSection)}
                    className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap ${
                      section === item.id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {item.label}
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

        {isDemoPreviewOnly && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-950">
            <div>
              <strong>Nagpur Demo Network (Preview Mode):</strong> Database is not seeded yet, so read-only demo facilities are shown.{' '}
              {userProfile?.role === 'authority'
                ? 'Click "Initialize Firestore Demo Data" to write all 6 categories into live Firestore.'
                : 'Sign in with an Authority account to initialize live Firestore records for reservations and occupancy updates.'}
            </div>
            {userProfile?.role === 'authority' && (
              <button
                type="button"
                disabled={seedingBusy}
                onClick={handleSeedDemo}
                className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-lg whitespace-nowrap shrink-0"
              >
                {seedingBusy ? 'Seeding...' : 'Initialize Firestore Demo Data'}
              </button>
            )}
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
            userProfile={userProfile}
            freshnessLimitMin={freshnessLimitMin}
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
            onJumpToBooking={() => setSection('discover')}
          />
        )}

        {section === 'owner' && (
          <OwnerPortalView
            userProfile={userProfile}
            facilities={effectiveFacilities}
            reservations={ownerReservations}
            occupancyLogs={occupancyLogs}
            freshnessLimitMin={freshnessLimitMin}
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
            onValidateQr={async (qrToken) => {
              if (!firebaseUser || !userProfile) throw new Error('Sign in required.');
              return validateQrPassAtomic({
                qrToken,
                validatorUid: firebaseUser.uid,
                isAuthorityUser: userProfile.role === 'authority',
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
            complaints={complaints}
            auditLogs={auditLogs}
            onSeedDemoNetwork={handleSeedDemo}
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
          />
        )}

        {section === 'analytics' && (
          <AnalyticsView
            facilities={effectiveFacilities}
            reservations={Array.from(
              new Map([...driverReservations, ...ownerReservations].map((r) => [r.id, r])).values()
            )}
            freshnessLimitMin={freshnessLimitMin}
          />
        )}

        {section === 'notifications' && (
          <NotificationsSettingsView
            userProfile={userProfile}
            notifications={notifications}
            freshnessLimitMin={freshnessLimitMin}
            onChangeFreshnessLimit={setFreshnessLimitMin}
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

      {activeQrReservation && (
        <QrPassModal
          reservation={activeQrReservation}
          onClose={() => setActiveQrReservation(null)}
          onCancel={async (res) => {
            await cancelReservationAtomic(res);
            setActiveQrReservation((prev) => (prev ? { ...prev, status: 'cancelled' } : null));
          }}
        />
      )}
    </div>
  );
}
