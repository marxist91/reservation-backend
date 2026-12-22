'use strict';

// Lancement volontaire, hors de la suite Jest. Serveur éphémère local uniquement.
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { performance } = require('node:perf_hooks');
const { setTimeout: wait } = require('node:timers/promises');
const request = require('supertest');
const { Op } = require('sequelize');
const fs = require('node:fs');
const path = require('node:path');
assert.notEqual(process.env.NODE_ENV, 'production');
require('./environment');
const config = require('../config/sequelize-cli.cjs').test;
assert(['localhost', '127.0.0.1', '::1'].includes(config.host), 'MySQL local uniquement');
assert.equal(config.database, process.env.MYSQL_TEST_DATABASE_CONFIRMED);
assert(!/prod/i.test(config.database));
process.env.EMAIL_HOST = '';
const email = require('../services/emailService');
for (const name of ['sendEmail', 'sendNewReservationToAdmins', 'sendReservationValidated']) {
  email[name] = async () => true;
}
const app = require('../server');
const { sequelize, User, Room, Reservation, Department, History, Notification, Setting } = require('../models');
const { validateBookingWindow } = require('../utils/reservationIntegrity');

const tag = 'Charge ' + randomUUID();
const accounts = [];
const rooms = [];
const created = new Map();
const accepted = new Map();
const report = { date: new Date().toISOString(), pool: config.pool.max, phases: [] };
let api, server, department, settings, slot;
let active = 0, peak = 0;
const ids = list => list.map(item => item.id);
const at = minutes => new Date(slot.getTime() + 60000 * minutes);
const time = minutes => at(minutes).toISOString().slice(11, 16);
const date = () => slot.toISOString().slice(0, 10);
const round = n => Math.round(n * 10) / 10;

function findSlot() {
  const midnight = new Date();
  midnight.setUTCHours(0, 0, 0, 0);
  for (let d = 1; d <= 30; d++) {
    for (let m = 0; m <= 1365; m += 15) {
      const start = new Date(midnight.getTime() + (d * 1440 + m) * 60000);
      try {
        for (const delta of [0, 15, 30]) {
          validateBookingWindow({ settings, startDateTime: new Date(+start + delta * 60000),
            endDateTime: new Date(+start + (delta + 30) * 60000) });
        }
        return start;
      } catch (error) {
        if (!error.statusCode) throw error;
      }
    }
  }
  throw new Error('Aucune plage de recette compatible avec les horaires existants');
}

async function fixture() {
  settings = await Setting.findOne();
  assert(settings, 'Configurer les paramètres de réservation avant la recette');
  slot = findSlot();
  department = await Department.create({ name: tag });
  for (let i = 0; i < 20; i++) {
    const password = 'Test1!' + randomBytes(15).toString('hex');
    const role = i < 17 ? 'user' : i < 19 ? 'responsable' : 'admin';
    const user = await User.create({ nom: tag, prenom: 'Agent ' + i, role, actif: true,
      email: randomUUID() + '@example.com', password });
    accounts.push({ id: user.id, email: user.email, password, role });
  }
  // Seuls les comptes créés ici peuvent recevoir les notifications de recette.
  User.addHook('beforeFind', 'load-recipients', options => {
    if (options.where?.role) options.where = { [Op.and]: [options.where, { id: ids(accounts) }] };
  });
  Notification.addHook('beforeCreate', 'load-recipient', row => {
    assert(ids(accounts).includes(row.user_id), 'Destinataire hors recette');
  });
  for (let i = 0; i < 68; i++) {
    rooms.push(await Room.create({ nom: tag + ' ' + i, capacite: 12, responsable_id: accounts[17].id }));
  }
}

function session(req, account) {
  return req.set('Cookie', account.cookies).set('X-CSRF-Token', account.csrf);
}

