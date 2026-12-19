export type UserRole = 'driver' | 'owner' | 'authority';

export type VehicleType = 'two_wheeler' | 'car' | 'other';

export type ParkingCategory =
  | 'side_lane'
  | 'municipal_lot'
  | 'commercial_building'
  | 'vacant_plot'
  | 'roadside_bay'
  | 'private_institutional';

export type LegalStatus =
  | 'draft'
  | 'submitted'
  | 'under_review'
  | 'approved'
  | 'rejected'
  | 'suspended';

export type AvailabilityState = 'FREE' | 'LIMITED' | 'FULL' | 'UNKNOWN' | 'CLOSED';

export type AvailabilitySource =
  | 'cctv_cv'
  | 'bay_sensors'
  | 'gate_counter'
  | 'owner_manual'
  | 'authorized_integration'
  | 'driver_report'
  | 'simulated_demo';

export type AvailabilityEvaluationOrigin =
  | 'scheduled_coordinator'
  | 'immediate_booking'
  | 'immediate_cancellation'
  | 'immediate_checkin'
  | 'immediate_checkout'
  | 'immediate_operator'
  | 'immediate_authority'
  | 'initial_seed';

export interface SchedulerLease {
  id: string;
  holderUid: string;
  holderRole: 'authority' | 'owner';
  holderSessionId: string;
  scope: 'network_all' | 'operator_authorized';
  cycleNumber: number;
  cycleIntervalSec: number;
  acquiredAtMs: number;
  leaseExpiresAtMs: number;
  nextCycleAtMs: number;
  lastCompletedAtMs?: number;
  lastEvaluatedCount: number;
  lastUpdatedCount: number;
  status: 'running' | 'idle' | 'error';
  lastError?: string;
  cycleStartedAtServer?: unknown;
  updatedAtServer?: unknown;
  updatedAt: string;
}

export interface BayReading {
  bayCode: string;
  status: 'free' | 'occupied' | 'uncertain';
  confidence: number;
  vehicleType: VehicleType;
}

