import 'dotenv/config';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.set('trust proxy', 1);
app.use(express.json({ limit: '512kb' }));

// Sliding-window in-memory rate limiter for sensitive API endpoints
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
function rateLimit(maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${req.ip || 'unknown'}:${req.path}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (bucket.count >= maxRequests) {
      return res.status(429).json({ error: 'Rate limit exceeded. Please wait a moment before trying again.' });
    }
    bucket.count += 1;
    return next();
  };
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

// Deterministic fallback parser when GEMINI_API_KEY is not configured
function deterministicQueryParse(rawQuery: string) {
  const q = rawQuery.toLowerCase();
  let category: string | null = null;
  if (q.includes('roadside') || q.includes('bay') || q.includes('street') || q.includes('sadak')) {
    category = 'roadside_bay';
  } else if (q.includes('side lane') || q.includes('lane') || q.includes('gali')) {
    category = 'side_lane';
  } else if (q.includes('municipal') || q.includes('nmc') || q.includes('public')) {
    category = 'municipal_lot';
  } else if (q.includes('mall') || q.includes('commercial') || q.includes('complex') || q.includes('office')) {
    category = 'commercial_building';
  } else if (q.includes('plot') || q.includes('vacant') || q.includes('ground')) {
    category = 'vacant_plot';
  } else if (q.includes('hospital') || q.includes('college') || q.includes('institute') || q.includes('campus')) {
    category = 'private_institutional';
  }

  let vehicleType: string | null = null;
  if (
    q.includes('bike') ||
    q.includes('scooter') ||
    q.includes('two wheeler') ||
    q.includes('two-wheeler') ||
    q.includes('2w') ||
    q.includes('बाइक') ||
    q.includes('स्कूटर') ||
    q.includes('பைக்') ||
    q.includes('இருசக்கர')
  ) {
    vehicleType = 'two_wheeler';
  } else if (
    q.includes('car') ||
    q.includes('suv') ||
    q.includes('sedan') ||
    q.includes('4w') ||
    q.includes('कार') ||
    q.includes('गाड़ी') ||
    q.includes('கார்')
  ) {
    vehicleType = 'car';
  }

  let sortBy: string = 'best_match';
  if (
    q.includes('cheap') ||
    q.includes('low price') ||
    q.includes('sasta') ||
    q.includes('affordable') ||
    q.includes('सस्ता') ||
    q.includes('மலிவான') ||
    q.includes('குறைந்த விலை')
  ) {
    sortBy = 'lowest_price';
  } else if (
    q.includes('near') ||
    q.includes('closest') ||
    q.includes('paas') ||
    q.includes('पास') ||
    q.includes('பக்கம்') ||
    q.includes('அருகில்')
  ) {
    sortBy = 'nearest';
  } else if (
    q.includes('empty') ||
    q.includes('available') ||
    q.includes('free') ||
    q.includes('खाली') ||
    q.includes('காலி')
  ) {
    sortBy = 'most_available';
  }

  const areas = [
    'sitabuldi', 'dharampeth', 'civil lines', 'sadar', 'ramdaspeth',
    'wardha road', 'mihan', 'itwari', 'mahal', 'shankar nagar', 'medical square',
  ];
  const matchedArea = areas.find((a) => q.includes(a)) || '';

  return {
    searchTerm: matchedArea || rawQuery.trim(),
    category,
    vehicleType,
    coveredOnly: q.includes('covered') || q.includes('shade') || q.includes('indoor'),
    reservationOnly: q.includes('book') || q.includes('reserve') || q.includes('qr'),
    sortBy,
    explanation:
      'Filtered using SmartLane deterministic eligibility and keyword matching. Only legally verified facilities are shown.',
    aiPowered: false,
  };
}

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', aiConfigured: Boolean(getGeminiClient()) });
});

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`Upstream timeout after ${ms}ms`)), ms)),
  ]);
}

