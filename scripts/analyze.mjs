import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'public', 'data');

const WEEKDAY_LABELS = {
  1: '週一',
  2: '週二',
  3: '週三',
  4: '週四',
  5: '週五',
  6: '週六',
  0: '週日',
};

const SLOTS = ['07:40', '07:50', '08:00', '08:10', '08:20', '08:30', '08:40', '08:50', '09:00', '09:10'];

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

function summarize(values) {
  if (!values.length) {
    return { count: 0, mean: null, median: null, min: null, max: null, p90: null, stdDev: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = sum / sorted.length;
  const variance = sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / sorted.length;
  return {
    count: sorted.length,
    mean: Math.round(mean * 10) / 10,
    median: Math.round(quantile(sorted, 0.5) * 10) / 10,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    p90: Math.round(quantile(sorted, 0.9) * 10) / 10,
    stdDev: Math.round(Math.sqrt(variance) * 10) / 10,
  };
}

export function buildRecommendation(latest, slotStats, weekdayCurve, config) {
  if (!latest) {
    return {
      status: 'unknown',
      headline: '尚未收集到重陽橋路況資料',
      detail: '啟用排程後，每天早上 07:45～09:15 會自動追蹤這一段路。',
      suggestedSlot: null,
    };
  }

  const goodMin = config.alerts?.goodTimeThresholdMin ?? 5;
  const jamMin = config.alerts?.heavyJamThresholdMin ?? 12;
  const typicalMean = slotStats?.mean ?? latest.durationMin;
  const diffVsTypical = Math.round((latest.durationMin - typicalMean) * 10) / 10;

  const candidateSlots = weekdayCurve.filter(
    (item) => item.slot >= '08:00' && item.slot <= '09:00' && item.mean != null,
  );
  const bestSlot = candidateSlots.length
    ? candidateSlots.reduce((best, cur) => (cur.mean < best.mean ? cur : best), candidateSlots[0])
    : null;

  let status = 'moderate';
  let headline = '進安街轉重陽橋略微車多';
  let detail = `目前這一段約 ${latest.durationMin} 分鐘`;

  if (latest.durationMin <= goodMin || diffVsTypical <= -3) {
    status = 'go';
    headline = '現在沒車！立刻出門上重陽橋最順';
    detail =
      diffVsTypical <= -1.5
        ? `這一段目前只要 ${latest.durationMin} 分鐘，比平常同時段快 ${Math.abs(diffVsTypical)} 分鐘。`
        : `這一段目前只要 ${latest.durationMin} 分鐘，低於順暢門檻（${goodMin} 分鐘）。`;
  } else if (latest.durationMin >= jamMin || diffVsTypical >= 4.5) {
    status = 'jam';
    headline = '重陽橋正在回堵！這一段要塞十幾分鐘';
    const nextBetter = candidateSlots.find(
      (s) => s.slot > latest.slot && s.mean != null && s.mean <= latest.durationMin - 4,
    );
    detail = nextBetter
      ? `目前這一段需 ${latest.durationMin} 分鐘（比平常慢 ${Math.max(0, diffVsTypical)} 分鐘）。依歷史資料，${nextBetter.slot} 後平均會降到 ${nextBetter.mean} 分鐘。`
      : `目前這一段需 ${latest.durationMin} 分鐘，建議先看下方重陽橋監視器確認排隊長度。`;
  } else {
    status = 'moderate';
    headline = '車流普通，建議留意接下來 10 分鐘';
    detail = `目前這一段約 ${latest.durationMin} 分鐘，接近平常同時段平均（${typicalMean} 分鐘）。`;
  }

  return {
    status,
    headline,
    detail,
    diffVsTypical,
    typicalMean,
    bestWindowSlot: bestSlot?.slot ?? null,
    bestWindowMean: bestSlot?.mean ?? null,
  };
}

function computeProviderComparison(sortedHistory) {
  const bothRows = sortedHistory.filter(
    (r) => r.providers?.google?.durationMin != null && r.providers?.tomtom?.durationMin != null,
  );
  const diffs = bothRows.map((r) =>
    Math.round((r.providers.google.durationMin - r.providers.tomtom.durationMin) * 10) / 10,
  );
  const absDiffs = diffs.map((d) => Math.abs(d));

  // Compare against user's manual ground-truth entries matched by date + slot
  const manualRows = sortedHistory.filter((r) => r.provider === 'manual');
  const googleErrors = [];
  const tomtomErrors = [];
  for (const m of manualRows) {
    const matched = sortedHistory.find(
      (r) => r.provider !== 'manual' && r.date === m.date && r.slot === m.slot,
    );
    if (!matched) continue;
    if (matched.providers?.google?.durationMin != null) {
      googleErrors.push(Math.abs(matched.providers.google.durationMin - m.durationMin));
    }
    if (matched.providers?.tomtom?.durationMin != null) {
      tomtomErrors.push(Math.abs(matched.providers.tomtom.durationMin - m.durationMin));
    }
  }

  const avg = (arr) => (arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null);
  const googleMae = avg(googleErrors);
  const tomtomMae = avg(tomtomErrors);

  let winner = null;
  if (googleMae != null && tomtomMae != null) {
    winner = googleMae < tomtomMae ? 'google' : tomtomMae < googleMae ? 'tomtom' : 'tie';
  }

  return {
    pairedSamples: bothRows.length,
    avgAbsGapMin: avg(absDiffs),
    googleMinusTomTomAvgMin: avg(diffs),
    manualCheckCount: manualRows.length,
    googleMaeMin: googleMae,
    tomtomMaeMin: tomtomMae,
    winner,
  };
}

export async function analyzeHistory(history, config, latestOverride = null) {
  const sortedHistory = [...history].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const autoHistory = sortedHistory.filter((r) => r.provider !== 'manual');
  const latest = latestOverride || autoHistory.at(-1) || sortedHistory.at(-1) || null;
  const isDemoDataset = autoHistory.length > 0 && autoHistory.every((r) => r.isDemo);

  const uniqueDates = [...new Set(autoHistory.map((r) => r.date))];
  const freeFlowSamples = autoHistory.map((r) => r.staticDurationMin).filter((v) => v != null);
  const baseFreeFlowMin = freeFlowSamples.length
    ? Math.round(summarize(freeFlowSamples).median * 10) / 10
    : 2.5;

  const heatmap = {};
  const bestByWeekday = {};
  for (let wd = 1; wd <= 5; wd++) {
    heatmap[wd] = [];
    for (const slot of SLOTS) {
      const rows = autoHistory.filter((r) => r.weekday === wd && r.slot === slot);
      const dryRows = rows.filter((r) => !r.weather?.isRaining);
      const rainRows = rows.filter((r) => r.weather?.isRaining);
      const allStats = summarize(rows.map((r) => r.durationMin));
      const dryStats = summarize(dryRows.map((r) => r.durationMin));
      const rainStats = summarize(rainRows.map((r) => r.durationMin));
      const gStats = summarize(rows.map((r) => r.providers?.google?.durationMin).filter((v) => v != null));
      const tStats = summarize(rows.map((r) => r.providers?.tomtom?.durationMin).filter((v) => v != null));
      heatmap[wd].push({
        weekday: wd,
        weekdayLabel: WEEKDAY_LABELS[wd],
        slot,
        ...allStats,
        dryMean: dryStats.mean,
        rainMean: rainStats.mean,
        rainCount: rainStats.count,
        googleMean: gStats.mean,
        tomtomMean: tStats.mean,
      });
    }
    const morningSlots = heatmap[wd].filter((s) => s.slot >= '08:00' && s.slot <= '09:00' && s.mean != null);
    if (morningSlots.length) {
      const best = morningSlots.reduce((a, b) => (a.mean <= b.mean ? a : b));
      const worst = morningSlots.reduce((a, b) => (a.mean >= b.mean ? a : b));
      bestByWeekday[wd] = {
        weekdayLabel: WEEKDAY_LABELS[wd],
        bestSlot: best.slot,
        bestMean: best.mean,
        worstSlot: worst.slot,
        worstMean: worst.mean,
        spreadMin: Math.round((worst.mean - best.mean) * 10) / 10,
      };
    }
  }

  const overallSlots = SLOTS.map((slot) => {
    const rows = autoHistory.filter((r) => r.weekday >= 1 && r.weekday <= 5 && r.slot === slot);
    const dry = summarize(rows.filter((r) => !r.weather?.isRaining).map((r) => r.durationMin));
    const rain = summarize(rows.filter((r) => r.weather?.isRaining).map((r) => r.durationMin));
    const all = summarize(rows.map((r) => r.durationMin));
    return {
      slot,
      ...all,
      dryMean: dry.mean,
      rainMean: rain.mean,
    };
  });

  const rainDiffs = [];
  for (const s of overallSlots) {
    if (s.dryMean != null && s.rainMean != null) {
      rainDiffs.push(s.rainMean - s.dryMean);
    }
  }
  const rainPenaltyMin = rainDiffs.length
    ? Math.round((rainDiffs.reduce((a, b) => a + b, 0) / rainDiffs.length) * 10) / 10
    : 0;

  const todayDate = latest?.date ?? null;
  const todaySeries = todayDate
    ? autoHistory
        .filter((r) => r.date === todayDate)
        .map((r) => ({
          time: r.time,
          slot: r.slot,
          durationMin: r.durationMin,
          googleMin: r.providers?.google?.durationMin ?? null,
          tomtomMin: r.providers?.tomtom?.durationMin ?? null,
          delayMin: r.delayMin,
          isRaining: Boolean(r.weather?.isRaining),
        }))
    : [];

  const activeWeekday = latest && latest.weekday >= 1 && latest.weekday <= 5 ? latest.weekday : 1;
  const activeWeekdayCurve = heatmap[activeWeekday] || overallSlots;
  const activeSlotStats = latest
    ? activeWeekdayCurve.find((s) => s.slot === latest.slot) || overallSlots.find((s) => s.slot === latest.slot)
    : null;

  const recommendation = buildRecommendation(latest, activeSlotStats, activeWeekdayCurve, config);
  const providerComparison = computeProviderComparison(sortedHistory);

  return {
    generatedAt: new Date().toISOString(),
    routeName: config.routeName,
    originLabel: config.origin.label,
    destinationLabel: config.destination.label,
    cameras: config.cameras || [],
    isDemoDataset,
    summary: {
      totalSamples: autoHistory.length,
      trackedDays: uniqueDates.length,
      baseFreeFlowMin,
      rainPenaltyMin,
      slots: SLOTS,
    },
    latest,
    recommendation,
    providerComparison,
    todaySeries,
    overallSlots,
    heatmap,
    bestByWeekday,
    recentDays: uniqueDates.slice(-7).reverse().map((date) => {
      const dayRows = autoHistory.filter((r) => r.date === date);
      const stats = summarize(dayRows.map((r) => r.durationMin));
      const rained = dayRows.some((r) => r.weather?.isRaining);
      const wd = dayRows[0]?.weekday ?? 1;
      return {
        date,
        weekday: wd,
        weekdayLabel: WEEKDAY_LABELS[wd] || '',
        rained,
        ...stats,
      };
    }),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  (async () => {
    const config = JSON.parse(await fs.readFile(path.join(ROOT, 'config.json'), 'utf8'));
    const history = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'history.json'), 'utf8'));
    const analytics = await analyzeHistory(history, config);
    await fs.writeFile(path.join(DATA_DIR, 'analytics.json'), JSON.stringify(analytics, null, 2), 'utf8');
    console.log(`[analyze] Computed analytics for ${analytics.summary.totalSamples} samples across ${analytics.summary.trackedDays} days.`);
  })().catch((err) => {
    console.error('[analyze] Error:', err);
    process.exitCode = 1;
  });
}
