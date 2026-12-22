import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const STATE_PATH = path.join(ROOT, 'public', 'data', 'alert-state.json');

async function loadState() {
  try {
    return JSON.parse(await fs.readFile(STATE_PATH, 'utf8'));
  } catch {
    return { lastAlertAt: null, lastStatus: null, lastDate: null };
  }
}

async function saveState(state) {
  await fs.writeFile(STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
}

async function sendNtfy(title, message, priority = 'default', tags = 'car') {
  const topic = process.env.NTFY_TOPIC?.trim();
  if (!topic) return false;
  const server = (process.env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/$/, '');
  const res = await fetch(`${server}/${encodeURIComponent(topic)}`, {
    method: 'POST',
    headers: { Title: title, Priority: priority, Tags: tags },
    body: message,
    signal: AbortSignal.timeout(8000),
  });
  return res.ok;
}

async function sendTelegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
  if (!token || !chatId) return false;
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text }),
    signal: AbortSignal.timeout(8000),
  });
  return res.ok;
}

async function sendDiscord(text) {
  const webhook = process.env.DISCORD_WEBHOOK_URL?.trim();
  if (!webhook) return false;
  const res = await fetch(webhook, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: text }),
    signal: AbortSignal.timeout(8000),
  });
  return res.ok;
}

async function sendLineMessaging(text) {
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN?.trim();
  const userId = process.env.LINE_USER_ID?.trim();
  if (!token || !userId) return false;
  const res = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ to: userId, messages: [{ type: 'text', text }] }),
    signal: AbortSignal.timeout(8000),
  });
  return res.ok;
}

export async function evaluateAndNotify(sample, analytics, config) {
  const rec = analytics.recommendation;
  if (!rec || rec.status === 'moderate' || rec.status === 'unknown') {
    return { sent: false, reason: 'no_alert_needed' };
  }

  const state = await loadState();
  const cooldownMs = (config.alerts?.cooldownMinutes ?? 20) * 60_000;
  const nowMs = Date.now();
  const withinCooldown =
    state.lastDate === sample.date &&
    state.lastStatus === rec.status &&
    state.lastAlertAt &&
    nowMs - new Date(state.lastAlertAt).getTime() < cooldownMs;

  if (withinCooldown) {
    return { sent: false, reason: 'cooldown_active' };
  }

  const gMin = sample.providers?.google?.durationMin;
  const tMin = sample.providers?.tomtom?.durationMin;
  const sourceLine = [
    gMin != null ? `Google：${gMin} 分` : null,
    tMin != null ? `TomTom：${tMin} 分` : null,
  ]
    .filter(Boolean)
    .join(' ｜ ');

  const emoji = rec.status === 'go' ? '🟢' : '🔴';
  const title = rec.status === 'go' ? 'Chongyang Bridge Clear' : 'Chongyang Bridge Jam';
  const body = [
    `${emoji} ${rec.headline}`,
    `路段：進安街 → 右轉上重陽橋`,
    `時間：${sample.date} ${sample.time}（${sample.weather?.summary || '晴'}）`,
    sourceLine || `預估：${sample.durationMin} 分鐘`,
    rec.detail,
  ].join('\n');

  const channels = [];
  if (await sendNtfy(title, body, rec.status === 'jam' ? 'high' : 'default', rec.status === 'go' ? 'white_check_mark' : 'warning')) {
    channels.push('ntfy');
  }
  if (await sendTelegram(body)) channels.push('telegram');
  if (await sendDiscord(body)) channels.push('discord');
  if (await sendLineMessaging(body)) channels.push('line');

  if (channels.length > 0) {
    await saveState({
      lastAlertAt: new Date(nowMs).toISOString(),
      lastStatus: rec.status,
      lastDate: sample.date,
    });
    console.log(`[notify] Sent ${rec.status} alert via: ${channels.join(', ')}`);
    return { sent: true, channels };
  }

  return { sent: false, reason: 'no_channels_configured' };
}
