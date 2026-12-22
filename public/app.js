const STORAGE_SETTINGS_KEY = 'chongyang_radar_settings_v2';
const STORAGE_MANUAL_KEY = 'chongyang_radar_manual_logs_v2';
const STORAGE_KEYS_KEY = 'chongyang_radar_local_keys_v1';

// Exact Jin'an St -> Renyi St -> Jixian Rd -> Chongyang Bridge coordinates/addresses
const ROUTE = {
  originAddress: '新北市三重區進安街80號',
  originLat: 25.0846,
  originLng: 121.4959,
  viaAddress: '新北市三重區進安街與仁義街口',
  viaLat: 25.0869,
  viaLng: 121.4945,
  destLat: 25.085028,
  destLng: 121.502194,
};

let analyticsData = null;
let liveOverride = null;
let lastInstantFetchMs = 0;
let selectedWeekday = 1;
let selectedCellKey = null;

function loadLocalSettings() {
  try {
    return (
      JSON.parse(localStorage.getItem(STORAGE_SETTINGS_KEY) || 'null') || {
        goodThresholdMin: 5,
        jamThresholdMin: 12,
      }
    );
  } catch {
    return { goodThresholdMin: 5, jamThresholdMin: 12 };
  }
}

function saveLocalSettings(settings) {
  localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings));
}

function loadLocalKeys() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS_KEY) || 'null') || { googleKey: '', tomtomKey: '' };
  } catch {
    return { googleKey: '', tomtomKey: '' };
  }
}

function saveLocalKeys(keys) {
  localStorage.setItem(STORAGE_KEYS_KEY, JSON.stringify(keys));
}

function loadManualLogs() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_MANUAL_KEY) || '[]');
  } catch {
    return [];
  }
}

function switchTab(target) {
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === target));
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${target}`);
  });
}

function heatColor(minutes, goodMin, jamMin) {
  if (minutes <= goodMin) {
    return { bg: 'hsl(145, 55%, 86%)', fg: 'hsl(150, 62%, 20%)' };
  }
  if (minutes < jamMin) {
    return { bg: 'hsl(42, 88%, 83%)', fg: 'hsl(34, 78%, 24%)' };
  }
  return { bg: 'hsl(4, 80%, 84%)', fg: 'hsl(4, 72%, 28%)' };
}

function describeWeather(code, rainMm) {
  if (rainMm >= 5 || (code >= 65 && code <= 99)) return '大雨';
  if (rainMm > 0.1 || (code >= 51 && code <= 63)) return '有雨';
  if (code >= 1 && code <= 3) return '多雲';
  if (code === 0) return '晴朗';
  return '陰天';
}

async function fetchLiveWeatherBrowser() {
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${ROUTE.originLat}&longitude=${ROUTE.originLng}&current=temperature_2m,precipitation,rain,weather_code&timezone=Asia%2FTaipei`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const json = await res.json();
    const cur = json.current || {};
    const rainMm = Number(cur.rain ?? cur.precipitation ?? 0);
    const code = Number(cur.weather_code ?? 0);
    return {
      tempC: cur.temperature_2m ?? null,
      rainMm,
      isRaining: rainMm > 0.1 || (code >= 51 && code <= 99),
      summary: describeWeather(code, rainMm),
    };
  } catch {
    return null;
  }
}

