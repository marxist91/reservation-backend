const { fork } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes, randomUUID } = require('node:crypto');
const net = require('node:net');
const path = require('node:path');
const request = require('supertest');
const { setTimeout: wait } = require('node:timers/promises');
const { sequelize, User, Room, History, Reservation, Notification, Setting } = require('../models');
const { validateBookingWindow } = require('../utils/reservationIntegrity');
const config = require('../config/sequelize-cli.cjs').test;

// Couper uniquement les connexions de l’API de recette, jamais celles du serveur MySQL.
const sockets = new Set();
const responses = new Set();
let offline = true;
const relay = net.createServer(client => {
  if (offline) return client.destroy();
  const backend = net.connect(config.dialectOptions?.socketPath || { port: config.port, host: config.host });
  sockets.add(client);
  responses.add(backend);
  client.on('close', () => { sockets.delete(client); backend.destroy(); });
  backend.on('close', () => { responses.delete(backend); client.destroy(); });
  client.on('error', () => client.destroy());
  backend.on('error', () => backend.destroy());
  client.pipe(backend).pipe(client);
});
const password = 'Test1!' + randomBytes(15).toString('hex');
const accounts = [];
let child, room, api, cookies, payload;
const key = randomUUID();

async function start(pause = false) {
  child = fork(path.join(__dirname, 'continuity-api.cjs'), [], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: { ...process.env, PAL_TEST_SECRET: process.env.JWT_SECRET, PAL_TEST_MANAGER: String(accounts[1].id),
      PAL_TEST_PAUSE: pause ? 'yes' : 'no', PAL_TEST_PORT: String(relay.address().port) }
  });
  const [port] = await once(child, 'message', { signal: AbortSignal.timeout(5000) });
  api = request('http://127.0.0.1:' + port);
}

async function untilReady(status, attempts = 50) {
  for (let i = 0; i < attempts; i++) {
    const response = await api.get('/api/ready').timeout(1500);
    if (response.status === status) return;
    await wait(100);
  }
  throw new Error('État de disponibilité attendu ' + status);
}

beforeAll(async () => {
  expect(['localhost', '127.0.0.1', '::1']).toContain(config.host);
  const [[db]] = await sequelize.query('SELECT DATABASE() AS name');
  expect(db.name).toBe(process.env.MYSQL_TEST_DATABASE_CONFIRMED);
  const settings = await Setting.findOne();
  for (let i = 0; i < 30 * 48; i++) {
    const start = new Date((Math.ceil(Date.now() / 1800000) + 1 + i) * 1800000);
    const end = new Date(+start + 1800000);
    if (end.getUTCDate() !== start.getUTCDate()) continue;
    try { validateBookingWindow({ startDateTime: start, endDateTime: end, settings }); }
    catch (error) { if (error.statusCode) continue; throw error; }
    payload = { date: start.toISOString().slice(0, 10), heure_debut: start.toISOString().slice(11, 16),
      heure_fin: end.toISOString().slice(11, 16), motif: key };
    break;
  }
  expect(payload).toBeDefined();
  for (const role of ['user', 'responsable', 'admin']) {
    accounts.push(await User.create({ nom: 'Reprise', prenom: role, role, actif: true, email: randomUUID() + '@example.com', password }));
  }
  room = await Room.create({ nom: 'Reprise ' + key, capacite: 10, responsable_id: accounts[1].id });
  payload.room_id = room.id;
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
});

afterAll(async () => {
  if (child && child.exitCode == null && child.signalCode == null) {
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
  }
  for (const socket of sockets) socket.destroy();
  if (relay.listening) await new Promise(resolve => relay.close(resolve));
  try {
    if (room) {
      const rows = await Reservation.findAll({ where: { room_id: room.id, motif: key } });
      const ids = rows.map(r => r.id);
      if (ids.length) {
        await Notification.destroy({ where: { reservation_id: ids }, hooks: false });
        await History.destroy({ where: { reservation_id: ids }, hooks: false });
        await Reservation.destroy({ where: { id: ids }, hooks: false });
      }
      await room.destroy({ hooks: false });
    }
    for (const user of accounts) await user.destroy({ hooks: false });
  } finally { await sequelize.close(); }
});

