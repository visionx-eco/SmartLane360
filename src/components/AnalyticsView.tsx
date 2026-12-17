import React, { useMemo, useState } from 'react';
import { BarChart3, Clock, Sparkles, TrendingUp } from 'lucide-react';
import { DataSourceMode, ParkingCategory, ParkingFacility, Reservation, SchedulerLease } from '../types/smartlane';
import {
  CATEGORY_SHORT_LABELS,
  computeAvailabilityState,
  formatMinutesAgo,
  getSourceClassification,
} from '../lib/availabilityEngine';

interface AnalyticsViewProps {
  facilities: ParkingFacility[];
  reservations: Reservation[];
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
  freshnessLimitMin,
  defaultLimitedThresholdPct,
  uiClockMs,
  schedulerLease,
  dataMode,
}) => {
  const [aiInsights, setAiInsights] = useState<{ headline: string; insights: string[]; aiPowered: boolean } | null>(null);
  const [aiLoading, setAiLoading] = useState(false);

  const metrics = useMemo(() => {
    const approved = facilities.filter((f) => f.legalStatus === 'approved');
    const pendingCount = facilities.filter(
      (f) => f.legalStatus === 'submitted' || f.legalStatus === 'under_review'
    ).length;
    const rejectedCount = facilities.filter((f) => f.legalStatus === 'rejected').length;
    const suspendedCount = facilities.filter((f) => f.legalStatus === 'suspended').length;
    const nonApprovedCount = facilities.length - approved.length;
    const closedApproved = approved.filter((f) => f.isClosed);
    const openApproved = approved.filter((f) => !f.isClosed);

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

    const evaluatedApproved = approved.map((f) => ({
      f,
      avail: computeAvailabilityState(f, freshnessLimitMin, uiClockMs, defaultLimitedThresholdPct),
    }));
    const staleList = evaluatedApproved.filter((x) => x.avail.isStale);
    const localUiDriftCount = evaluatedApproved.filter(
      (x) => Boolean(x.f.evaluatedStatus && x.f.evaluatedStatus !== x.avail.state)
    ).length;

    const highPressure = approved
      .map((f) => ({ f, util: f.totalCapacity > 0 ? Math.round((f.occupiedSpaces / f.totalCapacity) * 100) : 0 }))
      .filter((x) => x.util >= 75)
      .sort((a, b) => b.util - a.util);

    return {
      totalRegistered: facilities.length,
      approved,
      pendingCount,
      rejectedCount,
      suspendedCount,
      nonApprovedCount,
      openApprovedCount: openApproved.length,
      closedApprovedCount: closedApproved.length,
      openApprovedCap,
      closedApprovedCap,
      totalApprovedCap,
      totalApprovedOcc,
      totalOpenFree,
      overallUtilPct,
      byCategory,
      staleList,
      localUiDriftCount,
      highPressure,
    };
  }, [facilities, freshnessLimitMin, uiClockMs, defaultLimitedThresholdPct]);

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
            totalApprovedOccupied: metrics.totalApprovedOcc,
            availableSpaces: metrics.totalOpenFree,
            staleCount: metrics.staleList.length,
            activeReservations: reservations.length,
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
              SmartLane Intelligence & Analytics · {DATA_MODE_LABELS[dataMode]}
            </p>
            <h2 className="text-2xl font-bold mt-0.5">Network Utilization & Demand Observatory</h2>
          </div>
          <button
            type="button"
            disabled={aiLoading}
            onClick={handleGenerateInsights}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 self-start md:self-auto"
          >
            <Sparkles className="w-4 h-4" />
            {aiLoading ? 'Analyzing...' : 'Explain Trends with SmartLane AI'}
          </button>
        </div>

        {/* Reconciled KPI Summary Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 border-t border-slate-800 pt-4 text-xs">
          <div>
            <span className="text-slate-400 block">Registered Sites</span>
            <span className="text-xl font-bold tabular-nums">{metrics.totalRegistered}</span>
            <span className="text-[11px] text-slate-400 block tabular-nums">
              {metrics.pendingCount} pending · {metrics.rejectedCount} rejected · {metrics.suspendedCount} suspended
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Approved Operational</span>
            <span className="text-xl font-bold text-emerald-400 tabular-nums">{metrics.approved.length}</span>
            <span className="text-[11px] text-slate-400 block">
              {metrics.openApprovedCount} open · {metrics.closedApprovedCount} temp closed
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Open Operational Cap</span>
            <span className="text-xl font-bold tabular-nums">{metrics.openApprovedCap}</span>
            <span className="text-[11px] text-slate-400 block tabular-nums">
              {metrics.totalApprovedCap} approved total ({metrics.closedApprovedCap} closed)
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Occupied Spaces</span>
            <span className="text-xl font-bold tabular-nums">{metrics.totalApprovedOcc}</span>
            <span className="text-[11px] text-slate-400 block tabular-nums">
              {metrics.overallUtilPct}% of open capacity
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Available Spaces</span>
            <span className="text-xl font-bold text-emerald-400 tabular-nums">{metrics.totalOpenFree}</span>
            <span className="text-[11px] text-slate-400 block tabular-nums">
              {metrics.openApprovedCap} - {metrics.totalApprovedOcc} = {metrics.totalOpenFree} · {reservations.length} bookings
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
          <div className="border-t border-slate-100 pt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 tabular-nums">
            <span>
              Reconciled Approved ({metrics.openApprovedCount} open · {metrics.closedApprovedCount} closed)
            </span>
            <strong className="font-mono text-slate-900">
              {metrics.totalApprovedOcc}/{metrics.openApprovedCap} open ({metrics.overallUtilPct}%) · {metrics.totalApprovedCap} total cap
            </strong>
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

        {/* Frequently Full & Stale Records */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h3 className="text-base font-bold text-slate-900">High-Demand / Frequently Full Zones</h3>
          {metrics.highPressure.length === 0 ? (
            <p className="text-xs text-slate-500">No facilities currently above 75% occupancy.</p>
          ) : (
            <div className="divide-y divide-slate-200">
              {metrics.highPressure.map(({ f, util }) => (
                <div key={f.id} className="py-2.5 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-semibold text-slate-900">{f.name}</div>
                    <div className="text-slate-500">{f.area || f.address}</div>
                  </div>
                  <span className="font-mono font-bold text-amber-800 tabular-nums">{util}% Full</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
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
