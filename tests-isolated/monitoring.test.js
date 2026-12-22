const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const express = require('express');
const request = require('supertest');
const { createMonitor } = require('../services/monitoring');
const { readBackup, recordBackup } = require('../services/backupStatus');
const { inspect, readWatch } = require('../services/watchdog');

let dir;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pal-health-')); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

test('15 minutes de mesures, distinction entre conflits, abandons et erreurs serveur', () => {
  let now = Date.now();
  const monitor = createMonitor(() => now);
  for (let i = 0; i < 7; i++) monitor.observe(409, 1200);
  monitor.observe(200, 25000, true);
  expect(monitor.snapshot().alerts).toEqual([]);
  for (let i = 0; i < 3; i++) monitor.observe(503, 1500);
  const data = monitor.snapshot();
  expect(data.http).toMatchObject({ requests: 10, average: 1290, peak: 1500, errors: 3, aborted: 1 });
  expect(data.alerts).toEqual(['errors', 'slow']);
  now += 15 * 60000;
  expect(monitor.snapshot().http).toMatchObject({ requests: 0, average: null, peak: null });
  expect(monitor.snapshot().alerts).toEqual([]);
});

test('les sondes ne faussent pas les chiffres et les incidents ne sont pas dupliqués', async () => {
  const monitor = createMonitor();
  const app = express();
  app.use(monitor.middleware);
  app.use((_req, res) => res.sendStatus(200));
  for (const route of ['ready', 'healthcheck', 'admin/health', 'rooms']) await request(app).get('/api/' + route);
  expect(monitor.snapshot().http.requests).toBe(1);
  monitor.database(false);
  monitor.database(false);
  monitor.database(true, 2.36);
  const { probe, outages } = monitor.snapshot();
  expect(probe.ms).toBe(2.4);
  expect(outages).toHaveLength(1);
  expect(outages[0].end).toBeGreaterThanOrEqual(outages[0].start);
});

test('une sauvegarde échouée conserve le dernier succès, contrôle du retard et de la présence', async () => {
  const archive = path.join(dir, 'test-x.sql.gz');
  const read = now => readBackup('test', dir, now);
  expect((await read()).state).toBe('unknown');
  await fs.writeFile(archive, 'v1');
  await recordBackup(dir, 'test', archive);
  const first = await read();
  expect(first.state).toBe('ok');
  expect((await read(first.verifiedAt + first.maxHours * 3600000 + 1)).state).toBe('late');
  await recordBackup(dir, 'test', null);
  expect(await read()).toMatchObject({ state: 'failed', verifiedAt: first.verifiedAt });
  await fs.appendFile(archive, 'x');
  expect((await read()).state).toBe('changed');
  await fs.unlink(archive);
  expect((await read()).state).toBe('missing');
  await fs.writeFile(path.join(dir, 'test-backup.json'), 'x');
  expect((await read()).state).toBe('unreadable');
});

test('la sonde indépendante conserve les transitions y compris quand le processus HTTP disparaît', async () => {
  const file = path.join(dir, 'status.json');
  const app = express();
  let ready = false;
  app.get('/api/ready', (_req, res) => res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'unavailable' }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const check = inspect.bind(null, server.address().port, file);
  try {
    expect(await check()).toMatchObject({ state: 'unavailable', changed: true });
    expect((await check()).changed).toBe(false);
    ready = true;
    expect((await check()).state).toBe('ok');
  } finally { await new Promise(resolve => server.close(resolve)); }
  expect((await check()).state).toBe('offline');
  expect((await readWatch(file)).events.map(e => e.state)).toEqual(['offline', 'ok', 'unavailable']);
});
