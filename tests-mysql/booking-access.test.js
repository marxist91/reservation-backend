const crypto = require('crypto');
const request = require('supertest');
const app = require('../tests-isolated/httpServer.cjs')(require('../server'));
const { sequelize, User, Room, Reservation, History } = require('../models');

const runId = crypto.randomUUID();
const password = `Test1!${crypto.randomBytes(12).toString('hex')}`;
const users = {};
const sessions = {};
const reservationIds = [];
let room;

beforeAll(async () => {
  await sequelize.authenticate();
  const [database] = await sequelize.query('SELECT DATABASE() AS name');
  expect(database[0].name).toBe(process.env.MYSQL_TEST_DATABASE_CONFIRMED);
  for (const role of ['admin', 'responsable', 'user']) {
    users[role] = await User.create({
      nom: 'Recette', prenom: role, role, password,
      email: `${role}.${runId}@example.com`, actif: true
    });
    const login = await request(app).post('/api/login')
      .send({ email: users[role].email, password }).expect(200);
    expect(login.body.data).not.toHaveProperty('token');
    sessions[role] = login.headers['set-cookie'].map(value => value.split(';')[0]);
  }
  room = await Room.create({ nom: `Recette ${runId}`, capacite: 10, responsable_id: users.admin.id });
  for (const [index, statut] of ['validee', 'en_attente', 'rejetee', 'annulee', 'terminee'].entries()) {
    const start = Date.now() + (index + 5) * 86400000;
    const reservation = await Reservation.create({
      user_id: users.user.id, room_id: room.id, statut,
      date_debut: new Date(start), date_fin: new Date(start + 3600000), motif: runId
    });
    reservationIds.push(reservation.id);
  }
});

afterAll(async () => {
  try {
    if (reservationIds.length) await Reservation.destroy({ where: { id: reservationIds }, hooks: false });
    if (room) await Room.destroy({ where: { id: room.id }, hooks: false });
    const ids = Object.values(users).map(user => user.id);
    if (ids.length) await History.destroy({ where: { user_id: ids }, hooks: false });
    if (ids.length) await User.destroy({ where: { id: ids }, hooks: false });
  } finally {
    await sequelize.close();
  }
});

test.each(['admin', 'responsable', 'user'])('connexion réelle et profil %s par cookie', async role => {
  const response = await request(app).get('/api/profile').set('Cookie', sessions[role]).expect(200);
  expect(response.body.data.role).toBe(role);
});

test('la supervision contrôle la session et le rôle, sans exposer la configuration', async () => {
  const url = '/api/admin/health';
  await request(app).get(url).expect(401);
  for (const role of ['responsable', 'user']) {
    await request(app).get(url).set('Cookie', sessions[role]).expect(403);
  }
  const response = await request(app).get(url).set('Cookie', sessions.admin)
    .expect('Cache-Control', /no-store/).expect(200);
  expect(response.body.http.trend).toHaveLength(15);
  expect(response.body.pool.max).toBe(5);
  expect(response.body.mail).toMatchObject({ mode: 'disabled', waiting: expect.any(Number), failed: expect.any(Number) });
  expect(response.text).not.toContain(users.admin.email);
  expect(response.text).not.toContain(process.env.DB_TEST_NAME);
  expect(response.text).not.toMatch(/password|archivePath|sql\.gz|username|hostname/i);
});

test('calendrier public limité aux réservations validées', async () => {
  const response = await request(app).get('/api/reservations/all-public').query({ room_id: room.id }).expect(200);
  expect(response.body.data.map(row => row.statut)).toEqual(['validee']);
  expect(response.body.data[0]).not.toHaveProperty('utilisateur');
  expect(response.body.data[0]).not.toHaveProperty('user_id');
  expect(response.body.data[0]).not.toHaveProperty('rejection_reason');
});

test('la disponibilité reflète la maintenance, la fermeture et la réouverture de la salle', async () => {
  const date = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  try {
    for (const statut of ['disponible', 'maintenance', 'indisponible', 'disponible']) {
      // Seule la salle dédiée à cette recette est modifiée.
      await room.update({ statut });
      const response = await request(app).get('/api/rooms/availability')
        .query({ date, time: '10:00', duration: 30 }).set('Cookie', sessions.user).expect(200);
      const result = response.body.rooms.find(item => item.id === room.id);
      expect(result).toMatchObject({ statut, available: statut === 'disponible', occupied: false, partiallyOccupied: false });
      expect(response.body.summary.available).toBe(response.body.rooms.filter(item => item.available).length);
    }
  } finally { await room.update({ statut: 'disponible' }); }
});