function buildDeterministicInsights(summary: Record<string, unknown>) {
  const approvedCount = Number(summary.approvedFacilities ?? 0);
  const totalCap = Number(summary.totalApprovedCapacity ?? 0);
  const totalOcc = Number(summary.totalApprovedOccupied ?? 0);
  const staleCount = Number(summary.staleCount ?? 0);
  const utilPct = totalCap > 0 ? Math.round((totalOcc / totalCap) * 100) : 0;

  return {
    aiPowered: false,
    headline: 'Deterministic Network Demand Summary (Simulated Demo Metrics)',
    insights: [
      `Currently tracking ${approvedCount} approved facilities with ${totalOcc}/${totalCap} spaces occupied (${utilPct}% network utilization).`,
      staleCount > 0
        ? `${staleCount} approved facility feed(s) exceed the freshness threshold and are automatically downgraded to UNKNOWN in driver discovery.`
        : 'All approved facilities currently report fresh occupancy timestamps within the configured freshness threshold.',
      'Sitabuldi and Central Avenue corridors peak between 11:00 and 20:00; directing two-wheelers to authorized side lanes and vacant plots near Metro corridors reduces illegal curb stopping.',
    ],
  };
}

// Natural-language & multilingual parking search intent parser
app.post('/api/ai/search', rateLimit(20, 60_000), async (req, res) => {
  try {
    const query = typeof req.body?.query === 'string' ? req.body.query.trim().slice(0, 300) : '';
    if (!query) {
      return res.status(400).json({ error: 'Search query is required.' });
    }

    const ai = getGeminiClient();
    if (!ai) {
      return res.json(deterministicQueryParse(query));
    }

    const interaction = await withTimeout(
      ai.interactions.create({
        model: 'gemini-4-hydrogen',
        input: `Parse this parking search request into structured SmartLane search filters: "${query}"`,
        system_instruction:
          'You are SmartLane Parking Search Assistant for Nagpur, India. Convert natural language parking requests (in English, Hindi, or Marathi) into structured search filters. Never invent availability, never certify legal parking, and never override legal verification rules. Only extract filter intent.',
        store: false,
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              searchTerm: { type: 'string', description: 'Area, road, or landmark keyword in Nagpur (empty string if none).' },
              category: {
                type: 'string',
                description: 'One of side_lane, municipal_lot, commercial_building, vacant_plot, roadside_bay, private_institutional, or empty string.',
              },
              vehicleType: { type: 'string', description: 'One of two_wheeler, car, other, or empty string.' },
              coveredOnly: { type: 'boolean' },
              reservationOnly: { type: 'boolean' },
              sortBy: { type: 'string', description: 'One of best_match, nearest, lowest_price, most_available.' },
              explanation: { type: 'string', description: 'Helpful 1-sentence explanation in the user language reminding that only verified facilities are eligible.' },
            },
            required: ['searchTerm', 'category', 'vehicleType', 'coveredOnly', 'reservationOnly', 'sortBy', 'explanation'],
          },
        },
      }),
      8000
    );

    const parsed = JSON.parse(interaction.output_text?.trim() || '{}');
    return res.json({
      searchTerm: typeof parsed.searchTerm === 'string' ? parsed.searchTerm : '',
      category: parsed.category || null,
      vehicleType: parsed.vehicleType || null,
      coveredOnly: Boolean(parsed.coveredOnly),
      reservationOnly: Boolean(parsed.reservationOnly),
      sortBy: parsed.sortBy || 'best_match',
      explanation: parsed.explanation || 'Applied smart filters to verified SmartLane facilities.',
      aiPowered: true,
    });
  } catch (error) {
    console.error('AI search error:', error);
    const fallbackQuery = typeof req.body?.query === 'string' ? req.body.query : '';
    return res.json({
      ...deterministicQueryParse(fallbackQuery),
      notice: 'Used deterministic fallback because AI request could not be completed.',
    });
  }
});

// Analytics explanation & estimated roadside demand forecast
app.post('/api/ai/insights', rateLimit(15, 60_000), async (req, res) => {
  const summary = req.body?.summary;
  if (!summary || typeof summary !== 'object') {
    return res.status(400).json({ error: 'Analytics summary payload is required.' });
  }

  try {
    const ai = getGeminiClient();
    if (!ai) {
      return res.json(buildDeterministicInsights(summary as Record<string, unknown>));
    }

    const interaction = await withTimeout(
      ai.interactions.create({
        model: 'gemini-4-hydrogen',
        input: `Analyze this SmartLane Nagpur parking network snapshot and return 3 concise, actionable operational insights: ${JSON.stringify(summary).slice(0, 3000)}`,
        system_instruction:
          'You are a municipal urban mobility analyst for SmartLane. Clearly state that insights are based on current platform data and simulated demonstration metrics. Never claim live government traffic feed integration or certify legal parking.',
        store: false,
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              headline: { type: 'string' },
              insights: {
                type: 'array',
                items: { type: 'string' },
              },
            },
            required: ['headline', 'insights'],
          },
        },
      }),
      8000
    );

    const parsed = JSON.parse(interaction.output_text?.trim() || '{}');
    return res.json({
      aiPowered: true,
      headline: parsed.headline || 'SmartLane AI Demand Analysis',
      insights: Array.isArray(parsed.insights) ? parsed.insights.slice(0, 5) : [],
    });
  } catch (error) {
    console.error('AI insights error:', error);
    return res.json(buildDeterministicInsights(summary as Record<string, unknown>));
  }
});

