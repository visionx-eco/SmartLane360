import React, { useMemo, useState } from 'react';
import { BarChart3, Clock, Sparkles, TrendingUp } from 'lucide-react';
import { ParkingCategory, ParkingFacility, Reservation } from '../types/smartlane';
import { CATEGORY_SHORT_LABELS, computeAvailabilityState, formatMinutesAgo } from '../lib/availabilityEngine';

interface AnalyticsViewProps {
  facilities: ParkingFacility[];
  reservations: Reservation[];
  freshnessLimitMin: number;
}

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
}) => {
  const [aiInsights, setAiInsights] = useState<{ headline: string; insights: string[]; aiPowered: boolean } | null>(null);
  const [aiLoading, setAiLoading] = useState(false);

  const metrics = useMemo(() => {
    const approved = facilities.filter((f) => f.legalStatus === 'approved');
    const byCategory = (Object.keys(CATEGORY_SHORT_LABELS) as ParkingCategory[]).map((cat) => {
      const items = approved.filter((f) => f.category === cat);
      const cap = items.reduce((s, f) => s + f.totalCapacity, 0);
      const occ = items.reduce((s, f) => s + f.occupiedSpaces, 0);
      return {
        category: cat,
        label: CATEGORY_SHORT_LABELS[cat],
        count: items.length,
        cap,
        occ,
        utilPct: cap > 0 ? Math.round((occ / cap) * 100) : 0,
      };
    });

    const staleList = approved
      .map((f) => ({ f, avail: computeAvailabilityState(f, freshnessLimitMin) }))
      .filter((x) => x.avail.isStale);

    const highPressure = approved
      .map((f) => ({ f, util: f.totalCapacity > 0 ? Math.round((f.occupiedSpaces / f.totalCapacity) * 100) : 0 }))
      .filter((x) => x.util >= 75)
      .sort((a, b) => b.util - a.util);

    return { approved, byCategory, staleList, highPressure };
  }, [facilities, freshnessLimitMin]);

  const handleGenerateInsights = async () => {
    setAiLoading(true);
    try {
      const res = await fetch('/api/ai/insights', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          summary: {
            approvedFacilities: metrics.approved.length,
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
      <div className="bg-slate-900 text-white rounded-2xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <p className="text-xs text-emerald-400 font-medium">
            SmartLane Intelligence & Analytics · Synthetic Demo Trends + Live Database Snapshot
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
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-emerald-600" />
              <h3 className="text-base font-bold text-slate-900">Utilization by Parking Category</h3>
            </div>
            <span className="text-xs text-slate-500">Live Firestore Counts</span>
          </div>
          <div className="space-y-3">
            {metrics.byCategory.map((c) => (
              <div key={c.category} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-800">
                    {c.label} ({c.count} sites)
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
              {metrics.staleList.map(({ f, avail }) => (
                <div key={f.id} className="py-2.5 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-semibold text-slate-900">{f.name}</div>
                    <div className="text-slate-500">Source: {f.availabilitySource}</div>
                  </div>
                  <span className="font-mono text-slate-700 tabular-nums">
                    {formatMinutesAgo(avail.minutesSinceUpdate)} (UNKNOWN)
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
