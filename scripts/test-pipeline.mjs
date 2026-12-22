import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCollection } from './collect.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'public', 'data');

async function runTests() {
  const analytics = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'analytics.json'), 'utf8'));
  assert.ok(analytics.summary.totalSamples >= 250, 'Expected at least 250 seeded samples');
  assert.equal(analytics.summary.trackedDays, 30, 'Expected 30 seeded weekdays');
  assert.equal(analytics.summary.baseFreeFlowMin, 2.5, 'Expected 2.5 min free-flow baseline for Jinan St -> Chongyang Bridge');
  assert.ok(analytics.cameras.length === 4, 'Expected 4 Chongyang Bridge CCTV cameras');
  assert.ok(analytics.latest.providers.google?.durationMin >= 2.5, 'Expected Google duration');
  assert.ok(analytics.latest.providers.tomtom?.durationMin >= 2.5, 'Expected TomTom duration');
  assert.ok(analytics.providerComparison.pairedSamples >= 250, 'Expected paired Google+TomTom comparison samples');

  const historyBackup = await fs.readFile(path.join(DATA_DIR, 'history.json'), 'utf8');
  const latestBackup = await fs.readFile(path.join(DATA_DIR, 'latest.json'), 'utf8');
  const analyticsBackup = await fs.readFile(path.join(DATA_DIR, 'analytics.json'), 'utf8');

  try {
    const res = await runCollection({ force: true, mock: true, skipNotify: true });
    assert.equal(res.skipped, false, 'Forced collection should not skip');
    assert.ok(res.sample.providers.google?.durationMin >= 2.5, 'Mock Google duration should be >= 2.5');
    assert.ok(res.sample.providers.tomtom?.durationMin >= 2.5, 'Mock TomTom duration should be >= 2.5');
  } finally {
    await fs.writeFile(path.join(DATA_DIR, 'history.json'), historyBackup, 'utf8');
    await fs.writeFile(path.join(DATA_DIR, 'latest.json'), latestBackup, 'utf8');
    await fs.writeFile(path.join(DATA_DIR, 'analytics.json'), analyticsBackup, 'utf8');
  }

  for (const rel of ['index.html', 'styles.css', 'app.js', 'manifest.webmanifest', 'sw.js', 'icon.svg']) {
    await fs.access(path.join(ROOT, 'public', rel));
  }

  console.log('[test] All Chongyang Bridge dual-engine pipeline & PWA checks passed!');
}

runTests().catch((err) => {
  console.error('[test] Failed:', err);
  process.exitCode = 1;
});