interface AuthorityAssistantFacilityItem {
  name?: string;
  area?: string;
  category?: string;
  legalStatus?: string;
  availabilityState?: string;
  occupiedSpaces?: number;
  totalCapacity?: number;
  isStale?: boolean;
  isApprovalExpired?: boolean;
  isDemo?: boolean;
  predicted1hPct?: number;
}

interface AuthorityAssistantSnapshot {
  approvedFacilities?: number;
  pendingApprovals?: number;
  totalCapacity?: number;
  totalOccupied?: number;
  fullCount?: number;
  limitedCount?: number;
  unknownCount?: number;
  closedCount?: number;
  openReports?: number;
  obstructionReports?: number;
  restrictedSegments?: number;
  dataMode?: string;
  facilities?: AuthorityAssistantFacilityItem[];
  hotspots?: Array<{ areaLabel?: string; severity?: string; obstructionReportCount?: number; labelKind?: string }>;
  pendingNames?: string[];
}

function buildDeterministicAuthorityAnswer(question: string, snapshot: AuthorityAssistantSnapshot) {
  const q = question.toLowerCase();
  const facilities = Array.isArray(snapshot.facilities) ? snapshot.facilities : [];
  const hotspots = Array.isArray(snapshot.hotspots) ? snapshot.hotspots : [];
  const pendingNames = Array.isArray(snapshot.pendingNames) ? snapshot.pendingNames : [];
  const isDemoMix = facilities.some((f) => f.isDemo) || snapshot.dataMode === 'uninitialized_preview' || snapshot.dataMode === 'live_seeded';
  const originLabel = isDemoMix
    ? 'Mixed / Includes Simulated Demo Data (Deterministic Fallback)'
    : 'Live Firestore Snapshot (Deterministic Fallback)';

  const fullList = facilities.filter((f) => f.availabilityState === 'FULL');
  const staleList = facilities.filter((f) => f.isStale || f.availabilityState === 'UNKNOWN');
  const expiredList = facilities.filter((f) => f.isApprovalExpired);
  const byOccDesc = [...facilities]
    .filter((f) => Number(f.totalCapacity) > 0 && f.availabilityState !== 'UNKNOWN' && f.availabilityState !== 'CLOSED')
    .map((f) => ({
      ...f,
      pct: Math.round(((Number(f.occupiedSpaces) || 0) / Math.max(1, Number(f.totalCapacity))) * 100),
    }))
    .sort((a, b) => b.pct - a.pct);
  const byOccAsc = [...byOccDesc].sort((a, b) => a.pct - b.pct);
  const byPredDesc = [...facilities]
    .filter((f) => typeof f.predicted1hPct === 'number')
    .sort((a, b) => Number(b.predicted1hPct || 0) - Number(a.predicted1hPct || 0));

  const bullets: string[] = [];
  let answer = '';
  let dataBasis: 'observed' | 'predicted' | 'mixed' = 'observed';

  if (q.includes('stale') || q.includes('unknown') || q.includes('fresh') || q.includes('sensor')) {
    answer =
      staleList.length > 0
        ? `${staleList.length} approved facility feed(s) are currently stale or UNKNOWN and hidden from FREE recommendations.`
        : 'All approved facilities currently report fresh occupancy timestamps within their configured freshness limits.';
    staleList.slice(0, 5).forEach((f) => {
      bullets.push(`${f.name || 'Facility'} (${f.area || 'Nagpur'}) — status: ${f.availabilityState || 'UNKNOWN'}`);
    });
  } else if (q.includes('pending') || q.includes('approval') || q.includes('expir') || q.includes('verify')) {
    const pendingCount = Number(snapshot.pendingApprovals ?? pendingNames.length);
    answer = `There are ${pendingCount} facility registration(s) awaiting Authority review and ${expiredList.length} approved facility(ies) with expired authorization.`;
    pendingNames.slice(0, 4).forEach((n) => bullets.push(`Pending review: ${n}`));
    expiredList.slice(0, 4).forEach((f) => bullets.push(`Expired approval: ${f.name || 'Facility'}`));
  } else if (q.includes('full') || q.includes('capacity') || q.includes('no space')) {
    answer =
      fullList.length > 0
        ? `${fullList.length} approved facility(ies) are currently FULL.`
        : 'No approved facilities are currently reporting FULL capacity.';
    fullList.slice(0, 5).forEach((f) => {
      bullets.push(`${f.name || 'Facility'} (${f.area || 'Nagpur'}) — ${f.occupiedSpaces}/${f.totalCapacity} occupied`);
    });
  } else if (q.includes('report') || q.includes('obstruct') || q.includes('complaint') || q.includes('block') || q.includes('hotspot') || q.includes('traffic')) {
    const openReports = Number(snapshot.openReports ?? 0);
    const obstructionReports = Number(snapshot.obstructionReports ?? 0);
    dataBasis = 'mixed';
    answer = `Tracking ${openReports} open community report(s) (${obstructionReports} obstruction/unauthorized) and ${hotspots.length} estimated parking-to-road risk hotspot(s) across ${Number(snapshot.restrictedSegments ?? 0)} restricted road segment(s). Note: parking occupancy alone does not prove live road traffic congestion.`;
    hotspots.slice(0, 4).forEach((h) => {
      bullets.push(`${h.areaLabel || 'Corridor'} — severity: ${h.severity || 'moderate'} (${h.obstructionReportCount || 0} obstruction reports, ${h.labelKind || 'Estimated'})`);
    });
  } else if (q.includes('low') || q.includes('under') || q.includes('empty') || q.includes('unused')) {
    answer =
      byOccAsc.length > 0
        ? `Lowest observed utilization is currently at ${byOccAsc[0].name} (${byOccAsc[0].pct}% occupied).`
        : 'Not enough fresh facility occupancy readings to rank low utilization.';
    byOccAsc.slice(0, 4).forEach((f) => {
      bullets.push(`${f.name || 'Facility'} (${f.area || 'Nagpur'}) — ${f.occupiedSpaces}/${f.totalCapacity} (${f.pct}%)`);
    });
  } else if (q.includes('demand') || q.includes('predict') || q.includes('forecast') || q.includes('next hour') || q.includes('peak')) {
    dataBasis = 'predicted';
    answer =
      byPredDesc.length > 0
        ? `Highest +1 hr projected demand is at ${byPredDesc[0].name} (${byPredDesc[0].predicted1hPct}% forecast). DEMO PREDICTION baseline is applied where historical occupancy logs are insufficient.`
        : 'No approved active facilities are available to generate demand forecasts.';
    byPredDesc.slice(0, 4).forEach((f) => {
      bullets.push(`${f.name || 'Facility'} (${f.area || 'Nagpur'}) — +1 hr forecast: ${f.predicted1hPct}%`);
    });
  } else {
    const cap = Number(snapshot.totalCapacity ?? 0);
    const occ = Number(snapshot.totalOccupied ?? 0);
    const pct = cap > 0 ? Math.round((occ / cap) * 100) : 0;
    dataBasis = 'mixed';
    answer = `Network snapshot: ${Number(snapshot.approvedFacilities ?? facilities.length)} approved facilities, ${occ}/${cap} spaces occupied (${pct}%), ${Number(snapshot.fullCount ?? fullList.length)} FULL, ${Number(snapshot.unknownCount ?? staleList.length)} UNKNOWN/stale, ${Number(snapshot.pendingApprovals ?? 0)} pending approvals, and ${Number(snapshot.openReports ?? 0)} open community reports.`;
    if (byOccDesc[0]) {
      bullets.push(`Highest current occupancy: ${byOccDesc[0].name} (${byOccDesc[0].pct}%)`);
    }
    if (byPredDesc[0]) {
      bullets.push(`Highest +1 hr forecast: ${byPredDesc[0].name} (${byPredDesc[0].predicted1hPct}% — demo/estimated)`);
    }
    if (hotspots[0]) {
      bullets.push(`Top estimated risk area: ${hotspots[0].areaLabel} (${hotspots[0].severity})`);
    }
  }

  return {
    answer,
    bullets,
    dataBasis,
    originLabel,
    generatedAt: new Date().toISOString(),
    aiPowered: false,
  };
}

