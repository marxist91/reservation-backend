const crypto = require('crypto');
const request = require('supertest');
jest.mock('../services/emailService', () => ({ sendNewReservationToAdmins: jest.fn().mockResolvedValue(true), sendEmail: jest.fn().mockResolvedValue(true) }));
const app = require('../tests-isolated/httpServer.cjs')(require('../server'));
const emailService = require('../services/emailService');
const { sequelize, EmailOutbox, User, Room, Reservation, History, Notification, Setting, Department } = require('../models');
const { validateBookingWindow } = require('../utils/reservationIntegrity');
const runId = crypto.randomUUID();
const users = [];
const sessions = [];
const rooms = [];
const departments = [];
let recipients = [];
let slot;
let multiDaySlot;


beforeAll(async () => {
  await sequelize.authenticate();
  const [database] = await sequelize.query('SELECT DATABASE() AS name');
  expect(database[0].name).toBe(process.env.MYSQL_TEST_DATABASE_CONFIRMED);
  const settings = await Setting.findOne();
  // Trouver deux demi-heures adjacentes réellement autorisées, sans modifier la politique.
  for (let day = 1; day <= 30 && !slot; day++) {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + day);
    date.setUTCHours(0, 0, 0, 0);
    for (let minutes = 0; minutes <= 1380; minutes += 30) {
      const start = new Date(date.getTime() + minutes * 60000);
      try {
        for (const offset of [0, 15, 30]) validateBookingWindow({ startDateTime: new Date(start.getTime() + offset * 60000),
          endDateTime: new Date(start.getTime() + (offset + 30) * 60000), settings });
        slot = start;
        break;
      } catch { /* Chercher le prochain créneau autorisé. */ }
    }
  }
  if (!slot) throw new Error('Aucun créneau de recette compatible avec les paramètres actuels.');
  // Deux jours consécutifs autorisés, sans modifier jours ouvrés ni horaires.
  for (let day = 1; day <= 29 && !multiDaySlot; day++) {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + day);
    date.setUTCHours(0, 0, 0, 0);
    for (let minutes = 0; minutes <= 1380; minutes += 30) {
      const start = new Date(date.getTime() + minutes * 60000);
      try {
        for (const offset of [0, 30, 1440, 1470]) validateBookingWindow({
          startDateTime: new Date(start.getTime() + offset * 60000),
          endDateTime: new Date(start.getTime() + (offset + 30) * 60000), settings
        });
        multiDaySlot = start;
        break;
      } catch { /* Chercher deux jours compatibles avec la politique existante. */ }
    }
  }
  if (!multiDaySlot) throw new Error('Aucune paire de jours consécutifs compatible avec les paramètres actuels.');
  for (let i = 0; i < 2; i++) {
    const password = `Test1!${crypto.randomBytes(12).toString('hex')}`;
    const user = await User.create({ nom: 'Recette création', prenom: String(i), role: 'user', actif: true,
      email: `creation.${i}.${runId}@example.com`, password });
    users.push(user);
    const login = await request(app).post('/api/login').send({ email: user.email, password }).expect(200);
    const cookies = login.headers['set-cookie'].map(value => value.split(';')[0]);
    sessions.push({ cookies, csrf: cookies.find(value => value.startsWith('pal_csrf=')).slice(9) });
  }
  // Seule la distribution après création est neutralisée ; transactions métier réelles.
  const policy = { ...settings?.get({ plain: true }), suppress_admin_if_responsable_notified: true };
  jest.spyOn(Setting, 'findOne').mockResolvedValue(policy);
  const originalFindAll = User.findAll.bind(User);
  jest.spyOn(User, 'findAll').mockImplementation(options => {
    if (options?.where?.role) return Promise.resolve(recipients);
    return originalFindAll(options);
  });
});
afterAll(async () => {
  try {
    if (rooms.length) {
      const rows = await Reservation.findAll({ where: { room_id: rooms.map(room => room.id) } });
      const ids = rows.map(row => row.id);
      if (ids.length) {
        await Notification.destroy({ where: { reservation_id: ids }, hooks: false });
        await History.destroy({ where: { reservation_id: ids }, hooks: false });
        await Reservation.destroy({ where: { id: ids }, hooks: false });
      }
      await Room.destroy({ where: { id: rooms.map(room => room.id) }, hooks: false });
    }
    if (users.length) await User.destroy({ where: { id: users.map(user => user.id) }, hooks: false });
    if (departments.length) await Department.destroy({ where: { id: departments.map(department => department.id) }, hooks: false });
  } finally { jest.restoreAllMocks(); await sequelize.close(); }
});

