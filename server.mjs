import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCollection, loadConfig } from './scripts/collect.mjs';
import { analyzeHistory } from './scripts/analyze.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(PUBLIC_DIR, 'data');
const PORT = Number(process.env.PORT || 8787);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 64_000) reject(new Error('Body too large'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://localhost:${PORT}`);

    if (req.method === 'POST' && url.pathname === '/api/refresh') {
      const result = await runCollection({ force: true, skipNotify: true });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, sample: result.sample }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/manual-log') {
      const body = JSON.parse(await readBody(req));
      const historyPath = path.join(DATA_DIR, 'history.json');
      const history = JSON.parse(await fs.readFile(historyPath, 'utf8'));
      const config = await loadConfig();
      const dateStr = String(body.date || new Date().toISOString().slice(0, 10));
      const timeStr = String(body.time || '08:20').slice(0, 5);
      const [hh, mm] = timeStr.split(':').map(Number);
      const slotStr = `${String(hh).padStart(2, '0')}:${String(Math.floor(mm / 10) * 10).padStart(2, '0')}`;
      const durationMin = Number(body.durationMin);
      const wd = new Date(`${dateStr}T${timeStr}:00+08:00`).getDay();
      const freeFlow = 18;
      const sample = {
        id: `${dateStr}T${timeStr}-manual`,
        timestamp: new Date(`${dateStr}T${timeStr}:00+08:00`).toISOString(),
        date: dateStr,
        time: timeStr,
        slot: slotStr,
        weekday: wd,
        durationMin,
        staticDurationMin: freeFlow,
        delayMin: Math.max(0, Math.round((durationMin - freeFlow) * 10) / 10),
        congestionRatio: Number((durationMin / freeFlow).toFixed(2)),
        distanceKm: null,
        routeSummary: '手動實測紀錄',
        provider: 'manual',
        isDemo: false,
        weather: {
          tempC: null,
          rainMm: body.isRaining ? 2 : 0,
          weatherCode: body.isRaining ? 61 : 0,
          isRaining: Boolean(body.isRaining),
          summary: body.isRaining ? '有雨' : '晴',
        },
      };
      history.push(sample);
      await fs.writeFile(historyPath, JSON.stringify(history, null, 2), 'utf8');
      const analytics = await analyzeHistory(history, config);
      await fs.writeFile(path.join(DATA_DIR, 'analytics.json'), JSON.stringify(analytics, null, 2), 'utf8');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, sample }));
      return;
    }

    let reqPath = url.pathname === '/' ? '/index.html' : url.pathname;
    const filePath = path.normalize(path.join(PUBLIC_DIR, reqPath));
    if (!filePath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    const content = await fs.readFile(filePath);
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(content);
  } catch (err) {
    res.writeHead(err.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(err.code === 'ENOENT' ? 'Not Found' : `Server Error: ${err.message}`);
  }
});

server.listen(PORT, () => {
  console.log(`[server] Commute Watcher PWA listening on http://localhost:${PORT}`);
});
