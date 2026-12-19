import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  AvailabilityState,
  Complaint,
  DemandLevel,
  OccupancyLog,
  ParkingCategory,
  ParkingFacility,
  Reservation,
  RestrictedSegment,
  TrafficHotspotInsight,
} from '../types/smartlane';
import {
  CATEGORY_SHORT_LABELS,
  computeAvailabilityState,
  DEFAULT_FRESHNESS_LIMIT_MIN,
  DEFAULT_LIMITED_THRESHOLD_PCT,
} from '../lib/availabilityEngine';
import { predictFacilityDemand } from '../lib/demandPredictionEngine';
import { analyzeParkingToTrafficHotspots } from '../lib/trafficIntelligenceEngine';
import { Activity, AlertTriangle, Layers, MapPin, ShieldAlert, X } from 'lucide-react';

type TimeHorizon = 'now' | '30m' | '1h' | '2h';

interface ParkingHeatmapMapProps {
  facilities: ParkingFacility[];
  restrictedSegments: RestrictedSegment[];
  complaints?: Complaint[];
  occupancyLogs?: OccupancyLog[];
  reservations?: Reservation[];
  title?: string;
  heightClass?: string;
  defaultHorizon?: TimeHorizon;
}

function getHeatColor(pct: number | null, state: AvailabilityState): string {
  if (state === 'CLOSED') return '#334155';
  if (state === 'UNKNOWN' || pct === null) return '#64748b';
  if (pct >= 90) return '#dc2626';
  if (pct >= 75) return '#ea580c';
  if (pct >= 45) return '#d97706';
  return '#059669';
}