test('le calendrier du demandeur reste limité aux validations, sa liste personnelle conserve tous ses statuts', async () => {
  const calendar = query => request(app).get('/api/reservations/all')
    .query({ room_id: room.id, ...query }).set('Cookie', sessions.user).expect(200);
  for (const query of [{}, { statut: 'validee' }]) {
    const { body } = await calendar(query);
    expect(body.map(row => row.id)).toEqual([reservationIds[0]]);
    expect(body[0].utilisateur).not.toHaveProperty('email');
  }
  for (const statut of ['en_attente', 'rejetee', 'annulee']) {
    expect((await calendar({ statut })).body).toEqual([]);
  }
  const mine = await request(app).get('/api/reservations/mine').set('Cookie', sessions.user).expect(200);
  expect(mine.body.map(row => row.id)).toEqual(reservationIds);
});

test.each(['admin', 'responsable'])('%s consulte les demandes de la salle de la recette', async role => {
  const response = await request(app).get('/api/reservations/all')
    .query({ room_id: room.id }).set('Cookie', sessions[role]).expect(200);
  expect(response.body.map(row => row.id).sort()).toEqual([...reservationIds].sort());
});

test.each(['responsable', 'user'])('%s ne peut pas consulter le registre des membres', async role => {
  await request(app).get('/api/users/registry').set('Cookie', sessions[role]).expect(403);
});

test('admin consulte le registre des membres', async () => {
  await request(app).get('/api/users/registry').set('Cookie', sessions.admin).expect(200);
});

test('une action avec cookie exige la preuve CSRF', async () => {
  await request(app).put('/api/profile/password').set('Cookie', sessions.user)
    .send({ oldPassword: password, newPassword: `${password}A` }).expect(403);
});

test('un faux Bearer ne contourne pas CSRF sur une vraie session', async () => {
  await request(app).put('/api/profile/password').set('Cookie', sessions.user)
    .set('Authorization', 'Bearer invalide')
    .send({ oldPassword: password, newPassword: `${password}A` }).expect(403);
  await request(app).get('/api/profile').set('Cookie', sessions.user).expect(200);
  await users.user.reload();
  expect(users.user.session_version).toBe(0);
  expect(await users.user.validatePassword(password)).toBe(true);
});

test.each(['admin', 'responsable', 'user'])('%s modifie uniquement son profil avec cookie et CSRF', async role => {
  const csrf = sessions[role].find(cookie => cookie.startsWith('pal_csrf='));
  expect(csrf).toBeDefined();
  const response = await request(app).put('/api/profile').set('Cookie', sessions[role])
    .set('X-CSRF-Token', decodeURIComponent(csrf.split('=')[1]))
    .send({ nom: '  Recette  ', prenom: 'Profil', telephone: '+22890000000' }).expect(200);
  expect(response.body.data).toMatchObject({ id: users[role].id, nom: 'Recette', prenom: 'Profil', role });
  expect(response.body.data).not.toHaveProperty('password');
  await users[role].reload();
  expect(users[role].telephone).toBe('+22890000000');
  expect(users[role].session_version).toBe(0);
  const history = await History.findOne({ where: { user_id: users[role].id, action: 'Modification de son profil' } });
  expect(history).not.toBeNull();
  const profile = await request(app).get('/api/profile').set('Cookie', sessions[role]).expect(200);
  expect(profile.body.data.prenom).toBe('Profil');
});

test.each([{ role: 'admin' }, { email: 'other@example.com' }, { actif: false }, { id: 1 }, { user_id: 1 }, { department_id: 1 }, { password: 'Test1!secret' }, { nom: '' }, { telephone: 'incorrect' }, {}])('profil : rejette les champs interdits ou invalides %j', async body => {
  const csrf = sessions.user.find(cookie => cookie.startsWith('pal_csrf='));
  const before = (await users.user.reload()).toJSON();
  await request(app).put('/api/profile').set('Cookie', sessions.user)
    .set('X-CSRF-Token', decodeURIComponent(csrf.split('=')[1])).send(body).expect(400);
  expect((await users.user.reload()).toJSON()).toEqual(before);
});

