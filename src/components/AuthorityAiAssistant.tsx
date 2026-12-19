import React, { useState } from 'react';
import {
  Complaint,
  DataSourceMode,
  OccupancyLog,
  ParkingFacility,
  RestrictedSegment,
} from '../types/smartlane';
import {
  computeAvailabilityState,
  DEFAULT_FRESHNESS_LIMIT_MIN,
  DEFAULT_LIMITED_THRESHOLD_PCT,
  isApprovalExpired,
} from '../lib/availabilityEngine';
import { predictFacilityDemand } from '../lib/demandPredictionEngine';
import { analyzeParkingToTrafficHotspots } from '../lib/trafficIntelligenceEngine';
import { Bot, Send, ShieldCheck } from 'lucide-react';

interface AuthorityAiAssistantProps {
  facilities: ParkingFacility[];
  complaints: Complaint[];
  restrictedSegments: RestrictedSegment[];
  occupancyLogs: OccupancyLog[];
  dataSourceMode: DataSourceMode;
}

interface AssistantAnswer {
  question: string;
  answer: string;
  bullets: string[];
  dataBasis: 'observed' | 'predicted' | 'mixed';
  originLabel: string;
  generatedAt: string;
  aiPowered: boolean;
}

const QUICK_QUESTIONS = [
  'Which parking facilities are currently FULL?',
  'Which area has highest predicted demand in the next hour?',
  'Which facility feeds are stale or UNKNOWN?',
  'How many pending approvals or expired authorizations exist?',
  'Summarize open obstruction reports and risk hotspots',
  'Which approved facilities have low utilization?',
];

