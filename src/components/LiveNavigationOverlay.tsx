import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  AlertTriangle,
  ArrowUp,
  CheckCircle2,
  Compass,
  CornerUpLeft,
  CornerUpRight,
  Crosshair,
  Flag,
  MapPin,
  Minus,
  Navigation,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  WifiOff,
  X,
} from 'lucide-react';
import {
  NavigationRouteResponse,
  NavigationRouteStep,
  ParkingFacility,
  Reservation,
  RestrictedSegment,
} from '../types/smartlane';
import {
  advanceRouteProgress,
  ARRIVAL_RADIUS_METERS,
  computeBearingDegrees,
  findRestrictedCorridorWarnings,
  formatDistanceShort,
  formatDurationShort,
  GpsFix,
  isGpsReadingAcceptable,
  OFF_ROUTE_THRESHOLD_METERS,
  ROUTE_RECALC_MIN_INTERVAL_MS,
} from '../lib/navigationEngine';
import { NAGPUR_DESTINATIONS } from '../data/nagpurSeed';

interface LiveNavigationOverlayProps {
  reservation: Reservation;
  facility: ParkingFacility;
  restrictedSegments: RestrictedSegment[];
  onClose: () => void;
  onOpenQrPass: (reservation: Reservation) => void;
}

type NavPhase =
  | 'requesting_permission'
  | 'permission_denied'
  | 'gps_unavailable'
  | 'navigating'
  | 'static_preview';

function ManeuverIcon({ step }: { step: NavigationRouteStep | null }) {
  if (!step) return <Navigation className="w-7 h-7 text-emerald-400 shrink-0" />;
  const type = step.maneuverType.toLowerCase();
  const mod = step.modifier.toLowerCase();

  if (type === 'arrive') {
    return <Flag className="w-7 h-7 text-emerald-400 shrink-0" />;
  }
  if (mod === 'uturn') {
    return <RotateCcw className="w-7 h-7 text-emerald-400 shrink-0" />;
  }
  if (mod.includes('left')) {
    return <CornerUpLeft className="w-7 h-7 text-emerald-400 shrink-0" />;
  }
  if (mod.includes('right')) {
    return <CornerUpRight className="w-7 h-7 text-emerald-400 shrink-0" />;
  }
  return <ArrowUp className="w-7 h-7 text-emerald-400 shrink-0" />;
}

