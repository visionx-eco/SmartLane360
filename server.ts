import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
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
  if (q.includes('bike') || q.includes('scooter') || q.includes('two wheeler') || q.includes('two-wheeler') || q.includes('2w')) {
    vehicleType = 'two_wheeler';
  } else if (q.includes('car') || q.includes('suv') || q.includes('sedan') || q.includes('4w')) {
    vehicleType = 'car';
  }

  let sortBy: string = 'best_match';
  if (q.includes('cheap') || q.includes('low price') || q.includes('sasta') || q.includes('affordable')) {
    sortBy = 'lowest_price';
  } else if (q.includes('near') || q.includes('closest') || q.includes('paas')) {
    sortBy = 'nearest';
  } else if (q.includes('empty') || q.includes('available') || q.includes('free')) {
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

    const interaction = await ai.interactions.create({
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
    });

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
  try {
    const summary = req.body?.summary;
    if (!summary || typeof summary !== 'object') {
      return res.status(400).json({ error: 'Analytics summary payload is required.' });
    }

    const ai = getGeminiClient();
    if (!ai) {
      return res.json({
        aiPowered: false,
        headline: 'Deterministic Network Demand Summary (Simulated Demo Metrics)',
        insights: [
          'Sitabuldi and Central Avenue corridors experience peak pressure between 11:00 and 20:00; redirect two-wheelers to nearby authorized side lanes.',
          'Facilities with stale availability (>15 min) are automatically downgraded to UNKNOWN in driver discovery to prevent wasted trips.',
          'Expanding verified municipal and vacant-plot capacity near Metro stations reduces illegal curb parking along Wardha Road.',
        ],
      });
    }

    const interaction = await ai.interactions.create({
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
    });

    const parsed = JSON.parse(interaction.output_text?.trim() || '{}');
    return res.json({
      aiPowered: true,
      headline: parsed.headline || 'SmartLane AI Demand Analysis',
      insights: Array.isArray(parsed.insights) ? parsed.insights.slice(0, 5) : [],
    });
  } catch (error) {
    console.error('AI insights error:', error);
    return res.status(500).json({ error: 'Unable to generate AI insights right now.' });
  }
});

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
    const osrmUrl = `https://router.project-osrm.org/route/v1/${profile}/${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson`;
    const response = await fetch(osrmUrl, { signal: controller.signal });
    clearTimeout(timer);

    if (response.ok) {
      const data = await response.json();
      const route = data?.routes?.[0];
      if (route?.geometry?.coordinates) {
        return res.json({
          provider: 'OSRM',
          distanceMeters: Math.round(route.distance),
          durationSeconds: Math.round(route.duration),
          coordinates: route.geometry.coordinates.map(([lng, lat]: [number, number]) => [lat, lng]),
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
  });
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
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
