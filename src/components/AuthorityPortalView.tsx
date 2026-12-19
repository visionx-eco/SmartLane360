import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Database,
  Lock,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Users,
} from 'lucide-react';
import {
  AuditLog,
  Complaint,
  DataSourceMode,
  OccupancyLog,
  ParkingFacility,
  Reservation,
  RestrictedSegment,
  SchedulerLease,
  UserProfile,
  VerificationRecord,
} from '../types/smartlane';
import {
  CATEGORY_LABELS,
  computeAvailabilityState,
  DEFAULT_FRESHNESS_LIMIT_MIN,
  DEFAULT_LIMITED_THRESHOLD_PCT,
  formatMinutesAgo,
  getSourceClassification,
  isApprovalExpired,
} from '../lib/availabilityEngine';
import { analyzeParkingToTrafficHotspots } from '../lib/trafficIntelligenceEngine';
import type { RefreshDemoTelemetryResult, SeedNetworkResult } from '../lib/smartlaneApi';
import { ParkingHeatmapMap } from './ParkingHeatmapMap';
import { AuthorityAiAssistant } from './AuthorityAiAssistant';

interface AuthorityPortalViewProps {
  userProfile: UserProfile | null;
  facilities: ParkingFacility[];
  verificationRecords: VerificationRecord[];
  restrictedSegments: RestrictedSegment[];
  complaints: Complaint[];
  auditLogs: AuditLog[];
  managedUsers: UserProfile[];
  dataMode: DataSourceMode;
  freshnessLimitMin: number;
  defaultLimitedThresholdPct: number;
  uiClockMs: number;
  schedulerLease: SchedulerLease | null;
  onSeedDemoNetwork: () => Promise<SeedNetworkResult>;
  onRefreshDemoTelemetry?: () => Promise<RefreshDemoTelemetryResult>;
  onAssignUserRole: (targetUid: string, nextRole: 'driver' | 'owner') => Promise<void>;
  onSetDemoFacilityAccess: (targetOperatorUid: string, grantAccess: boolean) => Promise<number>;
  onUpdateFacilityPolicy?: (params: {
    facilityId: string;
    limitedThresholdPct: number;
    freshnessThresholdMin: number;
  }) => Promise<void>;
  onVerifyFacility: (params: {
    facility: ParkingFacility;
    decision: 'approved' | 'rejected' | 'requested_docs' | 'suspended' | 'revoked';
    reason: string;
    approvalRef?: string;
    validUntil?: string;
  }) => Promise<void>;
  onCreateRestrictedSegment: (params: {
    roadName: string;
    restrictionType: RestrictedSegment['restrictionType'];
    reason: string;
    coordinates: Array<{ lat: number; lng: number }>;
  }) => Promise<void>;
  onResolveComplaint: (complaintId: string, status: 'investigating' | 'resolved', note: string) => Promise<void>;
  occupancyLogs?: OccupancyLog[];
  reservations?: Reservation[];
  onReviewComplaint?: (params: {
    complaintId: string;
    status: 'under_review' | 'investigating' | 'verified' | 'resolved' | 'rejected';
    resolutionNote: string;
    actionTaken?: string;
  }) => Promise<void>;
}