test('une demande multiple conserve département, description, auteur et les deux créneaux dans MySQL', async () => {
  const department = await Department.create({ name: `Recette département ${runId}` });
  departments.push(department);
  const room = await Room.create({ nom: `Recette groupe ${runId}`, capacite: 10, responsable_id: users[0].id });
  rooms.push(room);
  const date = slot.toISOString().slice(0, 10);
  const time = minutes => new Date(slot.getTime() + minutes * 60000).toISOString().slice(11, 19);
  const response = await request(app).post('/api/reservations/create-multiple')
    .set('Cookie', sessions[1].cookies).set('X-CSRF-Token', sessions[1].csrf)
    .send({ room_id: room.id, motif: 'Formation de recette', description: 'Préparation départementale',
      department_id: department.id, isMultiDay: false, date_debut: date, date_fin: date, days: 1,
      timeSlots: [{ heure_debut: time(0), heure_fin: time(30) }, { heure_debut: time(30), heure_fin: time(60) }] });
  expect(response.status).toBe(201);
  const rows = await Reservation.findAll({ where: { room_id: room.id }, order: [['date_debut', 'ASC']] });
  expect(rows).toHaveLength(2);
  expect(response.body.group_id).toBeTruthy();
  for (const [index, row] of rows.entries()) {
    expect(row.department_id).toBe(department.id);
    expect(row.user_id).toBe(users[1].id);
    expect(row.motif).toBe('Formation de recette\n\nPréparation départementale');
    expect(row.statut).toBe('en_attente');
    expect(row.group_id).toBe(response.body.group_id);
    expect(new Date(row.date_debut).getTime()).toBe(slot.getTime() + index * 30 * 60000);
    expect(new Date(row.date_fin).getTime()).toBe(slot.getTime() + (index + 1) * 30 * 60000);
    expect(await History.count({ where: { reservation_id: row.id, type: 'CREATION' } })).toBe(1);
  }
});
test.each([0, 15, 30])('deux créations HTTP concurrentes décalées de %i minutes', async offset => {
  const room = await Room.create({ nom: `Recette création ${runId} ${offset}`, capacite: 10, responsable_id: users[0].id });
  rooms.push(room);
  const submit = (index, shift) => {
    const start = new Date(slot.getTime() + shift * 60000);
    const end = new Date(start.getTime() + 30 * 60000);
    return request(app).post('/api/reservations/create').set('Cookie', sessions[index].cookies)
      .set('X-CSRF-Token', sessions[index].csrf).send({ room_id: room.id, date: start.toISOString().slice(0, 10),
        heure_debut: start.toISOString().slice(11, 16), heure_fin: end.toISOString().slice(11, 16), motif: runId, nombre_participants: 2 });
  };
  const results = await Promise.all([submit(0, 0), submit(1, offset)]);
  expect(results.map(result => result.status).sort()).toEqual(offset === 30 ? [201, 201] : [201, 409]);
  const rows = await Reservation.findAll({ where: { room_id: room.id } });
  expect(rows).toHaveLength(offset === 30 ? 2 : 1);
  for (const row of rows) {
    expect(row.statut).toBe('en_attente');
    expect(users.map(user => user.id)).toContain(row.user_id);
    expect(await History.count({ where: { reservation_id: row.id, type: 'CREATION' } })).toBe(1);
  }
});

test.each([false, true])('demande de deux jours et deux créneaux, conflit au dernier créneau : %s', async withConflict => {
  const department = await Department.create({ name: `Recette multi-jours ${withConflict} ${runId}` });
  departments.push(department);
  const room = await Room.create({ nom: `Recette multi-jours ${withConflict} ${runId}`, capacite: 10, responsable_id: users[0].id });
  rooms.push(room);
  const at = minutes => new Date(multiDaySlot.getTime() + minutes * 60000);
  const time = minutes => at(minutes).toISOString().slice(11, 19);
  let existing;
  if (withConflict) {
    existing = await Reservation.create({ user_id: users[0].id, room_id: room.id, date_debut: at(1470), date_fin: at(1500), motif: 'Conflit dédié', statut: 'validee' });
  }
  const beforeHistory = await History.count({ where: { user_id: users[1].id } });
  const beforeNotifications = await Notification.count({ where: { user_id: users.map(user => user.id) } });
  const response = await request(app).post('/api/reservations/create-multiple')
    .set('Cookie', sessions[1].cookies).set('X-CSRF-Token', sessions[1].csrf)
    .send({ room_id: room.id, motif: 'Formation sur deux jours', description: 'Programme départemental',
      department_id: department.id, isMultiDay: true, date_debut: at(0).toISOString().slice(0, 10),
      date_fin: at(1440).toISOString().slice(0, 10), days: 2,
      timeSlots: [{ heure_debut: time(0), heure_fin: time(30) }, { heure_debut: time(30), heure_fin: time(60) }] });
  expect(response.status).toBe(withConflict ? 409 : 201);
  const rows = await Reservation.findAll({ where: { room_id: room.id }, order: [['date_debut', 'ASC']] });
  if (withConflict) {
    expect(rows.map(row => row.id)).toEqual([existing.id]);
    expect(rows[0].statut).toBe('validee');
    expect(rows[0].motif).toBe('Conflit dédié');
    expect(await History.count({ where: { user_id: users[1].id } })).toBe(beforeHistory);
    expect(await Notification.count({ where: { user_id: users.map(user => user.id) } })).toBe(beforeNotifications);
  } else {
    expect(rows).toHaveLength(4);
    expect(response.body.group_id).toBeTruthy();
    for (const [index, row] of rows.entries()) {
      const offset = [0, 30, 1440, 1470][index];
      expect(new Date(row.date_debut).getTime()).toBe(at(offset).getTime());
      expect(new Date(row.date_fin).getTime()).toBe(at(offset + 30).getTime());
      expect(row.group_id).toBe(response.body.group_id);
      expect(row.department_id).toBe(department.id);
      expect(row.user_id).toBe(users[1].id);
      expect(row.statut).toBe('en_attente');
      expect(row.motif).toBe('Formation sur deux jours\n\nProgramme départemental');
      expect(await History.count({ where: { reservation_id: row.id, type: 'CREATION' } })).toBe(1);
    }
  }
});

