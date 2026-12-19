import React, { useMemo, useState } from 'react';
import { BarChart3, Clock, Layers, ShieldAlert, Sparkles, TrendingUp } from 'lucide-react';
import {
  AvailabilityState,
  Complaint,
  DataSourceMode,
  OccupancyLog,
  ParkingCategory,
  ParkingFacility,
  Reservation,
  RestrictedSegment,
  SchedulerLease,
} from '../types/smartlane';
import {
  CATEGORY_SHORT_LABELS,
  computeAvailabilityState,
  formatMinutesAgo,
  getSourceClassification,
} from '../lib/availabilityEngine';
import { predictNetworkDemand } from '../lib/demandPredictionEngine';
import { ParkingHeatmapMap } from './ParkingHeatmapMap';

interface AnalyticsViewProps {
  facilities: ParkingFacility[];
  reservations: Reservation[];
  restrictedSegments?: RestrictedSegment[];
  complaints?: Complaint[];
  occupancyLogs?: OccupancyLog[];
  freshnessLimitMin: number;
  defaultLimitedThresholdPct: number;
  uiClockMs: number;
  schedulerLease: SchedulerLease | null;
  dataMode: DataSourceMode;
}

const DATA_MODE_LABELS: Record<DataSourceMode, string> = {
  loading: 'Syncing with Firestore...',
  uninitialized_preview: 'Preview Mode (Simulated Demo Data · DB Not Initialized)',
  live_seeded: 'Live Firestore (Seeded Nagpur Demo Records · Simulated)',
  live_custom: 'Live Firestore Database',
  error: 'Firestore Unavailable (Check Connection / Permissions)',
};