async function phase(name, width, rounds, build, pause = 0) {
  const times = [], codes = {};
  const began = performance.now();
  peak = 0;
  let failure;
  for (let r = 0; r < rounds && !failure; r++) {
    const wave = Array.from({ length: width }, (_, i) => build(i, r));
    const results = await Promise.all(wave.map(async ({ req }) => {
      const start = performance.now();
      try {
        const res = await req.timeout({ response: 10000, deadline: 10000 });
        codes[res.status] = (codes[res.status] || 0) + 1;
        return res;
      } catch (error) {
        codes.transport = (codes.transport || 0) + 1;
        failure = error;
      } finally { times.push(performance.now() - start); }
    }));
    if (!failure) {
      try { results.forEach((res, i) => wave[i].check(res)); } catch (error) { failure = error; }
    }
    if (pause && r + 1 < rounds && !failure) await wait(pause);
  }
  const elapsed = performance.now() - began;
  times.sort((a, b) => a - b);
  const percentile = p => round(times[Math.ceil(times.length * p) - 1]);
  const row = { name, width, peak, requests: times.length, codes, ms: round(elapsed),
    p50: percentile(.5), p95: percentile(.95), max: percentile(1), rps: round(times.length * 1000 / elapsed) };
  report.phases.push(row);
  process.stdout.write('PAL ' + JSON.stringify(row) + '\n');
  if (failure) throw failure;
  return codes;
}

function login(account) {
  return {
    req: api.post('/api/login').send({ email: account.email, password: account.password }),
    check(res) {
      assert.equal(res.status, 200);
      assert.equal(res.body.data.user.id, account.id);
      account.cookies = res.headers['set-cookie'].map(value => value.split(';')[0]);
      account.csrf = account.cookies.find(value => value.startsWith('pal_csrf=')).slice(9);
      delete account.password;
    }
  };
}

function read(i, route) {
  const account = accounts[i];
  const paths = ['profile', 'reservations/mine', 'notifications', 'rooms/availability', 'reservations/all-public'];
  const req = session(api.get('/api/' + paths[route]), account);
  if (route === 3) req.query({ date: date(), time: time(0), duration: 30 });
  if (route === 4) req.query({ date: date() });
  return { req, check(res) {
    assert.equal(res.status, 200);
    if (route === 0) assert.equal(res.body.data.id, account.id);
    if (route === 1 || route === 2) assert(res.body.every(row => row.user_id === account.id));
    if (route === 3) assert.equal(res.body.bookingIssue, null);
    if (route === 4) assert(res.body.data.every(row => row.statut === 'validee'));
  } };
}

function book(i, room, offset = 0, conflictAllowed = false) {
  const account = accounts[i];
  const req = session(api.post('/api/reservations/create'), account).set('Idempotency-Key', randomUUID()).send({
    room_id: room.id, department_id: department.id, date: date(), motif: tag,
    heure_debut: time(offset), heure_fin: time(offset + 30), nombre_participants: 3
  });
  return { req, check(res) {
    if (conflictAllowed && res.status === 409) {
      assert(res.body.conflict?.id);
      return;
    }
    assert.equal(res.status, 201);
    const id = res.body.reservation.id;
    assert(!created.has(id));
    created.set(id, { room: room.id, user: account.id, offset });
  } };
}

function group(i) {
  const room = rooms[48 + i];
  const req = session(api.post('/api/reservations/create-multiple'), accounts[i]).set('Idempotency-Key', randomUUID()).send({
    room_id: room.id, department_id: department.id, motif: tag, nombre_participants: 3,
    date_debut: date(), date_fin: date(), isMultiDay: false, days: 1,
    timeSlots: [0, 30].map(offset => ({ heure_debut: time(offset), heure_fin: time(offset + 30) }))
  });
  return { req, check(res) {
    assert.equal(res.status, 201);
    assert.equal(res.body.reservations.length, 2);
    assert(res.body.group_id);
    res.body.reservations.forEach(({ id }, index) => {
      assert(!created.has(id));
      created.set(id, { room: room.id, user: accounts[i].id, offset: index * 30, group: res.body.group_id });
    });
  } };
}

