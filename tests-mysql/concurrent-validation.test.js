const crypto = require('crypto');
const request = require('supertest');
jest.mock('../services/emailService', () => ({ sendReservationValidated: jest.fn().mockResolvedValue(true) }));
const app = require('../tests-isolated/httpServer.cjs')(require('../server'));
const { sequelize, User, Room, Reservation, History, Notification } = require('../models');
const runId = crypto.randomUUID();
const users = [];
const sessions = [];
const ids = [];
let room;

beforeAll(async () => {
  await sequelize.authenticate();
  const [database] = await sequelize.query('SELECT DATABASE() AS name');
  expect(database[0].name).toBe(process.env.MYSQL_TEST_DATABASE_CONFIRMED);
  for (let i = 0; i < 2; i++) {
    const password = `Test1!${crypto.randomBytes(12).toString('hex')}`;
    const user = await User.create({ nom: 'Recette validation', prenom: String(i), role: 'responsable', actif: true,
      email: `validation.${i}.${runId}@example.com`, password });
    users.push(user);
    const login = await request(app).post('/api/login').send({ email: user.email, password }).expect(200);
    const cookies = login.headers['set-cookie'].map(value => value.split(';')[0]);
    sessions.push({ cookies, csrf: cookies.find(value => value.startsWith('pal_csrf=')).slice('pal_csrf='.length) });
  }
  room = await Room.create({ nom: `Recette validation ${runId}`, capacite: 10, responsable_id: users[0].id });
});
afterAll(async () => {
  try {
    if (ids.length) {
      await Notification.destroy({ where: { reservation_id: ids }, hooks: false });
      await History.destroy({ where: { reservation_id: ids }, hooks: false });
      await Reservation.destroy({ where: { id: ids }, hooks: false });
    }
    if (room) await Room.destroy({ where: { id: room.id }, hooks: false });
    if (users.length) await User.destroy({ where: { id: users.map(user => user.id) }, hooks: false });
  } finally { await sequelize.close(); }
});
const validate = (id, index) => request(app).put(`/api/reservations/validate/${id}`)
  .set('Cookie', sessions[index].cookies).set('X-CSRF-Token', sessions[index].csrf).send({ action: 'valider' });
const create = async (start, end) => {
  const reservation = await Reservation.create({ user_id: users[0].id, room_id: room.id, statut: 'en_attente',
    date_debut: new Date(start), date_fin: new Date(end), motif: runId });
  ids.push(reservation.id);
  return reservation;
};
test.each([0, 1800000])('une seule validation concurrente réussit avec chevauchement décalé de %i ms', async offset => {
  const start = Date.now() + (offset ? 10 : 9) * 86400000;
  const first = await create(start, start + 3600000);
  const second = await create(start + offset, start + offset + 3600000);
  const results = await Promise.all([validate(first.id, 0), validate(second.id, 1)]);
  expect(results.map(result => result.status).sort()).toEqual([200, 409]);
  const rows = await Reservation.findAll({ where: { id: [first.id, second.id] } });
  expect(rows.map(row => row.statut).sort()).toEqual(['en_attente', 'validee']);
  expect(await Notification.count({ where: { reservation_id: [first.id, second.id], type: 'reservation_validated' } })).toBe(1);
  expect(await History.count({ where: { reservation_id: [first.id, second.id], type: 'VALIDATION' } })).toBe(2);
  const winner = rows.find(row => row.statut === 'validee');
  expect(users.map(user => user.id)).toContain(winner.validee_par);
});
test('deux validations adjacentes réussissent pour la même salle', async () => {
  const start = Date.now() + 11 * 86400000;
  const first = await create(start, start + 3600000);
  const second = await create(start + 3600000, start + 7200000);
  const results = await Promise.all([validate(first.id, 0), validate(second.id, 1)]);
  expect(results.map(result => result.status)).toEqual([200, 200]);
});