test.each(['Préparation avec le département DT', '', null])('réservation simple : conserve le département et la description %s', async description => {
  const department = await Department.create({ name: `Recette simple ${departments.length} ${runId}` });
  departments.push(department);
  const room = await Room.create({ nom: `Recette simple ${rooms.length} ${runId}`, capacite: 10, responsable_id: users[0].id });
  rooms.push(room);
  const response = await request(app).post('/api/reservations/create')
    .set('Cookie', sessions[1].cookies).set('X-CSRF-Token', sessions[1].csrf)
    .send({ room_id: room.id, date: slot.toISOString().slice(0, 10),
      heure_debut: slot.toISOString().slice(11, 19),
      heure_fin: new Date(slot.getTime() + 30 * 60000).toISOString().slice(11, 19),
      motif: 'Réunion départementale', description, department_id: department.id, nombre_participants: 2 });
  expect(response.status).toBe(201);
  const rows = await Reservation.findAll({ where: { room_id: room.id } });
  expect(rows).toHaveLength(1);
  const row = rows[0];
  expect(row.department_id).toBe(department.id);
  expect(row.user_id).toBe(users[1].id);
  expect(row.motif).toBe(description ? `Réunion départementale\n\n${description}` : 'Réunion départementale');
  expect(row.statut).toBe('en_attente');
  expect(await History.count({ where: { reservation_id: row.id, type: 'CREATION' } })).toBe(1);
});

test('une panne après écriture des historiques annule tout et permet une nouvelle tentative', async () => {
  const room = await Room.create({ nom: `Recette rollback ${runId}`, capacite: 10, responsable_id: users[0].id });
  rooms.push(room);
  const date = slot.toISOString().slice(0, 10);
  const time = minutes => new Date(slot.getTime() + minutes * 60000).toISOString().slice(11, 19);
  const payload = { room_id: room.id, motif: 'Recette panne transactionnelle', isMultiDay: false,
    date_debut: date, date_fin: date, days: 1,
    timeSlots: [{ heure_debut: time(0), heure_fin: time(30) }, { heure_debut: time(30), heure_fin: time(60) }] };
  const submit = () => request(app).post('/api/reservations/create-multiple')
    .set('Cookie', sessions[1].cookies).set('X-CSRF-Token', sessions[1].csrf).send(payload);
  const beforeHistory = await History.count({ where: { user_id: users[1].id } });
  const beforeNotifications = await Notification.count({ where: { user_id: users.map(user => user.id) } });
  const beforeEmails = [emailService.sendEmail.mock.calls.length, emailService.sendNewReservationToAdmins.mock.calls.length];
  const originalBulkCreate = History.bulkCreate.bind(History);
  let insertedIds = [];
  let inTransactionCounts;
  const failure = jest.spyOn(History, 'bulkCreate').mockImplementation(async (records, options) => {
    await originalBulkCreate(records, options);
    insertedIds = records.map(record => record.reservation_id);
    inTransactionCounts = {
      reservations: await Reservation.count({ where: { room_id: room.id }, transaction: options.transaction }),
      histories: await History.count({ where: { reservation_id: insertedIds }, transaction: options.transaction }),
      notifications: await Notification.count({ where: { reservation_id: insertedIds }, transaction: options.transaction })
    };
    throw new Error('Panne de recette après écriture dans la transaction');
  });
  let response;
  try { response = await submit(); } finally { failure.mockRestore(); }
  expect(response.status).toBe(500);
  expect(inTransactionCounts).toEqual({ reservations: 2, histories: 2, notifications: 2 });
  expect(await Reservation.count({ where: { room_id: room.id } })).toBe(0);
  expect(await History.count({ where: { reservation_id: insertedIds } })).toBe(0);
  expect(await Notification.count({ where: { reservation_id: insertedIds } })).toBe(0);
  expect(await History.count({ where: { user_id: users[1].id } })).toBe(beforeHistory);
  expect(await Notification.count({ where: { user_id: users.map(user => user.id) } })).toBe(beforeNotifications);
  expect([emailService.sendEmail.mock.calls.length, emailService.sendNewReservationToAdmins.mock.calls.length]).toEqual(beforeEmails);
  // La même demande peut être retentée : aucune ligne fantôme ni verrou restant.
  const retry = await submit();
  expect(retry.status).toBe(201);
  const rows = await Reservation.findAll({ where: { room_id: room.id } });
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.group_id).toBe(retry.body.group_id);
    expect(await History.count({ where: { reservation_id: row.id } })).toBe(1);
  }
});