const SYNTHETIC_HOURLY_DEMAND = [
  { hour: '06h', pct: 22 },
  { hour: '08h', pct: 48 },
  { hour: '10h', pct: 74 },
  { hour: '12h', pct: 86 },
  { hour: '14h', pct: 78 },
  { hour: '16h', pct: 82 },
  { hour: '18h', pct: 94 },
  { hour: '20h', pct: 88 },
  { hour: '22h', pct: 42 },
];

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({
  facilities,
  reservations,
  restrictedSegments = [],
  complaints = [],
  occupancyLogs = [],
  freshnessLimitMin,
  defaultLimitedThresholdPct,
  uiClockMs,
  schedulerLease,
  dataMode,
}) => {
  const [aiInsights, setAiInsights] = useState<{ headline: string; insights: string[]; aiPowered: boolean } | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [showHeatmap, setShowHeatmap] = useState(false);

  // Interactive Analytics Filters
  const [categoryFilter, setCategoryFilter] = useState<ParkingCategory | 'all'>('all');
  const [areaFilter, setAreaFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<AvailabilityState | 'all'>('all');
  const [dateRange, setDateRange] = useState<'all' | '7d' | '30d'>('all');

  const uniqueAreas = useMemo(() => {
    const set = new Set<string>();
    facilities.forEach((f) => {
      if (f.area?.trim()) set.add(f.area.trim());
    });
    return Array.from(set).sort();
  }, [facilities]);

  const filteredFacilities = useMemo(() => {
    return facilities.filter((f) => {
      if (categoryFilter !== 'all' && f.category !== categoryFilter) return false;
      if (areaFilter !== 'all' && (f.area || '').trim() !== areaFilter) return false;
      if (statusFilter !== 'all') {
        const av = computeAvailabilityState(f, freshnessLimitMin, uiClockMs, defaultLimitedThresholdPct);
        if (av.state !== statusFilter) return false;
      }
      return true;
    });
  }, [facilities, categoryFilter, areaFilter, statusFilter, freshnessLimitMin, uiClockMs, defaultLimitedThresholdPct]);

  const rangeCutoffMs = useMemo(() => {
    if (dateRange === '7d') return uiClockMs - 7 * 86_400_000;
    if (dateRange === '30d') return uiClockMs - 30 * 86_400_000;
    return 0;
  }, [dateRange, uiClockMs]);

  const filteredReservations = useMemo(
    () => reservations.filter((r) => rangeCutoffMs === 0 || Date.parse(r.createdAt) >= rangeCutoffMs),
    [reservations, rangeCutoffMs]
  );

  const filteredComplaints = useMemo(
    () => complaints.filter((c) => rangeCutoffMs === 0 || Date.parse(c.createdAt) >= rangeCutoffMs),
    [complaints, rangeCutoffMs]
  );

  const metrics = useMemo(() => {
    const approved = filteredFacilities.filter((f) => f.legalStatus === 'approved');
    const pendingCount = filteredFacilities.filter(
      (f) => f.legalStatus === 'submitted' || f.legalStatus === 'under_review'
    ).length;
    const rejectedCount = filteredFacilities.filter((f) => f.legalStatus === 'rejected').length;
    const suspendedCount = filteredFacilities.filter((f) => f.legalStatus === 'suspended').length;
    const closedApproved = approved.filter((f) => f.isClosed);
    const openApproved = approved.filter((f) => !f.isClosed);

    const evaluatedApproved = approved.map((f) => ({
      f,
      avail: computeAvailabilityState(f, freshnessLimitMin, uiClockMs, defaultLimitedThresholdPct),
    }));
    const staleList = evaluatedApproved.filter((x) => x.avail.isStale);
    const unknownCap = evaluatedApproved
      .filter((x) => x.avail.state === 'UNKNOWN')
      .reduce((s, x) => s + x.f.totalCapacity, 0);
    const localUiDriftCount = evaluatedApproved.filter(
      (x) => Boolean(x.f.evaluatedStatus && x.f.evaluatedStatus !== x.avail.state)
    ).length;

    const byCategory = (Object.keys(CATEGORY_SHORT_LABELS) as ParkingCategory[]).map((cat) => {
      const items = approved.filter((f) => f.category === cat);
      const cap = items.reduce((s, f) => s + f.totalCapacity, 0);
      const occ = items.reduce((s, f) => s + Math.min(Math.max(0, f.occupiedSpaces), f.totalCapacity), 0);
      return {
        category: cat,
        label: CATEGORY_SHORT_LABELS[cat],
        count: items.length,
        cap,
        occ,
        utilPct: cap > 0 ? Math.round((occ / cap) * 100) : 0,
      };
    });

    const openApprovedCap = openApproved.reduce((s, f) => s + f.totalCapacity, 0);
    const closedApprovedCap = closedApproved.reduce((s, f) => s + f.totalCapacity, 0);
    const totalApprovedCap = openApprovedCap + closedApprovedCap;
    const totalApprovedOcc = openApproved.reduce(
      (s, f) => s + Math.min(Math.max(0, f.occupiedSpaces), f.totalCapacity),
      0
    );
    const totalOpenFree = Math.max(0, openApprovedCap - totalApprovedOcc);
    const overallUtilPct = openApprovedCap > 0 ? Math.round((totalApprovedOcc / openApprovedCap) * 100) : 0;

    const highPressure = approved
      .map((f) => ({ f, util: f.totalCapacity > 0 ? Math.round((f.occupiedSpaces / f.totalCapacity) * 100) : 0 }))
      .filter((x) => x.util >= 75)
      .sort((a, b) => b.util - a.util);

    const resStats = {
      confirmed: filteredReservations.filter((r) => r.status === 'confirmed').length,
      checkedIn: filteredReservations.filter((r) => r.status === 'checked_in').length,
      completed: filteredReservations.filter((r) => r.status === 'completed').length,
      cancelled: filteredReservations.filter((r) => r.status === 'cancelled').length,
    };

    const reportStats = {
      open: filteredComplaints.filter((c) => ['open', 'submitted', 'under_review', 'investigating'].includes(c.status)).length,
      verified: filteredComplaints.filter((c) => c.status === 'verified').length,
      resolved: filteredComplaints.filter((c) => c.status === 'resolved').length,
      rejected: filteredComplaints.filter((c) => c.status === 'rejected').length,
    };

    return {
      totalRegistered: filteredFacilities.length,
      approved,
      evaluatedApproved,
      pendingCount,
      rejectedCount,
      suspendedCount,
      openApprovedCount: openApproved.length,
      closedApprovedCount: closedApproved.length,
      openApprovedCap,
      closedApprovedCap,
      unknownCap,
      totalApprovedCap,
      totalApprovedOcc,
      totalOpenFree,
      overallUtilPct,
      byCategory,
      staleList,
      localUiDriftCount,
      highPressure,
      resStats,
      reportStats,
    };
  }, [filteredFacilities, filteredReservations, filteredComplaints, freshnessLimitMin, uiClockMs, defaultLimitedThresholdPct]);

  const predictionSummary = useMemo(
    () =>
      predictNetworkDemand({
        facilities: filteredFacilities,
        occupancyLogs,
        reservations: filteredReservations,
        nowMs: uiClockMs,
      }),
    [filteredFacilities, occupancyLogs, filteredReservations, uiClockMs]
  );

  const handleGenerateInsights = async () => {
    setAiLoading(true);
    try {
      const res = await fetch('/api/ai/insights', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          summary: {
            totalRegisteredFacilities: metrics.totalRegistered,
            approvedFacilities: metrics.approved.length,
            totalApprovedCapacity: metrics.totalApprovedCap,
            openOperationalCapacity: metrics.openApprovedCap,
            closedCapacity: metrics.closedApprovedCap,
            unknownCapacity: metrics.unknownCap,
            totalApprovedOccupied: metrics.totalApprovedOcc,
            availableSpaces: metrics.totalOpenFree,
            staleCount: metrics.staleList.length,
            activeReservations: filteredReservations.length,
            openReports: metrics.reportStats.open,
            byCategory: metrics.byCategory,
          },
        }),
      });
      const data = await res.json();
      setAiInsights({
        headline: data.headline,
        insights: data.insights || [],
        aiPowered: Boolean(data.aiPowered),
      });
    } catch {
      setAiInsights({
        headline: 'Analytics Assistant Unavailable',
        insights: ['Unable to connect to the insights endpoint right now.'],
        aiPowered: false,
      });
    } finally {
      setAiLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-slate-900 text-white rounded-2xl p-6 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <p className="text-xs text-emerald-400 font-medium">
              SmartLane Intelligence &amp; Analytics · {DATA_MODE_LABELS[dataMode]}
            </p>
            <h2 className="text-2xl font-bold mt-0.5">Network Utilization &amp; Demand Observatory</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowHeatmap((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold rounded-lg border border-slate-700 whitespace-nowrap"
            >
              <Layers className="w-4 h-4 text-emerald-400" />
              {showHeatmap ? 'Hide Heatmap' : 'Show Digital Twin Heatmap'}
            </button>
            <button
              type="button"
              disabled={aiLoading}
              onClick={handleGenerateInsights}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-4 h-4" />
              {aiLoading ? 'Analyzing...' : 'Explain Trends with AI'}
            </button>
          </div>
        </div>

        {/* Interactive Filters */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={dateRange}
            onChange={(e) => setDateRange(e.target.value as typeof dateRange)}
            aria-label="Filter analytics by date range"
            className="px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-100"
          >
            <option value="all">All Time</option>
            <option value="7d">Last 7 Days</option>
            <option value="30d">Last 30 Days</option>
          </select>
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as ParkingCategory | 'all')}
            aria-label="Filter analytics by category"
            className="px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-100"
          >
            <option value="all">All Categories</option>
            {(Object.keys(CATEGORY_SHORT_LABELS) as ParkingCategory[]).map((cat) => (
              <option key={cat} value={cat}>
                {CATEGORY_SHORT_LABELS[cat]}
              </option>
            ))}
          </select>
          <select
            value={areaFilter}
            onChange={(e) => setAreaFilter(e.target.value)}
            aria-label="Filter analytics by area"
            className="px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-100"
          >
            <option value="all">All Areas</option>
            {uniqueAreas.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as AvailabilityState | 'all')}
            aria-label="Filter analytics by availability status"
            className="px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-100"
          >
            <option value="all">All Statuses</option>
            <option value="FREE">FREE</option>
            <option value="LIMITED">LIMITED</option>
            <option value="FULL">FULL</option>
            <option value="UNKNOWN">UNKNOWN</option>
            <option value="CLOSED">CLOSED</option>
          </select>
        </div>

        {/* Reconciled KPI Summary Cards (including UNKNOWN & Closed capacity) */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 border-t border-slate-800 pt-4 text-xs">
          <div>
            <span className="text-slate-400 block">Registered Sites</span>
            <span className="text-xl font-bold tabular-nums">{metrics.totalRegistered}</span>
            <span className="text-[11px] text-slate-400 block tabular-nums">
              {metrics.pendingCount} pend · {metrics.rejectedCount} rej · {metrics.suspendedCount} susp
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Approved Open</span>
            <span className="text-xl font-bold text-emerald-400 tabular-nums">{metrics.openApprovedCount}</span>
            <span className="text-[11px] text-slate-400 block">
              {metrics.closedApprovedCount} temp closed
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Open Op. Cap</span>
            <span className="text-xl font-bold tabular-nums">{metrics.openApprovedCap}</span>
            <span className="text-[11px] text-slate-400 block tabular-nums">
              {metrics.closedApprovedCap} closed cap
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">UNKNOWN Cap</span>
            <span className="text-xl font-bold text-amber-400 tabular-nums">{metrics.unknownCap}</span>
            <span className="text-[11px] text-slate-400 block tabular-nums">
              {metrics.staleList.length} stale feed(s)
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Occupied Spaces</span>
            <span className="text-xl font-bold tabular-nums">{metrics.totalApprovedOcc}</span>
            <span className="text-[11px] text-slate-400 block tabular-nums">
              {metrics.overallUtilPct}% of open cap
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Available Spaces</span>
            <span className="text-xl font-bold text-emerald-400 tabular-nums">{metrics.totalOpenFree}</span>
            <span className="text-[11px] text-slate-400 block tabular-nums">
              {filteredReservations.length} bookings · {metrics.reportStats.open} open reports
            </span>
          </div>
        </div>

        <div className="border-t border-slate-800 pt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300">
          <span>
            <strong>120s Coordinator Sync:</strong>{' '}
            {schedulerLease
              ? `Cycle #${schedulerLease.cycleNumber} (${schedulerLease.status.toUpperCase()} · ${schedulerLease.holderRole})`
              : 'Awaiting first authenticated Authority/Operator cycle'}
          </span>
          <span className="font-mono text-slate-400">
            {metrics.localUiDriftCount > 0
              ? `${metrics.localUiDriftCount} local UI evaluation(s) awaiting next 120s persisted sweep`
              : 'Persisted & local UI statuses aligned'}
          </span>
        </div>
      </div>

      {showHeatmap && (
        <ParkingHeatmapMap
          facilities={filteredFacilities}
          restrictedSegments={restrictedSegments}
          complaints={filteredComplaints}
          occupancyLogs={occupancyLogs}
          reservations={filteredReservations}
          title="Analytics Digital Twin & Demand Heatmap"
        />
      )}

      {aiInsights && (
        <div className="bg-white border border-emerald-200 rounded-xl p-5 space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">{aiInsights.headline}</h3>
            <span className="text-[11px] font-mono text-slate-500">
              {aiInsights.aiPowered ? 'GEMINI AI ESTIMATE' : 'DETERMINISTIC FALLBACK'}
            </span>
          </div>
          <ul className="list-disc pl-5 space-y-1 text-xs text-slate-700">
            {aiInsights.insights.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Demand Prediction Trends (+30m, +1h, +2h) + Reservation & Community Stats */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-indigo-600" />
              Demand Prediction Trends
            </h3>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200">
              {predictionSummary.observedCount > 0 && predictionSummary.demoBaselineCount === 0
                ? 'OBSERVED HISTORY'
                : 'DEMO PREDICTION · BASELINE'}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-3">
            {predictionSummary.horizonSummary.map((h) => (
              <div key={h.horizonMinutes} className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-center">
                <span className="text-xs font-medium text-slate-500">{h.horizonLabel}</span>
                <div className="text-2xl font-bold text-slate-900 tabular-nums mt-0.5">{h.avgOccupancyPct}%</div>
                <span
                  className={`inline-block mt-1 px-2 py-0.5 text-[10px] font-bold rounded ${
                    h.demandLevel === 'VERY HIGH'
                      ? 'bg-rose-100 text-rose-800'
                      : h.demandLevel === 'HIGH'
                      ? 'bg-amber-100 text-amber-800'
                      : h.demandLevel === 'MODERATE'
                      ? 'bg-sky-100 text-sky-800'
                      : 'bg-emerald-100 text-emerald-800'
                  }`}
                >
                  {h.demandLevel}
                </span>
                <span className="text-[11px] text-slate-500 block mt-1">{h.highRiskCount} high-demand site(s)</span>
              </div>
            ))}
          </div>
          <p className="text-[11px] text-slate-500">
            {predictionSummary.observedCount} facility(ies) use observed occupancy logs (&ge;5 logs);{' '}
            {predictionSummary.demoBaselineCount} use deterministic demo baseline curves.
          </p>
        </div>

        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-emerald-600" />
            Reservations &amp; Community Reports ({dateRange === 'all' ? 'All Time' : `Last ${dateRange}`})
          </h3>
          <div className="grid grid-cols-2 gap-4 text-xs">
            <div className="space-y-1.5 bg-slate-50 border border-slate-200 rounded-lg p-3">
              <span className="font-semibold text-slate-900 block">Reservations ({filteredReservations.length})</span>
              <div className="flex justify-between"><span>Confirmed:</span><strong className="tabular-nums">{metrics.resStats.confirmed}</strong></div>
              <div className="flex justify-between"><span>Checked-in:</span><strong className="tabular-nums">{metrics.resStats.checkedIn}</strong></div>
              <div className="flex justify-between"><span>Completed (Out):</span><strong className="tabular-nums">{metrics.resStats.completed}</strong></div>
              <div className="flex justify-between"><span>Cancelled:</span><strong className="tabular-nums">{metrics.resStats.cancelled}</strong></div>
            </div>
            <div className="space-y-1.5 bg-slate-50 border border-slate-200 rounded-lg p-3">
              <span className="font-semibold text-slate-900 block">Community Reports ({filteredComplaints.length})</span>
              <div className="flex justify-between"><span>Open / Reviewing:</span><strong className="tabular-nums text-amber-800">{metrics.reportStats.open}</strong></div>
              <div className="flex justify-between"><span>Verified:</span><strong className="tabular-nums text-indigo-800">{metrics.reportStats.verified}</strong></div>
              <div className="flex justify-between"><span>Resolved:</span><strong className="tabular-nums text-emerald-800">{metrics.reportStats.resolved}</strong></div>
              <div className="flex justify-between"><span>Rejected:</span><strong className="tabular-nums text-slate-600">{metrics.reportStats.rejected}</strong></div>
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Category Utilization */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-emerald-600" />
              <h3 className="text-base font-bold text-slate-900">Approved Utilization by Category</h3>
            </div>
            <span className="text-[11px] text-slate-500">{DATA_MODE_LABELS[dataMode]}</span>
          </div>
          <div className="space-y-3">
            {metrics.byCategory.map((c) => (
              <div key={c.category} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-800">
                    {c.label} ({c.count} approved)
                  </span>
                  <span className="font-mono tabular-nums text-slate-600">
                    {c.occ}/{c.cap} ({c.utilPct}%)
                  </span>
                </div>
                <div className="h-2.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-emerald-600 rounded-full transition-all"
                    style={{ width: `${Math.min(100, c.utilPct)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Peak Demand Synthetic Chart */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-emerald-600" />
              <h3 className="text-base font-bold text-slate-900">Peak Urban Demand Curve</h3>
            </div>
            <span className="text-[11px] font-mono text-slate-500">SYNTHETIC DEMO CURVE</span>
          </div>
          <div className="grid grid-cols-9 gap-1 sm:gap-2 items-end h-44 pt-4 border-b border-slate-200 pb-2">
            {SYNTHETIC_HOURLY_DEMAND.map((pt) => (
              <div key={pt.hour} className="flex flex-col items-center gap-1.5 h-full justify-end">
                <span className="text-[10px] font-mono text-slate-500 tabular-nums">{pt.pct}%</span>
                <div
                  className={`w-full rounded-t ${pt.pct >= 85 ? 'bg-amber-500' : 'bg-slate-800'}`}
                  style={{ height: `${pt.pct}%` }}
                />
                <span className="text-[11px] text-slate-600 tabular-nums">{pt.hour}</span>
              </div>
            ))}
          </div>
          <p className="text-xs text-slate-500">
            Simulated Nagpur commercial-corridor demand curve. Live municipal sensor telemetry is not connected.
          </p>
        </div>

        {/* Facility Performance Table */}
        <div className="lg:col-span-12 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h3 className="text-base font-bold text-slate-900">Facility Performance &amp; +1 hr Forecast</h3>
          {metrics.evaluatedApproved.length === 0 ? (
            <p className="text-xs text-slate-500">No approved facilities match the selected filters.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Facility</th>
                    <th className="py-2 pr-3">Category</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">Occupancy</th>
                    <th className="py-2 pr-3">+1 hr Forecast</th>
                    <th className="py-2">Feed Freshness</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {metrics.evaluatedApproved.map(({ f, avail }) => {
                    const fc = predictionSummary.forecasts.find((x) => x.facilityId === f.id);
                    const p1h = fc?.points.find((p) => p.horizonMinutes === 60);
                    const pct = f.totalCapacity > 0 ? Math.round((f.occupiedSpaces / f.totalCapacity) * 100) : 0;
                    return (
                      <tr key={f.id}>
                        <td className="py-2 pr-3 font-medium text-slate-900">{f.name}</td>
                        <td className="py-2 pr-3 text-slate-600">{CATEGORY_SHORT_LABELS[f.category]}</td>
                        <td className="py-2 pr-3 font-semibold">{avail.state}</td>
                        <td className="py-2 pr-3 font-mono tabular-nums">
                          {avail.state === 'UNKNOWN' ? 'UNKNOWN' : `${f.occupiedSpaces}/${f.totalCapacity} (${pct}%)`}
                        </td>
                        <td className="py-2 pr-3 font-mono tabular-nums">
                          {p1h ? `${p1h.predictedOccupancyPct}% (${p1h.demandLevel})` : '—'}
                        </td>
                        <td className="py-2 text-slate-500">
                          {formatMinutesAgo(avail.minutesSinceUpdate)}
                          {f.isDemo ? ' · Demo' : ''}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Stale Records */}
        <div className="lg:col-span-12 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-slate-600" />
              <h3 className="text-base font-bold text-slate-900">
                Stale Availability Feeds (&gt;{freshnessLimitMin} min)
              </h3>
            </div>
            <span className="text-xs text-slate-500">Downgraded to UNKNOWN</span>
          </div>
          {metrics.staleList.length === 0 ? (
            <p className="text-xs text-slate-500">All approved facilities have fresh availability readings.</p>
          ) : (
            <div className="divide-y divide-slate-200">
              {metrics.staleList.map(({ f, avail }) => {
                const srcInfo = getSourceClassification(f.availabilitySource, f.isDemo);
                return (
                  <div key={f.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="font-semibold text-slate-900">{f.name}</div>
                      <div className="text-slate-500">
                        {srcInfo.badgeLabel} · DB status: {f.evaluatedStatus || 'UNSET'}
                        {f.lastEvaluatedAt ? ` (checked ${new Date(f.lastEvaluatedAt).toLocaleTimeString()})` : ''}
                      </div>
                    </div>
                    <span className="font-mono text-slate-700 tabular-nums shrink-0">
                      {formatMinutesAgo(avail.minutesSinceUpdate)} (UNKNOWN)
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