export const AuthorityAiAssistant: React.FC<AuthorityAiAssistantProps> = ({
  facilities,
  complaints,
  restrictedSegments,
  occupancyLogs,
  dataSourceMode,
}) => {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [history, setHistory] = useState<AssistantAnswer[]>([]);

  const ask = async (rawQuestion: string) => {
    const clean = rawQuestion.trim();
    if (!clean) return;
    setLoading(true);
    setError('');

    const nowMs = Date.now();
    const approved = facilities.filter((f) => f.legalStatus === 'approved');
    const pending = facilities.filter(
      (f) => f.legalStatus === 'submitted' || f.legalStatus === 'under_review'
    );
    const evaluated = approved.map((f) => {
      const avail = computeAvailabilityState(
        f,
        DEFAULT_FRESHNESS_LIMIT_MIN,
        nowMs,
        DEFAULT_LIMITED_THRESHOLD_PCT
      );
      const fc = predictFacilityDemand({ facility: f, occupancyLogs, nowMs });
      return {
        name: f.name,
        area: f.area || f.address,
        category: f.category,
        legalStatus: f.legalStatus,
        availabilityState: avail.state,
        occupiedSpaces: f.occupiedSpaces,
        totalCapacity: f.totalCapacity,
        isStale: avail.isStale,
        isApprovalExpired: isApprovalExpired(f.approvalValidUntil, nowMs),
        isDemo: f.isDemo,
        predicted1hPct: fc.points.find((p) => p.horizonMinutes === 60)?.predictedOccupancyPct,
      };
    });

    const hotspots = analyzeParkingToTrafficHotspots({
      facilities,
      restrictedSegments,
      complaints,
      nowMs,
    });
    const openReports = complaints.filter((c) => c.status !== 'resolved' && c.status !== 'rejected');
    const obstructionReports = openReports.filter((c) =>
      ['blocked_entrance', 'unauthorized_parking', 'road_obstruction', 'inaccessible_facility'].includes(c.category)
    );

    const snapshot = {
      approvedFacilities: approved.length,
      pendingApprovals: pending.length,
      pendingNames: pending.slice(0, 6).map((p) => p.name),
      totalCapacity: evaluated.reduce((s, f) => s + f.totalCapacity, 0),
      totalOccupied: evaluated
        .filter((f) => f.availabilityState !== 'UNKNOWN' && f.availabilityState !== 'CLOSED')
        .reduce((s, f) => s + f.occupiedSpaces, 0),
      fullCount: evaluated.filter((f) => f.availabilityState === 'FULL').length,
      limitedCount: evaluated.filter((f) => f.availabilityState === 'LIMITED').length,
      unknownCount: evaluated.filter((f) => f.availabilityState === 'UNKNOWN').length,
      closedCount: evaluated.filter((f) => f.availabilityState === 'CLOSED').length,
      openReports: openReports.length,
      obstructionReports: obstructionReports.length,
      restrictedSegments: restrictedSegments.length,
      dataMode: dataSourceMode,
      facilities: evaluated.slice(0, 30),
      hotspots: hotspots.slice(0, 8).map((h) => ({
        areaLabel: h.areaLabel,
        severity: h.severity,
        obstructionReportCount: h.obstructionReportCount,
        labelKind: h.labelKind,
      })),
    };

    try {
      const resp = await fetch('/api/ai/authority-assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: clean, snapshot }),
      });
      if (!resp.ok) {
        throw new Error(`Assistant request failed (${resp.status})`);
      }
      const data = await resp.json();
      setHistory((prev) => [
        {
          question: clean,
          answer: data.answer || 'No summary returned.',
          bullets: Array.isArray(data.bullets) ? data.bullets : [],
          dataBasis: data.dataBasis || 'mixed',
          originLabel: data.originLabel || 'SmartLane Authority Snapshot',
          generatedAt: data.generatedAt || new Date().toISOString(),
          aiPowered: Boolean(data.aiPowered),
        },
        ...prev.slice(0, 7),
      ]);
      setQuestion('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach Authority Assistant endpoint.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
      <div className="px-5 py-4 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-lg bg-emerald-600/20 border border-emerald-500/40">
            <Bot className="w-4 h-4 text-emerald-400" />
          </div>
          <div>
            <h3 className="text-sm font-semibold">AI Authority Network Assistant</h3>
            <p className="text-xs text-slate-300">
              Read-only Q&amp;A grounded in the current Firestore snapshot (with deterministic fallback)
            </p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2.5 py-1 rounded-full bg-slate-800 text-emerald-300 border border-slate-700">
          <ShieldCheck className="w-3.5 h-3.5" /> Read-Only · Cannot modify records
        </span>
      </div>

      <div className="p-4 space-y-4">
        <div className="flex flex-wrap gap-1.5">
          {QUICK_QUESTIONS.map((q) => (
            <button
              key={q}
              type="button"
              disabled={loading}
              onClick={() => ask(q)}
              className="px-2.5 py-1 text-xs bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg border border-slate-200 transition-colors disabled:opacity-50"
            >
              {q}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            ask(question);
          }}
          className="flex items-center gap-2"
        >
          <input
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about FULL lots, stale feeds, pending approvals, hotspots, or +1h forecast..."
            className="flex-1 min-w-0 px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
          />
          <button
            type="submit"
            disabled={loading || !question.trim()}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-emerald-600 text-white rounded-lg hover:bg-emerald-500 disabled:opacity-50 transition-colors"
          >
            <Send className="w-3.5 h-3.5" />
            {loading ? 'Analyzing...' : 'Ask'}
          </button>
        </form>

        {error && (
          <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
            {error}
          </p>
        )}

        <div className="space-y-3">
          {history.length === 0 ? (
            <div className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl p-4 text-center">
              Select a quick question above or type a query to inspect live network conditions, stale telemetry, approvals, and estimated demand forecasts.
            </div>
          ) : (
            history.map((item, idx) => (
              <div key={`${item.generatedAt}_${idx}`} className="border border-slate-200 rounded-xl p-3.5 bg-slate-50 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-slate-900">Q: {item.question}</p>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span
                      className={`px-2 py-0.5 rounded font-medium ${
                        item.dataBasis === 'predicted'
                          ? 'bg-indigo-100 text-indigo-800'
                          : item.dataBasis === 'observed'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-amber-100 text-amber-900'
                      }`}
                    >
                      {item.dataBasis.toUpperCase()}
                    </span>
                    <span className="text-slate-500">
                      {new Date(item.generatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                    </span>
                  </div>
                </div>
                <p className="text-xs text-slate-800 leading-relaxed">{item.answer}</p>
                {item.bullets.length > 0 && (
                  <ul className="list-disc pl-4 space-y-1 text-xs text-slate-700">
                    {item.bullets.map((b, bi) => (
                      <li key={bi}>{b}</li>
                    ))}
                  </ul>
                )}
                <p className="text-[11px] text-slate-500 pt-1 border-t border-slate-200">
                  Source: {item.originLabel} {item.aiPowered ? '' : '· No external AI call required'}
                </p>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
