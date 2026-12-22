import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeHistory } from './analyze.mjs';
import { evaluateAndNotify } from './notify.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'public', 'data');

export async function loadConfig() {
  const raw = await fs.readFile(path.join(ROOT, 'config.json'), 'utf8');
  return JSON.parse(raw);
}

export function getTaipeiParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    weekday: 'short',
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const hour = parts.hour === '24' ? '00' : parts.hour;
  const minuteNum = Number(parts.minute);
  const slotMinute = Math.floor(minuteNum / 10) * 10;
  return {
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
    timeStr: `${hour}:${parts.minute}`,
    slotStr: `${hour}:${String(slotMinute).padStart(2, '0')}`,
    weekday: weekdayMap[parts.weekday] ?? 1,
    totalMinutes: Number(hour) * 60 + minuteNum,
  };
}

export function isWithinMonitorWindow(parts, config) {
  const { weekdaysOnly, startTime, endTime } = config.monitorWindow;
  if (weekdaysOnly && (parts.weekday === 0 || parts.weekday === 6)) {
    return false;
  }
  const [sh, sm] = startTime.split(':').map(Number);
  const [eh, em] = endTime.split(':').map(Number);
  const startMin = sh * 60 + sm;
  const endMin = eh * 60 + em;
  return parts.totalMinutes >= startMin - 5 && parts.totalMinutes <= endMin + 5;
}

export async function fetchWeather(lat, lng) {
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,precipitation,rain,weather_code&timezone=Asia%2FTaipei`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
    const json = await res.json();
    const cur = json.current || {};
    const rainMm = Number(cur.rain ?? cur.precipitation ?? 0);
    const code = Number(cur.weather_code ?? 0);
    const isRaining = rainMm > 0.1 || (code >= 51 && code <= 99);
    return {
      tempC: cur.temperature_2m ?? null,
      rainMm: Number(rainMm.toFixed(2)),
      weatherCode: code,
      isRaining,
      summary: describeWeatherCode(code, rainMm),
    };
  } catch (err) {
    return {
      tempC: null,
      rainMm: 0,
      weatherCode: -1,
      isRaining: false,
      summary: '天氣資料暫時無法取得',
      error: err.message,
    };
  }
}

function describeWeatherCode(code, rainMm) {
  if (rainMm >= 5 || (code >= 65 && code <= 99)) return '大雨';
  if (rainMm > 0.1 || (code >= 51 && code <= 63)) return '有雨';
  if (code >= 1 && code <= 3) return '多雲';
  if (code === 0) return '晴朗';
  return '陰天';
}

export async function fetchGoogleRoutesDuration(config, apiKey) {
  const endpoint = 'https://routes.googleapis.com/directions/v2:computeRoutes';
  const toWaypoint = (pt, via = false) => {
    const base = pt.address
      ? { address: pt.address }
      : { location: { latLng: { latitude: pt.lat, longitude: pt.lng } } };
    return via ? { ...base, via: true } : base;
  };

  // Destination on Chongyang Bridge uses exact verified bridge coordinates so it measures getting onto the bridge
  const destWaypoint =
    config.destination.lat != null && config.destination.lng != null
      ? { location: { latLng: { latitude: config.destination.lat, longitude: config.destination.lng } } }
      : { address: config.destination.address };

  const body = {
    origin: toWaypoint(config.origin),
    destination: destWaypoint,
    ...(config.waypoint ? { intermediates: [toWaypoint(config.waypoint, true)] } : {}),
    travelMode: 'DRIVE',
    routingPreference: 'TRAFFIC_AWARE_OPTIMAL',
    departureTime: new Date(Date.now() + 30_000).toISOString(),
    languageCode: 'zh-TW',
    units: 'METRIC',
  };

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': 'routes.duration,routes.staticDuration,routes.distanceMeters,routes.description',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Google Routes API HTTP ${res.status}: ${errText.slice(0, 240)}`);
  }

  const data = await res.json();
  const route = data.routes?.[0];
  if (!route) throw new Error('Google Routes API returned no routes');

  const parseSeconds = (s) => Number(String(s || '0s').replace(/s$/, ''));
  const durationSec = parseSeconds(route.duration);
  const staticDurationSec = parseSeconds(route.staticDuration || route.duration);

  return {
    provider: 'google',
    durationMin: Math.round((durationSec / 60) * 10) / 10,
    staticDurationMin: Math.round((staticDurationSec / 60) * 10) / 10,
    delayMin: Math.max(0, Math.round(((durationSec - staticDurationSec) / 60) * 10) / 10),
    distanceMeters: route.distanceMeters ?? null,
    summary: route.description || 'Google Routes 即時路況',
  };
}