async function fetchTomTomBrowser(apiKey) {
  const resolvePoint = async (address, fallbackLat, fallbackLng) => {
    try {
      const r = await fetch(
        `https://api.tomtom.com/search/2/geocode/${encodeURIComponent(address)}.json?key=${encodeURIComponent(apiKey)}&countrySet=TW&limit=1`,
      );
      if (r.ok) {
        const d = await r.json();
        const pos = d.results?.[0]?.position;
        if (pos?.lat != null && pos?.lon != null) return `${pos.lat},${pos.lon}`;
      }
    } catch {
      // Fallback to coordinates
    }
    return `${fallbackLat},${fallbackLng}`;
  };

  const [p1, p2] = await Promise.all([
    resolvePoint(ROUTE.originAddress, ROUTE.originLat, ROUTE.originLng),
    resolvePoint(ROUTE.viaAddress, ROUTE.viaLat, ROUTE.viaLng),
  ]);
  const p3 = `${ROUTE.destLat},${ROUTE.destLng}`;
  const url = `https://api.tomtom.com/routing/1/calculateRoute/${p1}:${p2}:${p3}/json?key=${encodeURIComponent(apiKey)}&traffic=true&departAt=now&travelMode=car&routeType=fastest`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`TomTom HTTP ${res.status}`);
  const data = await res.json();
  const s = data.routes?.[0]?.summary;
  if (!s) throw new Error('TomTom 無路線資料');
  const durationMin = Math.round((Number(s.travelTimeInSeconds || 0) / 60) * 10) / 10;
  const delayMin = Math.max(0, Math.round((Number(s.trafficDelayInSeconds || 0) / 60) * 10) / 10);
  const staticDurationMin = Math.max(1, Math.round((durationMin - delayMin) * 10) / 10);
  return { durationMin, delayMin, staticDurationMin };
}

async function fetchGoogleBrowser(apiKey) {
  const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': 'routes.duration,routes.staticDuration',
    },
    body: JSON.stringify({
      origin: { address: ROUTE.originAddress },
      intermediates: [{ address: ROUTE.viaAddress, via: true }],
      destination: { location: { latLng: { latitude: ROUTE.destLat, longitude: ROUTE.destLng } } },
      travelMode: 'DRIVE',
      routingPreference: 'TRAFFIC_AWARE_OPTIMAL',
      departureTime: new Date(Date.now() + 20_000).toISOString(),
      languageCode: 'zh-TW',
      units: 'METRIC',
    }),
  });
  if (!res.ok) throw new Error(`Google HTTP ${res.status}`);
  const data = await res.json();
  const route = data.routes?.[0];
  if (!route) throw new Error('Google 無路線資料');
  const sec = (v) => Number(String(v || '0s').replace(/s$/, ''));
  const d = sec(route.duration);
  const s = sec(route.staticDuration || route.duration);
  return {
    durationMin: Math.round((d / 60) * 10) / 10,
    staticDurationMin: Math.round((s / 60) * 10) / 10,
    delayMin: Math.max(0, Math.round(((d - s) / 60) * 10) / 10),
  };
}

async function runInstantLiveCheck() {
  const keys = loadLocalKeys();
  if (!keys.googleKey && !keys.tomtomKey) {
    liveOverride = null;
    updateInstantBanner();
    return false;
  }

  const refreshBtn = document.getElementById('refreshBtn');
  refreshBtn.textContent = '測速中…';
  refreshBtn.disabled = true;

  try {
    const [weather, gResult, tResult] = await Promise.all([
      fetchLiveWeatherBrowser(),
      keys.googleKey
        ? fetchGoogleBrowser(keys.googleKey).catch((e) => ({ error: e.message }))
        : Promise.resolve(null),
      keys.tomtomKey
        ? fetchTomTomBrowser(keys.tomtomKey).catch((e) => ({ error: e.message }))
        : Promise.resolve(null),
    ]);

    const gOk = gResult && !gResult.error ? gResult : null;
    const tOk = tResult && !tResult.error ? tResult : null;
    const primary = gOk || tOk;

    if (primary) {
      const now = new Date();
      const timeLabel = now.toLocaleTimeString('zh-TW', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      });
      liveOverride = {
        timeLabel,
        durationMin: primary.durationMin,
        staticDurationMin: primary.staticDurationMin,
        delayMin: primary.delayMin,
        google: gOk,
        googleError: gResult?.error || null,
        tomtom: tOk,
        tomtomError: tResult?.error || null,
        weather,
      };
      lastInstantFetchMs = Date.now();
    }
    updateInstantBanner();
    if (analyticsData) renderLiveTab(analyticsData);
    return Boolean(primary);
  } finally {
    refreshBtn.textContent = '立即重測';
    refreshBtn.disabled = false;
  }
}