export interface UserProfile {
  uid: string;
  name: string;
  email: string;
  phone?: string;
  role: UserRole;
  preferredLanguage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Vehicle {
  id: string;
  ownerId: string;
  plateNumber: string;
  vehicleType: VehicleType;
  label: string;
  isDefault?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ParkingFacility {
  id: string;
  name: string;
  category: ParkingCategory;
  ownerId: string;
  ownerName?: string;
  authorizedOperatorUids?: string[];
  contactPhone?: string;
  address: string;
  area?: string;
  roadName?: string;
  roadSide?: string;
  lat: number;
  lng: number;
  entranceLat: number;
  entranceLng: number;
  imageUrl?: string;
  totalCapacity: number;
  occupiedSpaces: number;
  reservedSpaces?: number;
  capacityByType?: {
    two_wheeler: number;
    car: number;
    other: number;
  };
  vehicleRestrictions?: VehicleType[];
  operatingHours?: string;
  is24x7?: boolean;
  hourlyRateInr?: number;
  twoWheelerRateInr?: number;
  covered?: boolean;
  reservationSupported?: boolean;
  amenities?: string[];
  entryExitRestrictions?: string;
  legalStatus: LegalStatus;
  isClosed: boolean;
  temporaryFull: boolean;
  availabilitySource: AvailabilitySource;
  availabilityConfidence?: number;
  lastUpdatedMs: number;
  lastVerifiedAt?: string;
  lastEvaluatedAt?: string;
  evaluatedStatus?: AvailabilityState;
  limitedThresholdPct?: number;
  freshnessThresholdMin?: number;
  lastStatusReason?: string;
  lastEvaluationOrigin?: AvailabilityEvaluationOrigin;
  approvalRef?: string;
  approvalValidUntil?: string;
  lastReservationId?: string;
  isDemo: boolean;
  documentNames?: string[];
  baySummary?: BayReading[];
  createdAt: string;
  updatedAt: string;
}

export interface VerificationRecord {
  id: string;
  facilityId: string;
  facilityName?: string;
  facilityOwnerId: string;
  authorityUid: string;
  authorityName?: string;
  decision: 'approved' | 'rejected' | 'requested_docs' | 'suspended' | 'revoked';
  reason: string;
  approvalRef?: string;
  validUntil?: string;
  isDemo: boolean;
  createdAt: string;
}

export type RestrictionType =
  | 'no_parking'
  | 'bus_stop'
  | 'fire_access'
  | 'pedestrian_crossing'
  | 'footpath'
  | 'intersection'
  | 'unauthorized_shoulder';

export interface RestrictedSegment {
  id: string;
  roadName: string;
  restrictionType: RestrictionType;
  reason: string;
  coordinates?: Array<{ lat: number; lng: number }>;
  createdBy: string;
  isDemo: boolean;
  createdAt: string;
}

export interface OccupancyLog {
  id: string;
  facilityId: string;
  facilityName?: string;
  facilityOwnerId: string;
  previousCount: number;
  newCount: number;
  source: string;
  note?: string;
  actorUid: string;
  actorName?: string;
  createdAt: string;
}

export type ReservationStatus = 'confirmed' | 'checked_in' | 'completed' | 'cancelled' | 'expired';

export interface Reservation {
  id: string;
  driverId: string;
  driverName?: string;
  facilityId: string;
  facilityName?: string;
  facilityCategory?: string;
  facilityOwnerId: string;
  vehicleId?: string;
  vehiclePlate: string;
  vehicleType: VehicleType;
  arrivalTime: string;
  durationHours: number;
  estimatedFeeInr?: number;
  status: ReservationStatus;
  qrToken: string;
  validFrom: string;
  validUntil: string;
  qrUsedAt?: string | null;
  checkedOutAt?: string | null;
  validatedBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ComplaintStatus =
  | 'open'
  | 'submitted'
  | 'under_review'
  | 'investigating'
  | 'verified'
  | 'resolved'
  | 'rejected';

export type CommunityReportCategory =
  | 'blocked_entrance'
  | 'availability_mismatch'
  | 'unauthorized_parking'
  | 'road_obstruction'
  | 'inaccessible_facility'
  | 'safety_concern'
  | 'incorrect_info'
  | 'overcharging';

export interface Complaint {
  id: string;
  reporterId: string;
  reporterName?: string;
  facilityId?: string;
  facilityName?: string;
  facilityOwnerId?: string;
  locationLabel?: string;
  category: string;
  description: string;
  status: ComplaintStatus;
  resolutionNote?: string;
  actionTaken?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  photoStatus?: 'not_attached' | 'storage_unavailable';
  createdAt: string;
  updatedAt: string;
}

export type DemandLevel = 'LOW' | 'MODERATE' | 'HIGH' | 'VERY HIGH';

export interface DemandPredictionPoint {
  horizonMinutes: 30 | 60 | 120;
  horizonLabel: '+30 min' | '+1 hr' | '+2 hrs';
  predictedForIso: string;
  predictedOccupied: number;
  predictedOccupancyPct: number;
  demandLevel: DemandLevel;
  willLikelyFill: boolean;
  confidencePct: number;
  dataSource: string;
  dataOrigin: 'observed_history' | 'demo_baseline';
  headline: string;
}

export interface FacilityDemandForecast {
  facilityId: string;
  facilityName: string;
  category: ParkingCategory;
  currentOccupancyPct: number;
  dataOrigin: 'observed_history' | 'demo_baseline';
  dataSourceLabel: string;
  historySamplesCount: number;
  generatedAtIso: string;
  advisoryText: string;
  points: DemandPredictionPoint[];
}

export interface AlternativeRecommendation {
  facility: EvaluatedFacility;
  matchScore: number;
  estimatedDriveMinutes: number;
  reasons: string[];
  factors: {
    distanceKm: number;
    availableSpaces: number;
    rateInr: number;
    operatingHours: string;
    verificationRef: string;
    entranceAccess: string;
  };
}

export interface TrafficHotspotInsight {
  id: string;
  areaLabel: string;
  facilityId?: string;
  facilityName?: string;
  lat: number;
  lng: number;
  severity: 'moderate' | 'high' | 'critical';
  labelKind: 'Observed' | 'Reported' | 'Estimated' | 'Simulated';
  nearbyRestrictedCount: number;
  obstructionReportCount: number;
  currentOccupancyPct: number | null;
  summary: string;
  recommendation: string;
}

export interface OccupancyObservation {
  id: string;
  facilityId: string;
  bayCode?: string;
  source: AvailabilitySource;
  classification: 'occupied' | 'available' | 'uncertain';
  confidencePct: number;
  observedAtIso: string;
  adapterName: string;
  isSyntheticDemo: boolean;
}

export interface AppNotification {
  id: string;
  userId: string;
  title: string;
  message: string;
  type: string;
  relatedId?: string;
  read: boolean;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  actorUid: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  details?: string;
  createdAt: string;
}

export type DataSourceMode =
  | 'loading'
  | 'uninitialized_preview'
  | 'live_seeded'
  | 'live_custom'
  | 'error';

export interface EvaluatedFacility extends ParkingFacility {
  availabilityState: AvailabilityState;
  persistedStatus?: AvailabilityState;
  statusDiffersFromPersisted: boolean;
  availableSpaces: number;
  isStale: boolean;
  isApprovalExpired: boolean;
  minutesSinceUpdate: number;
  verifiedAtMs: number;
  effectiveThresholdPct: number;
  effectiveFreshnessMin: number;
  statusReason: string;
  distanceKm: number;
  walkingMinutes: number;
  effectiveRateInr: number;
  eligibleForVehicle: boolean;
  recommendationScore: number;
  recommendationReason: string;
}

export interface NavigationRouteStep {
  instruction: string;
  maneuverType: string;
  modifier: string;
  roadName: string;
  distanceMeters: number;
  durationSeconds: number;
  location: [number, number];
}

export interface NavigationRouteResponse {
  provider: string;
  distanceMeters: number;
  durationSeconds: number;
  coordinates: Array<[number, number]>;
  steps: NavigationRouteStep[];
  turnByTurnAvailable: boolean;
  estimatedTrafficIncluded: boolean;
}