async function resolveTomTomPoint(pt, apiKey) {
  if (pt.address && pt.address !== '重陽大橋') {
    try {
      const q = encodeURIComponent(pt.address);
      const url = `https://api.tomtom.com/search/2/geocode/${q}.json?key=${encodeURIComponent(apiKey)}&countrySet=TW&limit=1`;
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (res.ok) {
        const data = await res.json();
        const pos = data.results?.[0]?.position;
        if (pos?.lat != null && pos?.lon != null) {
          return { lat: pos.lat, lng: pos.lon };
        }
      }
    } catch {
      // Fall back to configured coordinates
    }
  }
  return { lat: pt.lat, lng: pt.lng };
}

export async function fetchTomTomDuration(config, apiKey) {
  const [originPt, viaPt] = await Promise.all([
    resolveTomTomPoint(config.origin, apiKey),
    config.waypoint ? resolveTomTomPoint(config.waypoint, apiKey) : Promise.resolve(null),
  ]);
  const destPt = { lat: config.destination.lat, lng: config.destination.lng };

  const points = [originPt, viaPt, destPt].filter(Boolean).map((p) => `${p.lat},${p.lng}`).join(':');
  const url = `https://api.tomtom.com/routing/1/calculateRoute/${points}/json?key=${encodeURIComponent(apiKey)}&traffic=true&departAt=now&travelMode=car&routeType=fastest`;

  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`TomTom Routing API HTTP ${res.status}: ${errText.slice(0, 240)}`);
  }

  const data = await res.json();
  const summary = data.routes?.[0]?.summary;
  if (!summary) throw new Error('TomTom Routing API returned no routes');

  const durationSec = Number(summary.travelTimeInSeconds || 0);
  const delaySec = Number(summary.trafficDelayInSeconds || 0);
  const staticDurationSec = Math.max(60, durationSec - delaySec);

  return {
    provider: 'tomtom',
    durationMin: Math.round((durationSec / 60) * 10) / 10,
    staticDurationMin: Math.round((staticDurationSec / 60) * 10) / 10,
    delayMin: Math.max(0, Math.round((delaySec / 60) * 10) / 10),
    distanceMeters: summary.lengthInMeters ?? null,
    summary: 'TomTom 即時路況',
  };
}

function buildMockDualReading(parts, weather) {
  // Realistic 850m Jin'an St -> Chongyang Bridge profile: 2.5 min clear, 12-20 min jammed
  const baseFreeFlowMin = 2.5;
  const peakMin = 8 * 60 + 25;
  const distFromPeak = Math.abs(parts.totalMinutes - peakMin);
  const peakFactor = Math.max(0, 1 - distFromPeak / 48);
  const weekdayFactor = parts.weekday === 1 ? 1.2 : parts.weekday === 5 ? 1.15 : 1.0;
  const rainPenalty = weather.isRaining ? 4.5 : 0;
  const jitter = (Math.random() - 0.42) * 5;

  const googleDur = Math.max(
    baseFreeFlowMin,
    Math.round((baseFreeFlowMin + 10.5 * peakFactor * weekdayFactor + rainPenalty + jitter) * 10) / 10,
  );
  // TomTom sometimes slightly smoother or slightly delayed on short urban queues
  const tomtomOffset = (Math.random() - 0.55) * 3.2;
  const tomtomDur = Math.max(baseFreeFlowMin, Math.round((googleDur + tomtomOffset) * 10) / 10);

  return {
    google: {
      provider: 'google',
      durationMin: googleDur,
      staticDurationMin: baseFreeFlowMin,
      delayMin: Math.max(0, Math.round((googleDur - baseFreeFlowMin) * 10) / 10),
      distanceMeters: 920,
      summary: '模擬 Google 路況（填入 GOOGLE_MAPS_API_KEY 後切換真實路況）',
    },
    tomtom: {
      provider: 'tomtom',
      durationMin: tomtomDur,
      staticDurationMin: baseFreeFlowMin,
      delayMin: Math.max(0, Math.round((tomtomDur - baseFreeFlowMin) * 10) / 10),
      distanceMeters: 920,
      summary: '模擬 TomTom 路況（填入 TOMTOM_API_KEY 後切換真實路況）',
    },
  };
}