test('profil : impose authentification et CSRF, permet de vider le téléphone', async () => {
  await request(app).put('/api/profile').send({ nom: 'Recette' }).expect(401);
  await request(app).put('/api/profile').set('Cookie', sessions.user).send({ nom: 'Recette' }).expect(403);
  const csrf = sessions.user.find(cookie => cookie.startsWith('pal_csrf='));
  await request(app).put('/api/profile').set('Cookie', sessions.user)
    .set('X-CSRF-Token', decodeURIComponent(csrf.split('=')[1])).send({ telephone: '' }).expect(200);
  expect((await users.user.reload()).telephone).toBe('');
});

test('profil : une panne d’historique annule aussi la modification du membre', async () => {
  const csrf = sessions.user.find(cookie => cookie.startsWith('pal_csrf='));
  const before = (await users.user.reload()).toJSON();
  const spy = jest.spyOn(History, 'create').mockRejectedValueOnce(new Error('Panne de recette'));
  try {
    await request(app).put('/api/profile').set('Cookie', sessions.user)
      .set('X-CSRF-Token', decodeURIComponent(csrf.split('=')[1])).send({ prenom: 'Rollback' }).expect(500);
    expect((await users.user.reload()).toJSON()).toEqual(before);
  } finally { spy.mockRestore(); }
});

test('une réponse du support ouvre le bon ticket et la lecture filtrée préserve les autres destinataires', async () => {
  const { Notification, SupportTicket } = require('../models');
  const csrf = role => decodeURIComponent(sessions[role].find(c => c.startsWith('pal_csrf=')).split('=')[1]);
  const ticket = await SupportTicket.create({ user_id: users.user.id, subject: runId, message: 'Test support', responses: [] });
  const recipients = [users.user.id, users.admin.id];
  try {
    await request(app).post('/api/support/tickets/' + ticket.id + '/respond').set('Cookie', sessions.admin)
      .set('X-CSRF-Token', csrf('admin')).send({ response: 'Demande prise en compte.' }).expect(200);
    const result = await request(app).get('/api/notifications').set('Cookie', sessions.user).expect(200);
    const alias = await request(app).get('/api/notifications/mine').set('Cookie', sessions.user).expect(200);
    expect(alias.body).toEqual(result.body);
    const reply = result.body.find(n => n.support_ticket_id === ticket.id);
    expect(reply).toMatchObject({ type: 'support_response', lu: false, user_id: users.user.id });
    const sample = { titre: runId, message: 'Test lecture', type: 'reminder', lu: false };
    const other = await Notification.create({ ...sample, user_id: users.admin.id });
    const skipped = await Notification.create({ ...sample, user_id: users.user.id });
    await request(app).put('/api/notifications/read-selection').set('Cookie', sessions.user)
      .set('X-CSRF-Token', csrf('user')).send({ ids: [reply.id, other.id] }).expect(200);
    expect((await Notification.findByPk(reply.id)).lu).toBe(true);
    expect((await other.reload()).lu).toBe(false);
    expect((await skipped.reload()).lu).toBe(false);
    await ticket.destroy();
    expect((await Notification.findByPk(reply.id)).support_ticket_id).toBeNull();
  } finally {
    await Notification.destroy({ where: { user_id: recipients }, hooks: false });
    await SupportTicket.destroy({ where: { id: ticket.id }, hooks: false });
  }
});