export const LiveNavigationOverlay: React.FC<LiveNavigationOverlayProps> = ({
  reservation,
  facility,
  restrictedSegments,
  onClose,
  onOpenQrPass,
}) => {
  const entranceLat = facility.entranceLat || facility.lat;
  const entranceLng = facility.entranceLng || facility.lng;

  const [phase, setPhase] = useState<NavPhase>('requesting_permission');
  const [gpsFix, setGpsFix] = useState<GpsFix | null>(null);
  const [headingDeg, setHeadingDeg] = useState<number>(0);
  const [gpsWarning, setGpsWarning] = useState<string | null>(null);
  const [permissionReason, setPermissionReason] = useState<string>(
    'SmartLane requires live GPS access to show your vehicle along the driving route. Your GPS coordinates remain in your browser and are not uploaded continuously to Firestore.'
  );

  const [routeData, setRouteData] = useState<NavigationRouteResponse | null>(null);
  const [recalculating, setRecalculating] = useState(false);
  const [routeNotice, setRouteNotice] = useState<string | null>(null);
  const [activeStepIndex, setActiveStepIndex] = useState(0);
  const [autoFollow, setAutoFollow] = useState(true);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [previewHubName, setPreviewHubName] = useState<string>(NAGPUR_DESTINATIONS[0].name);
  const [arrivalDismissed, setArrivalDismissed] = useState(false);

  // Refs for cleanup, throttling, and Leaflet layer mutations without full map resets
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const staticLayerRef = useRef<L.LayerGroup | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const vehicleMarkerRef = useRef<L.Marker | null>(null);

  const watchIdRef = useRef<number | null>(null);
  const routeAbortRef = useRef<AbortController | null>(null);
  const lastRouteFetchMsRef = useRef<number>(0);
  const latestFixRef = useRef<GpsFix | null>(null);
  const headingRef = useRef<number>(0);
  const activeStepRef = useRef<number>(0);
  const autoFollowRef = useRef<boolean>(true);
  const routeDataRef = useRef<NavigationRouteResponse | null>(null);

  useEffect(() => {
    autoFollowRef.current = autoFollow;
  }, [autoFollow]);

  useEffect(() => {
    routeDataRef.current = routeData;
  }, [routeData]);

  const stopGpsWatch = useCallback(() => {
    if (watchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    if (routeAbortRef.current) {
      routeAbortRef.current.abort();
      routeAbortRef.current = null;
    }
  }, []);

  const handleEndNavigation = useCallback(() => {
    stopGpsWatch();
    onClose();
  }, [stopGpsWatch, onClose]);

  // Network connectivity listener
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const fetchRoute = useCallback(
    async (fromLat: number, fromLng: number, reason: 'initial' | 'recalculate' | 'static_preview') => {
      if (routeAbortRef.current) {
        routeAbortRef.current.abort();
      }
      const controller = new AbortController();
      routeAbortRef.current = controller;
      lastRouteFetchMsRef.current = Date.now();
      setRecalculating(true);
      setRouteNotice(null);

      try {
        const url = `/api/route?fromLat=${encodeURIComponent(fromLat)}&fromLng=${encodeURIComponent(
          fromLng
        )}&toLat=${encodeURIComponent(entranceLat)}&toLng=${encodeURIComponent(
          entranceLng
        )}&profile=driving`;
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) {
          throw new Error(`Routing service returned HTTP ${res.status}`);
        }
        const data = (await res.json()) as NavigationRouteResponse;
        if (!Array.isArray(data.coordinates) || data.coordinates.length < 2) {
          throw new Error('Route geometry unavailable.');
        }
        setRouteData(data);
        activeStepRef.current = 0;
        setActiveStepIndex(0);
        if (!data.turnByTurnAvailable) {
          setRouteNotice(
            'OSRM road routing unavailable — displaying straight-line geodesic distance estimate without turn-by-turn steps.'
          );
        } else if (reason === 'recalculate') {
          setRouteNotice('Route recalculated from your current position.');
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        setRouteNotice(
          'Unable to reach OSRM routing server. Retaining last known path or straight-line distance estimate.'
        );
      } finally {
        if (routeAbortRef.current === controller) {
          routeAbortRef.current = null;
        }
        setRecalculating(false);
      }
    },
    [entranceLat, entranceLng]
  );

  const startLiveTracking = useCallback(() => {
    stopGpsWatch();
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setPhase('gps_unavailable');
      setPermissionReason('This browser or device does not expose the Geolocation API.');
      return;
    }

    setPhase('requesting_permission');
    setGpsWarning(null);

    navigator.geolocation.getCurrentPosition(
      (initialPos) => {
        const firstFix: GpsFix = {
          lat: initialPos.coords.latitude,
          lng: initialPos.coords.longitude,
          accuracy: Number.isFinite(initialPos.coords.accuracy) ? initialPos.coords.accuracy : 30,
          heading:
            typeof initialPos.coords.heading === 'number' && Number.isFinite(initialPos.coords.heading)
              ? initialPos.coords.heading
              : null,
          speedMps:
            typeof initialPos.coords.speed === 'number' && Number.isFinite(initialPos.coords.speed)
              ? initialPos.coords.speed
              : null,
          timestampMs: initialPos.timestamp || Date.now(),
        };

        const check = isGpsReadingAcceptable(null, firstFix);
        if (!check.accepted) {
          setPhase('gps_unavailable');
          setPermissionReason(check.reason || 'Initial GPS fix was unusable.');
          return;
        }

        const initialHeading =
          firstFix.heading !== null
            ? firstFix.heading
            : computeBearingDegrees(firstFix.lat, firstFix.lng, entranceLat, entranceLng);

        latestFixRef.current = firstFix;
        headingRef.current = initialHeading;
        setGpsFix(firstFix);
        setHeadingDeg(initialHeading);
        if (check.isLowAccuracy) {
          setGpsWarning(`Low GPS accuracy (±${Math.round(firstFix.accuracy)} m).`);
        }

        setPhase('navigating');
        fetchRoute(firstFix.lat, firstFix.lng, 'initial');

        // Start continuous watchPosition ONLY after permission & initial fix succeed
        watchIdRef.current = navigator.geolocation.watchPosition(
          (pos) => {
            const candidate: GpsFix = {
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
              accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : 35,
              heading:
                typeof pos.coords.heading === 'number' && Number.isFinite(pos.coords.heading)
                  ? pos.coords.heading
                  : null,
              speedMps:
                typeof pos.coords.speed === 'number' && Number.isFinite(pos.coords.speed)
                  ? pos.coords.speed
                  : null,
              timestampMs: pos.timestamp || Date.now(),
            };

            const prev = latestFixRef.current;
            const filter = isGpsReadingAcceptable(prev, candidate);
            if (!filter.accepted) {
              setGpsWarning(filter.reason || 'Filtered inaccurate GPS update.');
              return;
            }

            setGpsWarning(
              filter.isLowAccuracy ? `Weak GPS signal (±${Math.round(candidate.accuracy)} m)` : null
            );

            if (!filter.shouldMoveMarker && prev) {
              // Still refresh accuracy timestamp without jumping vehicle marker
              return;
            }

            let nextHeading = headingRef.current;
            if (candidate.heading !== null) {
              nextHeading = candidate.heading;
            } else if (prev) {
              nextHeading = computeBearingDegrees(prev.lat, prev.lng, candidate.lat, candidate.lng);
            }

            latestFixRef.current = candidate;
            headingRef.current = nextHeading;
            setGpsFix(candidate);
            setHeadingDeg(nextHeading);

            // Check off-route deviation against planned route without spamming /api/route
            const currentRoute = routeDataRef.current;
            if (currentRoute) {
              const snapshot = advanceRouteProgress(
                candidate.lat,
                candidate.lng,
                entranceLat,
                entranceLng,
                currentRoute,
                activeStepRef.current
              );
              activeStepRef.current = snapshot.activeStepIndex;
              setActiveStepIndex(snapshot.activeStepIndex);

              const msSinceLastFetch = Date.now() - lastRouteFetchMsRef.current;
              if (
                snapshot.isOffRoute &&
                msSinceLastFetch >= ROUTE_RECALC_MIN_INTERVAL_MS &&
                !routeAbortRef.current
              ) {
                fetchRoute(candidate.lat, candidate.lng, 'recalculate');
              }
            }
          },
          (watchErr) => {
            if (watchErr.code === 1) {
              stopGpsWatch();
              setPhase('permission_denied');
              setPermissionReason(
                'Location permission was revoked during navigation. Re-enable GPS or use the static hub route preview below.'
              );
            } else if (watchErr.code === 3) {
              setGpsWarning('Waiting for updated GPS signal (timeout)...');
            } else {
              setGpsWarning('GPS signal temporarily unavailable.');
            }
          },
          {
            enableHighAccuracy: true,
            maximumAge: 3000,
            timeout: 12000,
          }
        );
      },
      (err) => {
        if (err.code === 1) {
          setPhase('permission_denied');
          setPermissionReason(
            'Location access was denied. Live turn-by-turn GPS tracking cannot start without location permission.'
          );
        } else {
          setPhase('gps_unavailable');
          setPermissionReason(
            err.message ||
              'Unable to acquire an initial GPS position. You can retry GPS or inspect the static entrance route from a Nagpur hub.'
          );
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 5000,
        timeout: 10000,
      }
    );
  }, [entranceLat, entranceLng, fetchRoute, stopGpsWatch]);

  // Activate navigation permission check once on mount & ensure cleanup on unmount
  useEffect(() => {
    startLiveTracking();
    return () => {
      stopGpsWatch();
    };
  }, [startLiveTracking, stopGpsWatch]);

  const startStaticPreview = (hubName: string) => {
    stopGpsWatch();
    setPreviewHubName(hubName);
    const hub = NAGPUR_DESTINATIONS.find((d) => d.name === hubName) || NAGPUR_DESTINATIONS[0];
    const hubFix: GpsFix = {
      lat: hub.lat,
      lng: hub.lng,
      accuracy: 0,
      heading: computeBearingDegrees(hub.lat, hub.lng, entranceLat, entranceLng),
      speedMps: null,
      timestampMs: Date.now(),
    };
    latestFixRef.current = hubFix;
    headingRef.current = hubFix.heading || 0;
    setGpsFix(hubFix);
    setHeadingDeg(hubFix.heading || 0);
    setPhase('static_preview');
    fetchRoute(hub.lat, hub.lng, 'static_preview');
  };

  // Derived journey telemetry
  const progress = useMemo(() => {
    if (!gpsFix) return null;
    return advanceRouteProgress(
      gpsFix.lat,
      gpsFix.lng,
      entranceLat,
      entranceLng,
      routeData,
      activeStepIndex
    );
  }, [gpsFix, entranceLat, entranceLng, routeData, activeStepIndex]);

  const restrictedWarnings = useMemo(() => {
    return findRestrictedCorridorWarnings(
      routeData?.coordinates || [],
      entranceLat,
      entranceLng,
      restrictedSegments
    );
  }, [routeData, entranceLat, entranceLng, restrictedSegments]);

  // Initialize Leaflet map when entering active map phase
  useEffect(() => {
    if (phase !== 'navigating' && phase !== 'static_preview') {
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        staticLayerRef.current = null;
        routeLayerRef.current = null;
        vehicleMarkerRef.current = null;
      }
      return;
    }

    if (!mapContainerRef.current || mapRef.current) return;

    const initialCenter: [number, number] = gpsFix
      ? [gpsFix.lat, gpsFix.lng]
      : [entranceLat, entranceLng];

    const map = L.map(mapContainerRef.current, {
      center: initialCenter,
      zoom: phase === 'navigating' ? 17 : 14,
      zoomControl: false,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    map.on('dragstart', () => {
      if (autoFollowRef.current) {
        setAutoFollow(false);
      }
    });

    staticLayerRef.current = L.layerGroup().addTo(map);
    routeLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      staticLayerRef.current = null;
      routeLayerRef.current = null;
      vehicleMarkerRef.current = null;
    };
  }, [phase, entranceLat, entranceLng]);

  // Render static destination gate + restricted road segments
  useEffect(() => {
    const group = staticLayerRef.current;
    if (!group) return;
    group.clearLayers();

    restrictedSegments.forEach((seg) => {
      if (!seg.coordinates || seg.coordinates.length < 2) return;
      const latlngs = seg.coordinates.map((c) => [c.lat, c.lng] as [number, number]);
      L.polyline(latlngs, {
        color: '#e11d48',
        weight: 6,
        dashArray: '8, 6',
        opacity: 0.9,
      })
        .bindPopup(
          `<div style="min-width:180px"><strong>Restricted: ${seg.roadName}</strong><br/><span style="color:#be123c;font-size:12px;">${seg.restrictionType.replace(/_/g, ' ').toUpperCase()}</span><p style="margin:4px 0 0;font-size:12px;">${seg.reason}</p></div>`
        )
        .addTo(group);
    });

    // Arrival radius ring + exact vehicle entrance pin
    L.circle([entranceLat, entranceLng], {
      radius: ARRIVAL_RADIUS_METERS,
      color: '#10b981',
      weight: 1.5,
      fillColor: '#10b981',
      fillOpacity: 0.14,
    }).addTo(group);

    const entranceIcon = L.divIcon({
      className: 'smartlane-nav-entrance',
      html: `<div style="display:flex;flex-direction:column;align-items:center;">
        <div style="background:#059669;color:#fff;font-size:11px;font-weight:700;padding:3px 8px;border-radius:8px;border:2px solid #fff;box-shadow:0 3px 10px rgba(0,0,0,0.45);white-space:nowrap;">P GATE</div>
      </div>`,
      iconSize: [64, 28],
      iconAnchor: [32, 14],
    });

    L.marker([entranceLat, entranceLng], { icon: entranceIcon })
      .bindPopup(`<strong>${facility.name}</strong><br/>Vehicle Entrance`)
      .addTo(group);
  }, [restrictedSegments, entranceLat, entranceLng, facility.name, phase]);

  // Render route polyline
  useEffect(() => {
    const group = routeLayerRef.current;
    const map = mapRef.current;
    if (!group) return;
    group.clearLayers();

    if (!routeData || routeData.coordinates.length < 2) return;

    const isOfflineEstimate = !routeData.turnByTurnAvailable;
    // Outer casing for Google Maps-style high contrast
    L.polyline(routeData.coordinates, {
      color: isOfflineEstimate ? '#78350f' : '#065f46',
      weight: 9,
      opacity: 0.85,
    }).addTo(group);

    const mainLine = L.polyline(routeData.coordinates, {
      color: isOfflineEstimate ? '#f59e0b' : '#10b981',
      weight: 5,
      opacity: 0.98,
      dashArray: isOfflineEstimate ? '8, 8' : undefined,
    }).addTo(group);

    if (phase === 'static_preview' && map) {
      map.fitBounds(mainLine.getBounds(), { padding: [50, 70] });
    }
  }, [routeData, phase]);

  // Update moving vehicle marker & auto-follow camera smoothly
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !gpsFix) return;

    const markerHtml = `<div style="
      width:34px;height:34px;border-radius:9999px;
      background:#0f172a;border:3px solid #34d399;
      box-shadow:0 4px 12px rgba(0,0,0,0.45);
      display:flex;align-items:center;justify-content:center;
      transform:rotate(${Math.round(headingDeg)}deg);
      transition:transform 0.25s ease-out;
    ">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="#34d399" stroke="#ffffff" stroke-width="1.5">
        <polygon points="12 2 20 20 12 16 4 20 12 2" />
      </svg>
    </div>`;

    const icon = L.divIcon({
      className: 'smartlane-nav-vehicle',
      html: markerHtml,
      iconSize: [34, 34],
      iconAnchor: [17, 17],
    });

    if (!vehicleMarkerRef.current) {
      vehicleMarkerRef.current = L.marker([gpsFix.lat, gpsFix.lng], {
        icon,
        zIndexOffset: 1000,
      }).addTo(map);
    } else {
      vehicleMarkerRef.current.setLatLng([gpsFix.lat, gpsFix.lng]);
      vehicleMarkerRef.current.setIcon(icon);
    }

    if (autoFollow && phase === 'navigating') {
      map.panTo([gpsFix.lat, gpsFix.lng], { animate: true, duration: 0.4 });
    }
  }, [gpsFix, headingDeg, autoFollow, phase]);

  const handleRecenter = () => {
    const map = mapRef.current;
    setAutoFollow(true);
    if (map && gpsFix) {
      map.setView([gpsFix.lat, gpsFix.lng], Math.max(map.getZoom(), 17), { animate: true });
    }
  };

  const isConfirmed = reservation.status === 'confirmed';
  const isCheckedIn = reservation.status === 'checked_in';
  const showArrivalBanner =
    phase === 'navigating' && progress?.hasArrived && !arrivalDismissed;

  // Permission / GPS Failure Pre-Flight Screen
  if (phase === 'requesting_permission' || phase === 'permission_denied' || phase === 'gps_unavailable') {
    const isBlocked = phase === 'permission_denied' || phase === 'gps_unavailable';
    return (
      <div className="fixed inset-0 z-40 bg-slate-950/95 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
        <div className="bg-white border border-slate-200 rounded-2xl max-w-lg w-full p-6 space-y-5 shadow-2xl">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div
                className={`p-2.5 rounded-xl ${
                  isBlocked ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-700'
                }`}
              >
                <Compass className="w-6 h-6" />
              </div>
              <div>
                <p className="text-xs font-semibold text-emerald-700 uppercase tracking-wide">
                  SmartLane Entrance Navigation
                </p>
                <h2 className="text-lg font-bold text-slate-900">{facility.name}</h2>
              </div>
            </div>
            <button
              type="button"
              onClick={handleEndNavigation}
              aria-label="Close navigation"
              className="p-2 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-100"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div
            className={`rounded-xl p-4 text-xs leading-relaxed border ${
              isBlocked
                ? 'bg-amber-50 border-amber-200 text-amber-950'
                : 'bg-slate-50 border-slate-200 text-slate-700'
            }`}
          >
            {phase === 'requesting_permission' ? (
              <div className="flex items-center gap-2.5">
                <RefreshCw className="w-4 h-4 animate-spin text-emerald-600 shrink-0" />
                <span>
                  <strong>Requesting GPS Permission...</strong> {permissionReason}
                </span>
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="font-bold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  {phase === 'permission_denied'
                    ? 'Live GPS Navigation Not Started (Permission Denied)'
                    : 'Live GPS Signal Unavailable'}
                </div>
                <p>{permissionReason}</p>
              </div>
            )}
          </div>

          {/* Entrance Coordinates & Access Details Always Available */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2 text-xs">
            <div className="font-semibold text-slate-900 flex items-center gap-1.5">
              <MapPin className="w-4 h-4 text-emerald-600" />
              Verified Vehicle Entrance
            </div>
            <div className="text-slate-700">{facility.address}</div>
            <div className="font-mono text-slate-900">
              GPS Entrance: {entranceLat.toFixed(5)}, {entranceLng.toFixed(5)}
            </div>
            {facility.entryExitRestrictions && (
              <div className="text-slate-600">
                <strong>Access Rules:</strong> {facility.entryExitRestrictions}
              </div>
            )}
            <div className="text-slate-500">
              QR Pass: <span className="font-mono font-semibold text-slate-800">{reservation.qrToken}</span>
            </div>
          </div>

          {isBlocked && (
            <div className="border-t border-slate-200 pt-4 space-y-3">
              <div className="text-xs font-semibold text-slate-800">
                Alternative: Static Route Preview (Without Live GPS)
              </div>
              <div className="flex flex-wrap gap-2">
                <select
                  value={previewHubName}
                  onChange={(e) => setPreviewHubName(e.target.value)}
                  className="flex-1 min-w-[180px] px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                >
                  {NAGPUR_DESTINATIONS.map((d) => (
                    <option key={d.name} value={d.name}>
                      From {d.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => startStaticPreview(previewHubName)}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg whitespace-nowrap"
                >
                  Preview Static Route
                </button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => onOpenQrPass(reservation)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-lg hover:bg-emerald-100"
            >
              <QrCode className="w-4 h-4" />
              Open QR Pass
            </button>

            <div className="flex items-center gap-2">
              {isBlocked && (
                <button
                  type="button"
                  onClick={startLiveTracking}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg"
                >
                  Retry GPS Permission
                </button>
              )}
              <button
                type="button"
                onClick={handleEndNavigation}
                className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-900 text-xs font-semibold rounded-lg"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const displayedStep = progress?.nextStep || progress?.currentStep || null;
  const upcomingStep =
    routeData?.steps &&
    progress &&
    progress.activeStepIndex + 2 < routeData.steps.length
      ? routeData.steps[progress.activeStepIndex + 2]
      : null;

  const etaFormatted = progress
    ? new Date(progress.etaMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '--:--';

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-slate-950 text-white">
      {/* Top Compact Navigation Instruction Panel */}
      <div className="bg-slate-900 border-b border-slate-800 px-3 sm:px-5 py-3 space-y-2 shadow-lg z-10">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="w-12 h-12 rounded-xl bg-emerald-950/90 border border-emerald-700/60 flex items-center justify-center shrink-0">
              <ManeuverIcon step={displayedStep} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xl sm:text-2xl font-bold tabular-nums text-emerald-400">
                  {progress?.hasArrived
                    ? 'Arrived'
                    : progress
                    ? formatDistanceShort(progress.distanceToNextTurnMeters)
                    : '...'}
                </span>
                {recalculating && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[11px] font-semibold">
                    <RefreshCw className="w-3 h-3 animate-spin" /> Recalculating...
                  </span>
                )}
                {phase === 'static_preview' && (
                  <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[11px] font-medium">
                    Static Preview ({previewHubName} · No Live GPS)
                  </span>
                )}
              </div>
              <div className="text-sm sm:text-base font-semibold text-white truncate">
                {progress?.hasArrived
                  ? `At ${facility.name} Entrance`
                  : routeData?.turnByTurnAvailable && displayedStep
                  ? displayedStep.instruction
                  : `Drive toward ${facility.name} Entrance`}
              </div>
              <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-0.5">
                {upcomingStep && routeData?.turnByTurnAvailable && (
                  <span className="truncate max-w-xs">Then: {upcomingStep.instruction}</span>
                )}
                <span>
                  {routeData?.provider || 'Calculating'} · Static road speed estimate (no live traffic)
                </span>
                {gpsFix && phase === 'navigating' && (
                  <span className="tabular-nums">GPS ±{Math.round(gpsFix.accuracy)}m</span>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleEndNavigation}
            aria-label="Exit navigation"
            className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Network, GPS, or Off-Route Warnings */}
        {(!isOnline || routeNotice || gpsWarning) && (
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            {!isOnline && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-rose-950 border border-rose-700 text-rose-200">
                <WifiOff className="w-3.5 h-3.5 shrink-0" />
                Offline: route updates unavailable; showing distance to entrance.
              </span>
            )}
            {gpsWarning && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-amber-950 border border-amber-700 text-amber-200">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                {gpsWarning}
              </span>
            )}
            {routeNotice && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-800 border border-slate-700 text-slate-200">
                {routeNotice}
              </span>
            )}
          </div>
        )}

        {/* Restricted Road Corridor Alert (Honest OSRM Disclosure) */}
        {restrictedWarnings.length > 0 && (
          <div className="bg-rose-950/90 border border-rose-700/80 rounded-lg px-3 py-2 text-xs text-rose-100 flex items-start gap-2">
            <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <div>
              <strong>Restricted Zone Notice:</strong> Public OSRM routing cannot inject municipal curb blocks. Watch for{' '}
              {restrictedWarnings
                .slice(0, 2)
                .map(
                  (w) =>
                    `${w.segment.roadName} (${w.segment.restrictionType.replace(/_/g, ' ')}, ~${w.minDistanceMeters}m)`
                )
                .join(' · ')}{' '}
              and enter only via the permitted facility gate.
            </div>
          </div>
        )}
      </div>

      {/* Full-Screen Interactive Map */}
      <div className="flex-1 relative bg-slate-900">
        <div ref={mapContainerRef} className="w-full h-full" />

        {/* Right Floating Map Controls (Zoom + / - and Recenter) */}
        <div className="absolute right-3 top-3 z-[400] flex flex-col gap-2">
          <button
            type="button"
            onClick={() => mapRef.current?.zoomIn()}
            aria-label="Zoom in"
            className="w-10 h-10 rounded-xl bg-slate-900/95 hover:bg-slate-800 border border-slate-700 text-white shadow-lg flex items-center justify-center"
          >
            <Plus className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={() => mapRef.current?.zoomOut()}
            aria-label="Zoom out"
            className="w-10 h-10 rounded-xl bg-slate-900/95 hover:bg-slate-800 border border-slate-700 text-white shadow-lg flex items-center justify-center"
          >
            <Minus className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={handleRecenter}
            aria-label="Recenter on driver"
            className={`px-3 h-10 rounded-xl border shadow-lg flex items-center justify-center gap-1.5 text-xs font-semibold transition-colors ${
              autoFollow
                ? 'bg-emerald-600/95 border-emerald-500 text-white'
                : 'bg-white text-slate-900 border-slate-300 hover:bg-slate-100'
            }`}
          >
            <Crosshair className="w-4 h-4 shrink-0" />
            <span className="hidden sm:inline">{autoFollow ? 'Following' : 'Recenter'}</span>
          </button>
        </div>

        {/* Manual Off-Route Recalculate Button when off-route or static */}
        {progress?.isOffRoute && !recalculating && phase === 'navigating' && (
          <div className="absolute left-3 top-3 z-[400] bg-amber-950/95 border border-amber-700 text-amber-100 text-xs px-3 py-2 rounded-xl shadow-lg flex items-center gap-2">
            <span>Off planned route (~{progress.offRouteDistanceMeters}m · threshold {OFF_ROUTE_THRESHOLD_METERS}m)</span>
            <button
              type="button"
              onClick={() => gpsFix && fetchRoute(gpsFix.lat, gpsFix.lng, 'recalculate')}
              className="px-2 py-1 bg-amber-500 text-slate-950 font-bold rounded-md"
            >
              Reroute Now
            </button>
          </div>
        )}

        {/* Arrival Confirmation Overlay Card */}
        {showArrivalBanner && (
          <div className="absolute inset-x-3 bottom-3 sm:inset-x-auto sm:left-4 sm:bottom-4 sm:max-w-md z-[450] bg-white text-slate-900 border-2 border-emerald-600 rounded-2xl p-4 shadow-2xl space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                <div>
                  <div className="text-xs font-bold uppercase text-emerald-700">
                    Destination Reached ({progress.distanceToEntranceMeters}m to Gate)
                  </div>
                  <h3 className="text-sm font-bold text-slate-900">{facility.name}</h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setArrivalDismissed(true)}
                aria-label="Minimize arrival banner"
                className="p-1 rounded text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isCheckedIn ? (
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-xs text-emerald-900 font-medium">
                QR Pass Verified & Checked In at gate. Welcome to {facility.name}.
              </div>
            ) : (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Single-Use QR Token</span>
                  <span className="font-mono font-bold text-slate-900">{reservation.qrToken}</span>
                </div>
                <p className="text-slate-600 leading-relaxed">
                  <strong>Check-in requires QR gate verification:</strong> GPS arrival alone never marks a booking checked in. Present your valid QR pass to the gate operator.
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => onOpenQrPass(reservation)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold rounded-lg"
                  >
                    <QrCode className="w-4 h-4" />
                    Show QR Pass for Check-In
                  </button>
                  <button
                    type="button"
                    onClick={handleEndNavigation}
                    className="px-3 py-2 bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-lg"
                  >
                    Finish
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Journey Information Panel */}
      <div className="bg-slate-900 border-t border-slate-800 px-3 sm:px-5 py-3 z-10">
        <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-4 sm:gap-6">
            <div>
              <div className="text-lg sm:text-xl font-bold text-emerald-400 tabular-nums">
                {progress
                  ? progress.hasArrived
                    ? 'Arrived'
                    : formatDurationShort(progress.remainingDurationSeconds)
                  : '--'}
              </div>
              <div className="text-[11px] text-slate-400">Est. Duration</div>
            </div>
            <div className="h-8 w-px bg-slate-800" />
            <div>
              <div className="text-base sm:text-lg font-bold text-white tabular-nums">
                {progress ? formatDistanceShort(progress.remainingDistanceMeters) : '--'}
              </div>
              <div className="text-[11px] text-slate-400">Remaining</div>
            </div>
            <div className="h-8 w-px bg-slate-800 hidden xs:block" />
            <div className="hidden xs:block sm:block">
              <div className="text-base sm:text-lg font-bold text-slate-200 tabular-nums">
                {etaFormatted}
              </div>
              <div className="text-[11px] text-slate-400">Est. Arrival</div>
            </div>
            <div className="hidden md:block text-xs text-slate-300 border-l border-slate-800 pl-4">
              <div className="font-semibold text-white truncate max-w-[200px]">{facility.name}</div>
              <div className="text-[11px] text-slate-400">
                Status:{' '}
                <span className="font-semibold text-emerald-400">
                  {isCheckedIn
                    ? 'CHECKED IN'
                    : !isConfirmed
                    ? reservation.status.toUpperCase()
                    : progress?.hasArrived
                    ? 'ARRIVED AT GATE'
                    : phase === 'static_preview'
                    ? 'STATIC HUB PREVIEW'
                    : recalculating
                    ? 'RECALCULATING'
                    : 'LIVE DRIVING'}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 ml-auto">
            {!autoFollow && phase === 'navigating' && (
              <button
                type="button"
                onClick={handleRecenter}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white text-xs font-semibold rounded-lg"
              >
                <Crosshair className="w-3.5 h-3.5" />
                Recenter
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenQrPass(reservation)}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg whitespace-nowrap"
            >
              <QrCode className="w-3.5 h-3.5" />
              QR Pass
            </button>
            <button
              type="button"
              onClick={handleEndNavigation}
              className="px-3.5 py-2 bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold rounded-lg whitespace-nowrap"
            >
              End Navigation
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
