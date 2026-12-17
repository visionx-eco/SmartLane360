import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Car,
  CheckCircle2,
  Clock,
  Compass,
  Filter,
  List,
  Map as MapIcon,
  Navigation,
  Plus,
  QrCode,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  AvailabilityState,
  EvaluatedFacility,
  ParkingCategory,
  ParkingFacility,
  Reservation,
  RestrictedSegment,
  UserProfile,
  Vehicle,
  VehicleType,
} from '../types/smartlane';
import {
  CATEGORY_LABELS,
  CATEGORY_SHORT_LABELS,
  evaluateFacilityForDriver,
  formatMinutesAgo,
  getSourceClassification,
} from '../lib/availabilityEngine';
import { NAGPUR_DESTINATIONS } from '../data/nagpurSeed';
import { SmartLaneMap } from './SmartLaneMap';

interface DriverDiscoveryViewProps {
  facilities: ParkingFacility[];
  restrictedSegments: RestrictedSegment[];
  reservations: Reservation[];
  vehicles: Vehicle[];
  userProfile: UserProfile | null;
  freshnessLimitMin: number;
  defaultLimitedThresholdPct: number;
  uiClockMs: number;
  isDemoPreviewOnly: boolean;
  onRequireAuth: () => void;
  onBookReservation: (params: {
    facility: ParkingFacility;
    vehicle: { id?: string; plateNumber: string; vehicleType: VehicleType };
    arrivalTime: string;
    durationHours: number;
  }) => Promise<Reservation>;
  onOpenQrPass: (res: Reservation) => void;
  onStartNavigation: (res: Reservation) => void;
  onAddVehicle: (payload: { plateNumber: string; vehicleType: VehicleType; label: string }) => Promise<void>;
  onRemoveVehicle: (vehicleId: string) => Promise<void>;
  onSubmitComplaint: (payload: { facilityId?: string; facilityName?: string; category: string; description: string }) => Promise<void>;
}

const STATE_BADGE: Record<AvailabilityState, string> = {
  FREE: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  LIMITED: 'bg-amber-50 text-amber-800 border-amber-200',
  FULL: 'bg-red-50 text-red-800 border-red-200',
  UNKNOWN: 'bg-slate-100 text-slate-700 border-slate-300',
  CLOSED: 'bg-slate-900 text-slate-200 border-slate-800',
};