export async function runCollection({ force = false, mock = false, skipNotify = false } = {}) {
  const config = await loadConfig();
  const now = new Date();
  const parts = getTaipeiParts(now);

  if (!force && !isWithinMonitorWindow(parts, config)) {
    console.log(`[collect] Outside monitor window (${parts.dateStr} ${parts.timeStr} Taipei). Skipping.`);
    return { skipped: true, parts };
  }

  await fs.mkdir(DATA_DIR, { recursive: true });
  const weather = mock
    ? { tempC: 21, rainMm: 0, weatherCode: 1, isRaining: false, summary: '多雲' }
    : await fetchWeather(config.origin.lat, config.origin.lng);

  const googleKey = process.env.GOOGLE_MAPS_API_KEY?.trim();
  const tomtomKey = process.env.TOMTOM_API_KEY?.trim();

  let googleRes = null;
  let tomtomRes = null;
  const errors = {};
  let isDemo = false;

  if (!mock && (googleKey || tomtomKey)) {
    const tasks = [];
    if (googleKey) {
      tasks.push(
        fetchGoogleRoutesDuration(config, googleKey)
          .then((r) => { googleRes = r; })
          .catch((e) => { errors.google = e.message; }),
      );
    }
    if (tomtomKey) {
      tasks.push(
        fetchTomTomDuration(config, tomtomKey)
          .then((r) => { tomtomRes = r; })
          .catch((e) => { errors.tomtom = e.message; }),
      );
    }
    await Promise.all(tasks);
    if (!googleRes && !tomtomRes) {
      throw new Error(`All configured traffic providers failed: ${JSON.stringify(errors)}`);
    }
  } else {
    isDemo = true;
    const simulated = buildMockDualReading(parts, weather);
    googleRes = simulated.google;
    tomtomRes = simulated.tomtom;
  }

  // Primary duration prefers Google if available (higher micro-street accuracy), else TomTom
  const primary = googleRes || tomtomRes;
  const durationMin = primary.durationMin;
  const staticDurationMin = primary.staticDurationMin;
  const delayMin = primary.delayMin;
  const congestionRatio = staticDurationMin > 0 ? Number((durationMin / staticDurationMin).toFixed(2)) : 1;

  const activeProviders = [];
  if (googleRes) activeProviders.push('google');
  if (tomtomRes) activeProviders.push('tomtom');

  const sample = {
    id: `${parts.dateStr}T${parts.timeStr}`,
    timestamp: now.toISOString(),
    date: parts.dateStr,
    time: parts.timeStr,
    slot: parts.slotStr,
    weekday: parts.weekday,
    durationMin,
    staticDurationMin,
    delayMin,
    congestionRatio,
    distanceKm: primary.distanceMeters ? Number((primary.distanceMeters / 1000).toFixed(2)) : 0.9,
    providers: {
      google: googleRes
        ? { durationMin: googleRes.durationMin, delayMin: googleRes.delayMin }
        : null,
      tomtom: tomtomRes
        ? { durationMin: tomtomRes.durationMin, delayMin: tomtomRes.delayMin }
        : null,
    },
    provider: isDemo ? 'simulated_dual' : activeProviders.join('+'),
    providerErrors: Object.keys(errors).length ? errors : undefined,
    isDemo,
    weather,
  };

  const historyPath = path.join(DATA_DIR, 'history.json');
  let history = [];
  try {
    history = JSON.parse(await fs.readFile(historyPath, 'utf8'));
  } catch {
    history = [];
  }

  if (!sample.isDemo && history.length > 0 && history.every((row) => row.isDemo)) {
    console.log('[collect] First real sample collected — clearing initial demo records.');
    history = [];
  }

  const existingIdx = history.findIndex((row) => row.id === sample.id);
  if (existingIdx >= 0) {
    history[existingIdx] = sample;
  } else {
    history.push(sample);
  }

  if (history.length > 4000) {
    history = history.slice(-4000);
  }

  await fs.writeFile(historyPath, JSON.stringify(history, null, 2), 'utf8');
  await fs.writeFile(path.join(DATA_DIR, 'latest.json'), JSON.stringify(sample, null, 2), 'utf8');

  const analytics = await analyzeHistory(history, config, sample);
  await fs.writeFile(path.join(DATA_DIR, 'analytics.json'), JSON.stringify(analytics, null, 2), 'utf8');

  let notifyResult = { sent: false, reason: 'skipped' };
  if (!skipNotify) {
    notifyResult = await evaluateAndNotify(sample, analytics, config);
  }

  console.log(
    `[collect] ${sample.date} ${sample.time} | Google=${sample.providers.google?.durationMin ?? '--'}m | TomTom=${sample.providers.tomtom?.durationMin ?? '--'}m | ${sample.weather.summary} | mode=${sample.provider}`,
  );
  return { skipped: false, sample, analytics, notifyResult };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = new Set(process.argv.slice(2));
  runCollection({
    force: args.has('--force'),
    mock: args.has('--mock'),
    skipNotify: args.has('--no-notify'),
  }).catch((err) => {
    console.error('[collect] Error:', err);
    process.exitCode = 1;
  });
}