test('démarrage dégradé, perte MySQL, arrêt brutal puis reprise après perte de la réponse HTTP', async () => {
  await start(true);
  await api.get('/api/healthcheck').expect(200);
  await api.get('/api/ready').expect(503);
  await api.get('/api/rooms/public').expect('Retry-After', '3').expect(503);
  offline = false;
  await untilReady(200);
  const login = await api.post('/api/login').send({ email: accounts[0].email, password }).expect(200);
  cookies = login.headers['set-cookie'].map(c => c.split(';')[0]);
  const admin = await api.post('/api/login').send({ email: accounts[2].email, password }).expect(200);
  const health = () => api.get('/api/admin/health').set('Cookie', admin.headers['set-cookie'].map(c => c.split(';')[0]));
  const csrf = cookies.find(c => c.startsWith('pal_csrf=')).slice(9);
  const submit = () => api.post('/api/reservations/create').set('Cookie', cookies)
    .set('X-CSRF-Token', csrf).set('Idempotency-Key', key).send(payload);
  offline = true;
  for (const socket of sockets) socket.destroy();
  await untilReady(503);
  await submit().expect(503);
  const failed = await health().expect(503);
  expect(failed.body).not.toHaveProperty('http');
  await api.get('/api/healthcheck').expect(200);
  offline = false;
  await untilReady(200);
  await api.get('/api/profile').set('Cookie', cookies).expect(200);

  // Une connexion reste ouverte mais aucune réponse MySQL ne parvient à l’API.
  expect(responses.size).toBeGreaterThan(0);
  const silentSince = Date.now();
  offline = true;
  for (const backend of responses) backend.pause();
  await untilReady(503, 110);
  expect(Date.now() - silentSince).toBeGreaterThanOrEqual(6500);
  await api.get('/api/healthcheck').expect(200);
  for (const backend of responses) backend.resume();
  offline = false;
  await untilReady(200);
  await api.get('/api/profile').set('Cookie', cookies).expect(200);

  const recovered = await health().expect(200);
  expect(recovered.body.probe.available).toBe(true);
  expect(recovered.body.outages.length).toBeGreaterThanOrEqual(2);
  for (const incident of recovered.body.outages) expect(incident.end).toBeGreaterThanOrEqual(incident.start);

  // Interruption après INSERT de la réservation et de l’historique, avant COMMIT.
  const writing = once(child, 'message');
  const lost = submit().then(res => res.status, () => 'interrupted');
  expect(await writing).toEqual(['writing']);
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
  expect(await lost).toBe('interrupted');
  await start(true);
  await untilReady(200);
  expect(await Reservation.count({ where: { room_id: room.id } })).toBe(0);

  // L’agent perd sa connexion, puis le service reçoit un ordre d’arrêt.
  const writingAgain = once(child, 'message');
  const disconnected = submit();
  disconnected.end(() => {});
  expect(await writingAgain).toEqual(['writing']);
  disconnected.abort();
  const stopping = once(child, 'message');
  child.send('stop');
  expect(await stopping).toEqual(['stopping']);
  const drained = once(child, 'exit');
  child.send('release');
  expect(await drained).toEqual([0, null]);
  const rows = await Reservation.findAll({ where: { room_id: room.id } });
  expect(rows).toHaveLength(1);
  await start();
  await untilReady(200);
  const replay = await submit().expect(200);
  expect(replay.body).toMatchObject({ replayed: true, reservation_ids: [rows[0].id] });
  expect(await Reservation.count({ where: { room_id: room.id } })).toBe(1);
  expect(await History.count({ where: { reservation_id: rows[0].id } })).toBe(1);
  expect(await Notification.count({ where: { reservation_id: rows[0].id } })).toBe(1);
}, 40000);
