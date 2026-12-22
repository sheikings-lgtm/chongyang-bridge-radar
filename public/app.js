const STORAGE_SETTINGS_KEY = 'chongyang_radar_settings_v2';
const STORAGE_MANUAL_KEY = 'chongyang_radar_manual_logs_v2';

let analyticsData = null;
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

function loadManualLogs() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_MANUAL_KEY) || '[]');
  } catch {
    return [];
  }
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

function renderLiveTab(data) {
  const settings = loadLocalSettings();
  const latest = data.latest;
  const rec = data.recommendation;

  document.getElementById('routeSubtitle').textContent = data.routeName || '進安街 → 右轉上重陽橋';
  document.getElementById('demoBanner').classList.toggle('hidden', !data.isDemoDataset);

  const card = document.getElementById('verdictCard');
  const statusTag = document.getElementById('statusLabel');
  const liveMinEl = document.getElementById('liveMinutes');
  const headlineEl = document.getElementById('verdictHeadline');
  const detailEl = document.getElementById('verdictDetail');
  const updatedEl = document.getElementById('updatedAt');

  if (!latest) {
    liveMinEl.textContent = '--';
    headlineEl.textContent = '尚無路況資料';
    return;
  }

  let status = rec.status;
  if (latest.durationMin <= settings.goodThresholdMin) status = 'go';
  else if (latest.durationMin >= settings.jamThresholdMin) status = 'jam';

  card.className = `verdict-card status-${status}`;
  statusTag.textContent =
    status === 'go' ? '順暢・現在沒車快出發' : status === 'jam' ? '壅塞・重陽橋回堵中' : '車流普通';
  updatedEl.textContent = `${latest.date} ${latest.time} 更新`;
  liveMinEl.textContent = latest.durationMin.toFixed(1).replace(/\.0$/, '');
  headlineEl.textContent = rec.headline;
  detailEl.textContent = rec.detail;

  const gVal = latest.providers?.google?.durationMin;
  const tVal = latest.providers?.tomtom?.durationMin;
  document.getElementById('googleLiveVal').textContent = gVal != null ? `${gVal} 分` : '未啟用';
  document.getElementById('tomtomLiveVal').textContent = tVal != null ? `${tVal} 分` : '未啟用';

  const diff = rec.diffVsTypical ?? 0;
  const diffText = diff === 0 ? '與平常相同' : diff > 0 ? `慢 ${diff} 分` : `快 ${Math.abs(diff)} 分`;
  document.getElementById('diffStat').textContent = diffText;
  document.getElementById('freeFlowStat').textContent = `${data.summary.baseFreeFlowMin} 分`;
  document.getElementById('weatherStat').textContent = latest.weather
    ? `${latest.weather.summary}${latest.weather.tempC != null ? ` ${Math.round(latest.weather.tempC)}°` : ''}`
    : '晴';

  const bestHint = document.getElementById('bestWindowHint');
  bestHint.textContent = rec.bestWindowSlot
    ? `今日歷史最佳約 ${rec.bestWindowSlot}（${rec.bestWindowMean} 分）`
    : '持續累積資料中';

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

  // Merge local manual checks against latest/todaySeries for instant feedback on static GitHub Pages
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
    container.innerHTML = '<p class="panel-desc">今日尚無紀錄。</p>';
    return;
  }

  const w = 400;
  const h = 155;
  const pad = { top: 18, right: 20, bottom: 28, left: 32 };
  const vals = series.flatMap((d) => [d.durationMin, d.googleMin, d.tomtomMin]).filter((v) => v != null);
  const minY = 0;
  const maxY = Math.ceil(Math.max(...vals, 18) + 2);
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
  if (!cell) return;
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

  const w = 400;
  const h = 190;
  const pad = { top: 18, right: 16, bottom: 30, left: 32 };
  const allVals = rows.flatMap((r) => [r.dryMean, r.rainMean, r.p90, r.mean]).filter((v) => v != null);
  const minY = 0;
  const maxY = Math.ceil((Math.max(...allVals, 20) || 22) + 2);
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
      <path d="${p90Path}" fill="none" stroke="hsl(4, 72%, 50%)" stroke-dasharray="4 4" stroke-width="1.8" />
      <path d="${rainPath}" fill="none" stroke="hsl(208, 76%, 46%)" stroke-width="2.2" stroke-linecap="round" />
      <path d="${dryPath}" fill="none" stroke="hsl(150, 56%, 24%)" stroke-width="2.8" stroke-linecap="round" />
      ${xLabels}
    </svg>
  `;

  document.getElementById('weekdaySummaryList').innerHTML = [1, 2, 3, 4, 5]
    .map((wd) => {
      const info = data.bestByWeekday[wd];
      if (!info) return '';
      return `
        <div class="row-item">
          <span><strong>${info.weekdayLabel}</strong>・最佳 ${info.bestSlot}（約 ${info.bestMean} 分）</span>
          <span class="muted-meta">尖峰 ${info.worstSlot}（${info.worstMean} 分）</span>
        </div>`;
    })
    .join('');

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
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.tab-panel').forEach((p) => {
        p.classList.toggle('active', p.id === `tab-${target}`);
      });
    });
  });
}

function setupForms() {
  const settings = loadLocalSettings();
  document.getElementById('goodThresholdInput').value = settings.goodThresholdMin;
  document.getElementById('jamThresholdInput').value = settings.jamThresholdMin;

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
    const googleAtTime = analyticsData?.latest?.providers?.google?.durationMin ?? null;
    const tomtomAtTime = analyticsData?.latest?.providers?.tomtom?.durationMin ?? null;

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
      // Static hosting: already persisted in localStorage
    }

    const gDiff = googleAtTime != null ? `Google 差 ${Math.abs(googleAtTime - durationMin).toFixed(1)} 分` : '';
    const tDiff = tomtomAtTime != null ? `TomTom 差 ${Math.abs(tomtomAtTime - durationMin).toFixed(1)} 分` : '';
    const cmpText = [gDiff, tDiff].filter(Boolean).join('、');
    document.getElementById('manualFeedback').textContent =
      `已記錄 ${time} 實開 ${durationMin} 分鐘${cmpText ? `（本次對比：${cmpText}）` : ''}。`;
    if (analyticsData) renderAccuracyScoreboard(analyticsData);
  });

  document.getElementById('refreshBtn').addEventListener('click', () => loadAndRender());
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