// Read-only AI Authority Assistant grounded in the provided Firestore network snapshot
app.post('/api/ai/authority-assistant', rateLimit(20, 60_000), async (req, res) => {
  const question = typeof req.body?.question === 'string' ? req.body.question.trim().slice(0, 400) : '';
  const snapshot = (req.body?.snapshot && typeof req.body.snapshot === 'object'
    ? req.body.snapshot
    : {}) as AuthorityAssistantSnapshot;

  if (!question) {
    return res.status(400).json({ error: 'Question is required.' });
  }

  try {
    const ai = getGeminiClient();
    if (!ai) {
      return res.json(buildDeterministicAuthorityAnswer(question, snapshot));
    }

    const interaction = await withTimeout(
      ai.interactions.create({
        model: 'gemini-4-hydrogen',
        input: `Authority question: "${question}"\n\nLive SmartLane Firestore snapshot (JSON, may include demo/simulated baseline fields):\n${JSON.stringify(snapshot).slice(0, 6000)}`,
        system_instruction:
          'You are SmartLane Authority Assistant (STRICTLY READ-ONLY). Answer concisely using ONLY the provided SmartLane snapshot. Never modify data, approve/reject facilities, or invent live traffic camera feeds. Clearly distinguish observed counts, reported community issues, and predicted/demo baseline forecasts. Explicitly note if parking occupancy alone cannot prove live road traffic congestion.',
        store: false,
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              answer: { type: 'string' },
              bullets: {
                type: 'array',
                items: { type: 'string' },
              },
              dataBasis: {
                type: 'string',
                description: 'One of observed, predicted, or mixed.',
              },
            },
            required: ['answer', 'bullets', 'dataBasis'],
          },
        },
      }),
      9000
    );

    const parsed = JSON.parse(interaction.output_text?.trim() || '{}');
    const basis =
      parsed.dataBasis === 'observed' || parsed.dataBasis === 'predicted' || parsed.dataBasis === 'mixed'
        ? parsed.dataBasis
        : 'mixed';
    return res.json({
      answer: typeof parsed.answer === 'string' ? parsed.answer : 'Summary generated from current SmartLane snapshot.',
      bullets: Array.isArray(parsed.bullets) ? parsed.bullets.slice(0, 6).map(String) : [],
      dataBasis: basis,
      originLabel: 'Gemini AI Analysis of Live SmartLane Snapshot (Read-Only)',
      generatedAt: new Date().toISOString(),
      aiPowered: true,
    });
  } catch (error) {
    console.error('AI authority assistant error:', error);
    return res.json(buildDeterministicAuthorityAnswer(question, snapshot));
  }
});

