const request = require('supertest');
const crypto = require('crypto');
const app = require('../tests-isolated/httpServer.cjs')(require('../server'));
const models = require('../models');
const { sequelize, User, History, AuditLog, AccessSession, Reservation, Room } = models;
const tag = crypto.randomUUID();
const password = 'Test1!' + tag;
const users = {};
const sessions = {};
let room;
const login = async role => {
  const res = await request(app).post('/api/login').set('User-Agent', 'Firefox/125')
    .send({ email: users[role].email, password }).expect(200);
  return res.headers['set-cookie'].map(c => c.split(';')[0]);
};
const post = (path, cookies) => request(app).post('/api/' + path).set('Cookie', cookies)
  .set('X-CSRF-Token', decodeURIComponent(cookies.find(c => c.startsWith('pal_csrf=')).split('=')[1])).send({});
const read = (view, role = 'admin', filters = {}) => request(app).get('/api/admin/access')
  .set('Cookie', sessions[role]).query({ view, search: tag, ...filters });

beforeAll(async () => {
  expect(sequelize.config.database).toBe(process.env.MYSQL_TEST_DATABASE_CONFIRMED);
  for (const role of ['user', 'responsable', 'admin']) {
    users[role] = await User.create({ role, nom: tag, prenom: role, email: role + tag + '@example.com', password, actif: true });
    sessions[role] = await login(role);
  }
  room = await Room.create({ nom: tag, capacite: 20 });
  require('../services/businessAudit').registerBusinessAudit(models);
});
afterAll(async () => {
  const ids = Object.values(users).map(u => u.id);
  try {
    await models.Notification.destroy({ where: { user_id: ids }, hooks: false });
    await History.destroy({ where: { user_id: ids }, hooks: false });
    if (room) {
      await Reservation.destroy({ where: { room_id: room.id }, hooks: false });
      await room.destroy({ hooks: false });
    }
    await AuditLog.destroy({ where: { user_id: ids }, hooks: false });
    await User.destroy({ where: { id: ids }, hooks: false });
  } finally { await sequelize.close(); }
});

test('accès uniquement admin, filtres et protection de sa propre session', async () => {
  await request(app).get('/api/admin/access?view=open').expect(401);
  for (const role of ['responsable', 'user']) {
    await read('access', role).expect(403);
    await read('audit', role).expect(403);
    await post('admin/access/1/revoke', sessions[role]).expect(403);
  }
  await read('open', 'admin', { startDate: '2026-02-30' }).expect(400);
  const res = await read('open').expect(200);
  expect(res.body.rows).toHaveLength(3);
  expect(res.headers['cache-control']).toContain('no-store');
  expect(JSON.stringify(res.body)).not.toMatch(/token_id|password|session_version|pal_session/);
  const own = res.body.rows.find(row => row.own);
  expect(own).toMatchObject({ role: 'admin', browser: 'Firefox', state: 'active' });
  await post('admin/access/' + own.id + '/revoke', sessions.admin).expect(409);
});

test('révocation ciblée, déconnexion, inactivité, expiration et échec de connexion', async () => {
  const original = await AccessSession.findOne({ where: { user_id: users.user.id, ended_at: null } });
  const other = await login('user');
  const rows = (await read('open').expect(200)).body.rows.filter(row => row.userId === users.user.id);
  expect(rows).toHaveLength(2);
  expect(rows.some(row => row.id === original.id)).toBe(true);
  const id = rows.find(row => row.id !== original.id).id;
  const endpoint = 'admin/access/' + id + '/revoke';
  await request(app).post('/api/' + endpoint).set('Cookie', sessions.admin).expect(403);
  await post(endpoint, sessions.admin).expect(204);
  const revoked = await AccessSession.findByPk(id);
  expect(revoked.reason).toBe('revoked');
  expect(revoked.ended_at).not.toBeNull();
  expect((await original.reload()).ended_at).toBeNull();
  await post(endpoint, sessions.admin).expect(409);
  await request(app).get('/api/profile').set('Cookie', other).expect(401);
  await request(app).get('/api/profile').set('Cookie', sessions.user).expect(200);
  expect((await read('access', 'admin', { state: 'revoked' })).body.rows[0].endedBy).toContain(tag);
  await AccessSession.update({ last_seen: new Date(Date.now() - 600000) },
    { where: { user_id: users.user.id, ended_at: null } });
  expect((await read('open', 'admin', { state: 'idle' })).body.total).toBe(1);
  await post('session/presence', sessions.user).expect(204);
  expect((await read('open', 'admin', { state: 'idle' })).body.total).toBe(0);
  await post('logout', sessions.user).expect(200);
  await request(app).get('/api/profile').set('Cookie', sessions.user).expect(401);
  expect((await read('access', 'admin', { state: 'logout' })).body.total).toBe(1);
  const newer = await login('user');
  await AccessSession.update({ expires_at: new Date(Date.now() - 1000) },
    { where: { user_id: users.user.id, ended_at: null } });
  await request(app).get('/api/profile').set('Cookie', newer).expect(401);
  expect((await read('access', 'admin', { state: 'expired' })).body.total).toBe(1);
  await request(app).post('/api/login').send({ email: users.user.email, password: 'Incorrect123!' }).expect(401);
  expect((await read('access', 'admin', { state: 'failed' })).body.total).toBe(1);
});

test('le journal relie chaque décision à son auteur, sa session et ses changements', async () => {
  const reservation = await Reservation.create({
    room_id: room.id, user_id: users.user.id, motif: tag, statut: 'en_attente',
    date_debut: new Date(Date.now() + 86400000), date_fin: new Date(Date.now() + 90000000)
  }, { hooks: false });
  const current = (await read('open')).body.rows.find(row => row.role === 'responsable');
  const csrf = sessions.responsable.find(c => c.startsWith('pal_csrf=')).split('=')[1];
  await request(app).put('/api/reservations/validate/' + reservation.id)
    .set('Cookie', sessions.responsable).set('X-CSRF-Token', decodeURIComponent(csrf))
    .send({ action: 'valider' }).expect(200);
  const log = (await read('audit').expect(200)).body.rows.find(row => row.targetId === reservation.id && row.target === 'Reservation');
  expect(log).toMatchObject({ action: 'APPROVE_RESERVATION', userId: users.responsable.id,
    session: current.id, legacy: false, changes: [{ field: 'statut', before: 'en_attente', after: 'validee' }] });
  await users.responsable.update({ session_version: 1 }, { user_id: users.admin.id });
  expect((await read('access', 'admin', { state: 'account' })).body.total).toBe(1);
});
