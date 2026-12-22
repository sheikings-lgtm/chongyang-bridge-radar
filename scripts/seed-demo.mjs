import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeHistory } from './analyze.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'public', 'data');

function mulberry32(seed) {
  let a = seed;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SLOTS = ['07:40', '07:50', '08:00', '08:10', '08:20', '08:30', '08:40', '08:50', '09:00', '09:10'];

// Realistic 850m Jin'an St -> right turn Renyi St -> Jixian Rd -> Chongyang Bridge delay over 2.5 min free flow
const SLOT_BASE_DELAY = {
  '07:40': 1.5,
  '07:50': 3.5,
  '08:00': 6.0,
  '08:10': 9.5,
  '08:20': 11.8,
  '08:30': 10.5,
  '08:40': 6.5,
  '08:50': 3.5,
  '09:00': 2.0,
  '09:10': 1.0,
};

const WEEKDAY_MULT = {
  1: 1.25,
  2: 1.0,
  3: 0.92,
  4: 1.05,
  5: 1.18,
};

async function seedDemoData() {
  const config = JSON.parse(await fs.readFile(path.join(ROOT, 'config.json'), 'utf8'));
  await fs.mkdir(DATA_DIR, { recursive: true });

  const rand = mulberry32(20261222);
  const history = [];
  const freeFlowMin = 2.5;

  const endDate = new Date();
  const weekdays = [];
  const cursor = new Date(endDate);
  while (weekdays.length < 30) {
    const wd = cursor.getDay();
    if (wd >= 1 && wd <= 5) {
      weekdays.unshift(new Date(cursor));
    }
    cursor.setDate(cursor.getDate() - 1);
  }

  for (let dIdx = 0; dIdx < weekdays.length; dIdx++) {
    const day = weekdays[dIdx];
    const wd = day.getDay();
    const yyyy = day.getFullYear();
    const mm = String(day.getMonth() + 1).padStart(2, '0');
    const dd = String(day.getDate()).padStart(2, '0');
    const dateStr = `${yyyy}-${mm}-${dd}`;

    const isRainDay = rand() < 0.28;
    const hasSpillback = rand() < 0.18; // Shilin side spillback -> 15-20 min jam
    const spillSlotIdx = hasSpillback ? Math.floor(2 + rand() * 5) : -1;
    const isClearDay = !isRainDay && !hasSpillback && rand() < 0.25; // Completely clear!

    for (let sIdx = 0; sIdx < SLOTS.length; sIdx++) {
      const slot = SLOTS[sIdx];
      if (dIdx === weekdays.length - 1 && sIdx > 4) break;

      const baseDelay = SLOT_BASE_DELAY[slot] * WEEKDAY_MULT[wd];
      const rainExtra = isRainDay ? 3.5 + rand() * 2.5 : 0;
      const spillExtra =
        hasSpillback && sIdx >= spillSlotIdx && sIdx <= spillSlotIdx + 2
          ? 6 + rand() * 5
          : 0;
      const clearDiscount = isClearDay ? -0.78 * baseDelay : 0;
      const noise = (rand() - 0.5) * 2.4;

      const googleDelay = Math.max(
        0,
        Math.round((baseDelay + rainExtra + spillExtra + clearDiscount + noise) * 10) / 10,
      );
      const googleMin = Math.round((freeFlowMin + googleDelay) * 10) / 10;

      // TomTom simulated reading with realistic slight divergence on micro-queues
      const tomtomDrift = (rand() - 0.58) * 3.0;
      const tomtomMin = Math.max(freeFlowMin, Math.round((googleMin + tomtomDrift) * 10) / 10);
      const tomtomDelay = Math.max(0, Math.round((tomtomMin - freeFlowMin) * 10) / 10);

      const rainMm = isRainDay ? Number((1.2 + rand() * 4.8).toFixed(1)) : 0;
      const timestamp = new Date(`${dateStr}T${slot}:00+08:00`).toISOString();

      history.push({
        id: `${dateStr}T${slot}`,
        timestamp,
        date: dateStr,
        time: slot,
        slot,
        weekday: wd,
        durationMin: googleMin,
        staticDurationMin: freeFlowMin,
        delayMin: googleDelay,
        congestionRatio: Number((googleMin / freeFlowMin).toFixed(2)),
        distanceKm: 0.9,
        providers: {
          google: { durationMin: googleMin, delayMin: googleDelay },
          tomtom: { durationMin: tomtomMin, delayMin: tomtomDelay },
        },
        provider: 'simulated_dual',
        isDemo: true,
        weather: {
          tempC: isRainDay ? 18 : 22,
          rainMm,
          weatherCode: isRainDay ? 61 : 1,
          isRaining: isRainDay,
          summary: isRainDay ? '有雨' : '多雲',
        },
      });
    }
  }

  const latest = history.at(-1);
  const analytics = await analyzeHistory(history, config, latest);

  await fs.writeFile(path.join(DATA_DIR, 'history.json'), JSON.stringify(history, null, 2), 'utf8');
  await fs.writeFile(path.join(DATA_DIR, 'latest.json'), JSON.stringify(latest, null, 2), 'utf8');
  await fs.writeFile(path.join(DATA_DIR, 'analytics.json'), JSON.stringify(analytics, null, 2), 'utf8');
  console.log(`[seed] Generated ${history.length} Chongyang Bridge dual-provider demo samples across ${weekdays.length} weekdays.`);
}

seedDemoData().catch((err) => {
  console.error('[seed] Error:', err);
  process.exitCode = 1;
});