interface OsrmStepRaw {
  name?: string;
  distance?: number;
  duration?: number;
  maneuver?: {
    type?: string;
    modifier?: string;
    exit?: number;
    location?: [number, number];
  };
}

function formatOsrmStepInstruction(step: OsrmStepRaw): string {
  const type = (step.maneuver?.type || 'continue').toLowerCase();
  const modifier = (step.maneuver?.modifier || '').toLowerCase();
  const roadName = typeof step.name === 'string' ? step.name.trim() : '';
  const onto = roadName ? ` onto ${roadName}` : '';
  const onRoad = roadName ? ` on ${roadName}` : '';
  const exit = step.maneuver?.exit;

  if (type === 'arrive') {
    return roadName ? `Arrive at entrance near ${roadName}` : 'Arrive at parking entrance';
  }
  if (type === 'depart') {
    return `Head ${modifier || 'forward'}${onRoad}`;
  }
  if (type === 'roundabout' || type === 'rotary' || type === 'roundabout turn') {
    return `Enter roundabout${exit ? ` (exit ${exit})` : ''}${onto}`;
  }
  if (type === 'exit roundabout' || type === 'exit rotary') {
    return `Exit roundabout${onto}`;
  }
  if (type === 'merge') {
    return `Merge ${modifier || 'ahead'}${onto}`.trim();
  }
  if (type === 'fork') {
    return `Keep ${modifier || 'straight'} at fork${onto}`;
  }
  if (type === 'on ramp' || type === 'off ramp') {
    const label = type === 'on ramp' ? 'Take ramp' : 'Take exit';
    return `${label}${modifier ? ` ${modifier}` : ''}${onto}`;
  }
  if (type === 'turn' || type === 'end of road') {
    if (modifier === 'uturn') return `Make a U-turn${onto}`;
    return `${modifier ? `Turn ${modifier}` : 'Turn'}${onto}`;
  }
  if (type === 'new name' || type === 'continue') {
    if (modifier && modifier !== 'straight') {
      return `Continue ${modifier}${onto}`;
    }
    return `Continue${onto}`;
  }
  const cleanType = type.charAt(0).toUpperCase() + type.slice(1).replace(/_/g, ' ');
  return `${cleanType}${modifier ? ` ${modifier}` : ''}${onto}`;
}

