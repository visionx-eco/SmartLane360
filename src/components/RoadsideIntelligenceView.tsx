import React, { useMemo, useState } from 'react';
import { AlertOctagon, CheckCircle2, Info, ShieldAlert } from 'lucide-react';
import { ParkingFacility, RestrictedSegment } from '../types/smartlane';
import { evaluateFacilityForDriver, formatMinutesAgo, SOURCE_LABELS } from '../lib/availabilityEngine';
import { NAGPUR_DEFAULT_CENTER } from '../data/nagpurSeed';
import { SmartLaneMap } from './SmartLaneMap';

interface RoadsideIntelligenceViewProps {
  facilities: ParkingFacility[];
  restrictedSegments: RestrictedSegment[];
  freshnessLimitMin: number;
  defaultLimitedThresholdPct: number;
  uiClockMs: number;
  onJumpToBooking: () => void;
}

export const RoadsideIntelligenceView: React.FC<RoadsideIntelligenceViewProps> = ({
  facilities,
  restrictedSegments,
  freshnessLimitMin,
  defaultLimitedThresholdPct,
  uiClockMs,
  onJumpToBooking,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const roadsideFacilities = useMemo(() => {
    return facilities
      .filter((f) => f.legalStatus === 'approved' && (f.category === 'roadside_bay' || f.category === 'side_lane'))
      .map((f) =>
        evaluateFacilityForDriver(
          f,
          NAGPUR_DEFAULT_CENTER.lat,
          NAGPUR_DEFAULT_CENTER.lng,
          'car',
          freshnessLimitMin,
          uiClockMs,
          defaultLimitedThresholdPct
        )
      );
  }, [facilities, freshnessLimitMin, uiClockMs, defaultLimitedThresholdPct]);

  const selected = roadsideFacilities.find((f) => f.id === selectedId) || roadsideFacilities[0] || null;

  // Simulated roadside congestion pressure zones (explicitly labelled estimated/simulated)
  const congestionCorridors = [
    {
      corridor: 'Sitabuldi Main Road & Variety Square',
      pressure: 'High Pressure (Estimated)',
      peakWindow: '11:30 - 20:30',
      alternative: 'Sitabuldi Central Municipal Parking Plaza (180m walk)',
    },
    {
      corridor: 'West High Court Road, Dharampeth',
      pressure: 'Moderate-High Pressure (Estimated)',
      peakWindow: '17:00 - 21:30',
      alternative: 'WHC Road Designated Roadside Bays or Shankar Nagar Plot',
    },
    {
      corridor: 'Ramdaspeth Central Bazar Road',
      pressure: 'Frequently Full (Hospital Hours)',
      peakWindow: '09:30 - 14:30',
      alternative: 'Ajni Metro Link Vacant Plot + short transit hop',
    },
  ];

  return (
    <div className="space-y-6">
      <div className="bg-slate-900 text-white rounded-2xl p-6 md:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="space-y-2 max-w-2xl">
          <div className="text-xs font-medium text-emerald-400">Roadside Parking Intelligence</div>
          <h2 className="text-2xl font-bold">Authorized Roadside Bays vs. Restricted Curb Zones</h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            SmartLane separates officially demarcated roadside parking bays and side lanes from bus stops, fire corridors, pedestrian crossings, and unauthorized road shoulders.
          </p>
        </div>
        <button
          type="button"
          onClick={onJumpToBooking}
          className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 self-start lg:self-auto"
        >
          Book Verified Bays &rarr;
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 space-y-5">
          <SmartLaneMap
            facilities={roadsideFacilities}
            restrictedSegments={restrictedSegments}
            userLocation={NAGPUR_DEFAULT_CENTER}
            selectedFacilityId={selected?.id || null}
            onSelectFacility={(fac) => setSelectedId(fac.id)}
            heightClass="h-[380px]"
          />

          {/* Bay-level readings when reliable bay data exists */}
          {selected && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold text-slate-900">{selected.name}</h3>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Road: {selected.roadName || selected.address} · Side: {selected.roadSide || 'Marked Authorized Side'}
                  </p>
                </div>
                <span className="text-xs font-semibold px-2.5 py-1 rounded bg-slate-100 text-slate-800 border border-slate-200 tabular-nums">
                  {selected.availabilityState}
                  {selected.statusDiffersFromPersisted && selected.persistedStatus
                    ? ` (Persisted: ${selected.persistedStatus})`
                    : ''}
                </span>
              </div>

              <div className="text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2">
                <span>Source verified: {formatMinutesAgo(selected.minutesSinceUpdate)}</span>
                <span>
                  {selected.lastEvaluatedAt
                    ? `Last scheduled check: ${new Date(selected.lastEvaluatedAt).toLocaleTimeString()}`
                    : 'Awaiting scheduled evaluation'}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-lg p-3">
                <div>
                  <span className="text-slate-500 block">Marked Bays</span>
                  <span className="font-bold text-slate-900 tabular-nums">{selected.totalCapacity}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Available</span>
                  <span className="font-bold text-emerald-700 tabular-nums">
                    {selected.availabilityState === 'UNKNOWN' ? 'Unknown' : selected.availableSpaces}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Allowed Hours</span>
                  <span className="font-semibold text-slate-900">{selected.operatingHours || '08:00 - 22:00'}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Tariff</span>
                  <span className="font-semibold text-slate-900 tabular-nums">INR {selected.effectiveRateInr}/hr</span>
                </div>
              </div>

              {selected.baySummary && selected.baySummary.length > 0 ? (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-800">
                      Sample Bay Telemetry ({selected.baySummary.length} of {selected.totalCapacity} bays displayed ·{' '}
                      {SOURCE_LABELS[selected.availabilitySource]})
                    </span>
                    <span className="text-slate-500">Uncertain readings (&lt;50%) excluded from FREE count</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {selected.baySummary.map((bay) => {
                      const effectiveStatus = selected.isStale ? 'stale' : bay.status;
                      return (
                        <div
                          key={bay.bayCode}
                          className={`rounded-lg border p-2.5 text-xs ${
                            effectiveStatus === 'free'
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                              : effectiveStatus === 'occupied'
                              ? 'bg-slate-100 border-slate-200 text-slate-800'
                              : 'bg-amber-50 border-amber-200 text-amber-900'
                          }`}
                        >
                          <div className="font-mono font-bold">{bay.bayCode}</div>
                          <div className="mt-0.5 capitalize">
                            {effectiveStatus === 'stale' ? 'UNKNOWN (stale)' : bay.status} ·{' '}
                            <span className="tabular-nums">{bay.confidence}%</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Facility total ({selected.availabilityState === 'UNKNOWN' ? 'Unknown' : `${selected.availableSpaces} available`} of{' '}
                    {selected.totalCapacity} marked bays) reflects the full corridor count; hardware curb sensors are not connected in browser runtime.
                  </p>
                </div>
              ) : (
                <p className="text-xs text-slate-500">
                  Facility-level count ({SOURCE_LABELS[selected.availabilitySource]}) updated{' '}
                  {formatMinutesAgo(selected.minutesSinceUpdate)}. Individual bay sensors not installed here.
                </p>
              )}
            </div>
          )}
        </div>

        {/* Right Column: Restricted Segments & Simulated Congestion Intelligence */}
        <div className="lg:col-span-5 space-y-5">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex items-center gap-2 text-rose-700">
              <ShieldAlert className="w-5 h-5" />
              <h3 className="text-base font-bold text-slate-900">Restricted & No-Parking Segments</h3>
            </div>
            <p className="text-xs text-slate-600">
              Excluded permanently from driver recommendations. Authority accounts manage these zones on the map.
            </p>
            <div className="divide-y divide-slate-200">
              {restrictedSegments.map((seg) => (
                <div key={seg.id} className="py-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900">{seg.roadName}</span>
                    <span className="text-[11px] font-medium text-rose-700 uppercase">
                      {seg.restrictionType.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600">{seg.reason}</p>
                </div>
              ))}
              {restrictedSegments.length === 0 && (
                <p className="py-4 text-xs text-slate-500">No restricted segments loaded yet.</p>
              )}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <AlertOctagon className="w-5 h-5 text-amber-600" />
                <h3 className="text-base font-bold text-slate-900">Roadside Pressure Intelligence</h3>
              </div>
              <span className="text-[11px] font-mono text-slate-500">SIMULATED / ESTIMATED</span>
            </div>
            <div className="space-y-3">
              {congestionCorridors.map((c) => (
                <div key={c.corridor} className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1 text-xs">
                  <div className="font-semibold text-slate-900">{c.corridor}</div>
                  <div className="text-amber-800 font-medium">
                    {c.pressure} · Peak {c.peakWindow}
                  </div>
                  <div className="text-slate-600 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    Alternative: {c.alternative}
                  </div>
                </div>
              ))}
            </div>
            <div className="flex items-start gap-2 text-[11px] text-slate-500 pt-1">
              <Info className="w-4 h-4 shrink-0 text-slate-400" />
              <span>
                Live municipal traffic feeds are not connected; pressure indices are estimated demo patterns. AI never certifies a road as legally parkable.
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