function updateInstantBanner() {
  const keys = loadLocalKeys();
  const hasAnyKey = Boolean(keys.googleKey || keys.tomtomKey);
  document.getElementById('instantPromptBanner').classList.toggle('hidden', hasAnyKey);
  const badge = document.getElementById('instantStatusBadge');
  if (keys.googleKey && keys.tomtomKey) badge.textContent = '已啟用（Google + TomTom）';
  else if (keys.googleKey) badge.textContent = '已啟用（Google）';
  else if (keys.tomtomKey) badge.textContent = '已啟用（TomTom）';
  else badge.textContent = '未設定';
}

function renderLiveTab(data) {
  const settings = loadLocalSettings();
  const latest = data.latest;
  const rec = data.recommendation;

  document.getElementById('routeSubtitle').textContent = data.routeName || '進安街 → 右轉上重陽橋';
  document.getElementById('demoBanner').classList.toggle('hidden', !data.isDemoDataset || Boolean(liveOverride));

  const card = document.getElementById('verdictCard');
  const statusTag = document.getElementById('statusLabel');
  const liveMinEl = document.getElementById('liveMinutes');
  const headlineEl = document.getElementById('verdictHeadline');
  const detailEl = document.getElementById('verdictDetail');
  const updatedEl = document.getElementById('updatedAt');

  const activeDuration = liveOverride ? liveOverride.durationMin : latest?.durationMin;
  if (activeDuration == null) {
    liveMinEl.textContent = '--';
    headlineEl.textContent = '尚無路況資料';
    return;
  }

  let status = 'moderate';
  let statusText = '🟡 有點車多';
  let headline = '車流普通，可以準備出門';
  let detail = `目前這一段約 ${activeDuration} 分鐘。`;

  if (activeDuration <= settings.goodThresholdMin) {
    status = 'go';
    statusText = '🟢 現在不塞！';
    headline = '外面沒車，現在出門最順';
    detail = `進安街右轉上重陽橋目前只要 ${activeDuration} 分鐘，低於你設的 ${settings.goodThresholdMin} 分鐘不塞標準。`;
  } else if (activeDuration >= settings.jamThresholdMin) {
    status = 'jam';
    statusText = '🔴 正在塞車！';
    headline = '重陽橋正在回堵，建議再等等';
    detail = `這一段目前預估要 ${activeDuration} 分鐘，建議先點下方監視器看排隊長度。`;
  } else if (!liveOverride && rec?.detail) {
    detail = rec.detail;
  }

  card.className = `verdict-card status-${status}`;
  statusTag.textContent = statusText;
  liveMinEl.textContent = activeDuration.toFixed(1).replace(/\.0$/, '');
  headlineEl.textContent = headline;
  detailEl.textContent = detail;

  if (liveOverride) {
    updatedEl.textContent = `即時實測 ${liveOverride.timeLabel}`;
    document.getElementById('diffStat').textContent = '剛剛秒測';
    document.getElementById('googleLiveVal').textContent = liveOverride.google
      ? `${liveOverride.google.durationMin} 分`
      : liveOverride.googleError
        ? '查詢失敗'
        : '未填金鑰';
    document.getElementById('tomtomLiveVal').textContent = liveOverride.tomtom
      ? `${liveOverride.tomtom.durationMin} 分`
      : liveOverride.tomtomError
        ? '查詢失敗'
        : '未填金鑰';
    const w = liveOverride.weather || latest?.weather;
    document.getElementById('weatherStat').textContent = w
      ? `${w.summary}${w.tempC != null ? ` ${Math.round(w.tempC)}°` : ''}`
      : '晴';
  } else {
    updatedEl.textContent = `${latest.date} ${latest.time} 排程更新`;
    document.getElementById('diffStat').textContent = '排程快取';
    const gVal = latest.providers?.google?.durationMin;
    const tVal = latest.providers?.tomtom?.durationMin;
    document.getElementById('googleLiveVal').textContent = gVal != null ? `${gVal} 分` : '未啟用';
    document.getElementById('tomtomLiveVal').textContent = tVal != null ? `${tVal} 分` : '未啟用';
    document.getElementById('weatherStat').textContent = latest.weather
      ? `${latest.weather.summary}${latest.weather.tempC != null ? ` ${Math.round(latest.weather.tempC)}°` : ''}`
      : '晴';
  }

  const baseMin = liveOverride?.staticDurationMin ?? data.summary.baseFreeFlowMin;
  document.getElementById('freeFlowStat').textContent = `${baseMin} 分`;

  const bestHint = document.getElementById('bestWindowHint');
  bestHint.textContent = rec?.bestWindowSlot
    ? `平日歷史最佳約 ${rec.bestWindowSlot}（${rec.bestWindowMean} 分）`
    : '平日早上自動累積';

  renderCameras(data.cameras || []);
  renderTodaySparkline(data);
  renderAccuracyScoreboard(data);
}

