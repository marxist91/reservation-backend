const crypto = require('crypto');
const request = require('supertest');
const app = require('../tests-isolated/httpServer.cjs')(require('../server'));
const { sequelize, User, Department, History, Room, Reservation } = require('../models');

const runId = crypto.randomUUID();
const names = [`Recette département ${runId}`, `Autre recette ${runId}`];
const slug = `recette-${runId}`;
const password = `Test1!${crypto.randomBytes(12).toString('hex')}`;
const users = {};
const sessions = {};
let departmentId;
let room;
const reservationIds = [];

beforeAll(async () => {
  await sequelize.authenticate();
  const [database] = await sequelize.query('SELECT DATABASE() AS name');
  expect(database[0].name).toBe(process.env.MYSQL_TEST_DATABASE_CONFIRMED);
  for (const role of ['admin', 'responsable', 'user']) {
    users[role] = await User.create({ nom: 'Recette', prenom: role, role, password, email: `${role}.${runId}@example.com`, actif: true });
    const login = await request(app).post('/api/login').send({ email: users[role].email, password }).expect(200);
    sessions[role] = login.headers['set-cookie'].map(value => value.split(';')[0]);
  }
});

afterAll(async () => {
  try {
    if (reservationIds.length) await Reservation.destroy({ where: { id: reservationIds }, hooks: false });
    if (room) await Room.destroy({ where: { id: room.id }, hooks: false });
    await Department.destroy({ where: { name: names }, hooks: false });
    const ids = Object.values(users).map(user => user.id);
    if (ids.length) {
      await History.destroy({ where: { user_id: ids }, hooks: false });
      await User.destroy({ where: { id: ids }, hooks: false });
    }
    expect(await Department.count({ where: { name: names } })).toBe(0);
  } finally { await sequelize.close(); }
});

function create(role, payload) {
  const csrf = sessions[role].find(cookie => cookie.startsWith('pal_csrf='));
  return request(app).post('/api/departments').set('Cookie', sessions[role])
    .set('X-CSRF-Token', decodeURIComponent(csrf.split('=')[1])).send(payload);
}

function update(payload) {
  const csrf = sessions.admin.find(cookie => cookie.startsWith('pal_csrf='));
  return request(app).put(`/api/departments/${departmentId}`).set('Cookie', sessions.admin)
    .set('X-CSRF-Token', decodeURIComponent(csrf.split('=')[1])).send(payload);
}

test('création HTTP réelle d’un nouveau département', async () => {
  const result = await create('admin', { name: names[0], slug, description: 'Description conservée', responsable_id: users.responsable.id }).expect(201);
  departmentId = result.body.data.id;
  expect(result.body.created).toBe(true);
  expect(await Department.count({ where: { id: departmentId } })).toBe(1);
});

test('le doublon ne change ni description, ni slug, ni responsable, ni date de mise à jour', async () => {
  const before = (await Department.findByPk(departmentId)).toJSON();
  await create('admin', { name: names[0], slug: `${slug}-change`, description: 'Ne pas appliquer', responsable_id: null }).expect(409);
  expect((await Department.findByPk(departmentId)).toJSON()).toEqual(before);
  expect(await Department.count({ where: { name: names[0] } })).toBe(1);
});

test('un slug déjà utilisé refuse la nouvelle ligne sans toucher à l’existante', async () => {
  const before = (await Department.findByPk(departmentId)).toJSON();
  await create('admin', { name: names[1], slug }).expect(409);
  expect(await Department.count({ where: { name: names[1] } })).toBe(0);
  expect((await Department.findByPk(departmentId)).toJSON()).toEqual(before);
});

test.each(['responsable', 'user'])('%s ne peut pas créer de département', async role => {
  await create(role, { name: names[1] }).expect(403);
  expect(await Department.count({ where: { name: names[1] } })).toBe(0);
});

test('une session admin sans preuve CSRF ne peut pas créer de département', async () => {
  await request(app).post('/api/departments').set('Cookie', sessions.admin).send({ name: names[1] }).expect(403);
  expect(await Department.count({ where: { name: names[1] } })).toBe(0);
});

test('omettre les champs facultatifs conserve leurs valeurs', async () => {
  await update({ name: names[0] }).expect(200);
  const row = await Department.findByPk(departmentId);
  expect(row.description).toBe('Description conservée');
  expect(row.slug).toBe(slug);
  expect(row.responsable_id).toBe(users.responsable.id);
});

test('effacer explicitement les champs facultatifs est persisté', async () => {
  const result = await update({ name: names[0], description: null, slug: null, responsable_id: null }).expect(200);
  expect(result.body.data).toMatchObject({ description: null, slug: null, responsable_id: null });
  const row = await Department.findByPk(departmentId);
  expect(row.description).toBeNull();
  expect(row.slug).toBeNull();
  expect(row.responsable_id).toBeNull();
});

test('modifier avec un nom déjà pris laisse les deux départements intacts', async () => {
  const second = await Department.create({ name: names[1], slug: `${slug}-second`, description: 'Autre direction' });
  await second.reload();
  const before = (await Department.findByPk(departmentId)).toJSON();
  const otherBefore = second.toJSON();
  await update({ name: names[1], description: 'Ne pas appliquer' }).expect(409);
  expect((await Department.findByPk(departmentId)).toJSON()).toEqual(before);
  expect((await Department.findByPk(second.id)).toJSON()).toEqual(otherBefore);
});