test('historique des trois profils avec salle, département et détails limités', async () => {
  const { Department } = require('../models');
  const department = await Department.create({ name: 'Recette ' + runId });
  try {
    await Reservation.update({ department_id: department.id }, { where: { id: reservationIds[0] } });
    const calendar = await request(app).get('/api/reservations/all-public').query({ room_id: room.id }).expect(200);
    expect(calendar.body.data[0].department).toEqual({ name: department.name });
    const event = await History.create({
      user_id: users.user.id, type: 'CREATION', action: runId, reservation_id: reservationIds[0], details: { origine: 'recette' }
    });
    const privateEvent = await History.create({ user_id: users.admin.id, type: 'UTILISATEUR', action: runId });
    for (const role of ['user', 'responsable', 'admin']) {
      const personal = await request(app).get('/api/history/mine').set('Cookie', sessions[role]).expect(200);
      expect(personal.body.every(row => row.user_id === users[role].id)).toBe(true);
      const global = await request(app).get('/api/history').set('Cookie', sessions[role]).expect(200);
      const booking = global.body.find(row => row.id === event.id);
      expect(booking.reservation).toMatchObject({ salle: { nom: room.nom }, department: { name: department.name } });
      expect(booking.utilisateur).not.toHaveProperty('email');
      expect(global.body.some(row => row.id === privateEvent.id)).toBe(role === 'admin');
      if (role === 'admin') expect(booking.details).toEqual({ origine: 'recette' });
      else {
        expect(booking).not.toHaveProperty('details');
        expect(personal.body.every(row => !('details' in row))).toBe(true);
      }
    }
  } finally {
    await Reservation.update({ department_id: null }, { where: { id: reservationIds[0] } });
    await department.destroy();
  }
});

test('les vues de planning et les agrégats utilisent la même journée de Lomé', async () => {
  const date = '2091-08-19';
  const get = path => request(app).get('/api/' + path).set('Cookie', sessions.admin).expect(200);
  const row = await Reservation.create({
    user_id: users.user.id, room_id: room.id, statut: 'validee', motif: runId,
    date_debut: new Date(date + 'T09:00:00Z'), date_fin: new Date(date + 'T11:00:00Z')
  });
  reservationIds.push(row.id);
  const calendar = await request(app).get('/api/reservations/all-public')
    .query({ date, room_id: room.id }).expect(200);
  expect(calendar.body.data).toEqual([expect.objectContaining({
    id: row.id, date, heure_debut: '09:00', heure_fin: '11:00', statut: 'validee', department: null
  })]);
  const occupation = await get('reservations/occupation?statut=validee&date=' + date);
  expect(occupation.body.find(r => r.id === room.id)).toMatchObject({
    creneaux_occupés: 2, taux_occupation: '15%'
  });
  const other = await get('reservations/occupation?statut=annulee&date=' + date);
  expect(other.body.find(r => r.id === room.id).creneaux_occupés).toBe(0);
  const overview = await get('rooms/overview?date=' + date);
  expect(overview.body.find(r => r.id === room.id).créneaux[0]).toMatchObject({ id: row.id, heure_debut: '09:00' });
  const planning = await get('rooms/' + room.id + '/planning?date=' + date);
  expect(planning.body.planning.matin[0].id).toBe(row.id);
  expect((await get('rooms/' + room.id + '?date=' + date)).body.reservations_du_jour).toBe(1);
  const free = await get('rooms/disponibles?date=' + date);
  expect(free.body.disponibles.some(r => r.id === room.id)).toBe(false);
  expect((await get('rooms/stats?date=' + date)).body.salles_occupées).toBeGreaterThan(0);
  expect((await get('rooms/stats/by-hour?date=' + date)).body.horaires.matin.salles_occupées).toBeGreaterThan(0);
  await get('rooms/dashboard');
  await get('reservations/occupation/roles?date=' + date);
  expect((await get('rooms/stats/semaine')).body.semaine).toHaveLength(7);
  let reservationReads = 0;
  Reservation.addHook('beforeFind', 'countWeek', () => {
    reservationReads++;
  });
  try {
    const weekly = await get('reservations/occupation/semaine');
    expect(weekly.body.find(r => r.id === room.id).semaine).toHaveLength(7);
    expect(reservationReads).toBe(1);
  } finally {
    Reservation.removeHook('beforeFind', 'countWeek');
  }
  const range = '?startDate=' + date + '&endDate=' + date;
  const stats = await get('stats/overview' + range);
  const report = await get('stats/weekly-report' + range);
  expect(stats.body.confirmed).toBeGreaterThan(0);
  expect(stats.body.total).toBe(report.body.resume.total);
  await get('support/stats');
});