function decide(account, id) {
  return { req: session(api.put('/api/reservations/validate/' + id), account).send({ action: 'valider' }),
    check(res) {
      if (res.status === 409) return;
      assert.equal(res.status, 200);
      assert.equal(res.body.updated.id, id);
      assert(!accepted.has(id));
      accepted.set(id, account.id);
    } };
}

async function scenarios() {
  // Une consultation publique pendant que les connexions sont en vol.
  const logins = phase('connexions', 20, 1, i => login(accounts[i]));
  const probe = wait(100).then(async () => {
    const start = performance.now();
    await api.get('/api/reservations/all-public').query({ date: date() }).timeout(10000).expect(200);
    report.calendarDuringLoginMs = round(performance.now() - start);
  });
  const outcomes = await Promise.allSettled([logins, probe]);
  for (const result of outcomes) if (result.status === 'rejected') throw result.reason;
  for (const n of [1, 5, 10, 20]) {
    await phase('lectures-' + n, n, 10, (i, r) => read(i, (r + i) % 5));
  }
  for (const [index, name] of ['identique', 'chevauchement', 'adjacents'].entries()) {
    const codes = await phase(name, 20, 1, i => book(i, rooms[index], i % 2 * index * 15, true));
    const wins = index === 2 ? 2 : 1;
    assert.equal(codes[201], wins);
    assert.equal(codes[409], 20 - wins);
  }
  await phase('salles-distinctes', 20, 1, i => book(i, rooms[3 + i]));
  await phase('demandes-multiples', 20, 1, group);
  const first = created.keys().next().value;
  const decisions = await phase('même-décision', 3, 1, i => decide(accounts[17 + i], first));
  assert.equal(decisions[200], 1);
  assert.equal(decisions[409], 2);
  // Six vagues sur chaque nouvelle salle. Un seul succès malgré les trente demandes.
  const mixed = await phase('mixte', 20, 150, (i, r) => {
    const j = (i + r) % 20;
    if (j < 5) return book(i, rooms[23 + Math.floor(r / 6)], 0, true);
    return read(i, j % 5);
  }, 400);
  assert.equal(mixed[201], 25);
  assert.equal(mixed[409], 725);
  assert.equal(mixed[200], 2250);
  await phase('reprise', 20, 5, (i, r) => read(i, (r + i) % 5));
}