export const ParkingHeatmapMap: React.FC<ParkingHeatmapMapProps> = ({
  facilities,
  restrictedSegments,
  complaints = [],
  occupancyLogs = [],
  reservations = [],
  title = 'Smart Parking Digital Twin & Congestion Heatmap',
  heightClass = 'h-[470px]',
  defaultHorizon = 'now',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  const [horizon, setHorizon] = useState<TimeHorizon>(defaultHorizon);
  const [categoryFilter, setCategoryFilter] = useState<ParkingCategory | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<AvailabilityState | 'all'>('all');
  const [demandFilter, setDemandFilter] = useState<DemandLevel | 'all'>('all');
  const [showRestricted, setShowRestricted] = useState(true);
  const [showHotspots, setShowHotspots] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const enriched = useMemo(() => {
    const nowMs = Date.now();
    return facilities
      .filter((f) => f.legalStatus === 'approved')
      .map((fac) => {
        const avail = computeAvailabilityState(
          fac,
          DEFAULT_FRESHNESS_LIMIT_MIN,
          nowMs,
          DEFAULT_LIMITED_THRESHOLD_PCT
        );
        const forecast = predictFacilityDemand({
          facility: fac,
          occupancyLogs,
          reservations,
          nowMs,
        });
        const horizonMinutes = horizon === '30m' ? 30 : horizon === '1h' ? 60 : horizon === '2h' ? 120 : 0;
        const point =
          horizonMinutes > 0
            ? forecast.points.find((p) => p.horizonMinutes === horizonMinutes) || null
            : null;
        const activePct = point
          ? point.predictedOccupancyPct
          : avail.state === 'UNKNOWN' || avail.state === 'CLOSED'
          ? null
          : Math.round((Math.min(fac.occupiedSpaces, fac.totalCapacity) / Math.max(1, fac.totalCapacity)) * 100);
        const demandLevel: DemandLevel = point
          ? point.demandLevel
          : activePct === null
          ? 'LOW'
          : activePct >= 90
          ? 'VERY HIGH'
          : activePct >= 75
          ? 'HIGH'
          : activePct >= 45
          ? 'MODERATE'
          : 'LOW';

        return { fac, avail, forecast, point, activePct, demandLevel };
      });
  }, [facilities, occupancyLogs, reservations, horizon]);

  const filtered = useMemo(() => {
    return enriched.filter((item) => {
      if (categoryFilter !== 'all' && item.fac.category !== categoryFilter) return false;
      if (statusFilter !== 'all' && item.avail.state !== statusFilter) return false;
      if (demandFilter !== 'all' && item.demandLevel !== demandFilter) return false;
      return true;
    });
  }, [enriched, categoryFilter, statusFilter, demandFilter]);

  const hotspots: TrafficHotspotInsight[] = useMemo(
    () =>
      analyzeParkingToTrafficHotspots({
        facilities,
        restrictedSegments,
        complaints,
      }),
    [facilities, restrictedSegments, complaints]
  );

  const stats = useMemo(() => {
    const total = filtered.length;
    const free = filtered.filter((i) => i.avail.state === 'FREE').length;
    const limited = filtered.filter((i) => i.avail.state === 'LIMITED').length;
    const full = filtered.filter((i) => i.avail.state === 'FULL').length;
    const unknown = filtered.filter((i) => i.avail.state === 'UNKNOWN').length;
    const demoCount = filtered.filter((i) => i.fac.isDemo || i.forecast.dataOrigin === 'demo_baseline').length;
    const validPcts = filtered.map((i) => i.activePct).filter((v): v is number => v !== null);
    const avgPct =
      validPcts.length > 0 ? Math.round(validPcts.reduce((a, b) => a + b, 0) / validPcts.length) : 0;
    return { total, free, limited, full, unknown, demoCount, avgPct };
  }, [filtered]);

  const selectedItem = useMemo(
    () => enriched.find((i) => i.fac.id === selectedId) || null,
    [enriched, selectedId]
  );

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const centerLat = facilities[0]?.lat ?? 21.1458;
    const centerLng = facilities[0]?.lng ?? 79.0882;
    const map = L.map(containerRef.current, {
      center: [centerLat, centerLng],
      zoom: 12,
      zoomControl: true,
    });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);
    layerGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group) return;
    group.clearLayers();

    // Restricted road segments overlay
    if (showRestricted) {
      restrictedSegments.forEach((seg) => {
        if (!seg.coordinates || seg.coordinates.length < 2) return;
        const latlngs = seg.coordinates.map((c) => [c.lat, c.lng] as [number, number]);
        L.polyline(latlngs, {
          color: '#e11d48',
          weight: 5,
          dashArray: '8, 6',
          opacity: 0.8,
        })
          .bindTooltip(`Restricted: ${seg.roadName} (${seg.restrictionType.replace(/_/g, ' ')})`)
          .addTo(group);
      });
    }

    // Translucent radial congestion heatmap circles + facility markers
    filtered.forEach((item) => {
      const { fac, avail, activePct, demandLevel } = item;
      const color = getHeatColor(activePct, avail.state);
      const radiusMeters =
        avail.state === 'UNKNOWN' || avail.state === 'CLOSED'
          ? 240
          : 260 + Math.round(((activePct ?? 40) / 100) * 420);

      // Outer heat glow ring
      L.circle([fac.lat, fac.lng], {
        radius: radiusMeters,
        color,
        weight: 0,
        fillColor: color,
        fillOpacity: activePct !== null && activePct >= 75 ? 0.24 : 0.14,
      }).addTo(group);

      // Inner density core
      L.circle([fac.lat, fac.lng], {
        radius: Math.round(radiusMeters * 0.48),
        color,
        weight: 0,
        fillColor: color,
        fillOpacity: avail.state === 'UNKNOWN' ? 0.18 : 0.28,
      }).addTo(group);

      const isSelected = selectedId === fac.id;
      const marker = L.circleMarker([fac.lat, fac.lng], {
        radius: isSelected ? 10 : 7,
        fillColor: color,
        color: isSelected ? '#0f172a' : '#ffffff',
        weight: isSelected ? 3 : 2,
        opacity: 1,
        fillOpacity: 1,
      });
      marker.on('click', () => setSelectedId(fac.id));
      const pctText = activePct === null ? 'UNKNOWN' : `${activePct}%`;
      marker.bindTooltip(
        `${fac.name} · ${pctText} (${demandLevel})${horizon !== 'now' ? ` [${horizon}]` : ''}`,
        { direction: 'top', offset: [0, -8] }
      );
      marker.addTo(group);
    });

    // Traffic risk hotspot rings (from obstruction reports + restricted roads + pressure)
    if (showHotspots) {
      hotspots.forEach((hs) => {
        if (hs.obstructionReportCount === 0 && hs.severity === 'moderate') return;
        const ringColor = hs.severity === 'critical' ? '#be123c' : '#f59e0b';
        L.circle([hs.lat, hs.lng], {
          radius: 170,
          color: ringColor,
          weight: 2,
          dashArray: '4, 4',
          fillOpacity: 0,
        })
          .bindTooltip(`Hotspot (${hs.labelKind}): ${hs.areaLabel} — ${hs.obstructionReportCount} report(s)`)
          .addTo(group);
      });
    }
  }, [filtered, restrictedSegments, hotspots, showRestricted, showHotspots, selectedId, horizon]);

  return (
    <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
      <div className="px-4 py-3.5 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-emerald-700" />
            <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
          </div>
          <p className="text-xs text-slate-600 mt-0.5">
            2D geospatial view using actual facility coordinates.{' '}
            {horizon === 'now'
              ? 'Displays current observed/demo occupancy.'
              : `Displays +${horizon} forecast (${stats.demoCount > 0 ? 'includes DEMO PREDICTION baseline' : 'observed history'}).`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {([
            { id: 'now', label: 'Current' },
            { id: '30m', label: '+30m' },
            { id: '1h', label: '+1h' },
            { id: '2h', label: '+2h' },
          ] as Array<{ id: TimeHorizon; label: string }>).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setHorizon(opt.id)}
              className={`px-2.5 py-1 text-xs font-medium rounded-lg border transition-colors ${
                horizon === opt.id
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Filters & summary KPIs */}
      <div className="px-4 py-2.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5 bg-white text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as ParkingCategory | 'all')}
            className="px-2.5 py-1 border border-slate-300 rounded-lg bg-white text-slate-800"
            aria-label="Filter heatmap by category"
          >
            <option value="all">All categories</option>
            <option value="commercial_building">Commercial</option>
            <option value="municipal_lot">Municipal Lot</option>
            <option value="roadside_bay">Roadside Bay</option>
            <option value="side_lane">Side Lane</option>
            <option value="vacant_plot">Vacant Plot</option>
            <option value="private_institutional">Institutional</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as AvailabilityState | 'all')}
            className="px-2.5 py-1 border border-slate-300 rounded-lg bg-white text-slate-800"
            aria-label="Filter heatmap by availability status"
          >
            <option value="all">All statuses</option>
            <option value="FREE">FREE</option>
            <option value="LIMITED">LIMITED</option>
            <option value="FULL">FULL</option>
            <option value="UNKNOWN">UNKNOWN</option>
            <option value="CLOSED">CLOSED</option>
          </select>

          <select
            value={demandFilter}
            onChange={(e) => setDemandFilter(e.target.value as DemandLevel | 'all')}
            className="px-2.5 py-1 border border-slate-300 rounded-lg bg-white text-slate-800"
            aria-label="Filter heatmap by demand level"
          >
            <option value="all">All demand levels</option>
            <option value="VERY HIGH">VERY HIGH (90%+)</option>
            <option value="HIGH">HIGH (75-89%)</option>
            <option value="MODERATE">MODERATE (45-74%)</option>
            <option value="LOW">LOW (&lt;45%)</option>
          </select>

          <label className="inline-flex items-center gap-1.5 text-slate-700 cursor-pointer ml-1">
            <input
              type="checkbox"
              checked={showRestricted}
              onChange={(e) => setShowRestricted(e.target.checked)}
              className="rounded border-slate-300 text-rose-600"
            />
            Restricted roads
          </label>
          <label className="inline-flex items-center gap-1.5 text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={showHotspots}
              onChange={(e) => setShowHotspots(e.target.checked)}
              className="rounded border-slate-300 text-amber-600"
            />
            Hotspots
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-3 font-medium tabular-nums text-slate-700">
          <span>{stats.total} sites</span>
          <span className="text-emerald-700">{stats.free} FREE</span>
          <span className="text-amber-700">{stats.limited} LTD</span>
          <span className="text-rose-700">{stats.full} FULL</span>
          <span className="text-slate-500">{stats.unknown} UNK</span>
          <span className="text-slate-900">Avg {stats.avgPct}%</span>
        </div>
      </div>

      {/* Map + Detail Panel */}
      <div className="relative">
        <div ref={containerRef} className={`w-full ${heightClass}`} />

        {selectedItem && (
          <div className="absolute top-3 right-3 z-[400] w-72 max-w-[calc(100%-1.5rem)] bg-white/95 backdrop-blur-sm border border-slate-200 rounded-xl shadow-lg p-3.5 text-xs space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-semibold text-slate-900 truncate">{selectedItem.fac.name}</p>
                <p className="text-slate-500 flex items-center gap-1 mt-0.5">
                  <MapPin className="w-3 h-3 shrink-0" />
                  {selectedItem.fac.area || selectedItem.fac.address}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                aria-label="Close facility detail"
                className="p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-100">
              <div>
                <span className="text-slate-500 block">Status</span>
                <span className="font-semibold text-slate-900">{selectedItem.avail.state}</span>
              </div>
              <div>
                <span className="text-slate-500 block">Category</span>
                <span className="font-medium text-slate-800">{CATEGORY_SHORT_LABELS[selectedItem.fac.category]}</span>
              </div>
              <div>
                <span className="text-slate-500 block">
                  {horizon === 'now' ? 'Occupancy' : `Forecast (${horizon})`}
                </span>
                <span className="font-semibold text-slate-900 tabular-nums">
                  {selectedItem.activePct === null ? 'UNKNOWN' : `${selectedItem.activePct}% (${selectedItem.demandLevel})`}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Data Origin</span>
                <span className="font-medium text-slate-800">
                  {selectedItem.fac.isDemo || selectedItem.forecast.dataOrigin === 'demo_baseline'
                    ? 'Simulated / Demo'
                    : 'Observed'}
                </span>
              </div>
            </div>

            {selectedItem.point && (
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-2 text-slate-700">
                <p className="font-medium flex items-center gap-1">
                  <Activity className="w-3 h-3 text-emerald-600" />
                  {selectedItem.point.headline}
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Confidence: {selectedItem.point.confidencePct}% · {selectedItem.point.dataOrigin === 'demo_baseline' ? 'DEMO PREDICTION' : 'Observed history'}
                </p>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Honest legend footer */}
      <div className="px-4 py-2 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-600" /> Low (&lt;45%)
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-amber-600" /> Moderate (45-74%)
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-orange-600" /> High (75-89%)
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-red-600" /> Very High (90%+)
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-slate-500" /> Unknown
          </span>
          <span className="inline-flex items-center gap-1">
            <ShieldAlert className="w-3 h-3 text-rose-600" /> Restricted Zone
          </span>
          <span className="inline-flex items-center gap-1">
            <AlertTriangle className="w-3 h-3 text-amber-600" /> Risk Ring
          </span>
        </div>
        <span className="text-slate-500">
          Estimated from facility occupancy & reports — not live traffic camera speed feeds
        </span>
      </div>
    </div>
  );
};
