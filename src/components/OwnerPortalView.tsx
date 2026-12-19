import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Building2,
  Camera,
  CheckCircle2,
  Minus,
  Plus,
  QrCode,
  RefreshCw,
} from 'lucide-react';
import {
  AvailabilitySource,
  Complaint,
  OccupancyLog,
  ParkingCategory,
  ParkingFacility,
  Reservation,
  SchedulerLease,
  UserProfile,
  VehicleType,
} from '../types/smartlane';
import {
  CATEGORY_LABELS,
  computeAvailabilityState,
  DEFAULT_FRESHNESS_LIMIT_MIN,
  DEFAULT_LIMITED_THRESHOLD_PCT,
  formatMinutesAgo,
  getSourceClassification,
  isApprovalExpired,
  SOURCE_LABELS,
} from '../lib/availabilityEngine';
import { CvOccupancyPanel } from './CvOccupancyPanel';

interface OwnerPortalViewProps {
  userProfile: UserProfile | null;
  facilities: ParkingFacility[];
  reservations: Reservation[];
  occupancyLogs: OccupancyLog[];
  complaints?: Complaint[];
  freshnessLimitMin: number;
  defaultLimitedThresholdPct: number;
  uiClockMs: number;
  schedulerLease: SchedulerLease | null;
  onRequireAuth: () => void;
  onRegisterFacility: (params: {
    payload: Omit<
      ParkingFacility,
      'id' | 'ownerId' | 'ownerName' | 'occupiedSpaces' | 'legalStatus' | 'isClosed' | 'temporaryFull' | 'lastUpdatedMs' | 'isDemo' | 'createdAt' | 'updatedAt'
    >;
    submitImmediately: boolean;
  }) => Promise<ParkingFacility>;
  onUpdateOccupancy: (params: {
    facilityId: string;
    mode: 'in' | 'out' | 'exact' | 'toggle_full' | 'toggle_closed';
    exactCount?: number;
    source: AvailabilitySource;
    note?: string;
  }) => Promise<{ previousCount: number; newCount: number; evaluatedStatus?: string }>;
  onUpdateFacilityPolicy: (params: {
    facilityId: string;
    limitedThresholdPct: number;
    freshnessThresholdMin: number;
  }) => Promise<void>;
  onValidateQr: (qrToken: string) => Promise<{ reservation: Reservation; message: string }>;
  onCheckoutReservation: (reservation: Reservation) => Promise<{ previousCount: number; newCount: number }>;
}