function renderCameras(cameras) {
  const el = document.getElementById('cameraGrid');
  if (!cameras.length) {
    el.innerHTML = '<p class="panel-desc">尚未設定監視器。</p>';
    return;
  }
  el.innerHTML = cameras
    .map(
      (cam) => `
      <a class="camera-card" href="${cam.url}" target="_blank" rel="noopener noreferrer">
        <div>
          <span class="camera-title">${cam.name}</span>
          <span class="camera-desc">${cam.desc}</span>
        </div>
        <span class="camera-cta">看畫面 →</span>
      </a>`,
    )
    .join('');
}

function renderAccuracyScoreboard(data) {
  const localLogs = loadManualLogs();
  const cmp = data.providerComparison || {};

  const gErrs = [];
  const tErrs = [];
  for (const log of localLogs) {
    if (log.googleAtTime != null) gErrs.push(Math.abs(log.googleAtTime - log.durationMin));
    if (log.tomtomAtTime != null) tErrs.push(Math.abs(log.tomtomAtTime - log.durationMin));
  }
  const avg = (arr) => (arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null);
  const gMae = cmp.googleMaeMin ?? avg(gErrs);
  const tMae = cmp.tomtomMaeMin ?? avg(tErrs);
  const totalChecks = (cmp.manualCheckCount || 0) + localLogs.length;

  const badge = document.getElementById('accuracyBadge');
  if (gMae != null && tMae != null) {
    badge.textContent =
      gMae < tMae ? `目前 Google 較準（${totalChecks} 次實測）` : tMae < gMae ? `目前 TomTom 較準（${totalChecks} 次實測）` : '兩家誤差打平';
  } else if (cmp.avgAbsGapMin != null) {
    badge.textContent = `兩家平均相差 ${cmp.avgAbsGapMin} 分`;
  } else {
    badge.textContent = '記幾次實際時間就能比出誰最準';
  }

  document.getElementById('accuracyScoreboard').innerHTML = `
    <div class="engine-box">
      <span class="engine-name">Google 平均誤差</span>
      <strong class="engine-val">${gMae != null ? `±${gMae} 分` : '待實測'}</strong>
    </div>
    <div class="engine-box">
      <span class="engine-name">TomTom 平均誤差</span>
      <strong class="engine-val">${tMae != null ? `±${tMae} 分` : '待實測'}</strong>
    </div>
  `;
}