async function checkDatabase() {
  const rows = await Reservation.findAll({ where: { room_id: ids(rooms) }, order: [['date_debut', 'ASC']] });
  assert.equal(rows.length, created.size);
  const ends = new Map();
  const where = { reservation_id: ids(rows) };
  const histories = await History.findAll({ where });
  const notices = await Notification.findAll({ where });
  const recipients = accounts.filter(a => a.role === 'responsable' ||
    (a.role === 'admin' && !settings.suppress_admin_if_responsable_notified));
  for (const row of rows) {
    const expected = created.get(row.id);
    assert.equal(row.user_id, expected.user);
    assert.equal(row.room_id, expected.room);
    assert.equal(row.department_id, department.id);
    assert.equal(+row.date_debut, +at(expected.offset));
    assert.equal(+row.date_fin, +at(expected.offset + 30));
    assert(!ends.has(row.room_id) || ends.get(row.room_id) <= row.date_debut, 'Chevauchement en base');
    ends.set(row.room_id, row.date_fin);
    const approved = accepted.has(row.id);
    assert.equal(row.statut, approved ? 'validee' : 'en_attente');
    if (approved) assert.equal(row.validee_par, accepted.get(row.id));
    const related = histories.filter(h => h.reservation_id === row.id);
    assert.equal(related.filter(h => h.type === 'CREATION' && h.user_id === row.user_id).length, 1);
    assert.equal(related.filter(h => h.type === 'VALIDATION').length, approved ? 2 : 0);
    const notifications = notices.filter(n => n.reservation_id === row.id);
    if (expected.group) {
      assert.equal(row.group_id, expected.group);
      if (expected.offset === 0) {
        const managers = settings.suppress_admin_if_responsable_notified ? [accounts[17]] : accounts.slice(17);
        assert.deepEqual(notifications.filter(n => n.type === 'admin_new_reservation_group').map(n => n.user_id).sort(),
          ids(managers).sort());
        assert.deepEqual(notifications.filter(n => n.type === 'reservation_created_group').map(n => n.user_id), [row.user_id]);
        assert.equal(notifications.length, managers.length + 1);
      } else assert.equal(notifications.length, 0);
      continue;
    }
    assert.deepEqual(ids(recipients).sort(), notifications.filter(n => n.type === 'new_reservation').map(n => n.user_id).sort());
    assert.equal(notifications.filter(n => n.type === 'reservation_validated' && n.user_id === row.user_id).length, approved ? 1 : 0);
  }
  assert.equal(histories.length, created.size + 2 * accepted.size);
  const simple = rows.filter(r => !r.group_id).length;
  const groups = new Set(rows.filter(r => r.group_id).map(r => r.group_id)).size;
  assert.equal(groups, 20);
  assert.equal(notices.length, simple * recipients.length + groups * (settings.suppress_admin_if_responsable_notified ? 2 : 4) + accepted.size);
  const calendar = await api.get('/api/reservations/all-public').query({ date: date() }).expect(200);
  assert.deepEqual(calendar.body.data.filter(r => created.has(r.id)).map(r => r.id).sort(), [...accepted.keys()].sort());
  const [[receipts]] = await sequelize.query('SELECT COUNT(*) AS n FROM booking_requests WHERE user_id IN (:users)', {
    replacements: { users: ids(accounts) }
  });
  assert.equal(Number(receipts.n), simple + groups);
  report.mysql = { receipts: Number(receipts.n), reservations: rows.length, validated: accepted.size, history: histories.length, notifications: notices.length };
}

async function cleanup() {
  if (!department) return;
  const rows = await Reservation.findAll({ where: { motif: tag, room_id: ids(rooms), user_id: ids(accounts) } });
  await sequelize.transaction(async transaction => {
    const remove = (model, where) => model.destroy({ where, hooks: false, transaction });
    if (rows.length) {
      await remove(Notification, { reservation_id: ids(rows) });
      await remove(History, { reservation_id: ids(rows) });
      await remove(Reservation, { id: ids(rows) });
    }
    assert.equal(await Reservation.count({ where: { room_id: ids(rooms) }, transaction }), 0);
    if (rooms.length) await remove(Room, { id: ids(rooms) });
    if (accounts.length) await remove(User, { id: ids(accounts), nom: tag });
    await remove(Department, { id: department.id, name: tag });
  });
  assert.equal(await User.count({ where: { nom: tag } }), 0);
  assert.equal(await Notification.count({ where: { user_id: ids(accounts) } }), 0);
  assert.equal(await Room.count({ where: { id: ids(rooms) } }), 0);
  assert.equal(await Department.count({ where: { name: tag } }), 0);
  report.cleaned = true;
}

async function main() {
  try {
    const [[db]] = await sequelize.query('SELECT DATABASE() AS name, VERSION() AS version');
    assert.equal(db.name, config.database);
    report.mysqlVersion = db.version;
    await fixture();
    server = app.listen(0, '127.0.0.1');
    server.prependListener('request', (_req, res) => {
      peak = Math.max(peak, ++active);
      res.once('close', () => { active--; });
    });
    await once(server, 'listening');
    api = request(server);
    try { await scenarios(); } finally {
      await new Promise(resolve => server.close(resolve));
    }
    await checkDatabase();
  } finally {
    try { await cleanup(); } finally { await sequelize.close(); }
  }
  const output = path.join(__dirname, '../../artifacts/performance-pal/charge.json');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  process.stdout.write('PAL OK ' + JSON.stringify(report.mysql) + '\n');
}

main().catch(error => {
  process.stderr.write('PAL ÉCHEC ' + tag + ' nettoyage=' + Boolean(report.cleaned) + ' ' + error.stack + '\n');
  process.exitCode = 1;
});