test.each([false, true])('un reçu protège une création rejouée en parallèle et après perte de réponse, groupe %s', async group => {
  const room = await Room.create({ nom: 'Reprise ' + crypto.randomUUID(), capacite: 10, responsable_id: users[0].id });
  rooms.push(room);
  const key = crypto.randomUUID();
  const date = slot.toISOString().slice(0, 10);
  const time = n => new Date(+slot + n * 60000).toISOString().slice(11, 16);
  const slots = [0, 30].map(n => ({ heure_debut: time(n), heure_fin: time(n + 30) }));
  const payload = { motif: runId, room_id: room.id, ...(group
    ? { date_debut: date, date_fin: date, timeSlots: slots } : { date, ...slots[0] }) };
  const submit = (body = payload, index = 1) => request(app)
    .post('/api/reservations/' + (group ? 'create-multiple' : 'create'))
    .set('Cookie', sessions[index].cookies).set('X-CSRF-Token', sessions[index].csrf)
    .set('Idempotency-Key', key).send(body);
  const results = await Promise.all([submit(), submit(), submit()]);
  expect(results.map(r => r.status).sort()).toEqual([200, 200, 201]);
  const rows = await Reservation.findAll({ where: { room_id: room.id }, order: [['id', 'ASC']] });
  const ids = rows.map(row => row.id);
  expect(ids).toHaveLength(group ? 2 : 1);
  const again = await submit().expect(200);
  expect(again.body).toMatchObject({ replayed: true, reservation_ids: ids });
  await submit({ ...payload, motif: 'Autre demande' }).expect(409);
  await submit(payload, 0).expect(409);
  expect(await History.count({ where: { reservation_id: ids } })).toBe(ids.length);
  expect(await Notification.count({ where: { reservation_id: ids } })).toBe(group ? 2 : 0);
});

test('une panne pendant la notification annule aussi le reçu et permet une reprise unique', async () => {
  const room = await Room.create({ nom: 'Rollback ' + crypto.randomUUID(), capacite: 10, responsable_id: users[0].id });
  rooms.push(room);
  const key = crypto.randomUUID();
  const submit = () => request(app).post('/api/reservations/create')
    .set('Cookie', sessions[1].cookies).set('X-CSRF-Token', sessions[1].csrf).set('Idempotency-Key', key)
    .send({ room_id: room.id, motif: runId, date: slot.toISOString().slice(0, 10),
      heure_debut: slot.toISOString().slice(11, 16), heure_fin: new Date(+slot + 1800000).toISOString().slice(11, 16) });
  const failure = jest.spyOn(Notification, 'bulkCreate').mockRejectedValueOnce(Object.assign(new Error('coupure'), { code: 'ECONNRESET' }));
  recipients = [users[0]];
  try { await submit().expect(503); } finally { failure.mockRestore(); }
  expect(await Reservation.count({ where: { room_id: room.id } })).toBe(0);
  const [receipts] = await sequelize.query('SELECT request_id FROM booking_requests WHERE request_id = ?', { replacements: [key] });
  expect(receipts).toHaveLength(0);

  process.env.EMAIL_ENABLED = 'true';
  EmailOutbox.addHook('beforeBulkCreate', 'future', rows => {
    for (const row of rows) row.due_at = new Date('2099-01-01');
  });
  let result;
  try {
    result = await submit().expect(201);
    await submit().expect(200);
    expect(await EmailOutbox.count({ where: { reservation_id: result.body.reservation.id, event: 'created' } })).toBe(1);
  } finally {
    process.env.EMAIL_ENABLED = 'false';
    EmailOutbox.removeHook('beforeBulkCreate', 'future');
    recipients = [];
  }
  expect(await Notification.count({ where: { reservation_id: result.body.reservation.id } })).toBe(1);
});