function renderTodaySparkline(data) {
  const container = document.getElementById('todaySparkline');
  const series = data.todaySeries || [];
  if (!series.length) {
    container.innerHTML = '<p class="panel-desc">今日尚無背景排程紀錄（平日 07:45–09:15 自動累積）。</p>';
    return;
  }

  const w = 400;
  const h = 155;
  const pad = { top: 18, right: 20, bottom: 28, left: 32 };
  const vals = series.flatMap((d) => [d.durationMin, d.googleMin, d.tomtomMin]).filter((v) => v != null);
  const minY = 0;
  const maxY = Math.ceil(Math.max(...vals, 15) + 2);
  const xStep = series.length > 1 ? (w - pad.left - pad.right) / (series.length - 1) : 0;

  const getX = (i) => pad.left + (series.length === 1 ? (w - pad.left - pad.right) / 2 : i * xStep);
  const getY = (v) => pad.top + ((maxY - v) / Math.max(1, maxY - minY)) * (h - pad.top - pad.bottom);

  const buildPath = (getter) => {
    const pts = series
      .map((pt, i) => ({ x: getX(i), y: getter(pt) }))
      .filter((p) => p.y != null);
    return pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${getY(p.y).toFixed(1)}`).join(' ');
  };

  const gPath = buildPath((p) => p.googleMin ?? p.durationMin);
  const tPath = buildPath((p) => p.tomtomMin);
  const baseY = getY(data.summary.baseFreeFlowMin).toFixed(1);

  const dots = series
    .map((pt, i) => {
      const yVal = pt.googleMin ?? pt.durationMin;
      return `
        <circle cx="${getX(i).toFixed(1)}" cy="${getY(yVal).toFixed(1)}" r="4" fill="hsl(150, 56%, 24%)" />
        <text x="${getX(i).toFixed(1)}" y="${(getY(yVal) - 8).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="700" fill="hsl(215, 28%, 14%)">${Math.round(yVal)}</text>
        <text x="${getX(i).toFixed(1)}" y="${h - 6}" text-anchor="middle" font-size="11" fill="hsl(215, 14%, 44%)">${pt.time}</text>`;
    })
    .join('');

  container.innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" role="img" aria-label="今日早間雙來源車程變化">
      <line x1="${pad.left}" y1="${baseY}" x2="${w - pad.right}" y2="${baseY}" stroke="hsl(148, 45%, 62%)" stroke-dasharray="4 4" stroke-width="1.5" />
      <text x="${pad.left}" y="${Number(baseY) - 4}" font-size="10" fill="hsl(150, 56%, 24%)">沒車基準 ${data.summary.baseFreeFlowMin} 分</text>
      ${tPath ? `<path d="${tPath}" fill="none" stroke="hsl(208, 76%, 46%)" stroke-width="2.2" stroke-dasharray="4 3" stroke-linecap="round" />` : ''}
      <path d="${gPath}" fill="none" stroke="hsl(150, 56%, 24%)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
      ${dots}
    </svg>
  `;
}

function renderHeatmapTab(data) {
  const settings = loadLocalSettings();
  document.getElementById('trackedDaysMeta').textContent = `${data.summary.trackedDays} 天累積・${data.summary.totalSamples} 筆`;
  const slots = data.summary.slots;
  const weekdayHeaders = ['週一', '週二', '週三', '週四', '週五'];
  let html = '<table class="heatmap-table"><thead><tr><th class="slot-col">時間</th>';
  for (const label of weekdayHeaders) html += `<th>${label}</th>`;
  html += '</tr></thead><tbody>';

  for (const slot of slots) {
    html += `<tr><th class="slot-col">${slot}</th>`;
    for (let wd = 1; wd <= 5; wd++) {
      const cell = (data.heatmap[wd] || []).find((c) => c.slot === slot);
      const key = `${wd}-${slot}`;
      if (!cell || cell.mean == null) {
        html += `<td><button class="hm-cell" disabled>--</button></td>`;
      } else {
        const colors = heatColor(cell.mean, settings.goodThresholdMin, settings.jamThresholdMin);
        const selClass = selectedCellKey === key ? ' selected' : '';
        html += `<td><button type="button" class="hm-cell${selClass}" data-wd="${wd}" data-slot="${slot}" style="background:${colors.bg};color:${colors.fg};">${Math.round(cell.mean)}</button></td>`;
      }
    }
    html += '</tr>';
  }
  html += '</tbody></table>';

  const container = document.getElementById('heatmapContainer');
  container.innerHTML = html;

  container.querySelectorAll('.hm-cell[data-wd]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const wd = Number(btn.dataset.wd);
      const slot = btn.dataset.slot;
      selectedCellKey = `${wd}-${slot}`;
      renderHeatmapTab(data);
      renderCellInspector(data, wd, slot);
    });
  });

  if (!selectedCellKey && data.latest) {
    const wd = data.latest.weekday >= 1 && data.latest.weekday <= 5 ? data.latest.weekday : 1;
    selectedCellKey = `${wd}-${data.latest.slot}`;
    renderCellInspector(data, wd, data.latest.slot);
  }
}

