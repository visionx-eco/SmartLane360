import React from 'react';
import { ArrowRight, CheckCircle2, MapPin, QrCode, ShieldCheck } from 'lucide-react';
import { CATEGORY_LABELS } from '../lib/availabilityEngine';
import { ParkingCategory } from '../types/smartlane';

interface LandingSectionProps {
  approvedCount: number;
  totalCapacity: number;
  onExploreParking: () => void;
  onOpenRoadside: () => void;
  onOpenOwnerPortal: () => void;
}

const CATEGORY_CARDS: Array<{ key: ParkingCategory; summary: string }> = [
  {
    key: 'side_lane',
    summary: 'Officially permitted side lanes with one-way entry, exit rules, and vehicle-class limits.',
  },
  {
    key: 'municipal_lot',
    summary: 'Public municipal parking plazas with transparent tariffs, operating hours, and live gate counts.',
  },
  {
    key: 'commercial_building',
    summary: 'Shopping malls and office podiums with documented permission for public visitor parking.',
  },
  {
    key: 'vacant_plot',
    summary: 'Authorized vacant plots converted into structured off-street parking near transit corridors.',
  },
  {
    key: 'roadside_bay',
    summary: 'Demarcated roadside bays with curb-side details, bay-level clarity, and strict no-park exclusions.',
  },
  {
    key: 'private_institutional',
    summary: 'Hospitals, colleges, and institutional campuses where visitor parking is explicitly permitted.',
  },
];

export const LandingSection: React.FC<LandingSectionProps> = ({
  approvedCount,
  totalCapacity,
  onExploreParking,
  onOpenRoadside,
  onOpenOwnerPortal,
}) => {
  return (
    <div className="space-y-14 pb-12">
      {/* Hero Split */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        <div className="lg:col-span-6 flex flex-col justify-between bg-slate-900 text-white rounded-2xl p-8 md:p-10">
          <div className="space-y-5">
            <div className="text-xs font-medium text-emerald-400 tracking-wide">
              Nagpur Demonstration Network · Team NEXORA · Junction 2027
            </div>
            <h1 className="text-3xl md:text-5xl font-bold tracking-tight leading-[1.12] text-balance">
              Find. Verify. Park. Move.
            </h1>
            <p className="text-slate-300 text-base leading-relaxed max-w-xl">
              SmartLane connects drivers, parking operators, and municipal authorities across six legally verified parking categories—so empty road shoulders are never mistaken for legal parking.
            </p>
          </div>

          <div className="pt-8 space-y-6">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={onExploreParking}
                className="inline-flex items-center gap-2 px-5 py-3 bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Find Verified Parking
                <ArrowRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onOpenRoadside}
                className="inline-flex items-center gap-2 px-5 py-3 bg-slate-800 hover:bg-slate-700 text-slate-100 text-sm font-medium rounded-lg border border-slate-700 transition-colors whitespace-nowrap shrink-0"
              >
                Roadside Bay Intelligence
              </button>
            </div>

            <div className="grid grid-cols-3 gap-3 sm:gap-4 border-t border-slate-800 pt-5 text-xs">
              <div>
                <div className="text-xl sm:text-2xl font-bold text-white tabular-nums">{approvedCount}</div>
                <div className="text-slate-400 mt-0.5">Verified Demo Sites</div>
              </div>
              <div>
                <div className="text-xl sm:text-2xl font-bold text-white tabular-nums">{totalCapacity}</div>
                <div className="text-slate-400 mt-0.5">Authorized Bays</div>
              </div>
              <div>
                <div className="text-xl sm:text-2xl font-bold text-emerald-400 tabular-nums">6</div>
                <div className="text-slate-400 mt-0.5">Facility Categories</div>
              </div>
            </div>
          </div>
        </div>

        <div className="lg:col-span-6 relative rounded-2xl overflow-hidden border border-slate-200 bg-slate-900 min-h-[340px]">
          <img
            src="/src/assets/images/hero_smartlane_nagpur_1797512219478.jpg"
            alt="Organized Nagpur urban corridor with verified roadside parking bays"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-950/20 to-transparent flex items-end p-6">
            <div className="text-white max-w-lg">
              <p className="text-xs text-emerald-300 font-medium">Core Legal Principle</p>
              <p className="text-sm md:text-base font-medium mt-1">
                Only authority-verified facilities enter driver recommendations. Stale occupancy feeds automatically degrade to UNKNOWN rather than guessing availability.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Six Authorized Categories */}
      <section className="space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 pb-4">
          <div>
            <h2 className="text-2xl font-bold text-slate-900">Six Unified Parking Categories</h2>
            <p className="text-sm text-slate-600 mt-1">
              Every facility requires documented legal permission, exact entrance coordinates, and a verified availability source.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenOwnerPortal}
            className="text-sm font-medium text-emerald-700 hover:text-emerald-800 whitespace-nowrap shrink-0 self-start md:self-auto"
          >
            Register a Facility as Operator &rarr;
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {CATEGORY_CARDS.map((item, idx) => (
            <div
              key={item.key}
              className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between hover:border-emerald-400 transition-colors"
            >
              <div>
                <div className="text-xs font-mono text-slate-400 tabular-nums">0{idx + 1}</div>
                <h3 className="text-base font-semibold text-slate-900 mt-1">
                  {CATEGORY_LABELS[item.key]}
                </h3>
                <p className="text-sm text-slate-600 mt-2 leading-relaxed">{item.summary}</p>
              </div>
              <button
                type="button"
                onClick={onExploreParking}
                className="mt-4 text-xs font-semibold text-emerald-700 hover:text-emerald-800 self-start"
              >
                Explore category &rarr;
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* Trust & Verification Pillars */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-6 bg-white border border-slate-200 rounded-2xl p-6 md:p-8">
        <div className="space-y-2">
          <ShieldCheck className="w-5 h-5 text-emerald-600" />
          <h3 className="text-base font-semibold text-slate-900">Server-Enforced Legal Gate</h3>
          <p className="text-sm text-slate-600 leading-relaxed">
            Owners cannot approve their own facilities. Authority accounts verify documents, entrance sightlines, and validity dates before drivers ever see a listing.
          </p>
        </div>
        <div className="space-y-2">
          <QrCode className="w-5 h-5 text-emerald-600" />
          <h3 className="text-base font-semibold text-slate-900">Atomic Booking & Single-Use QR</h3>
          <p className="text-sm text-slate-600 leading-relaxed">
            Reservations lock capacity inside atomic database transactions to block concurrent overbooking. QR passes validate once at the gate and expire after their arrival window.
          </p>
        </div>
        <div className="space-y-2">
          <MapPin className="w-5 h-5 text-emerald-600" />
          <h3 className="text-base font-semibold text-slate-900">Honest Availability Engine</h3>
          <p className="text-sm text-slate-600 leading-relaxed">
            Each listing displays its live source, confidence, and update age. Data older than the freshness threshold is marked UNKNOWN—never misrepresented as FREE.
          </p>
        </div>
      </section>

      <div className="bg-slate-100 border border-slate-200 rounded-xl px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
          <span>
            <strong>DEMO / SIMULATED NOTICE:</strong> Nagpur coordinates, facility permits, and CV/sensor counts are synthetic demonstration records and do not represent live municipal agency partnerships.
          </span>
        </div>
      </div>
    </div>
  );
};