export const DriverDiscoveryView: React.FC<DriverDiscoveryViewProps> = ({
  facilities,
  restrictedSegments,
  reservations,
  vehicles,
  userProfile,
  freshnessLimitMin,
  defaultLimitedThresholdPct,
  uiClockMs,
  isDemoPreviewOnly,
  onRequireAuth,
  onBookReservation,
  onOpenQrPass,
  onStartNavigation,
  onAddVehicle,
  onRemoveVehicle,
  onSubmitComplaint,
}) => {
  const [subTab, setSubTab] = useState<'discover' | 'bookings' | 'vehicles'>('discover');
  const [viewMode, setViewMode] = useState<'split' | 'map' | 'list'>('split');

  // Location & search state
  const [userLocation, setUserLocation] = useState({
    lat: 21.1458,
    lng: 79.0882,
    label: 'Zero Mile / Sitabuldi, Nagpur',
  });
  const [searchTerm, setSearchTerm] = useState('');
  const [aiQuery, setAiQuery] = useState('');
  const [aiMessage, setAiMessage] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);

  // Filters
  const [selectedCategory, setSelectedCategory] = useState<ParkingCategory | 'all'>('all');
  const [vehicleType, setVehicleType] = useState<VehicleType>('car');
  const [maxDistanceKm, setMaxDistanceKm] = useState<number>(15);
  const [maxPriceInr, setMaxPriceInr] = useState<number>(100);
  const [availableOnly, setAvailableOnly] = useState(false);
  const [reservationOnly, setReservationOnly] = useState(false);
  const [coveredOnly, setCoveredOnly] = useState(false);
  const [open24x7Only, setOpen24x7Only] = useState(false);
  const [sortBy, setSortBy] = useState<'best_match' | 'nearest' | 'lowest_price' | 'most_available'>('best_match');
  const [showFilters, setShowFilters] = useState(false);

  // Selected facility, routing & booking state
  const [selectedFacilityId, setSelectedFacilityId] = useState<string | null>(null);
  const [routeCoords, setRouteCoords] = useState<Array<[number, number]>>([]);
  const [routeInfo, setRouteInfo] = useState<{ provider: string; distanceMeters: number; durationSeconds: number } | null>(null);
  const [routeProfile, setRouteProfile] = useState<'driving' | 'walking'>('driving');
  const [routeLoading, setRouteLoading] = useState(false);

  // Booking form
  const [bookingArrival, setBookingArrival] = useState(() => {
    const d = new Date(Date.now() + 15 * 60000);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  const [bookingHours, setBookingHours] = useState<number>(2);
  const [bookingPlate, setBookingPlate] = useState('');
  const [selectedVehicleId, setSelectedVehicleId] = useState<string>('');
  const [bookingBusy, setBookingBusy] = useState(false);
  const [lastConfirmedReservation, setLastConfirmedReservation] = useState<Reservation | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Complaint / Driver signal form
  const [reportText, setReportText] = useState('');
  const [reportCategory, setReportCategory] = useState('availability_mismatch');
  const [reportBusy, setReportBusy] = useState(false);

  // Vehicle form
  const [newPlate, setNewPlate] = useState('');
  const [newVehLabel, setNewVehLabel] = useState('');
  const [newVehType, setNewVehType] = useState<VehicleType>('car');

  // HARD ELIGIBILITY GATE: Only legally approved facilities ever enter Driver Discovery
  const evaluatedFacilities = useMemo(() => {
    const approved = facilities.filter((f) => f.legalStatus === 'approved');
    const evaluated = approved.map((f) =>
      evaluateFacilityForDriver(
        f,
        userLocation.lat,
        userLocation.lng,
        vehicleType,
        freshnessLimitMin,
        uiClockMs,
        defaultLimitedThresholdPct
      )
    );

    const q = searchTerm.trim().toLowerCase();
    const filtered = evaluated.filter((f) => {
      if (f.isApprovalExpired) return false;
      if (selectedCategory !== 'all' && f.category !== selectedCategory) return false;
      if (!f.eligibleForVehicle) return false;
      if (f.distanceKm > maxDistanceKm) return false;
      if (f.effectiveRateInr > maxPriceInr) return false;
      if (availableOnly && f.availabilityState !== 'FREE' && f.availabilityState !== 'LIMITED') return false;
      if (reservationOnly && !f.reservationSupported) return false;
      if (coveredOnly && !f.covered) return false;
      if (open24x7Only && !f.is24x7) return false;
      if (q) {
        const hay = `${f.name} ${f.address} ${f.area || ''} ${f.roadName || ''} ${CATEGORY_LABELS[f.category]}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      if (sortBy === 'nearest') return a.distanceKm - b.distanceKm;
      if (sortBy === 'lowest_price') return a.effectiveRateInr - b.effectiveRateInr;
      if (sortBy === 'most_available') return b.availableSpaces - a.availableSpaces;
      return b.recommendationScore - a.recommendationScore;
    });

    return filtered;
  }, [
    facilities,
    userLocation,
    vehicleType,
    freshnessLimitMin,
    defaultLimitedThresholdPct,
    uiClockMs,
    searchTerm,
    selectedCategory,
    maxDistanceKm,
    maxPriceInr,
    availableOnly,
    reservationOnly,
    coveredOnly,
    open24x7Only,
    sortBy,
  ]);

  const selectedFacility = useMemo(
    () => evaluatedFacilities.find((f) => f.id === selectedFacilityId) || evaluatedFacilities[0] || null,
    [evaluatedFacilities, selectedFacilityId]
  );

  const handleUseGeolocation = () => {
    if (!navigator.geolocation) {
      setFeedback({ type: 'error', text: 'Geolocation is not supported in this browser.' });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setUserLocation({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          label: 'Your Live GPS Location',
        });
        setFeedback({ type: 'success', text: 'Updated search origin to your current location.' });
      },
      () => {
        setFeedback({
          type: 'error',
          text: 'Location permission declined. Using Nagpur Sitabuldi reference origin.',
        });
      },
      { timeout: 6000 }
    );
  };

  const handleAiSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!aiQuery.trim()) return;
    setAiLoading(true);
    setAiMessage(null);
    try {
      const res = await fetch('/api/ai/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: aiQuery.trim() }),
      });
      const data = await res.json();
      if (data.searchTerm !== undefined) setSearchTerm(data.searchTerm);
      if (data.category) setSelectedCategory(data.category as ParkingCategory);
      else setSelectedCategory('all');
      if (data.vehicleType) setVehicleType(data.vehicleType as VehicleType);
      setCoveredOnly(Boolean(data.coveredOnly));
      setReservationOnly(Boolean(data.reservationOnly));
      if (data.sortBy) setSortBy(data.sortBy);
      setAiMessage(
        `${data.aiPowered ? 'AI Assistant' : 'Smart Filter Fallback'}: ${data.explanation}`
      );
    } catch {
      setAiMessage('Could not reach smart search endpoint. Try keyword filtering below.');
    } finally {
      setAiLoading(false);
    }
  };

  const handleGetDirections = async (fac: EvaluatedFacility, profile: 'driving' | 'walking') => {
    setRouteLoading(true);
    setRouteProfile(profile);
    try {
      const toLat = fac.entranceLat || fac.lat;
      const toLng = fac.entranceLng || fac.lng;
      const res = await fetch(
        `/api/route?fromLat=${userLocation.lat}&fromLng=${userLocation.lng}&toLat=${toLat}&toLng=${toLng}&profile=${profile}`
      );
      const data = await res.json();
      if (Array.isArray(data.coordinates)) {
        setRouteCoords(data.coordinates);
        setRouteInfo({
          provider: data.provider || 'OSRM',
          distanceMeters: data.distanceMeters || 0,
          durationSeconds: data.durationSeconds || 0,
        });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Unable to fetch directions right now.' });
    } finally {
      setRouteLoading(false);
    }
  };

  const handleBook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFacility) return;
    if (!userProfile) {
      onRequireAuth();
      return;
    }
    if (isDemoPreviewOnly) {
      setFeedback({
        type: 'error',
        text: 'Preview Mode: live Firestore database is not seeded yet. An Authority account must initialize the Nagpur Demo Network before live bookings can be persisted.',
      });
      return;
    }

    const chosenVehicle = vehicles.find((v) => v.id === selectedVehicleId);
    const plate = chosenVehicle?.plateNumber || bookingPlate.trim().toUpperCase();
    const vType = chosenVehicle?.vehicleType || vehicleType;
    if (plate.length < 4) {
      setFeedback({ type: 'error', text: 'Select a saved vehicle or enter a valid registration plate.' });
      return;
    }

    setBookingBusy(true);
    setFeedback(null);
    try {
      const created = await onBookReservation({
        facility: selectedFacility,
        vehicle: { id: chosenVehicle?.id, plateNumber: plate, vehicleType: vType },
        arrivalTime: new Date(bookingArrival).toISOString(),
        durationHours: bookingHours,
      });
      setLastConfirmedReservation(created);
      setFeedback({ type: 'success', text: `Reservation confirmed! QR Pass ${created.qrToken} ready.` });
      onOpenQrPass(created);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to confirm reservation.',
      });
    } finally {
      setBookingBusy(false);
    }
  };

  const handleCreateVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userProfile) {
      onRequireAuth();
      return;
    }
    if (newPlate.trim().length < 4 || !newVehLabel.trim()) return;
    await onAddVehicle({
      plateNumber: newPlate.trim().toUpperCase(),
      vehicleType: newVehType,
      label: newVehLabel.trim(),
    });
    setNewPlate('');
    setNewVehLabel('');
  };

  const handleReportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userProfile) {
      onRequireAuth();
      return;
    }
    if (!selectedFacility || reportText.trim().length < 5) return;
    setReportBusy(true);
    try {
      await onSubmitComplaint({
        facilityId: selectedFacility.id,
        facilityName: selectedFacility.name,
        category: reportCategory,
        description: reportText.trim(),
      });
      setReportText('');
      setFeedback({ type: 'success', text: 'Report submitted to SmartLane Authority review queue.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Failed to submit report.' });
    } finally {
      setReportBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Driver Sub-Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg max-w-full">
          <button
            type="button"
            onClick={() => setSubTab('discover')}
            className={`px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
              subTab === 'discover' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Discover Parking
          </button>
          <button
            type="button"
            onClick={() => setSubTab('bookings')}
            className={`px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
              subTab === 'bookings' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            My Bookings ({reservations.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('vehicles')}
            className={`px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
              subTab === 'vehicles' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            My Vehicles ({vehicles.length})
          </button>
        </div>

        <div className="text-xs text-slate-500">
          Origin: <span className="font-medium text-slate-800">{userLocation.label}</span>
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-xl px-4 py-3 text-sm flex flex-wrap items-center justify-between gap-3 border ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {feedback.type === 'success' && lastConfirmedReservation?.status === 'confirmed' && (
              <button
                type="button"
                onClick={() => onStartNavigation(lastConfirmedReservation)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg"
              >
                <Navigation className="w-3.5 h-3.5" />
                Navigate to Parking
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setFeedback(null);
                setLastConfirmedReservation(null);
              }}
              className="text-xs underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {subTab === 'discover' && (
        <div className="space-y-5">
          {/* Search + AI Natural-Language Bar + Destinations */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
              <div className="lg:col-span-5 relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search area, road, or lot (e.g. Sitabuldi, WHC Road)"
                  className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <form onSubmit={handleAiSearch} className="lg:col-span-5 flex gap-2">
                <div className="relative flex-1">
                  <Sparkles className="w-4 h-4 text-emerald-600 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={aiQuery}
                    onChange={(e) => setAiQuery(e.target.value)}
                    placeholder="Ask in EN/HI/MR: 'Two wheeler near Sitabuldi'"
                    className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
                <button
                  type="submit"
                  disabled={aiLoading}
                  className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  {aiLoading ? 'Parsing...' : 'Smart Ask'}
                </button>
              </form>

              <div className="lg:col-span-2 flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleUseGeolocation}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap"
                >
                  <Compass className="w-4 h-4 shrink-0" />
                  My Location
                </button>
              </div>
            </div>

            {aiMessage && (
              <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                {aiMessage}
              </div>
            )}

            {/* Quick Destination Pins + Category Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-slate-500 mr-1">Nagpur Hubs:</span>
                {NAGPUR_DESTINATIONS.map((dest) => (
                  <button
                    key={dest.name}
                    type="button"
                    onClick={() => setUserLocation({ lat: dest.lat, lng: dest.lng, label: dest.name })}
                    className={`px-2.5 py-1 text-xs rounded-md border transition-colors whitespace-nowrap ${
                      userLocation.label === dest.name
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {dest.name}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowFilters((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                >
                  <Filter className="w-3.5 h-3.5" />
                  {showFilters ? 'Hide Filters' : 'Filters'}
                </button>
                <div className="flex items-center bg-slate-100 p-0.5 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setViewMode('split')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md ${viewMode === 'split' ? 'bg-white shadow-xs text-slate-900' : 'text-slate-600'}`}
                  >
                    Split
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('map')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md ${viewMode === 'map' ? 'bg-white shadow-xs text-slate-900' : 'text-slate-600'}`}
                  >
                    <MapIcon className="w-3 h-3" /> Map
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('list')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md ${viewMode === 'list' ? 'bg-white shadow-xs text-slate-900' : 'text-slate-600'}`}
                  >
                    <List className="w-3 h-3" /> List
                  </button>
                </div>
              </div>
            </div>

            {/* 6 Category Filter Bar */}
            <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => setSelectedCategory('all')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  selectedCategory === 'all'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                All 6 Categories
              </button>
              {(Object.keys(CATEGORY_SHORT_LABELS) as ParkingCategory[]).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    selectedCategory === cat
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {CATEGORY_SHORT_LABELS[cat]}
                </button>
              ))}
            </div>

            {showFilters && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 border-t border-slate-100 pt-3 text-xs">
                <div>
                  <label className="block text-slate-500 mb-1">Vehicle Type</label>
                  <select
                    value={vehicleType}
                    onChange={(e) => setVehicleType(e.target.value as VehicleType)}
                    className="w-full px-2.5 py-2 border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="car">Car / 4-Wheeler</option>
                    <option value="two_wheeler">Two-Wheeler</option>
                    <option value="other">Other Vehicle</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-500 mb-1">Sort By</label>
                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                    className="w-full px-2.5 py-2 border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="best_match">Best Match (SmartLane)</option>
                    <option value="nearest">Nearest Distance</option>
                    <option value="lowest_price">Lowest Price</option>
                    <option value="most_available">Most Available</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-500 mb-1">Max Distance: {maxDistanceKm} km</label>
                  <input
                    type="range"
                    min={1}
                    max={20}
                    value={maxDistanceKm}
                    onChange={(e) => setMaxDistanceKm(Number(e.target.value))}
                    className="w-full accent-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-slate-500 mb-1">Max Price: INR {maxPriceInr}/hr</label>
                  <input
                    type="range"
                    min={10}
                    max={100}
                    step={5}
                    value={maxPriceInr}
                    onChange={(e) => setMaxPriceInr(Number(e.target.value))}
                    className="w-full accent-emerald-600"
                  />
                </div>
                <div className="flex flex-col justify-center gap-1.5">
                  <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={availableOnly}
                      onChange={(e) => setAvailableOnly(e.target.checked)}
                      className="accent-emerald-600"
                    />
                    Reliable Free/Limited Only
                  </label>
                  <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={reservationOnly}
                      onChange={(e) => setReservationOnly(e.target.checked)}
                      className="accent-emerald-600"
                    />
                    Supports QR Booking
                  </label>
                  <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={coveredOnly}
                      onChange={(e) => setCoveredOnly(e.target.checked)}
                      className="accent-emerald-600"
                    />
                    Covered Parking
                  </label>
                  <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={open24x7Only}
                      onChange={(e) => setOpen24x7Only(e.target.checked)}
                      className="accent-emerald-600"
                    />
                    Open 24x7
                  </label>
                </div>
              </div>
            )}
          </div>

          {/* Discovery Main Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Results List */}
            {viewMode !== 'map' && (
              <div className={`${viewMode === 'split' ? 'lg:col-span-5' : 'lg:col-span-7'} space-y-3`}>
                <div className="flex items-center justify-between text-xs text-slate-500 px-1">
                  <span>
                    Showing <strong className="text-slate-900 tabular-nums">{evaluatedFacilities.length}</strong> legally verified facilities
                  </span>
                  <span>Unverified / Rejected excluded</span>
                </div>

                {evaluatedFacilities.length === 0 ? (
                  <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-2">
                    <p className="text-sm font-semibold text-slate-900">No verified parking matches your filters</p>
                    <p className="text-xs text-slate-500">
                      Try clearing a category filter, expanding distance, or increasing max hourly price.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3 max-h-[620px] overflow-y-auto pr-1">
                    {evaluatedFacilities.map((fac) => {
                      const isSelected = selectedFacility?.id === fac.id;
                      return (
                        <button
                          key={fac.id}
                          type="button"
                          onClick={() => {
                            setSelectedFacilityId(fac.id);
                            setRouteCoords([]);
                            setRouteInfo(null);
                          }}
                          className={`w-full text-left bg-white rounded-xl p-4 border transition-colors ${
                            isSelected ? 'border-emerald-600 ring-1 ring-emerald-600' : 'border-slate-200 hover:border-slate-300'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <h3 className="text-sm font-semibold text-slate-900 truncate">{fac.name}</h3>
                              <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-1.5">
                                <span>{CATEGORY_SHORT_LABELS[fac.category]}</span>
                                <span aria-hidden="true">·</span>
                                <span className="tabular-nums">{fac.distanceKm} km ({fac.walkingMinutes}m walk)</span>
                                <span aria-hidden="true">·</span>
                                <span className="tabular-nums font-medium text-slate-800">INR {fac.effectiveRateInr}/hr</span>
                              </div>
                            </div>
                            <span
                              className={`px-2 py-0.5 text-[11px] font-semibold rounded border shrink-0 tabular-nums ${STATE_BADGE[fac.availabilityState]}`}
                            >
                              {fac.availabilityState}
                              {fac.availabilityState === 'FREE' || fac.availabilityState === 'LIMITED'
                                ? ` (${fac.availableSpaces})`
                                : ''}
                            </span>
                          </div>

                          <p className="text-xs text-emerald-800 mt-2">{fac.recommendationReason}</p>

                          <div className="mt-2 pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-500">
                            <span>{getSourceClassification(fac.availabilitySource, fac.isDemo).badgeLabel}</span>
                            <span className="tabular-nums">
                              Verified {formatMinutesAgo(fac.minutesSinceUpdate)}
                              {fac.statusDiffersFromPersisted ? ' · Local UNKNOWN override' : ''}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Map + Selected Facility Detail */}
            <div className={`${viewMode === 'split' ? 'lg:col-span-7' : viewMode === 'map' ? 'lg:col-span-12' : 'lg:col-span-5'} space-y-5`}>
              {viewMode !== 'list' && (
                <SmartLaneMap
                  facilities={evaluatedFacilities}
                  restrictedSegments={restrictedSegments}
                  userLocation={userLocation}
                  selectedFacilityId={selectedFacility?.id || null}
                  routeCoords={routeCoords}
                  onSelectFacility={(fac) => {
                    setSelectedFacilityId(fac.id);
                    setRouteCoords([]);
                    setRouteInfo(null);
                  }}
                  heightClass={viewMode === 'map' ? 'h-[520px]' : 'h-[340px]'}
                />
              )}

              {selectedFacility && (
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="grid grid-cols-1 md:grid-cols-12">
                    <div className="md:col-span-5 bg-slate-100 relative min-h-[190px]">
                      {selectedFacility.imageUrl ? (
                        <img
                          src={selectedFacility.imageUrl}
                          alt={selectedFacility.name}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center p-6 text-slate-500 text-xs">
                          {CATEGORY_LABELS[selectedFacility.category]}
                        </div>
                      )}
                      <div className="absolute bottom-2 left-2 right-2 bg-slate-950/80 text-white text-[11px] px-2.5 py-1.5 rounded-lg flex items-center justify-between">
                        <span>Verified: {selectedFacility.approvalRef || 'Authority Approved'}</span>
                        {selectedFacility.isDemo && <span className="text-emerald-300 font-mono">DEMO / SIMULATED</span>}
                      </div>
                    </div>

                    <div className="md:col-span-7 p-5 space-y-4">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="text-xs text-slate-500">
                            {CATEGORY_LABELS[selectedFacility.category]} · {selectedFacility.area || 'Nagpur'}
                          </div>
                          <h3 className="text-lg font-bold text-slate-900 mt-0.5">{selectedFacility.name}</h3>
                          <p className="text-xs text-slate-600 mt-1">{selectedFacility.address}</p>
                        </div>
                        <span
                          className={`px-2.5 py-1 text-xs font-semibold rounded border shrink-0 ${STATE_BADGE[selectedFacility.availabilityState]}`}
                        >
                          {selectedFacility.availabilityState}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs">
                        <div>
                          <span className="text-slate-500 block">Available / Total</span>
                          <span className="font-bold text-slate-900 tabular-nums">
                            {selectedFacility.availabilityState === 'UNKNOWN'
                              ? 'Unknown'
                              : `${selectedFacility.availableSpaces} / ${selectedFacility.totalCapacity}`}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Occupied</span>
                          <span className="font-bold text-slate-900 tabular-nums">
                            {selectedFacility.occupiedSpaces}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Operating Hours</span>
                          <span className="font-semibold text-slate-900">
                            {selectedFacility.operatingHours || '06:00 - 23:00'}
                          </span>
                        </div>
                      </div>

                      <div className="text-xs text-slate-600 space-y-1">
                        <div>
                          <strong>Entrance GPS:</strong>{' '}
                          <span className="font-mono tabular-nums">
                            {(selectedFacility.entranceLat || selectedFacility.lat).toFixed(4)},{' '}
                            {(selectedFacility.entranceLng || selectedFacility.lng).toFixed(4)}
                          </span>
                        </div>
                        <div>
                          <strong>Source:</strong>{' '}
                          {getSourceClassification(selectedFacility.availabilitySource, selectedFacility.isDemo).badgeLabel} ·
                          Verified {formatMinutesAgo(selectedFacility.minutesSinceUpdate)}
                        </div>
                        <div className="text-[11px] text-slate-500 tabular-nums">
                          <strong>Evaluation Sync:</strong>{' '}
                          {selectedFacility.statusDiffersFromPersisted
                            ? `Local UI recalculated ${selectedFacility.availabilityState} (persisted was ${selectedFacility.persistedStatus})`
                            : `Persisted ${selectedFacility.persistedStatus || selectedFacility.availabilityState}`}
                          {selectedFacility.lastEvaluatedAt
                            ? ` · Last evaluated ${new Date(selectedFacility.lastEvaluatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                            : ''}
                          {` · LIMITED <=${selectedFacility.effectiveThresholdPct}%`}
                        </div>
                        <div>
                          <strong>Permitted Vehicles:</strong>{' '}
                          {(selectedFacility.vehicleRestrictions || ['two_wheeler', 'car', 'other'])
                            .map((v) => v.replace('_', '-'))
                            .join(', ')}
                        </div>
                        {selectedFacility.entryExitRestrictions && (
                          <div>
                            <strong>Access Rules:</strong> {selectedFacility.entryExitRestrictions}
                          </div>
                        )}
                        {selectedFacility.amenities && selectedFacility.amenities.length > 0 && (
                          <div>
                            <strong>Amenities:</strong> {selectedFacility.amenities.join(' · ')}
                          </div>
                        )}
                      </div>

                      {/* Navigation to Exact Entrance */}
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          disabled={routeLoading}
                          onClick={() => handleGetDirections(selectedFacility, 'driving')}
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors"
                        >
                          <Navigation className="w-3.5 h-3.5" />
                          Drive to Entrance
                        </button>
                        <button
                          type="button"
                          disabled={routeLoading}
                          onClick={() => handleGetDirections(selectedFacility, 'walking')}
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-slate-100 text-slate-800 border border-slate-200 rounded-lg hover:bg-slate-200 transition-colors"
                        >
                          Walk Distance
                        </button>
                        {routeInfo && (
                          <span className="text-xs text-emerald-800 font-medium tabular-nums">
                            {(routeInfo.distanceMeters / 1000).toFixed(2)} km · {Math.max(1, Math.round(routeInfo.durationSeconds / 60))} min ({routeProfile}) via {routeInfo.provider}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Atomic Reservation Form */}
                  <div className="border-t border-slate-200 bg-slate-50 p-5">
                    {selectedFacility.reservationSupported ? (
                      selectedFacility.availabilityState === 'FREE' ||
                      selectedFacility.availabilityState === 'LIMITED' ? (
                        <form onSubmit={handleBook} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                          <div className="sm:col-span-4">
                            <label className="block text-xs font-medium text-slate-700 mb-1">
                              Vehicle ({vehicles.length > 0 ? 'Saved or Plate' : 'Registration Plate'})
                            </label>
                            {vehicles.length > 0 ? (
                              <select
                                value={selectedVehicleId}
                                onChange={(e) => setSelectedVehicleId(e.target.value)}
                                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                              >
                                <option value="">Enter plate manually...</option>
                                {vehicles.map((v) => (
                                  <option key={v.id} value={v.id}>
                                    {v.plateNumber} ({v.label})
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                type="text"
                                value={bookingPlate}
                                onChange={(e) => setBookingPlate(e.target.value)}
                                placeholder="e.g. MH31AB1234"
                                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white font-mono uppercase"
                              />
                            )}
                          </div>

                          {vehicles.length > 0 && !selectedVehicleId && (
                            <div className="sm:col-span-3">
                              <label className="block text-xs font-medium text-slate-700 mb-1">Plate Number</label>
                              <input
                                type="text"
                                value={bookingPlate}
                                onChange={(e) => setBookingPlate(e.target.value)}
                                placeholder="MH31AB1234"
                                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white font-mono uppercase"
                              />
                            </div>
                          )}

                          <div className={vehicles.length > 0 && !selectedVehicleId ? 'sm:col-span-3' : 'sm:col-span-4'}>
                            <label className="block text-xs font-medium text-slate-700 mb-1">Arrival Time</label>
                            <input
                              type="datetime-local"
                              value={bookingArrival}
                              onChange={(e) => setBookingArrival(e.target.value)}
                              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                            />
                          </div>

                          <div className="sm:col-span-2">
                            <label className="block text-xs font-medium text-slate-700 mb-1">Hours</label>
                            <select
                              value={bookingHours}
                              onChange={(e) => setBookingHours(Number(e.target.value))}
                              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                            >
                              {[1, 2, 3, 4, 6, 8, 12].map((h) => (
                                <option key={h} value={h}>
                                  {h} hr{h > 1 ? 's' : ''}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="sm:col-span-12 flex flex-wrap items-center justify-between gap-3 pt-1">
                            <span className="text-xs text-slate-600 tabular-nums">
                              Estimated Tariff: <strong>INR {selectedFacility.effectiveRateInr * bookingHours}</strong> · Atomic capacity lock + single-use QR pass
                            </span>
                            <button
                              type="submit"
                              disabled={bookingBusy}
                              className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg transition-colors disabled:opacity-50"
                            >
                              <QrCode className="w-4 h-4" />
                              {bookingBusy ? 'Locking Bay...' : 'Reserve & Generate QR Pass'}
                            </button>
                          </div>
                        </form>
                      ) : (
                        <div className="text-xs text-slate-600 flex items-center gap-2">
                          <Clock className="w-4 h-4 text-slate-400" />
                          Booking unavailable because facility availability is currently{' '}
                          <strong>{selectedFacility.availabilityState}</strong>.
                        </div>
                      )
                    ) : (
                      <div className="text-xs text-slate-600">
                        This verified facility operates on walk-in arrival only (advance reservations disabled by operator).
                      </div>
                    )}
                  </div>

                  {/* Driver Supporting Signal / Complaint */}
                  <form onSubmit={handleReportSubmit} className="border-t border-slate-200 p-4 flex flex-wrap items-center gap-2 bg-white">
                    <select
                      value={reportCategory}
                      onChange={(e) => setReportCategory(e.target.value)}
                      className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-slate-50"
                    >
                      <option value="availability_mismatch">Report Availability Mismatch</option>
                      <option value="blocked_entrance">Blocked Entrance / Overcrowding</option>
                      <option value="overcharging">Tariff Discrepancy</option>
                    </select>
                    <input
                      type="text"
                      value={reportText}
                      onChange={(e) => setReportText(e.target.value)}
                      placeholder="Submit driver signal or issue to authority..."
                      className="flex-1 min-w-[200px] px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                    />
                    <button
                      type="submit"
                      disabled={reportBusy || reportText.trim().length < 5}
                      className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-40"
                    >
                      Submit Signal
                    </button>
                  </form>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {subTab === 'bookings' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-bold text-slate-900">My Reservations & QR Passes</h2>
            <span className="text-xs text-slate-500">Server-verified single-use passes</span>
          </div>

          {!userProfile ? (
            <div className="p-8 text-center space-y-3 border border-slate-100 rounded-lg bg-slate-50">
              <p className="text-sm text-slate-700">Sign in to view your reservations and QR entry passes.</p>
              <button
                type="button"
                onClick={onRequireAuth}
                className="px-4 py-2 bg-emerald-600 text-white text-xs font-semibold rounded-lg"
              >
                Sign In with Google
              </button>
            </div>
          ) : reservations.length === 0 ? (
            <div className="p-8 text-center space-y-2 border border-slate-100 rounded-lg bg-slate-50">
              <p className="text-sm font-medium text-slate-800">No reservations yet</p>
              <p className="text-xs text-slate-500">
                Select any verified facility with reservation support in Discover Parking to generate a QR pass.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {reservations.map((res) => {
                const isWindowExpired =
                  res.status === 'confirmed' && Date.now() > Date.parse(res.validUntil);
                const displayStatus = isWindowExpired ? 'EXPIRED (WINDOW CLOSED)' : res.status.toUpperCase();
                return (
                  <div key={res.id} className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900">
                          {res.facilityName || res.facilityId}
                        </span>
                        <span className="text-xs font-mono text-slate-500">{res.qrToken}</span>
                      </div>
                      <div className="text-xs text-slate-600 flex flex-wrap gap-2">
                        <span>Plate: {res.vehiclePlate}</span>
                        <span>·</span>
                        <span className={isWindowExpired ? 'text-rose-700 font-semibold' : ''}>
                          Status: {displayStatus}
                        </span>
                        <span>·</span>
                        <span className="tabular-nums">Duration: {res.durationHours}h (INR {res.estimatedFeeInr ?? 0})</span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto shrink-0">
                      {res.status === 'confirmed' && !isWindowExpired && (
                        <button
                          type="button"
                          onClick={() => onStartNavigation(res)}
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-emerald-600 text-white rounded-lg hover:bg-emerald-500"
                        >
                          <Navigation className="w-3.5 h-3.5" />
                          Navigate to Parking
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onOpenQrPass(res)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800"
                      >
                        <QrCode className="w-3.5 h-3.5" />
                        Open QR Pass
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {subTab === 'vehicles' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h2 className="text-base font-bold text-slate-900">Register a Vehicle</h2>
            {!userProfile ? (
              <button
                type="button"
                onClick={onRequireAuth}
                className="px-4 py-2 bg-emerald-600 text-white text-xs font-semibold rounded-lg"
              >
                Sign In to Save Vehicles
              </button>
            ) : (
              <form onSubmit={handleCreateVehicle} className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Registration Plate</label>
                  <input
                    type="text"
                    required
                    value={newPlate}
                    onChange={(e) => setNewPlate(e.target.value)}
                    placeholder="MH31DX4021"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Vehicle Label</label>
                  <input
                    type="text"
                    required
                    value={newVehLabel}
                    onChange={(e) => setNewVehLabel(e.target.value)}
                    placeholder="White Nexon EV / Activa 6G"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Vehicle Category</label>
                  <select
                    value={newVehType}
                    onChange={(e) => setNewVehType(e.target.value as VehicleType)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="car">Car</option>
                    <option value="two_wheeler">Two-Wheeler</option>
                    <option value="other">Other</option>
                  </select>
                </div>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg"
                >
                  <Plus className="w-4 h-4" /> Add Vehicle
                </button>
              </form>
            )}
          </div>

          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="text-base font-bold text-slate-900">Saved Vehicles</h2>
            {vehicles.length === 0 ? (
              <p className="text-xs text-slate-500">No vehicles saved yet.</p>
            ) : (
              <div className="divide-y divide-slate-200">
                {vehicles.map((v) => (
                  <div key={v.id} className="py-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <Car className="w-4 h-4 text-slate-500" />
                      <div>
                        <div className="text-sm font-mono font-semibold text-slate-900">{v.plateNumber}</div>
                        <div className="text-xs text-slate-500">
                          {v.label} · {v.vehicleType.replace('_', '-')}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onRemoveVehicle(v.id)}
                      className="p-2 text-slate-400 hover:text-rose-600 transition-colors"
                      aria-label={`Remove ${v.plateNumber}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