function renderCellInspector(data, wd, slot) {
  const cell = (data.heatmap[wd] || []).find((c) => c.slot === slot);
  if (!cell || cell.mean == null) {
    document.getElementById('inspectorTitle').textContent = '累積平日早上資料後即可查看各時段細節';
    document.getElementById('inspectorCount').textContent = '';
    document.getElementById('inspectorBody').innerHTML =
      '<p class="panel-desc" style="grid-column:1/-1;">明天起平日 07:45～09:15 每 5 分鐘會自動填入真實車程。</p>';
    return;
  }
  document.getElementById('inspectorTitle').textContent = `${cell.weekdayLabel} ${cell.slot} 歷史統計`;
  document.getElementById('inspectorCount').textContent = `${cell.count} 筆樣本`;
  document.getElementById('inspectorBody').innerHTML = `
    <div class="inspector-metric"><span>平均車程</span><strong>${cell.mean} 分</strong></div>
    <div class="inspector-metric"><span>最塞上限 (P90)</span><strong>${cell.p90} 分</strong></div>
    <div class="inspector-metric"><span>Google 平均</span><strong>${cell.googleMean != null ? `${cell.googleMean} 分` : '--'}</strong></div>
    <div class="inspector-metric"><span>TomTom 平均</span><strong>${cell.tomtomMean != null ? `${cell.tomtomMean} 分` : '--'}</strong></div>
    <div class="inspector-metric"><span>最快紀錄</span><strong>${cell.min} 分</strong></div>
    <div class="inspector-metric"><span>下雨天平均</span><strong>${cell.rainMean != null ? `${cell.rainMean} 分` : '尚無雨天'}</strong></div>
  `;
}