export const AuthorityPortalView: React.FC<AuthorityPortalViewProps> = ({
  userProfile,
  facilities,
  verificationRecords,
  restrictedSegments,
  complaints,
  auditLogs,
  managedUsers,
  dataMode,
  freshnessLimitMin,
  defaultLimitedThresholdPct,
  uiClockMs,
  schedulerLease,
  onSeedDemoNetwork,
  onRefreshDemoTelemetry,
  onAssignUserRole,
  onSetDemoFacilityAccess,
  onUpdateFacilityPolicy,
  onVerifyFacility,
  onCreateRestrictedSegment,
  onResolveComplaint,
  occupancyLogs = [],
  reservations = [],
  onReviewComplaint,
}) => {
  const [tab, setTab] = useState<'verification' | 'heatmap' | 'assistant' | 'restricted' | 'complaints' | 'users' | 'audit'>('verification');
  const [selectedId, setSelectedId] = useState<string>('');
  const [reason, setReason] = useState('');
  const [approvalRef, setApprovalRef] = useState('DEMO-NMC-2027-001');
  const [validUntil, setValidUntil] = useState('2028-03-31');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [policyThresholdInput, setPolicyThresholdInput] = useState<number>(DEFAULT_LIMITED_THRESHOLD_PCT);
  const [policyFreshnessInput, setPolicyFreshnessInput] = useState<number>(DEFAULT_FRESHNESS_LIMIT_MIN);

  // Restricted segment form
  const [roadName, setRoadName] = useState('');
  const [restrictionType, setRestrictionType] = useState<RestrictedSegment['restrictionType']>('no_parking');
  const [restReason, setRestReason] = useState('');
  const [startLat, setStartLat] = useState('21.1440');
  const [startLng, setStartLng] = useState('79.0805');
  const [endLat, setEndLat] = useState('21.1445');
  const [endLng, setEndLng] = useState('79.0815');

  const [resolutionNotes, setResolutionNotes] = useState<Record<string, string>>({});
  const [actionTakenNotes, setActionTakenNotes] = useState<Record<string, string>>({});
  const [reportStatusFilter, setReportStatusFilter] = useState<string>('all');
  const [reportCategoryFilter, setReportCategoryFilter] = useState<string>('all');

  const expiringAlerts = useMemo(() => {
    const thirtyDaysMs = uiClockMs + 30 * 86_400_000;
    return facilities
      .filter((f) => f.legalStatus === 'approved' && f.approvalValidUntil)
      .map((f) => {
        const expired = isApprovalExpired(f.approvalValidUntil, uiClockMs);
        const parsed = /^\d{4}-\d{2}-\d{2}$/.test((f.approvalValidUntil || '').trim())
          ? Date.parse(`${f.approvalValidUntil!.trim()}T23:59:59Z`)
          : Date.parse(f.approvalValidUntil || '');
        const expiringSoon = !expired && Number.isFinite(parsed) && parsed <= thirtyDaysMs;
        return { facility: f, expired, expiringSoon };
      })
      .filter((x) => x.expired || x.expiringSoon);
  }, [facilities, uiClockMs]);

  const trafficHotspots = useMemo(
    () =>
      analyzeParkingToTrafficHotspots({
        facilities,
        restrictedSegments,
        complaints,
        nowMs: uiClockMs,
      }),
    [facilities, restrictedSegments, complaints, uiClockMs]
  );

  const filteredComplaints = useMemo(() => {
    return complaints.filter((c) => {
      if (reportStatusFilter !== 'all' && c.status !== reportStatusFilter) return false;
      if (reportCategoryFilter !== 'all' && c.category !== reportCategoryFilter) return false;
      return true;
    });
  }, [complaints, reportStatusFilter, reportCategoryFilter]);

  const stats = useMemo(() => {
    const approvedList = facilities.filter((f) => f.legalStatus === 'approved');
    const openApproved = approvedList.filter((f) => !f.isClosed);
    const closedApproved = approvedList.filter((f) => f.isClosed);
    const approved = approvedList.length;
    const pending = facilities.filter((f) => f.legalStatus === 'submitted' || f.legalStatus === 'under_review').length;
    const rejected = facilities.filter((f) => f.legalStatus === 'rejected').length;
    const suspended = facilities.filter((f) => f.legalStatus === 'suspended').length;
    const openCap = openApproved.reduce((s, f) => s + f.totalCapacity, 0);
    const closedCap = closedApproved.reduce((s, f) => s + f.totalCapacity, 0);
    const totalCap = openCap + closedCap;
    const totalOcc = openApproved.reduce(
      (s, f) => s + Math.min(Math.max(0, f.occupiedSpaces), f.totalCapacity),
      0
    );
    const available = Math.max(0, openCap - totalOcc);
    return { approved, pending, rejected, suspended, openCap, closedCap, totalCap, totalOcc, available };
  }, [facilities]);

  if (!userProfile || userProfile.role !== 'authority') {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-4">
        <Lock className="w-8 h-8 text-rose-700 mx-auto" />
        <h2 className="text-xl font-bold text-slate-900">Authority Access Required</h2>
        <p className="text-sm text-slate-600 max-w-lg mx-auto">
          This governance portal is restricted to verified Authority Administrator accounts. Database security rules enforce server-side role checks so drivers and facility owners cannot self-approve facilities or alter verification records.
        </p>
      </div>
    );
  }

  const selectedFacility = facilities.find((f) => f.id === selectedId) || facilities[0] || null;
  const selectedAvail = selectedFacility
    ? computeAvailabilityState(selectedFacility, freshnessLimitMin, uiClockMs, defaultLimitedThresholdPct)
    : null;
  const selectedSourceInfo = selectedFacility
    ? getSourceClassification(selectedFacility.availabilitySource, selectedFacility.isDemo)
    : null;

  const selectFacilityForInspect = (fac: ParkingFacility) => {
    setSelectedId(fac.id);
    setPolicyThresholdInput(fac.limitedThresholdPct ?? defaultLimitedThresholdPct);
    setPolicyFreshnessInput(fac.freshnessThresholdMin ?? freshnessLimitMin);
  };

  const handleDecision = async (decision: 'approved' | 'rejected' | 'requested_docs' | 'suspended' | 'revoked') => {
    if (!selectedFacility) return;
    if (reason.trim().length < 4) {
      setNotice({ type: 'error', text: 'Enter an official verification reason (min 4 characters) before recording decision.' });
      return;
    }
    if (decision === 'approved') {
      const ref = approvalRef.trim();
      if (ref.length < 6 || ref.endsWith('-')) {
        setNotice({
          type: 'error',
          text: 'Enter a complete Approval Reference (e.g. DEMO-NMC-2027-001) before approving.',
        });
        return;
      }
      const validMs = Date.parse(`${validUntil}T23:59:59Z`);
      if (!Number.isFinite(validMs) || validMs <= Date.now()) {
        setNotice({
          type: 'error',
          text: 'Approval Valid Until date must be in the future.',
        });
        return;
      }
    }
    setBusy(true);
    setNotice(null);
    try {
      await onVerifyFacility({
        facility: selectedFacility,
        decision,
        reason: reason.trim(),
        approvalRef: decision === 'approved' ? approvalRef.trim() : undefined,
        validUntil: decision === 'approved' ? validUntil : undefined,
      });
      setReason('');
      setNotice({
        type: 'success',
        text: `Recorded immutable ${decision.toUpperCase()} decision for ${selectedFacility.name}.`,
      });
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Verification decision failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleSeed = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await onSeedDemoNetwork();
      setNotice({
        type: 'success',
        text:
          res.addedFacilities === 0 && res.addedSegments === 0 && res.addedVerifications === 0
            ? `All ${res.skippedFacilities} Nagpur demonstration facilities already exist in Firestore. Existing records and operational counts were preserved untouched.`
            : `Initialized ${res.addedFacilities} missing demo facilities, ${res.addedSegments} restricted zones, and ${res.addedVerifications} verification records (${res.skippedFacilities} existing records preserved).`,
      });
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Failed to initialize demo network.' });
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshDemo = async () => {
    if (!onRefreshDemoTelemetry) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await onRefreshDemoTelemetry();
      if (res.errors && res.errors.length > 0) {
        setNotice({
          type: 'error',
          text: `Refreshed ${res.refreshedCount} demo facility(ies), skipped ${res.skippedCount}, FAILED ${res.errors.length}: ${res.errors[0]}`,
        });
      } else {
        setNotice({
          type: 'success',
          text:
            res.refreshedCount > 0
              ? `Refreshed SIMULATED DEMO AVAILABILITY for ${res.refreshedCount} active demo facility(ies). Skipped ${res.skippedCount} (real operator sites, closed/pending lots, and intentionally stale UNKNOWN lot).`
              : `No eligible active demo facilities required refresh (${res.skippedCount} skipped).`,
        });
      }
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to refresh simulated demo telemetry.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAddRestricted = async (e: React.FormEvent) => {
    e.preventDefault();
    if (roadName.trim().length < 3 || restReason.trim().length < 4) return;
    setBusy(true);
    try {
      await onCreateRestrictedSegment({
        roadName: roadName.trim(),
        restrictionType,
        reason: restReason.trim(),
        coordinates: [
          { lat: Number(startLat) || 21.144, lng: Number(startLng) || 79.08 },
          { lat: Number(endLat) || 21.145, lng: Number(endLng) || 79.081 },
        ],
      });
      setRoadName('');
      setRestReason('');
      setNotice({ type: 'success', text: 'Added restricted road segment to live exclusion layer.' });
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Failed to add restricted segment.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Authority Header */}
      <div className="bg-slate-950 text-white rounded-2xl p-6 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <p className="text-xs text-emerald-400 font-medium">
              Authority Governance Portal ·{' '}
              {dataMode === 'uninitialized_preview'
                ? 'Preview Mode (DB Not Initialized)'
                : 'Live Firestore Governance'}
            </p>
            <h2 className="text-2xl font-bold mt-0.5">Facility Verification & Curb Governance</h2>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleSeed}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 self-start md:self-auto"
          >
            <Database className="w-4 h-4" />
            Initialize Missing Demo Data (Safe)
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 border-t border-slate-800 pt-4 text-xs">
          <div>
            <span className="text-slate-400 block">Total Sites</span>
            <span className="text-xl font-bold tabular-nums">{facilities.length}</span>
          </div>
          <div>
            <span className="text-slate-400 block">Approved</span>
            <span className="text-xl font-bold text-emerald-400 tabular-nums">{stats.approved}</span>
          </div>
          <div>
            <span className="text-slate-400 block">Pending Review</span>
            <span className="text-xl font-bold text-amber-400 tabular-nums">{stats.pending}</span>
          </div>
          <div>
            <span className="text-slate-400 block">Rejected</span>
            <span className="text-xl font-bold text-rose-400 tabular-nums">{stats.rejected}</span>
          </div>
          <div>
            <span className="text-slate-400 block">Suspended</span>
            <span className="text-xl font-bold text-slate-300 tabular-nums">{stats.suspended}</span>
          </div>
          <div>
            <span className="text-slate-400 block">Open Occ / Cap ({stats.available} free)</span>
            <span className="text-xl font-bold tabular-nums">
              {stats.totalOcc}/{stats.openCap}
            </span>
            <span className="text-[11px] text-slate-400 block tabular-nums">
              {stats.closedCap > 0 ? `+${stats.closedCap} closed (${stats.totalCap} total)` : `${stats.totalCap} total`}
            </span>
          </div>
        </div>

        {/* 120s Lease-Locked Availability Coordinator Status */}
        <div className="border-t border-slate-800 pt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-300">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 font-mono text-[11px] text-emerald-400">
              120s AVAILABILITY COORDINATOR
            </span>
            {schedulerLease ? (
              <span>
                Cycle #{schedulerLease.cycleNumber} · Status:{' '}
                <strong className="uppercase text-white">{schedulerLease.status}</strong> · Holder:{' '}
                <span className="uppercase">{schedulerLease.holderRole}</span> ({schedulerLease.scope.replace(/_/g, ' ')})
              </span>
            ) : (
              <span>
                Lease standby — first authenticated Authority/Operator cycle acquires <code className="font-mono">systemLocks/availabilityScheduler</code>.
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {schedulerLease && (
              <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                Evaluated {schedulerLease.lastEvaluatedCount} · Persisted changes {schedulerLease.lastUpdatedCount}
                {schedulerLease.lastCompletedAtMs
                  ? ` · Last sync ${new Date(schedulerLease.lastCompletedAtMs).toLocaleTimeString()}`
                  : ''}
                {schedulerLease.lastError ? ` · Error: ${schedulerLease.lastError}` : ''}
              </div>
            )}
            {onRefreshDemoTelemetry && dataMode !== 'uninitialized_preview' && (
              <button
                type="button"
                disabled={busy}
                onClick={handleRefreshDemo}
                title="Refreshes only approved, non-closed isDemo facilities. Leaves real operator data and the intentionally stale UNKNOWN lot untouched."
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] font-semibold text-emerald-300 disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${busy ? 'animate-spin' : ''}`} />
                Refresh Demo Telemetry
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Approval Expiry Alert Banner */}
      {expiringAlerts.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
          <div>
            <strong>Approval Validity Alert:</strong>{' '}
            {expiringAlerts.length} approved facility(ies) are expired or expiring within 30 days (
            {expiringAlerts.slice(0, 3).map((x) => `${x.facility.name}${x.expired ? ' [EXPIRED]' : ''}`).join(', ')}
            ).
          </div>
          <span className="font-mono text-[11px]">Expired sites auto-hidden from Drivers</span>
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit max-w-full">
        {[
          { id: 'verification', label: `Facility Verification (${facilities.length})` },
          { id: 'heatmap', label: `Digital Twin & Hotspots (${trafficHotspots.length})` },
          { id: 'assistant', label: 'AI Assistant' },
          { id: 'restricted', label: `Restricted Roads (${restrictedSegments.length})` },
          { id: 'complaints', label: `Community Reports (${complaints.length})` },
          { id: 'users', label: `User Roles (${managedUsers.length})` },
          { id: 'audit', label: `Audit & Decisions (${verificationRecords.length})` },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id as typeof tab)}
            className={`px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
              tab === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {t.label}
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

      {tab === 'verification' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-2.5 max-h-[600px] overflow-y-auto">
            <h3 className="text-base font-bold text-slate-900 mb-2">Submitted & Active Facilities</h3>
            {facilities.map((f) => {
              const fAvail = computeAvailabilityState(f, freshnessLimitMin, uiClockMs, defaultLimitedThresholdPct);
              const differs = Boolean(f.evaluatedStatus && f.evaluatedStatus !== fAvail.state);
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => selectFacilityForInspect(f)}
                  className={`w-full text-left p-3.5 rounded-xl border transition-colors ${
                    selectedFacility?.id === f.id
                      ? 'border-emerald-600 bg-emerald-50/40'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-900 truncate">{f.name}</span>
                    <span
                      className={`px-2 py-0.5 text-[11px] font-semibold uppercase rounded border shrink-0 ${
                        f.legalStatus === 'approved'
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : f.legalStatus === 'rejected' || f.legalStatus === 'suspended'
                          ? 'bg-rose-50 text-rose-800 border-rose-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      {f.legalStatus}
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 mt-1 flex items-center justify-between gap-2">
                    <span className="truncate">
                      {CATEGORY_LABELS[f.category]} · Cap {f.totalCapacity}
                    </span>
                    <span className="font-mono text-[11px] text-slate-700 shrink-0">
                      {fAvail.state}
                      {differs ? ` (DB: ${f.evaluatedStatus})` : ''}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            {selectedFacility && selectedAvail && selectedSourceInfo ? (
              <>
                <div className="border-b border-slate-200 pb-4">
                  <div className="text-xs text-slate-500">
                    {CATEGORY_LABELS[selectedFacility.category]} · Owner: {selectedFacility.ownerName || selectedFacility.ownerId}
                  </div>
                  <h3 className="text-lg font-bold text-slate-900 mt-0.5">{selectedFacility.name}</h3>
                  <p className="text-xs text-slate-600 mt-1">{selectedFacility.address}</p>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <div>
                    <span className="text-slate-500 block">Legal Status</span>
                    <span className="font-bold uppercase text-slate-900">{selectedFacility.legalStatus}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Live / Persisted Status</span>
                    <span className="font-bold text-slate-900">
                      {selectedAvail.state}
                      {selectedFacility.evaluatedStatus && selectedFacility.evaluatedStatus !== selectedAvail.state
                        ? ` (DB: ${selectedFacility.evaluatedStatus})`
                        : ''}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Occupancy / Cap</span>
                    <span className="font-bold text-slate-900 tabular-nums">
                      {selectedFacility.occupiedSpaces}/{selectedFacility.totalCapacity} ({selectedAvail.availableSpaces} free)
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Feed Origin</span>
                    <span className="font-semibold text-slate-900">{selectedSourceInfo.badgeLabel}</span>
                  </div>
                </div>

                <div className="text-xs bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-slate-700">
                    <span>
                      <strong>Verified Source Update:</strong> {formatMinutesAgo(selectedAvail.minutesSinceUpdate)}{' '}
                      ({selectedAvail.verifiedAtMs > 0 ? new Date(selectedAvail.verifiedAtMs).toLocaleTimeString() : 'Missing'})
                    </span>
                    <span>
                      <strong>Last Scheduled Eval:</strong>{' '}
                      {selectedFacility.lastEvaluatedAt
                        ? `${new Date(selectedFacility.lastEvaluatedAt).toLocaleTimeString()} (${selectedFacility.lastEvaluationOrigin || 'persisted'})`
                        : 'Pending first cycle'}
                    </span>
                  </div>
                  <div className="text-slate-600">
                    <strong>Status Reason:</strong> {selectedAvail.statusReason} · Entrance GPS:{' '}
                    <span className="font-mono">
                      {selectedFacility.entranceLat.toFixed(4)}, {selectedFacility.entranceLng.toFixed(4)}
                    </span>
                  </div>
                </div>

                <div className="text-xs text-slate-700 space-y-1.5">
                  <div>
                    <strong>Permission Documents:</strong>{' '}
                    {selectedFacility.documentNames?.join(', ') || 'None uploaded'}
                  </div>
                  <div>
                    <strong>Entry / Exit Restrictions:</strong>{' '}
                    {selectedFacility.entryExitRestrictions || 'None specified'}
                  </div>
                  <div>
                    <strong>Vehicle Classes:</strong>{' '}
                    {selectedFacility.vehicleRestrictions?.join(', ') || 'All standard'}
                  </div>
                </div>

                {onUpdateFacilityPolicy && dataMode !== 'uninitialized_preview' && (
                  <div className="border-t border-slate-200 pt-3 flex flex-wrap items-end gap-3 text-xs">
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">LIMITED Threshold (%)</label>
                      <input
                        type="number"
                        min={1}
                        max={50}
                        value={policyThresholdInput}
                        onChange={(e) => setPolicyThresholdInput(Number(e.target.value) || 10)}
                        className="w-28 px-2.5 py-1.5 border border-slate-200 rounded-lg tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Freshness Limit (min)</label>
                      <input
                        type="number"
                        min={1}
                        max={120}
                        value={policyFreshnessInput}
                        onChange={(e) => setPolicyFreshnessInput(Number(e.target.value) || 15)}
                        className="w-28 px-2.5 py-1.5 border border-slate-200 rounded-lg tabular-nums"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        setNotice(null);
                        try {
                          await onUpdateFacilityPolicy({
                            facilityId: selectedFacility.id,
                            limitedThresholdPct: policyThresholdInput,
                            freshnessThresholdMin: policyFreshnessInput,
                          });
                          setNotice({
                            type: 'success',
                            text: `Saved availability thresholds for ${selectedFacility.name}.`,
                          });
                        } catch (err) {
                          setNotice({
                            type: 'error',
                            text: err instanceof Error ? err.message : 'Failed to update facility thresholds.',
                          });
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white font-semibold rounded-lg"
                    >
                      Save Threshold Policy
                    </button>
                  </div>
                )}

                <div className="border-t border-slate-200 pt-4 space-y-3 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Approval Reference</label>
                      <input
                        type="text"
                        value={approvalRef}
                        onChange={(e) => setApprovalRef(e.target.value)}
                        className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Approval Valid Until</label>
                      <input
                        type="date"
                        value={validUntil}
                        onChange={(e) => setValidUntil(e.target.value)}
                        className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Official Decision Reason *</label>
                    <textarea
                      rows={2}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="Inspect sightline, fire clearance, and permit validity..."
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDecision('approved')}
                      className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold rounded-lg"
                    >
                      <ShieldCheck className="w-4 h-4" /> Approve
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDecision('requested_docs')}
                      className="px-3.5 py-2 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 font-semibold rounded-lg"
                    >
                      Request Docs
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDecision('rejected')}
                      className="px-3.5 py-2 bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 font-semibold rounded-lg"
                    >
                      Reject
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDecision('suspended')}
                      className="inline-flex items-center gap-1 px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-lg"
                    >
                      <ShieldOff className="w-3.5 h-3.5" /> Suspend / Revoke
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <p className="text-sm text-slate-500">No facilities found.</p>
            )}
          </div>
        </div>
      )}

      {tab === 'restricted' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form onSubmit={handleAddRestricted} className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
            <h3 className="text-base font-bold text-slate-900">Define Restricted Road Segment</h3>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Road / Junction Name</label>
              <input
                type="text"
                required
                value={roadName}
                onChange={(e) => setRoadName(e.target.value)}
                placeholder="e.g. Zero Mile Signal Approach"
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Restriction Category</label>
              <select
                value={restrictionType}
                onChange={(e) => setRestrictionType(e.target.value as RestrictedSegment['restrictionType'])}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg bg-white text-sm"
              >
                <option value="no_parking">No-Parking Zone</option>
                <option value="bus_stop">Bus Stop Bay</option>
                <option value="fire_access">Fire & Emergency Corridor</option>
                <option value="pedestrian_crossing">Pedestrian Crossing</option>
                <option value="footpath">Footpath / Sidewalk</option>
                <option value="intersection">Restricted Intersection</option>
                <option value="unauthorized_shoulder">Unauthorized Road Shoulder</option>
              </select>
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Reason</label>
              <input
                type="text"
                required
                value={restReason}
                onChange={(e) => setRestReason(e.target.value)}
                placeholder="Blocking signal sightline and transit lane"
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={startLat}
                onChange={(e) => setStartLat(e.target.value)}
                className="px-2 py-2 border border-slate-200 rounded-lg font-mono"
                placeholder="Start Lat"
              />
              <input
                type="text"
                value={startLng}
                onChange={(e) => setStartLng(e.target.value)}
                className="px-2 py-2 border border-slate-200 rounded-lg font-mono"
                placeholder="Start Lng"
              />
              <input
                type="text"
                value={endLat}
                onChange={(e) => setEndLat(e.target.value)}
                className="px-2 py-2 border border-slate-200 rounded-lg font-mono"
                placeholder="End Lat"
              />
              <input
                type="text"
                value={endLng}
                onChange={(e) => setEndLng(e.target.value)}
                className="px-2 py-2 border border-slate-200 rounded-lg font-mono"
                placeholder="End Lng"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full px-4 py-2.5 bg-rose-700 hover:bg-rose-600 text-white font-semibold rounded-lg"
            >
              Publish Restricted Segment
            </button>
          </form>

          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h3 className="text-base font-bold text-slate-900">Active Restricted Zones</h3>
            <div className="divide-y divide-slate-200">
              {restrictedSegments.map((s) => (
                <div key={s.id} className="py-3 text-xs">
                  <div className="font-semibold text-slate-900">
                    {s.roadName} · <span className="text-rose-700 uppercase">{s.restrictionType.replace(/_/g, ' ')}</span>
                  </div>
                  <div className="text-slate-600 mt-0.5">{s.reason}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'heatmap' && (
        <div className="space-y-5">
          <ParkingHeatmapMap
            facilities={facilities}
            restrictedSegments={restrictedSegments}
            complaints={complaints}
            occupancyLogs={occupancyLogs}
            reservations={reservations}
            title="Authority Network Digital Twin & Congestion Heatmap"
          />

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-bold text-slate-900">Parking-to-Traffic Risk Hotspots</h3>
              <span className="text-[11px] text-slate-500">
                Parking occupancy alone does not prove live traffic congestion
              </span>
            </div>
            {trafficHotspots.length === 0 ? (
              <p className="text-xs text-slate-500">No elevated parking-to-road risk hotspots detected right now.</p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {trafficHotspots.map((hs) => (
                  <div key={hs.id} className="border border-slate-200 rounded-xl p-3.5 text-xs space-y-1.5 bg-slate-50">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">{hs.areaLabel}</span>
                      <div className="flex items-center gap-1.5">
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-white border border-slate-200 text-slate-700">
                          {hs.labelKind}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                            hs.severity === 'critical'
                              ? 'bg-rose-100 text-rose-800'
                              : hs.severity === 'high'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-sky-100 text-sky-800'
                          }`}
                        >
                          {hs.severity}
                        </span>
                      </div>
                    </div>
                    <p className="text-slate-700">{hs.summary}</p>
                    <p className="text-emerald-800 font-medium">Action: {hs.recommendation}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'assistant' && (
        <AuthorityAiAssistant
          facilities={facilities}
          complaints={complaints}
          restrictedSegments={restrictedSegments}
          occupancyLogs={occupancyLogs}
          dataSourceMode={dataMode}
        />
      )}

      {tab === 'complaints' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900">Community Parking Reports</h3>
              <p className="text-xs text-slate-500">
                Driver reports never directly change official availability, approvals, or restricted roads.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                value={reportStatusFilter}
                onChange={(e) => setReportStatusFilter(e.target.value)}
                aria-label="Filter reports by status"
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
              >
                <option value="all">All statuses</option>
                <option value="submitted">Submitted</option>
                <option value="open">Open (legacy)</option>
                <option value="under_review">Under Review</option>
                <option value="investigating">Investigating</option>
                <option value="verified">Verified</option>
                <option value="resolved">Resolved</option>
                <option value="rejected">Rejected</option>
              </select>
              <select
                value={reportCategoryFilter}
                onChange={(e) => setReportCategoryFilter(e.target.value)}
                aria-label="Filter reports by category"
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
              >
                <option value="all">All categories</option>
                <option value="blocked_entrance">Blocked Entrance</option>
                <option value="availability_mismatch">Availability Mismatch</option>
                <option value="unauthorized_parking">Unauthorized Parking</option>
                <option value="road_obstruction">Road Obstruction</option>
                <option value="inaccessible_facility">Inaccessible Facility</option>
                <option value="safety_concern">Safety Concern</option>
                <option value="incorrect_info">Incorrect Info</option>
                <option value="overcharging">Overcharging</option>
              </select>
            </div>
          </div>

          {filteredComplaints.length === 0 ? (
            <p className="text-xs text-slate-500">No community reports match the current filters.</p>
          ) : (
            <div className="divide-y divide-slate-200">
              {filteredComplaints.map((c) => {
                const isClosed = c.status === 'resolved' || c.status === 'rejected';
                const updateReport = async (
                  nextStatus: 'under_review' | 'verified' | 'resolved' | 'rejected'
                ) => {
                  const note = resolutionNotes[c.id] || `Marked ${nextStatus.replace(/_/g, ' ')}`;
                  const action = actionTakenNotes[c.id] || '';
                  try {
                    if (onReviewComplaint) {
                      await onReviewComplaint({
                        complaintId: c.id,
                        status: nextStatus,
                        resolutionNote: note,
                        actionTaken: action,
                      });
                    } else if (nextStatus === 'resolved') {
                      await onResolveComplaint(c.id, 'resolved', note);
                    } else {
                      await onResolveComplaint(c.id, 'investigating', note);
                    }
                    setNotice({ type: 'success', text: `Report updated to ${nextStatus.toUpperCase()}.` });
                  } catch (err) {
                    setNotice({ type: 'error', text: err instanceof Error ? err.message : 'Unable to update report.' });
                  }
                };

                return (
                  <div key={c.id} className="py-4 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">
                        {c.facilityName || c.locationLabel || 'General Network'} · {c.category.replace(/_/g, ' ')}
                      </span>
                      <span className="uppercase font-semibold px-2 py-0.5 rounded bg-slate-100 border border-slate-200">
                        {c.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <p className="text-slate-700">{c.description}</p>
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                      <span>Reporter: {c.reporterName || c.reporterId}</span>
                      {c.locationLabel && <span>Location: {c.locationLabel}</span>}
                      {c.photoStatus === 'storage_unavailable' && (
                        <span className="text-amber-700">Photo requested (upload storage not configured)</span>
                      )}
                      {c.reviewedBy && (
                        <span>
                          Reviewed by {c.reviewedBy}
                          {c.reviewedAt ? ` on ${new Date(c.reviewedAt).toLocaleDateString()}` : ''}
                        </span>
                      )}
                    </div>
                    {(c.resolutionNote || c.actionTaken) && (
                      <div className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-[11px] text-slate-700">
                        {c.resolutionNote && <p><strong>Note:</strong> {c.resolutionNote}</p>}
                        {c.actionTaken && <p><strong>Action Taken:</strong> {c.actionTaken}</p>}
                      </div>
                    )}
                    {!isClosed && (
                      <div className="flex flex-wrap gap-2 pt-1">
                        <input
                          type="text"
                          value={resolutionNotes[c.id] || ''}
                          onChange={(e) => setResolutionNotes((prev) => ({ ...prev, [c.id]: e.target.value }))}
                          placeholder="Review note..."
                          className="flex-1 min-w-[160px] px-3 py-1.5 border border-slate-200 rounded-lg"
                        />
                        <input
                          type="text"
                          value={actionTakenNotes[c.id] || ''}
                          onChange={(e) => setActionTakenNotes((prev) => ({ ...prev, [c.id]: e.target.value }))}
                          placeholder="Action taken (optional)..."
                          className="flex-1 min-w-[160px] px-3 py-1.5 border border-slate-200 rounded-lg"
                        />
                        <button
                          type="button"
                          onClick={() => updateReport('under_review')}
                          className="px-2.5 py-1.5 bg-slate-200 text-slate-900 font-semibold rounded-lg hover:bg-slate-300"
                        >
                          Under Review
                        </button>
                        <button
                          type="button"
                          onClick={() => updateReport('verified')}
                          className="px-2.5 py-1.5 bg-indigo-600 text-white font-semibold rounded-lg hover:bg-indigo-500"
                        >
                          Verify
                        </button>
                        <button
                          type="button"
                          onClick={() => updateReport('resolved')}
                          className="px-2.5 py-1.5 bg-emerald-600 text-white font-semibold rounded-lg hover:bg-emerald-500"
                        >
                          Resolve
                        </button>
                        <button
                          type="button"
                          onClick={() => updateReport('rejected')}
                          className="px-2.5 py-1.5 bg-rose-600 text-white font-semibold rounded-lg hover:bg-rose-500"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === 'users' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-emerald-600" />
              <h3 className="text-base font-bold text-slate-900">User Role Governance</h3>
            </div>
            <span className="text-xs text-slate-500">
              Ordinary users cannot self-assign Authority; only Authority assigns Operator roles.
            </span>
          </div>
          {managedUsers.length === 0 ? (
            <p className="text-xs text-slate-500">No user profiles loaded yet.</p>
          ) : (
            <div className="divide-y divide-slate-200">
              {managedUsers.map((u) => {
                const hasDemoAccess = facilities.some(
                  (f) => f.isDemo && (f.authorizedOperatorUids?.includes(u.uid) ?? false)
                );
                return (
                  <div key={u.uid} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div>
                      <div className="font-semibold text-slate-900">{u.name}</div>
                      <div className="text-slate-500">{u.email}</div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 font-semibold uppercase">
                        {u.role}
                      </span>
                      {u.role === 'owner' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            setNotice(null);
                            try {
                              const count = await onSetDemoFacilityAccess(u.uid, !hasDemoAccess);
                              setNotice({
                                type: 'success',
                                text: !hasDemoAccess
                                  ? `Granted delegated operator access to ${u.email} across ${count} Nagpur demonstration facilities.`
                                  : `Revoked delegated demonstration facility access for ${u.email} across ${count} facilities.`,
                              });
                            } catch (err) {
                              setNotice({
                                type: 'error',
                                text: err instanceof Error ? err.message : 'Demo access delegation update failed.',
                              });
                            } finally {
                              setBusy(false);
                            }
                          }}
                          className={`px-3 py-1.5 rounded-lg font-medium border transition-colors ${
                            hasDemoAccess
                              ? 'border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100'
                              : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                          }`}
                        >
                          {hasDemoAccess ? 'Revoke Demo Access' : 'Grant Demo Lot Access'}
                        </button>
                      )}
                      {u.role !== 'authority' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            setNotice(null);
                            try {
                              const nextRole = u.role === 'owner' ? 'driver' : 'owner';
                              await onAssignUserRole(u.uid, nextRole);
                              setNotice({
                                type: 'success',
                                text: `Updated ${u.email} role to ${nextRole.toUpperCase()}.`,
                              });
                            } catch (err) {
                              setNotice({
                                type: 'error',
                                text: err instanceof Error ? err.message : 'Role update failed.',
                              });
                            } finally {
                              setBusy(false);
                            }
                          }}
                          className="px-3 py-1.5 border border-slate-200 rounded-lg font-medium hover:bg-slate-50"
                        >
                          {u.role === 'owner' ? 'Set as Driver' : 'Promote to Operator'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === 'audit' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h3 className="text-base font-bold text-slate-900">Immutable Verification Records</h3>
            <div className="divide-y divide-slate-200 max-h-[420px] overflow-y-auto">
              {verificationRecords.map((v) => (
                <div key={v.id} className="py-3 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-900">{v.facilityName || v.facilityId}</span>
                    <span className="uppercase font-bold text-emerald-800">{v.decision}</span>
                  </div>
                  <p className="text-slate-600">{v.reason}</p>
                  <div className="text-slate-400 tabular-nums">
                    {v.authorityName || v.authorityUid} · {new Date(v.createdAt).toLocaleString()} {v.isDemo ? '· DEMO' : ''}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h3 className="text-base font-bold text-slate-900">System Security Audit Logs</h3>
            <div className="divide-y divide-slate-200 max-h-[420px] overflow-y-auto">
              {auditLogs.map((a) => (
                <div key={a.id} className="py-2.5 text-xs">
                  <div className="flex items-center justify-between font-mono">
                    <span className="font-semibold text-slate-900">{a.action}</span>
                    <span className="text-slate-500">{a.actorRole}</span>
                  </div>
                  <div className="text-slate-600 mt-0.5">{a.details || a.targetId}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