export const OwnerPortalView: React.FC<OwnerPortalViewProps> = ({
  userProfile,
  facilities,
  reservations,
  occupancyLogs,
  complaints = [],
  freshnessLimitMin,
  defaultLimitedThresholdPct,
  uiClockMs,
  schedulerLease,
  onRequireAuth,
  onRegisterFacility,
  onUpdateOccupancy,
  onUpdateFacilityPolicy,
  onValidateQr,
  onCheckoutReservation,
}) => {
  const [tab, setTab] = useState<'operations' | 'register' | 'qr_gate' | 'cv_sim' | 'reports' | 'logs'>('operations');
  const [selectedFacilityId, setSelectedFacilityId] = useState<string>('');
  const [recountValue, setRecountValue] = useState<string>('');
  const [policyThresholdInput, setPolicyThresholdInput] = useState<string>('');
  const [policyFreshnessInput, setPolicyFreshnessInput] = useState<string>('');
  const [occSource, setOccSource] = useState<AvailabilitySource>('owner_manual');
  const [occNote, setOccNote] = useState('');
  const [qrInput, setQrInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Registration form state
  const [name, setName] = useState('');
  const [category, setCategory] = useState<ParkingCategory>('vacant_plot');
  const [address, setAddress] = useState('');
  const [area, setArea] = useState('Sitabuldi');
  const [roadName, setRoadName] = useState('');
  const [roadSide, setRoadSide] = useState('');
  const [contactPhone, setContactPhone] = useState('+91-712-');
  const [lat, setLat] = useState('21.1450');
  const [lng, setLng] = useState('79.0830');
  const [entranceLat, setEntranceLat] = useState('21.1452');
  const [entranceLng, setEntranceLng] = useState('79.0833');
  const [capTwoWheeler, setCapTwoWheeler] = useState('20');
  const [capCar, setCapCar] = useState('20');
  const [capOther, setCapOther] = useState('0');
  const [operatingHours, setOperatingHours] = useState('07:00 - 23:00');
  const [hourlyRateInr, setHourlyRateInr] = useState('30');
  const [twoWheelerRateInr, setTwoWheelerRateInr] = useState('15');
  const [covered, setCovered] = useState(false);
  const [reservationSupported, setReservationSupported] = useState(true);
  const [amenitiesText, setAmenitiesText] = useState('CCTV, Night Lighting, Attendant');
  const [entryExitRestrictions, setEntryExitRestrictions] = useState('Entry via main road slip lane.');
  const [docNamesText, setDocNamesText] = useState('Municipal_NOC_Document.pdf, Site_Layout_Plan.pdf');

  const myFacilities = useMemo(() => {
    if (!userProfile) return [];
    return facilities.filter(
      (f) =>
        f.ownerId === userProfile.uid ||
        (f.authorizedOperatorUids?.includes(userProfile.uid) ?? false)
    );
  }, [facilities, userProfile]);

  const activeFacility = myFacilities.find((f) => f.id === selectedFacilityId) || myFacilities[0] || null;

  const totals = useMemo(() => {
    const totalCap = myFacilities.reduce((s, f) => s + f.totalCapacity, 0);
    const totalOcc = myFacilities.reduce((s, f) => s + f.occupiedSpaces, 0);
    const approved = myFacilities.filter((f) => f.legalStatus === 'approved').length;
    const todayKey = new Date(uiClockMs).toDateString();
    const todayBookings = reservations.filter((r) => new Date(r.createdAt).toDateString() === todayKey).length;
    const checkedInNow = reservations.filter((r) => r.status === 'checked_in').length;
    const checkoutsToday = reservations.filter(
      (r) => r.checkedOutAt && new Date(r.checkedOutAt).toDateString() === todayKey
    ).length;
    return {
      totalCap,
      totalOcc,
      available: Math.max(0, totalCap - totalOcc),
      utilization: totalCap > 0 ? Math.round((totalOcc / totalCap) * 100) : 0,
      approved,
      todayBookings,
      checkedInNow,
      checkoutsToday,
    };
  }, [myFacilities, reservations, uiClockMs]);

  const expiryWarnings = useMemo(() => {
    const thirtyDaysMs = uiClockMs + 30 * 86_400_000;
    return myFacilities
      .filter((f) => f.legalStatus === 'approved' && f.approvalValidUntil)
      .filter((f) => {
        if (isApprovalExpired(f.approvalValidUntil, uiClockMs)) return true;
        const parsed = /^\d{4}-\d{2}-\d{2}$/.test((f.approvalValidUntil || '').trim())
          ? Date.parse(`${f.approvalValidUntil!.trim()}T23:59:59Z`)
          : Date.parse(f.approvalValidUntil || '');
        return Number.isFinite(parsed) && parsed <= thirtyDaysMs;
      });
  }, [myFacilities, uiClockMs]);

  const assignedReports = useMemo(() => {
    const myIds = new Set(myFacilities.map((f) => f.id));
    return complaints.filter((c) => c.facilityId && myIds.has(c.facilityId));
  }, [complaints, myFacilities]);

  if (!userProfile) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-4">
        <Building2 className="w-8 h-8 text-emerald-600 mx-auto" />
        <h2 className="text-xl font-bold text-slate-900">Parking Owner & Operator Portal</h2>
        <p className="text-sm text-slate-600 max-w-md mx-auto">
          Sign in with a Parking Operator account to register parking facilities, manage live occupancy counts, and validate single-use QR entry passes.
        </p>
        <button
          type="button"
          onClick={onRequireAuth}
          className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg"
        >
          Sign In to Operator Portal
        </button>
      </div>
    );
  }

  if (userProfile.role === 'authority') {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-4">
        <Building2 className="w-8 h-8 text-slate-700 mx-auto" />
        <h2 className="text-xl font-bold text-slate-900">Authority & Operator Roles Are Separated</h2>
        <p className="text-sm text-slate-600 max-w-lg mx-auto">
          You are signed in as an <strong>Authority Administrator</strong> ({userProfile.email}). Authority accounts do not own or operate demo facilities and cannot act as Parking Operators. Use the Authority Portal to verify operator submissions and govern restricted zones, or sign in with a Parking Operator account to test facility operations.
        </p>
      </div>
    );
  }

  if (userProfile.role !== 'owner') {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-4">
        <Building2 className="w-8 h-8 text-amber-600 mx-auto" />
        <h2 className="text-xl font-bold text-slate-900">Parking Operator Role Required</h2>
        <p className="text-sm text-slate-600 max-w-lg mx-auto">
          Your account ({userProfile.email}) is registered as a <strong>Driver</strong>. Firestore security rules block drivers from registering parking facilities, modifying occupancy counts, or validating QR passes. An Authority Administrator can assign Operator permissions, or sign in with a Parking Operator account.
        </p>
      </div>
    );
  }

  const handleOccupancy = async (mode: 'in' | 'out' | 'exact' | 'toggle_full' | 'toggle_closed') => {
    if (!activeFacility) return;
    setBusy(true);
    setNotice(null);
    try {
      const exactVal = mode === 'exact' ? Number(recountValue) : undefined;
      const res = await onUpdateOccupancy({
        facilityId: activeFacility.id,
        mode,
        exactCount: exactVal,
        source: occSource,
        note: occNote || undefined,
      });
      setNotice({
        type: 'success',
        text: `Updated ${activeFacility.name}: ${res.previousCount} -> ${res.newCount} occupied spaces.`,
      });
      if (mode === 'exact') setRecountValue('');
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Occupancy update failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async (submitImmediately: boolean) => {
    const t2 = Math.max(0, Math.round(Number(capTwoWheeler) || 0));
    const tc = Math.max(0, Math.round(Number(capCar) || 0));
    const to = Math.max(0, Math.round(Number(capOther) || 0));
    const total = t2 + tc + to;
    if (name.trim().length < 3 || address.trim().length < 5 || total < 1) {
      setNotice({ type: 'error', text: 'Enter facility name, address, and at least 1 parking bay.' });
      return;
    }

    const restrictions: VehicleType[] = [];
    if (t2 > 0) restrictions.push('two_wheeler');
    if (tc > 0) restrictions.push('car');
    if (to > 0) restrictions.push('other');

    setBusy(true);
    setNotice(null);
    try {
      const created = await onRegisterFacility({
        submitImmediately,
        payload: {
          name: name.trim(),
          category,
          contactPhone: contactPhone.trim(),
          address: address.trim(),
          area: area.trim(),
          roadName: roadName.trim(),
          roadSide: roadSide.trim(),
          lat: Number(lat) || 21.145,
          lng: Number(lng) || 79.083,
          entranceLat: Number(entranceLat) || Number(lat) || 21.145,
          entranceLng: Number(entranceLng) || Number(lng) || 79.083,
          imageUrl:
            category === 'commercial_building'
              ? '/src/assets/images/facility_commercial_mall_1797512219916.jpg'
              : category === 'roadside_bay' || category === 'side_lane'
              ? '/src/assets/images/facility_roadside_bay_1797512219906.jpg'
              : category === 'private_institutional'
              ? '/src/assets/images/facility_institutional_campus_1797512220732.jpg'
              : '/src/assets/images/facility_municipal_lot_1797512219722.jpg',
          totalCapacity: total,
          capacityByType: { two_wheeler: t2, car: tc, other: to },
          vehicleRestrictions: restrictions,
          operatingHours: operatingHours.trim(),
          is24x7: operatingHours.toLowerCase().includes('24'),
          hourlyRateInr: Number(hourlyRateInr) || 20,
          twoWheelerRateInr: Number(twoWheelerRateInr) || 10,
          covered,
          reservationSupported,
          amenities: amenitiesText
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 10),
          entryExitRestrictions: entryExitRestrictions.trim(),
          availabilitySource: 'owner_manual',
          availabilityConfidence: 90,
          documentNames: docNamesText
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 8),
        },
      });
      setNotice({
        type: 'success',
        text: submitImmediately
          ? `Submitted "${created.name}" for Authority verification. Owners cannot self-approve facilities.`
          : `Saved "${created.name}" as Draft.`,
      });
      setSelectedFacilityId(created.id);
      setName('');
      setAddress('');
      setTab('operations');
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Facility submission failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleQrValidate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!qrInput.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await onValidateQr(qrInput.trim());
      setNotice({ type: 'success', text: res.message });
      setQrInput('');
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : 'QR validation failed.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* KPI Bar */}
      <div className="bg-slate-900 text-white rounded-2xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs text-emerald-400 font-medium">Owner / Operator Console</p>
            <h2 className="text-2xl font-bold mt-0.5">{userProfile.name}</h2>
          </div>
          <div className="text-xs text-slate-400 text-right">
            <div>
              120s Coordinator Lease:{' '}
              <strong className="text-slate-200">
                {schedulerLease
                  ? `Cycle #${schedulerLease.cycleNumber} (${schedulerLease.status})`
                  : 'Standby'}
              </strong>
            </div>
            <div>Revenue tracking: Not shown (no real payment gateway connected)</div>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 border-t border-slate-800 pt-4 text-xs">
          <div>
            <span className="text-slate-400 block">My Facilities</span>
            <span className="text-xl font-bold tabular-nums">{myFacilities.length}</span>
          </div>
          <div>
            <span className="text-slate-400 block">Approved</span>
            <span className="text-xl font-bold text-emerald-400 tabular-nums">{totals.approved}</span>
          </div>
          <div>
            <span className="text-slate-400 block">Total Capacity</span>
            <span className="text-xl font-bold tabular-nums">{totals.totalCap}</span>
          </div>
          <div>
            <span className="text-slate-400 block">Occupied / Free</span>
            <span className="text-xl font-bold tabular-nums">
              {totals.totalOcc} / {totals.available}
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Utilization</span>
            <span className="text-xl font-bold tabular-nums">{totals.utilization}%</span>
          </div>
        </div>
        <div className="border-t border-slate-800 pt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300">
          <span>
            <strong>Today&apos;s Performance:</strong> {totals.todayBookings} booking(s) · {totals.checkedInNow} currently parked · {totals.checkoutsToday} checked out today
          </span>
          <span className="text-slate-400">Assigned community reports: {assignedReports.length}</span>
        </div>
      </div>

      {expiryWarnings.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-xs text-amber-900">
          <strong>Approval Expiry Notice:</strong> {expiryWarnings.length} facility(ies) have expired or &lt;30-day authorization validity ({expiryWarnings.map((f) => f.name).join(', ')}). Contact Authority to renew.
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit max-w-full">
        {[
          { id: 'operations', label: 'Occupancy & Status' },
          { id: 'register', label: 'Register Facility' },
          { id: 'qr_gate', label: `QR Gate Check-In (${reservations.length})` },
          { id: 'cv_sim', label: 'CV / Sensor Pipeline' },
          { id: 'reports', label: `Reports (${assignedReports.length})` },
          { id: 'logs', label: `Occupancy Audit (${occupancyLogs.length})` },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id as typeof tab)}
            className={`px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
              tab === item.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {notice && (
        <div
          className={`rounded-xl px-4 py-3 text-sm flex items-center justify-between gap-3 border ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {notice.type === 'success' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
            <span>{notice.text}</span>
          </div>
          <button type="button" onClick={() => setNotice(null)} className="text-xs underline">
            Dismiss
          </button>
        </div>
      )}

      {tab === 'operations' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h3 className="text-base font-bold text-slate-900">Registered Facilities</h3>
            {myFacilities.length === 0 ? (
              <div className="p-6 text-center bg-slate-50 border border-slate-200 rounded-lg space-y-3">
                <p className="text-xs text-slate-600">
                  No facilities are owned by or delegated to your Operator account yet. You can register a new facility below, or ask an Authority Administrator to grant delegated access to Nagpur demonstration facilities from User Role Governance.
                </p>
                <button
                  type="button"
                  onClick={() => setTab('register')}
                  className="px-3 py-2 bg-emerald-600 text-white text-xs font-semibold rounded-lg"
                >
                  Register First Facility
                </button>
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[540px] overflow-y-auto pr-1">
                {myFacilities.map((f) => {
                  const avail = computeAvailabilityState(
                    f,
                    freshnessLimitMin,
                    uiClockMs,
                    defaultLimitedThresholdPct
                  );
                  const isDirectOwner = f.ownerId === userProfile.uid;
                  const localOverride = Boolean(f.evaluatedStatus && f.evaluatedStatus !== avail.state);
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        setSelectedFacilityId(f.id);
                        setPolicyThresholdInput(String(f.limitedThresholdPct ?? DEFAULT_LIMITED_THRESHOLD_PCT));
                        setPolicyFreshnessInput(String(f.freshnessThresholdMin ?? DEFAULT_FRESHNESS_LIMIT_MIN));
                      }}
                      className={`w-full text-left p-3.5 rounded-xl border transition-colors ${
                        activeFacility?.id === f.id
                          ? 'border-emerald-600 bg-emerald-50/40'
                          : 'border-slate-200 hover:border-slate-300 bg-white'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="font-semibold text-sm text-slate-900 truncate">{f.name}</div>
                        <span className="text-[11px] font-semibold uppercase px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 shrink-0">
                          {f.legalStatus}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 mt-1 flex flex-wrap items-center justify-between gap-1 tabular-nums">
                        <span>{CATEGORY_LABELS[f.category]}</span>
                        <span>
                          {f.occupiedSpaces}/{f.totalCapacity} ({avail.state})
                          {localOverride ? ' · Local Override' : ''}
                        </span>
                      </div>
                      <div className="mt-1.5 text-[11px]">
                        {isDirectOwner ? (
                          <span className="inline-block px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-medium">
                            Direct Owner
                          </span>
                        ) : (
                          <span className="inline-block px-1.5 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200 font-medium">
                            Synthetic Demo · Authority Delegated
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            {activeFacility ? (
              (() => {
                const activeAvail = computeAvailabilityState(
                  activeFacility,
                  freshnessLimitMin,
                  uiClockMs,
                  defaultLimitedThresholdPct
                );
                const srcInfo = getSourceClassification(
                  activeFacility.availabilitySource,
                  activeFacility.isDemo
                );
                return (
              <>
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span>{CATEGORY_LABELS[activeFacility.category]}</span>
                      {activeFacility.ownerId === userProfile.uid ? (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-medium">
                          Direct Owner
                        </span>
                      ) : (
                        <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200 text-[11px] font-medium">
                          Synthetic Demo · Authority Delegated
                        </span>
                      )}
                    </div>
                    <h3 className="text-lg font-bold text-slate-900 mt-0.5">{activeFacility.name}</h3>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Legal Status: <strong className="uppercase">{activeFacility.legalStatus}</strong> ·{' '}
                      Evaluated: <strong>{activeAvail.state}</strong> ({activeAvail.statusReason})
                    </p>
                    <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                      Source: {srcInfo.badgeLabel} · Verified {formatMinutesAgo(activeAvail.minutesSinceUpdate)}
                      {activeFacility.lastEvaluatedAt
                        ? ` · Last persisted eval ${new Date(activeFacility.lastEvaluatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                        : ''}
                      {activeFacility.evaluatedStatus && activeFacility.evaluatedStatus !== activeAvail.state
                        ? ` (Persisted ${activeFacility.evaluatedStatus} -> Local UI ${activeAvail.state})`
                        : ''}
                    </p>
                  </div>
                  <div className="text-right tabular-nums">
                    <div className="text-2xl font-bold text-slate-900">
                      {activeFacility.occupiedSpaces} / {activeFacility.totalCapacity}
                    </div>
                    <div className="text-xs text-slate-500">Occupied Spaces</div>
                  </div>
                </div>

                {/* Live IN / OUT & Source Selection */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Update Source</label>
                    <select
                      value={occSource}
                      onChange={(e) => setOccSource(e.target.value as AvailabilitySource)}
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                    >
                      <option value="owner_manual">{SOURCE_LABELS.owner_manual}</option>
                      <option value="gate_counter">{SOURCE_LABELS.gate_counter}</option>
                      <option value="authorized_integration">{SOURCE_LABELS.authorized_integration}</option>
                      <option value="cctv_cv">{SOURCE_LABELS.cctv_cv}</option>
                      <option value="bay_sensors">{SOURCE_LABELS.bay_sensors}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Audit Note (optional)</label>
                    <input
                      type="text"
                      value={occNote}
                      onChange={(e) => setOccNote(e.target.value)}
                      placeholder="Shift recount / gate entry"
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <button
                    type="button"
                    disabled={busy || activeFacility.occupiedSpaces >= activeFacility.totalCapacity}
                    onClick={() => handleOccupancy('in')}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-3 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg disabled:opacity-40"
                  >
                    <Plus className="w-4 h-4" /> Vehicle IN
                  </button>
                  <button
                    type="button"
                    disabled={busy || activeFacility.occupiedSpaces <= 0}
                    onClick={() => handleOccupancy('out')}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-3 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg disabled:opacity-40"
                  >
                    <Minus className="w-4 h-4" /> Vehicle OUT
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleOccupancy('toggle_full')}
                    className={`px-3 py-3 text-xs font-semibold rounded-lg border ${
                      activeFacility.temporaryFull
                        ? 'bg-amber-600 text-white border-amber-700'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {activeFacility.temporaryFull ? 'Clear Temp Full' : 'Mark Temp Full'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleOccupancy('toggle_closed')}
                    className={`px-3 py-3 text-xs font-semibold rounded-lg border ${
                      activeFacility.isClosed
                        ? 'bg-rose-700 text-white border-rose-800'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {activeFacility.isClosed ? 'Reopen Gate' : 'Temp Close'}
                  </button>
                </div>

                {/* Physical Recount */}
                <div className="flex flex-wrap items-end gap-3 border-t border-slate-200 pt-4">
                  <div className="flex-1 min-w-[160px]">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Physical Recount / Exact Occupied (0 - {activeFacility.totalCapacity})
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={activeFacility.totalCapacity}
                      value={recountValue}
                      onChange={(e) => setRecountValue(e.target.value)}
                      placeholder="Enter verified bay count"
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg tabular-nums"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={busy || recountValue === ''}
                    onClick={() => handleOccupancy('exact')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-slate-900 text-white text-xs font-semibold rounded-lg disabled:opacity-40"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Apply Recount
                  </button>
                </div>

                {/* Configurable LIMITED % & Freshness Policy */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end border-t border-slate-200 pt-4 text-xs">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">
                      LIMITED Threshold % (1-50)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={
                        policyThresholdInput !== ''
                          ? policyThresholdInput
                          : String(activeFacility.limitedThresholdPct ?? DEFAULT_LIMITED_THRESHOLD_PCT)
                      }
                      onChange={(e) => setPolicyThresholdInput(e.target.value)}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">
                      Freshness Limit Min (1-120)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={120}
                      value={
                        policyFreshnessInput !== ''
                          ? policyFreshnessInput
                          : String(activeFacility.freshnessThresholdMin ?? DEFAULT_FRESHNESS_LIMIT_MIN)
                      }
                      onChange={(e) => setPolicyFreshnessInput(e.target.value)}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg tabular-nums"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setNotice(null);
                      try {
                        const pct = Number(
                          policyThresholdInput !== ''
                            ? policyThresholdInput
                            : activeFacility.limitedThresholdPct ?? DEFAULT_LIMITED_THRESHOLD_PCT
                        );
                        const mins = Number(
                          policyFreshnessInput !== ''
                            ? policyFreshnessInput
                            : activeFacility.freshnessThresholdMin ?? DEFAULT_FRESHNESS_LIMIT_MIN
                        );
                        await onUpdateFacilityPolicy({
                          facilityId: activeFacility.id,
                          limitedThresholdPct: pct,
                          freshnessThresholdMin: mins,
                        });
                        setNotice({
                          type: 'success',
                          text: `Updated availability policy (${pct}% LIMITED threshold, ${mins}m freshness) for ${activeFacility.name}.`,
                        });
                      } catch (err) {
                        setNotice({
                          type: 'error',
                          text: err instanceof Error ? err.message : 'Policy update failed.',
                        });
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold rounded-lg disabled:opacity-40"
                  >
                    Save Policy
                  </button>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs text-slate-600 flex items-start gap-2">
                  <Camera className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
                  <span>
                    External sensor / CCTV / webhook hardware is not connected in browser runtime; demo facility feeds remain labeled as simulated demo telemetry.
                  </span>
                </div>
              </>
                );
              })()
            ) : (
              <p className="text-sm text-slate-500">Select or register a facility to manage live occupancy.</p>
            )}
          </div>
        </div>
      )}

      {tab === 'register' && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="border-b border-slate-200 pb-4">
            <h3 className="text-lg font-bold text-slate-900">Register Parking Facility for Verification</h3>
            <p className="text-xs text-slate-600 mt-1">
              Submitted facilities enter the Authority Verification Queue. Owners cannot self-approve facilities.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div className="md:col-span-2">
              <label className="block font-medium text-slate-700 mb-1">Facility Name *</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Dharampeth Plaza Authorized Plot"
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Parking Category *</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as ParkingCategory)}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
              >
                {(Object.keys(CATEGORY_LABELS) as ParkingCategory[]).map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABELS[c]}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-2">
              <label className="block font-medium text-slate-700 mb-1">Full Address *</label>
              <input
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Plot / Road / Landmark, Nagpur"
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Area / Locality</label>
              <input
                type="text"
                value={area}
                onChange={(e) => setArea(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">Road Name</label>
              <input
                type="text"
                value={roadName}
                onChange={(e) => setRoadName(e.target.value)}
                placeholder="e.g. North Ambazari Road"
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Road Side (if roadside/lane)</label>
              <input
                type="text"
                value={roadSide}
                onChange={(e) => setRoadSide(e.target.value)}
                placeholder="e.g. Eastbound Curb"
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Operator Contact Phone</label>
              <input
                type="text"
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">Center GPS (Lat, Lng)</label>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={lat}
                  onChange={(e) => setLat(e.target.value)}
                  className="px-2.5 py-2 border border-slate-200 rounded-lg font-mono"
                />
                <input
                  type="text"
                  value={lng}
                  onChange={(e) => setLng(e.target.value)}
                  className="px-2.5 py-2 border border-slate-200 rounded-lg font-mono"
                />
              </div>
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Exact Entrance Gate (Lat, Lng)</label>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={entranceLat}
                  onChange={(e) => setEntranceLat(e.target.value)}
                  className="px-2.5 py-2 border border-slate-200 rounded-lg font-mono"
                />
                <input
                  type="text"
                  value={entranceLng}
                  onChange={(e) => setEntranceLng(e.target.value)}
                  className="px-2.5 py-2 border border-slate-200 rounded-lg font-mono"
                />
              </div>
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Operating Hours</label>
              <input
                type="text"
                value={operatingHours}
                onChange={(e) => setOperatingHours(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">Capacity: Two-Wheeler / Car / Other</label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="number"
                  min={0}
                  value={capTwoWheeler}
                  onChange={(e) => setCapTwoWheeler(e.target.value)}
                  className="px-2 py-2 border border-slate-200 rounded-lg tabular-nums"
                  title="Two-wheeler bays"
                  placeholder="2W bays"
                />
                <input
                  type="number"
                  min={0}
                  value={capCar}
                  onChange={(e) => setCapCar(e.target.value)}
                  className="px-2 py-2 border border-slate-200 rounded-lg tabular-nums"
                  title="Car bays"
                  placeholder="Car bays"
                />
                <input
                  type="number"
                  min={0}
                  value={capOther}
                  onChange={(e) => setCapOther(e.target.value)}
                  className="px-2 py-2 border border-slate-200 rounded-lg tabular-nums"
                  title="Other bays"
                  placeholder="Other bays"
                />
              </div>
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">Tariff INR/hr (Car / 2-Wheeler)</label>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  min={0}
                  value={hourlyRateInr}
                  onChange={(e) => setHourlyRateInr(e.target.value)}
                  className="px-2.5 py-2 border border-slate-200 rounded-lg tabular-nums"
                />
                <input
                  type="number"
                  min={0}
                  value={twoWheelerRateInr}
                  onChange={(e) => setTwoWheelerRateInr(e.target.value)}
                  className="px-2.5 py-2 border border-slate-200 rounded-lg tabular-nums"
                />
              </div>
            </div>

            <div className="flex flex-col justify-center gap-2">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={covered}
                  onChange={(e) => setCovered(e.target.checked)}
                  className="accent-emerald-600"
                />
                Covered Parking
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={reservationSupported}
                  onChange={(e) => setReservationSupported(e.target.checked)}
                  className="accent-emerald-600"
                />
                Enable QR Reservations
              </label>
            </div>

            <div className="md:col-span-3 grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Amenities (comma separated)</label>
                <input
                  type="text"
                  value={amenitiesText}
                  onChange={(e) => setAmenitiesText(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Entry / Exit Restrictions</label>
                <input
                  type="text"
                  value={entryExitRestrictions}
                  onChange={(e) => setEntryExitRestrictions(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Permission Documents</label>
                <input
                  type="text"
                  value={docNamesText}
                  onChange={(e) => setDocNamesText(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              disabled={busy}
              onClick={() => handleRegister(false)}
              className="px-4 py-2 text-xs font-semibold border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50"
            >
              Save as Draft
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => handleRegister(true)}
              className="px-5 py-2 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg"
            >
              Submit for Authority Approval
            </button>
          </div>
        </div>
      )}

      {tab === 'qr_gate' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2">
              <QrCode className="w-5 h-5 text-emerald-600" />
              <h3 className="text-base font-bold text-slate-900">Single-Use QR Gate Validator</h3>
            </div>
            <p className="text-xs text-slate-600">
              Enter the driver&apos;s QR pass token (e.g. SL-XXXX...) to verify arrival window and mark single-use check-in. Re-scanning a used, cancelled, or expired token is automatically blocked.
            </p>
            <form onSubmit={handleQrValidate} className="space-y-3">
              <input
                type="text"
                value={qrInput}
                onChange={(e) => setQrInput(e.target.value)}
                placeholder="SL-XXXXXXXXXXXX"
                className="w-full px-3 py-2.5 text-sm font-mono uppercase border border-slate-200 rounded-lg"
              />
              <button
                type="submit"
                disabled={busy || !qrInput.trim()}
                className="w-full px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg disabled:opacity-40"
              >
                {busy ? 'Validating...' : 'Validate & Check In Pass'}
              </button>
            </form>
          </div>

          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h3 className="text-base font-bold text-slate-900">Facility Reservations Queue</h3>
            {reservations.length === 0 ? (
              <p className="text-xs text-slate-500">No reservations received for your facilities yet.</p>
            ) : (
              <div className="divide-y divide-slate-200">
                {reservations.map((r) => (
                  <div key={r.id} className="py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="font-semibold text-slate-900">
                        {r.vehiclePlate} · <span className="font-mono">{r.qrToken}</span>
                      </div>
                      <div className="text-slate-500">
                        {r.facilityName} · Driver: {r.driverName || r.driverId}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded border border-slate-200 bg-slate-50 font-semibold uppercase">
                        {r.status}
                      </span>
                      {r.status === 'confirmed' && (
                        <button
                          type="button"
                          onClick={() => setQrInput(r.qrToken)}
                          className="text-emerald-700 font-semibold hover:underline"
                        >
                          Load Token
                        </button>
                      )}
                      {r.status === 'checked_in' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            setNotice(null);
                            try {
                              const out = await onCheckoutReservation(r);
                              setNotice({
                                type: 'success',
                                text: `Checked out ${r.vehiclePlate}: occupied ${out.previousCount} -> ${out.newCount}.`,
                              });
                            } catch (err) {
                              setNotice({
                                type: 'error',
                                text: err instanceof Error ? err.message : 'Checkout failed.',
                              });
                            } finally {
                              setBusy(false);
                            }
                          }}
                          className="px-2.5 py-1 bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-md disabled:opacity-40"
                        >
                          Check Out
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'cv_sim' && (
        <div className="space-y-4">
          {!activeFacility ? (
            <div className="bg-white border border-slate-200 rounded-xl p-6 text-xs text-slate-600">
              Select or register a facility first to inspect the CV / Sensor detection adapter.
            </div>
          ) : (
            <CvOccupancyPanel
              facility={activeFacility}
              onApplyCount={async (newOccupiedCount, note) => {
                await onUpdateOccupancy({
                  facilityId: activeFacility.id,
                  mode: 'exact',
                  exactCount: newOccupiedCount,
                  source: 'owner_manual',
                  note,
                });
              }}
            />
          )}
        </div>
      )}

      {tab === 'reports' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-bold text-slate-900">Community Reports for Assigned Facilities</h3>
            <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-600">
              Read-only · Authority resolves
            </span>
          </div>
          {assignedReports.length === 0 ? (
            <p className="text-xs text-slate-500">No community reports assigned to your facilities.</p>
          ) : (
            <div className="divide-y divide-slate-200">
              {assignedReports.map((c) => (
                <div key={c.id} className="py-3 text-xs space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      {c.facilityName || c.facilityId} · {c.category.replace(/_/g, ' ')}
                    </span>
                    <span className="uppercase font-semibold px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-[11px]">
                      {c.status.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <p className="text-slate-700">{c.description}</p>
                  {c.resolutionNote && (
                    <p className="text-[11px] text-emerald-800">Authority note: {c.resolutionNote}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'logs' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h3 className="text-base font-bold text-slate-900">Occupancy Change Audit Trail</h3>
          {occupancyLogs.length === 0 ? (
            <p className="text-xs text-slate-500">No occupancy adjustments logged yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Time</th>
                    <th className="py-2 pr-3">Facility</th>
                    <th className="py-2 pr-3">Change</th>
                    <th className="py-2 pr-3">Source</th>
                    <th className="py-2">Actor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {occupancyLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="py-2 pr-3 tabular-nums text-slate-500">
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                      <td className="py-2 pr-3 font-medium text-slate-900">{log.facilityName || log.facilityId}</td>
                      <td className="py-2 pr-3 font-mono tabular-nums">
                        {log.previousCount} &rarr; {log.newCount}
                      </td>
                      <td className="py-2 pr-3">{log.source}</td>
                      <td className="py-2 text-slate-600">{log.actorName || log.actorUid}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