function renderTrendsTab(data) {
  const pillsEl = document.getElementById('weekdayPills');
  const labels = [[1, '一'], [2, '二'], [3, '三'], [4, '四'], [5, '五']];
  pillsEl.innerHTML = labels
    .map(
      ([wd, text]) =>
        `<button type="button" class="pill-btn ${selectedWeekday === wd ? 'active' : ''}" data-wd="${wd}">${text}</button>`,
    )
    .join('');

  pillsEl.querySelectorAll('.pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedWeekday = Number(btn.dataset.wd);
      renderTrendsTab(data);
    });
  });

  const rows = data.heatmap[selectedWeekday] || data.overallSlots;
  const rainPenalty = data.summary.rainPenaltyMin || 0;
  document.getElementById('rainImpactBadge').textContent =
    rainPenalty > 0 ? `下雨天平均 +${rainPenalty} 分` : '持續收集雨天資料';

  const allVals = rows.flatMap((r) => [r.dryMean, r.rainMean, r.p90, r.mean]).filter((v) => v != null);
  if (!allVals.length) {
    document.getElementById('trendChart').innerHTML =
      '<p class="panel-desc">這個星期尚未累積早上時段資料，平日 07:45–09:15 自動記錄後就會畫出曲線。</p>';
  } else {
    const w = 400;
    const h = 190;
    const pad = { top: 18, right: 16, bottom: 30, left: 32 };
    const minY = 0;
    const maxY = Math.ceil(Math.max(...allVals, 16) + 2);
    const xStep = (w - pad.left - pad.right) / Math.max(1, rows.length - 1);
    const getX = (i) => pad.left + i * xStep;
    const getY = (v) => pad.top + ((maxY - v) / Math.max(1, maxY - minY)) * (h - pad.top - pad.bottom);

    const buildPath = (getter) => {
      const pts = rows
        .map((r, i) => ({ x: getX(i), y: getter(r) }))
        .filter((p) => p.y != null);
      return pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${getY(p.y).toFixed(1)}`).join(' ');
    };

    const dryPath = buildPath((r) => r.dryMean ?? r.mean);
    const rainPath = buildPath((r) => r.rainMean ?? (r.mean != null ? r.mean + rainPenalty : null));
    const p90Path = buildPath((r) => r.p90);

    const yTicks = [0, Math.round(maxY / 2), maxY];
    const gridSvg = yTicks
      .map(
        (v) => `
        <line x1="${pad.left}" y1="${getY(v).toFixed(1)}" x2="${w - pad.right}" y2="${getY(v).toFixed(1)}" stroke="hsl(40, 14%, 88%)" stroke-width="1" />
        <text x="${pad.left - 6}" y="${(getY(v) + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="hsl(215, 14%, 44%)">${v}</text>`,
      )
      .join('');

    const xLabels = rows
      .filter((_, i) => i % 2 === 0)
      .map(
        (r) =>
          `<text x="${getX(rows.indexOf(r)).toFixed(1)}" y="${h - 8}" text-anchor="middle" font-size="10" fill="hsl(215, 14%, 44%)">${r.slot}</text>`,
      )
      .join('');

    document.getElementById('trendChart').innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" role="img" aria-label="時段車程預測曲線">
        ${gridSvg}
        ${p90Path ? `<path d="${p90Path}" fill="none" stroke="hsl(4, 72%, 50%)" stroke-dasharray="4 4" stroke-width="1.8" />` : ''}
        ${rainPath ? `<path d="${rainPath}" fill="none" stroke="hsl(208, 76%, 46%)" stroke-width="2.2" stroke-linecap="round" />` : ''}
        ${dryPath ? `<path d="${dryPath}" fill="none" stroke="hsl(150, 56%, 24%)" stroke-width="2.8" stroke-linecap="round" />` : ''}
        ${xLabels}
      </svg>
    `;
  }

  const bestItems = [1, 2, 3, 4, 5]
    .map((wd) => {
      const info = data.bestByWeekday[wd];
      if (!info) return '';
      return `
        <div class="row-item">
          <span><strong>${info.weekdayLabel}</strong>・最佳 ${info.bestSlot}（約 ${info.bestMean} 分）</span>
          <span class="muted-meta">尖峰 ${info.worstSlot}（${info.worstMean} 分）</span>
        </div>`;
    })
    .filter(Boolean);

  document.getElementById('weekdaySummaryList').innerHTML = bestItems.length
    ? bestItems.join('')
    : '<p class="panel-desc">累積平日早上數據後，這裡會列出各星期的黃金出門時段。</p>';

  document.getElementById('recentDaysList').innerHTML = (data.recentDays || [])
    .map(
      (d) => `
      <div class="row-item">
        <span>${d.date}（${d.weekdayLabel}）${d.rained ? '・有雨' : ''}</span>
        <strong>平均 ${d.mean} 分 / 最塞 ${d.max} 分</strong>
      </div>`,
    )
    .join('');
}

function setupNavigation() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  document.getElementById('instantPromptBanner').addEventListener('click', () => {
    switchTab('settings');
    document.getElementById('localTomtomKey').focus();
  });
}

function setupForms() {
  const settings = loadLocalSettings();
  document.getElementById('goodThresholdInput').value = settings.goodThresholdMin;
  document.getElementById('jamThresholdInput').value = settings.jamThresholdMin;

  const keys = loadLocalKeys();
  document.getElementById('localTomtomKey').value = keys.tomtomKey || '';
  document.getElementById('localGoogleKey').value = keys.googleKey || '';
  updateInstantBanner();

  document.getElementById('instantKeysForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const tomtomKey = document.getElementById('localTomtomKey').value.trim();
    const googleKey = document.getElementById('localGoogleKey').value.trim();
    saveLocalKeys({ tomtomKey, googleKey });
    updateInstantBanner();
    const ok = await runInstantLiveCheck();
    document.getElementById('keysFeedback').textContent = ok
      ? '已存在這支手機本機並實測成功！切回「即時」分頁就能看到剛剛當下的路況。'
      : tomtomKey || googleKey
        ? '已儲存金鑰，但即時查詢失敗，請確認金鑰是否正確。'
        : '已清除本機金鑰。';
  });

  document.getElementById('clearKeysBtn').addEventListener('click', () => {
    saveLocalKeys({ tomtomKey: '', googleKey: '' });
    document.getElementById('localTomtomKey').value = '';
    document.getElementById('localGoogleKey').value = '';
    liveOverride = null;
    updateInstantBanner();
    document.getElementById('keysFeedback').textContent = '已清除此手機上的本機金鑰。';
    if (analyticsData) renderLiveTab(analyticsData);
  });

  document.getElementById('settingsForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const goodThresholdMin = Number(document.getElementById('goodThresholdInput').value);
    const jamThresholdMin = Number(document.getElementById('jamThresholdInput').value);
    saveLocalSettings({ goodThresholdMin, jamThresholdMin });
    document.getElementById('settingsFeedback').textContent = '已儲存門檻設定！';
    if (analyticsData) {
      renderLiveTab(analyticsData);
      renderHeatmapTab(analyticsData);
    }
  });

  document.getElementById('manualLogForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const time = document.getElementById('manualTime').value;
    const durationMin = Number(document.getElementById('manualDuration').value);
    const isRaining = document.getElementById('manualRain').checked;
    const googleAtTime = liveOverride?.google?.durationMin ?? analyticsData?.latest?.providers?.google?.durationMin ?? null;
    const tomtomAtTime = liveOverride?.tomtom?.durationMin ?? analyticsData?.latest?.providers?.tomtom?.durationMin ?? null;

    const entry = {
      date: new Date().toISOString().slice(0, 10),
      time,
      durationMin,
      isRaining,
      googleAtTime,
      tomtomAtTime,
    };

    const logs = loadManualLogs();
    logs.push(entry);
    localStorage.setItem(STORAGE_MANUAL_KEY, JSON.stringify(logs));

    try {
      await fetch('./api/manual-log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(entry),
      });
    } catch {
      // Static hosting: already saved in localStorage
    }

    const gDiff = googleAtTime != null ? `Google 差 ${Math.abs(googleAtTime - durationMin).toFixed(1)} 分` : '';
    const tDiff = tomtomAtTime != null ? `TomTom 差 ${Math.abs(tomtomAtTime - durationMin).toFixed(1)} 分` : '';
    const cmpText = [gDiff, tDiff].filter(Boolean).join('、');
    document.getElementById('manualFeedback').textContent =
      `已記錄 ${time} 實開 ${durationMin} 分鐘${cmpText ? `（本次對比：${cmpText}）` : ''}。`;
    if (analyticsData) renderAccuracyScoreboard(analyticsData);
  });

  document.getElementById('refreshBtn').addEventListener('click', async () => {
    const keys = loadLocalKeys();
    if (keys.googleKey || keys.tomtomKey) {
      await runInstantLiveCheck();
    } else {
      await loadAndRender();
    }
  });

  // Auto re-check when returning to the phone app after > 60 seconds
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      const keys = loadLocalKeys();
      if ((keys.googleKey || keys.tomtomKey) && Date.now() - lastInstantFetchMs > 60_000) {
        runInstantLiveCheck();
      }
    }
  });
}

async function loadAndRender() {
  try {
    const res = await fetch(`./data/analytics.json?ts=${Date.now()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    analyticsData = await res.json();
    if (analyticsData.latest?.weekday >= 1 && analyticsData.latest?.weekday <= 5) {
      selectedWeekday = analyticsData.latest.weekday;
    }
    renderLiveTab(analyticsData);
    renderHeatmapTab(analyticsData);
    renderTrendsTab(analyticsData);
    // Immediately check live right-now traffic if user saved local keys on this phone
    await runInstantLiveCheck();
  } catch (err) {
    document.getElementById('verdictHeadline').textContent = '目前無法讀取路況資料';
    document.getElementById('verdictDetail').textContent = err.message;
  }
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

setupNavigation();
setupForms();
loadAndRender();