// OSRM Routing proxy with Haversine fallback
app.get('/api/route', rateLimit(60, 60_000), async (req, res) => {
  const fromLat = Number(req.query.fromLat);
  const fromLng = Number(req.query.fromLng);
  const toLat = Number(req.query.toLat);
  const toLng = Number(req.query.toLng);
  const profile = req.query.profile === 'walking' ? 'foot' : 'driving';

  if (
    !Number.isFinite(fromLat) || !Number.isFinite(fromLng) ||
    !Number.isFinite(toLat) || !Number.isFinite(toLng) ||
    Math.abs(fromLat) > 90 || Math.abs(toLat) > 90 ||
    Math.abs(fromLng) > 180 || Math.abs(toLng) > 180
  ) {
    return res.status(400).json({ error: 'Invalid route coordinates.' });
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const osrmUrl = `https://router.project-osrm.org/route/v1/${profile}/${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson&steps=true`;
    const response = await fetch(osrmUrl, { signal: controller.signal });
    clearTimeout(timer);

    if (response.ok) {
      const data = await response.json();
      const route = data?.routes?.[0];
      if (route?.geometry?.coordinates) {
        const rawSteps: OsrmStepRaw[] = Array.isArray(route?.legs?.[0]?.steps)
          ? route.legs[0].steps
          : [];
        const steps = rawSteps
          .filter(
            (s) =>
              Array.isArray(s.maneuver?.location) &&
              s.maneuver!.location!.length >= 2 &&
              Number.isFinite(s.maneuver!.location![0]) &&
              Number.isFinite(s.maneuver!.location![1])
          )
          .map((s) => ({
            instruction: formatOsrmStepInstruction(s),
            maneuverType: s.maneuver?.type || 'continue',
            modifier: s.maneuver?.modifier || '',
            roadName: typeof s.name === 'string' ? s.name.trim() : '',
            distanceMeters: Math.max(0, Math.round(Number(s.distance) || 0)),
            durationSeconds: Math.max(0, Math.round(Number(s.duration) || 0)),
            location: [s.maneuver!.location![1], s.maneuver!.location![0]] as [number, number],
          }));

        return res.json({
          provider: 'OSRM',
          distanceMeters: Math.round(route.distance),
          durationSeconds: Math.round(route.duration),
          coordinates: route.geometry.coordinates.map(([lng, lat]: [number, number]) => [lat, lng]),
          steps,
          turnByTurnAvailable: steps.length > 0,
          estimatedTrafficIncluded: false,
        });
      }
    }
  } catch {
    // Fallback cleanly to geodesic estimate below
  }

  const R = 6371000;
  const dLat = ((toLat - fromLat) * Math.PI) / 180;
  const dLng = ((toLng - fromLng) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((fromLat * Math.PI) / 180) *
      Math.cos((toLat * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  const distanceMeters = Math.round(2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 1.25);
  const speedMps = profile === 'foot' ? 1.3 : 7.5;
  return res.json({
    provider: 'Estimated Geodesic Fallback',
    distanceMeters,
    durationSeconds: Math.round(distanceMeters / speedMps),
    coordinates: [
      [fromLat, fromLng],
      [toLat, toLng],
    ],
    steps: [],
    turnByTurnAvailable: false,
    estimatedTrafficIncluded: false,
  });
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SmartLane server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