test('délais par demande groupée et simulation de conservation selon le profil', async () => {
  const { Department } = require('../models');
  const department = await Department.create({ name: 'Délais ' + runId });
  const ids = [];
  const get = (url, role) => request(app).get('/api/' + url).set('Cookie', sessions[role]);
  const path = 'stats/processing?startDate=2002-01-01&endDate=2002-01-01';
  try {
    for (const [index, statut] of ['validee', 'rejetee'].entries()) {
      const reservation = await Reservation.create({
        user_id: users.user.id, room_id: room.id, statut, motif: runId,
        department_id: department.id, group_id: runId,
        createdAt: new Date(index ? '2002-01-02T00:00Z' : '2002-01-01T23:59Z'),
        date_debut: new Date('2002-02-01T12:00Z'), date_fin: new Date('2002-02-01T13:00Z'),
        validee_le: new Date('2002-01-02T00:01Z')
      }, { hooks: false });
      ids.push(reservation.id);
    }
    for (const minute of ['02', '04']) {
      await History.create({ user_id: users.admin.id, reservation_id: ids[1], type: 'REFUS',
        action: runId, created_at: new Date('2002-01-02T00:' + minute + 'Z') });
    }
    await get(path, 'user').expect(403);
    for (const role of ['admin', 'responsable']) {
      const response = await get(path, role).expect(200);
      expect(response.body.departments.find(d => d.id === department.id)).toMatchObject({
        measured: 1, total: 1, medianSeconds: 180, withinPercent: 100
      });
      expect(response.body.backlog.pending).toBeGreaterThan(0);
    }
    for (const role of ['user', 'responsable']) await get('settings/retention', role).expect(403);
    const preview = await get('settings/retention', 'admin').expect(200);
    expect(preview.headers['cache-control']).toContain('no-store');
    expect(preview.body.automaticPurgeEnabled).toBe(false);
    expect(preview.body.resources.find(row => row.resource === 'sessions').total).toBeGreaterThanOrEqual(3);
    expect(preview.body.resources.find(row => row.resource === 'history').protected).toBeGreaterThanOrEqual(2);
    expect(await History.count({ where: { reservation_id: ids[1] } })).toBe(2);
  } finally {
    await History.destroy({ where: { reservation_id: ids }, hooks: false });
    await Reservation.destroy({ where: { id: ids }, hooks: false });
    await department.destroy({ hooks: false });
  }
});

test('la révocation en base invalide immédiatement la session', async () => {
  await users.user.update({ session_version: 1 });
  await request(app).get('/api/profile').set('Cookie', sessions.user).expect(401);
});

test('Mon profil sauvegarde un seul champ et le nouveau mot de passe ferme les deux sessions de recette', async () => {
  const account = users.responsable;
  const login = value => request(app).post('/api/login').send({ email: account.email, password: value });
  const second = await login(password).expect(200);
  const otherSession = second.headers['set-cookie'].map(cookie => cookie.split(';')[0]);
  const cookies = sessions.responsable;
  const csrf = decodeURIComponent(cookies.find(cookie => cookie.startsWith('pal_csrf=')).split('=')[1]);
  const before = await account.reload();
  const expected = { nom: before.nom, prenom: before.prenom, role: before.role, email: before.email };
  const result = await request(app).put('/api/profile').set('Cookie', cookies).set('X-CSRF-Token', csrf)
    .send({ telephone: '+228 90 00 00 01' }).expect(200);
  expect(result.body.data).toMatchObject({ ...expected, telephone: '+228 90 00 00 01' });
  const entry = await History.findOne({ where: { user_id: account.id, action: 'Modification de son profil' }, order: [['id', 'DESC']] });
  expect(entry.details).toEqual({ champs_modifies: ['telephone'] });

  const replacement = 'Test2!' + crypto.randomBytes(12).toString('hex');
  const change = await request(app).put('/api/profile/password').set('Cookie', cookies).set('X-CSRF-Token', csrf)
    .send({ oldPassword: password, newPassword: replacement }).expect(200);
  expect(change.body.session_revoked).toBe(true);
  for (const session of [cookies, otherSession]) {
    await request(app).get('/api/profile').set('Cookie', session).expect(401);
  }
  const reconnected = await login(replacement).expect(200);
  expect(reconnected.body.data.user).toMatchObject(expected);
});
