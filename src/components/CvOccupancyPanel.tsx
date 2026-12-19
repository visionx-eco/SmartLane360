import React, { useState } from 'react';
import { ParkingFacility } from '../types/smartlane';
import {
  aggregateValidatedObservations,
  CameraBatchAggregation,
  generateSyntheticCameraBatch,
} from '../lib/occupancyCvService';
import { AlertTriangle, Camera, CheckCircle2, ShieldAlert, XCircle } from 'lucide-react';

interface CvOccupancyPanelProps {
  facility: ParkingFacility;
  onApplyCount?: (newOccupiedCount: number, note: string) => Promise<void>;
}

export const CvOccupancyPanel: React.FC<CvOccupancyPanelProps> = ({
  facility,
  onApplyCount,
}) => {
  const [batch, setBatch] = useState<CameraBatchAggregation | null>(null);
  const [includeInvalid, setIncludeInvalid] = useState(true);
  const [applying, setApplying] = useState(false);
  const [feedback, setFeedback] = useState('');

  const runSimulation = () => {
    setFeedback('');
    const observations = generateSyntheticCameraBatch(facility, includeInvalid);
    const result = aggregateValidatedObservations(facility, observations);
    setBatch(result);
  };

  const handleConfirmApply = async () => {
    if (!batch || batch.suggestedOccupiedCount === null || !onApplyCount) return;
    setApplying(true);
    setFeedback('');
    try {
      await onApplyCount(
        batch.suggestedOccupiedCount,
        `Operator confirmed synthetic CV test batch (${batch.acceptedCount}/${batch.totalObservations} readings valid, avg conf ${batch.averageConfidencePct}%)`
      );
      setFeedback(`Updated occupied count to ${batch.suggestedOccupiedCount}/${facility.totalCapacity} as operator-confirmed test.`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to update occupancy.');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <Camera className="w-4 h-4 text-slate-700" />
            AI Vehicle Occupancy Pipeline (CV / Sensor Adapter)
          </h4>
          <p className="text-xs text-slate-600 mt-0.5">
            Modular bay-detection interface validating confidence (&ge;50%), freshness, and facility approval.
          </p>
        </div>
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded bg-amber-50 text-amber-900 border border-amber-200">
          <AlertTriangle className="w-3 h-3" /> NO LIVE CCTV HARDWARE CONNECTED
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2.5 text-xs">
        <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
          <input
            type="checkbox"
            checked={includeInvalid}
            onChange={(e) => setIncludeInvalid(e.target.checked)}
            className="rounded border-slate-300 text-emerald-600"
          />
          Include synthetic low-confidence (34%) &amp; stale (45m) frames to verify rejection
        </label>
        <button
          type="button"
          onClick={runSimulation}
          className="px-3.5 py-1.5 bg-slate-900 text-white font-semibold rounded-lg hover:bg-slate-800 transition-colors"
        >
          Run Synthetic CV Batch
        </button>
      </div>

      {batch && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-2.5">
              <span className="text-emerald-800 block">Accepted</span>
              <span className="text-base font-bold text-emerald-950 tabular-nums">
                {batch.acceptedCount}/{batch.totalObservations}
              </span>
            </div>
            <div className="bg-rose-50 border border-rose-200 rounded-lg p-2.5">
              <span className="text-rose-800 block">Rejected</span>
              <span className="text-base font-bold text-rose-950 tabular-nums">{batch.rejectedCount}</span>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
              <span className="text-slate-600 block">Avg Confidence</span>
              <span className="text-base font-bold text-slate-900 tabular-nums">{batch.averageConfidencePct}%</span>
            </div>
            <div className="bg-indigo-50 border border-indigo-200 rounded-lg p-2.5">
              <span className="text-indigo-800 block">Suggested Occ.</span>
              <span className="text-base font-bold text-indigo-950 tabular-nums">
                {batch.suggestedOccupiedCount !== null ? `${batch.suggestedOccupiedCount}/${facility.totalCapacity}` : 'N/A'}
              </span>
            </div>
          </div>

          <div className="text-[11px] font-medium text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            {batch.dataOriginLabel}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-1.5">
            {batch.results.map((r) => (
              <div
                key={r.observation.id}
                title={r.reason}
                className={`border rounded-lg p-2 text-[11px] ${
                  !r.accepted
                    ? 'bg-rose-50 border-rose-200 text-rose-900'
                    : r.observation.classification === 'occupied'
                    ? 'bg-slate-100 border-slate-300 text-slate-900'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                }`}
              >
                <div className="flex items-center justify-between font-mono font-semibold">
                  <span>{r.observation.bayCode}</span>
                  {r.accepted ? (
                    <CheckCircle2 className="w-3 h-3 text-emerald-700" />
                  ) : (
                    <XCircle className="w-3 h-3 text-rose-600" />
                  )}
                </div>
                <p className="mt-0.5 capitalize">
                  {r.accepted ? r.observation.classification : 'Rejected'} · {r.observation.confidencePct}%
                </p>
              </div>
            ))}
          </div>

          {batch.rejections.length > 0 && (
            <div className="text-xs bg-rose-50/70 border border-rose-200 rounded-lg p-2.5 space-y-1">
              <p className="font-semibold text-rose-900 flex items-center gap-1">
                <ShieldAlert className="w-3.5 h-3.5" /> Filtered Invalid / Stale Observations
              </p>
              {batch.rejections.map((rej, idx) => (
                <p key={idx} className="text-[11px] text-rose-800">
                  <span className="font-mono font-semibold">{rej.bayCode}:</span> {rej.reason}
                </p>
              ))}
            </div>
          )}

          {onApplyCount && batch.canUpdateAvailability && batch.suggestedOccupiedCount !== null && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-[11px] text-slate-500">
                Synthetic batches never auto-write to Firestore without explicit operator confirmation.
              </span>
              <button
                type="button"
                disabled={applying}
                onClick={handleConfirmApply}
                className="px-3.5 py-1.5 text-xs font-semibold bg-emerald-600 text-white rounded-lg hover:bg-emerald-500 disabled:opacity-50 transition-colors"
              >
                {applying ? 'Applying...' : `Confirm & Apply (${batch.suggestedOccupiedCount})`}
              </button>
            </div>
          )}
        </div>
      )}

      {feedback && (
        <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
          {feedback}
        </p>
      )}
    </div>
  );
};