test('modifier avec un identifiant déjà pris renvoie 409 sans modification partielle', async () => {
  const second = await Department.findOne({ where: { name: names[1] } });
  const before = (await Department.findByPk(departmentId)).toJSON();
  const otherBefore = second.toJSON();
  const response = await update({ name: names[0], slug: second.slug, description: 'Ne pas appliquer' }).expect(409);
  expect(JSON.stringify(response.body)).not.toMatch(/INSERT|UPDATE|sqlMessage|Sequelize/);
  expect((await Department.findByPk(departmentId)).toJSON()).toEqual(before);
  expect((await Department.findByPk(second.id)).toJSON()).toEqual(otherBefore);
});

test.each([
  ['nom trop court', { name: ' A ' }],
  ['nom trop long', { name: 'A'.repeat(256) }],
  ['description trop longue', { description: 'A'.repeat(2001) }],
  ['identifiant trop long', { slug: 'a'.repeat(256) }],
  ['identifiant avec accents', { slug: 'direction-é' }],
  ['identifiant avec tirets doubles', { slug: 'direction--rh' }],
])('le serveur refuse %s en création et modification sans altérer les données', async (_label, invalid) => {
  const before = (await Department.findByPk(departmentId)).toJSON();
  const count = await Department.count({ where: { name: names } });
  await create('admin', { name: names[0], ...invalid }).expect(400);
  await update({ name: names[0], ...invalid }).expect(400);
  expect((await Department.findByPk(departmentId)).toJSON()).toEqual(before);
  expect(await Department.count({ where: { name: names } })).toBe(count);
});

test.each([
  ['responsable', 'put'], ['responsable', 'delete'],
  ['user', 'put'], ['user', 'delete'],
])('%s ne peut pas effectuer %s sur un département', async (role, method) => {
  const before = (await Department.findByPk(departmentId)).toJSON();
  const csrf = sessions[role].find(cookie => cookie.startsWith('pal_csrf='));
  const operation = request(app)[method](`/api/departments/${departmentId}`)
    .set('Cookie', sessions[role]).set('X-CSRF-Token', decodeURIComponent(csrf.split('=')[1]));
  if (method === 'put') operation.send({ name: names[0], description: 'Modification interdite' });
  await operation.expect(403);
  expect((await Department.findByPk(departmentId)).toJSON()).toEqual(before);
});

test.each(['put', 'delete'])('une session admin sans CSRF ne peut pas effectuer %s', async method => {
  const before = (await Department.findByPk(departmentId)).toJSON();
  const operation = request(app)[method](`/api/departments/${departmentId}`).set('Cookie', sessions.admin);
  if (method === 'put') operation.send({ name: names[0], description: 'Modification interdite' });
  await operation.expect(403);
  expect((await Department.findByPk(departmentId)).toJSON()).toEqual(before);
});

function removeDepartment(id) {
  const csrf = sessions.admin.find(cookie => cookie.startsWith('pal_csrf='));
  return request(app).delete(`/api/departments/${id}`).set('Cookie', sessions.admin)
    .set('X-CSRF-Token', decodeURIComponent(csrf.split('=')[1]));
}

test.each(['en_attente', 'validee', 'rejetee', 'annulee', 'terminee'])(
  'une réservation %s empêche la suppression de son département', async statut => {
    if (!room) room = await Room.create({ nom: `Recette département ${runId}`, capacite: 10, responsable_id: users.admin.id });
    const reservation = await Reservation.create({
      user_id: users.user.id, room_id: room.id, department_id: departmentId,
      date_debut: new Date('2030-01-15T10:00:00Z'), date_fin: new Date('2030-01-15T11:00:00Z'),
      statut, motif: `Recette suppression ${runId}`, nombre_participants: 2,
    });
    reservationIds.push(reservation.id);
    await reservation.reload();
    const reservationBefore = reservation.toJSON();
    const departmentBefore = (await Department.findByPk(departmentId)).toJSON();
    try {
      const result = await removeDepartment(departmentId).expect(400);
      expect(result.body.error).toBe('Impossible de supprimer : département utilisé par des réservations');
      expect((await Department.findByPk(departmentId)).toJSON()).toEqual(departmentBefore);
      expect((await Reservation.findByPk(reservation.id)).toJSON()).toEqual(reservationBefore);
    } finally {
      await Reservation.destroy({ where: { id: reservation.id }, hooks: false });
    }
  }
);

test('un admin peut supprimer un département inutilisé, puis reçoit 404 au second essai', async () => {
  const second = await Department.findOne({ where: { name: names[1] } });
  const before = (await Department.findByPk(departmentId)).toJSON();
  expect(await Reservation.count({ where: { department_id: second.id } })).toBe(0);
  const result = await removeDepartment(second.id).expect(200);
  expect(result.body.success).toBe(true);
  expect(await Department.findByPk(second.id)).toBeNull();
  await removeDepartment(second.id).expect(404);
  expect((await Department.findByPk(departmentId)).toJSON()).toEqual(before);
});
