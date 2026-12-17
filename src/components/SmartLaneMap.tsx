import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import { AvailabilityState, EvaluatedFacility, RestrictedSegment } from '../types/smartlane';
import { CATEGORY_SHORT_LABELS } from '../lib/availabilityEngine';

interface SmartLaneMapProps {
  facilities: EvaluatedFacility[];
  restrictedSegments: RestrictedSegment[];
  userLocation: { lat: number; lng: number; label: string };
  selectedFacilityId: string | null;
  routeCoords?: Array<[number, number]>;
  onSelectFacility: (facility: EvaluatedFacility) => void;
  heightClass?: string;
}

const STATE_COLOR: Record<AvailabilityState, { fill: string; border: string; text: string }> = {
  FREE: { fill: '#059669', border: '#064e3b', text: '#ffffff' },
  LIMITED: { fill: '#d97706', border: '#78350f', text: '#ffffff' },
  FULL: { fill: '#dc2626', border: '#7f1d1d', text: '#ffffff' },
  UNKNOWN: { fill: '#64748b', border: '#334155', text: '#ffffff' },
  CLOSED: { fill: '#0f172a', border: '#020617', text: '#cbd5e1' },
};

export const SmartLaneMap: React.FC<SmartLaneMapProps> = ({
  facilities,
  restrictedSegments,
  userLocation,
  selectedFacilityId,
  routeCoords,
  onSelectFacility,
  heightClass = 'h-[480px]',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [userLocation.lat, userLocation.lng],
      zoom: 13,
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

    // User location marker
    const userIcon = L.divIcon({
      className: 'smartlane-user-marker',
      html: `<div style="width:16px;height:16px;border-radius:9999px;background:#0f172a;border:3px solid #10b981;box-shadow:0 2px 6px rgba(0,0,0,0.35);"></div>`,
      iconSize: [16, 16],
      iconAnchor: [8, 8],
    });
    L.marker([userLocation.lat, userLocation.lng], { icon: userIcon })
      .bindPopup(`<strong>Search Origin</strong><br/>${userLocation.label}`)
      .addTo(group);

    // Restricted road segments (never recommended)
    restrictedSegments.forEach((seg) => {
      if (!seg.coordinates || seg.coordinates.length < 2) return;
      const latlngs = seg.coordinates.map((c) => [c.lat, c.lng] as [number, number]);
      L.polyline(latlngs, {
        color: '#e11d48',
        weight: 5,
        dashArray: '8, 6',
        opacity: 0.85,
      })
        .bindPopup(
          `<div style="min-width:180px"><strong>Restricted: ${seg.roadName}</strong><br/><span style="color:#be123c;font-size:12px;">${seg.restrictionType.replace(/_/g, ' ').toUpperCase()}</span><p style="margin:4px 0 0;font-size:12px;">${seg.reason}</p></div>`
        )
        .addTo(group);
    });

    // Facility & entrance markers
    facilities.forEach((fac) => {
      const style = STATE_COLOR[fac.availabilityState];
      const isSelected = fac.id === selectedFacilityId;
      const labelText =
        fac.availabilityState === 'UNKNOWN'
          ? '?'
          : fac.availabilityState === 'CLOSED'
          ? 'X'
          : `${fac.availableSpaces}`;

      const markerIcon = L.divIcon({
        className: 'smartlane-fac-marker',
        html: `<div style="
          display:flex;align-items:center;gap:4px;
          background:${style.fill};color:${style.text};
          border:2px solid ${isSelected ? '#34d399' : style.border};
          border-radius:8px;padding:3px 7px;font-size:11px;font-weight:700;
          box-shadow:${isSelected ? '0 0 0 3px rgba(16,185,129,0.45)' : '0 2px 6px rgba(15,23,42,0.28)'};
          white-space:nowrap;
        ">
          <span>${fac.category === 'roadside_bay' ? 'RB' : 'P'}</span>
          <span>${labelText}</span>
        </div>`,
        iconSize: [48, 26],
        iconAnchor: [24, 13],
      });

      const marker = L.marker([fac.lat, fac.lng], { icon: markerIcon });
      marker.on('click', () => onSelectFacility(fac));
      marker.bindTooltip(
        `${fac.name} (${CATEGORY_SHORT_LABELS[fac.category]}) · ${fac.availabilityState}`,
        { direction: 'top', offset: [0, -10] }
      );
      marker.addTo(group);

      // Exact entrance marker when selected
      if (isSelected) {
        const entranceIcon = L.divIcon({
          className: 'smartlane-entrance-marker',
          html: `<div style="background:#065f46;color:#fff;font-size:10px;font-weight:700;padding:2px 6px;border-radius:6px;border:1.5px solid #fff;white-space:nowrap;">GATE</div>`,
          iconSize: [42, 20],
          iconAnchor: [21, 10],
        });
        L.marker([fac.entranceLat || fac.lat, fac.entranceLng || fac.lng], { icon: entranceIcon })
          .bindPopup(`<strong>Exact Entrance</strong><br/>${fac.name}`)
          .addTo(group);
      }
    });

    // OSRM / estimated navigation route polyline
    if (routeCoords && routeCoords.length >= 2) {
      L.polyline(routeCoords, {
        color: '#059669',
        weight: 4,
        opacity: 0.9,
      }).addTo(group);
    }
  }, [facilities, restrictedSegments, userLocation, selectedFacilityId, routeCoords, onSelectFacility]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (selectedFacilityId) {
      const target = facilities.find((f) => f.id === selectedFacilityId);
      if (target) {
        map.panTo([target.lat, target.lng], { animate: true });
        return;
      }
    }
    map.panTo([userLocation.lat, userLocation.lng], { animate: true });
  }, [userLocation.lat, userLocation.lng, selectedFacilityId]);

  return (
    <div className="relative rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
      <div ref={containerRef} className={`w-full ${heightClass}`} />
      <div className="bg-white/95 backdrop-blur-sm border-t border-slate-200 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600 inline-block" /> Free
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-amber-600 inline-block" /> Limited
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-red-600 inline-block" /> Full
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-slate-500 inline-block" /> Unknown
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-slate-900 inline-block" /> Closed
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 border-t-2 border-dashed border-rose-600 inline-block" /> Restricted No-Park Zone
          </span>
        </div>
        <span className="text-slate-500">Demo coordinates simulated · OpenStreetMap</span>
      </div>
    </div>
  );
};
