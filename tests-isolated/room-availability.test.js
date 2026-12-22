const express = require('express');
const request = require('supertest');
const { Op } = require('sequelize');

jest.mock('../models', () => ({
  Room: { findAll: jest.fn(), count: jest.fn() },
  Reservation: { findAll: jest.fn() },
  Setting: { findOne: jest.fn() }
}));
jest.mock('../middlewares/authMiddleware', () => (req, res, next) => {
  req.user = { role: 'user' };
  next();
});
jest.mock('../middlewares/autoAudit', () => () => (_req, _res, next) => next());
const { Room, Reservation, Setting } = require('../models');
const app = express();
app.use('/rooms', require('../routes/rooms'));
const server = require('./httpServer.cjs')(app);
const availability = (time, duration = 60) => request(server).get('/rooms/availability')
  .query({ date: '2026-09-15', time, duration }).expect(200);

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  jest.setSystemTime(new Date('2026-09-15T07:05:00Z'));
  Room.findAll.mockResolvedValue([{ id: 1, statut: 'disponible' }, { id: 2, statut: 'maintenance' }]);
  Setting.findOne.mockResolvedValue(null);
  Reservation.findAll.mockResolvedValue([]);
});
afterEach(() => jest.useRealTimers());

test('applique les mêmes conflits que la création sans transmettre les demandes', async () => {
  Reservation.findAll.mockResolvedValue([{ room_id: 1, date_debut: '2026-09-15T09:45Z', date_fin: '2026-09-15T10:45Z' }]);
  const { body } = await availability('09:00');
  expect(Reservation.findAll.mock.calls[0][0].where.statut[Op.in]).toEqual(['en_attente', 'validee']);
  expect(body.rooms[0]).toEqual({ id: 1, statut: 'disponible', occupied: false, partiallyOccupied: true, available: false });
  expect(body.bookingIssue).toBeNull();
  expect(body.summary.available).toBe(0);
});

test.each([['12:00', 60, 'pause'], ['10:00', 15, '30 minutes'], ['23:45', 90, 'minuit']])(
  'explique le refus à %s et propose un horaire à revérifier', async (time, duration, reason) => {
    const { body } = await availability(time, duration);
    expect(body.bookingIssue).toContain(reason);
    expect(body.suggestion).toEqual({ date: '2026-09-15', time: time === '12:00' ? '13:00' : time === '10:00' ? '10:00' : '08:00', duration: duration < 30 ? 60 : duration });
    expect(body.summary.available).toBe(0);
    expect(Reservation.findAll).not.toHaveBeenCalled();
  }
);

test('respecte les horaires configurés et la fermeture hebdomadaire', async () => {
  Setting.findOne.mockResolvedValue({ working_days: [3], opening_time: '09:15' });
  const { body } = await availability('09:00');
  expect(body.suggestion).toEqual({ date: '2026-09-16', time: '09:15', duration: 60 });
});

test.each(['11:00', '13:00'])('une borne de pause adjacente à %s reste autorisée', async time => {
  const { body } = await availability(time);
  expect(body).toMatchObject({
    bookingIssue: null, suggestion: null, summary: { available: 1 },
    rooms: [expect.objectContaining({ id: 1, available: true }), expect.objectContaining({ id: 2, available: false })]
  });
});

test('sept jours et vingt salles nécessitent seulement deux lectures', async () => {
  jest.clearAllMocks();
  Room.count.mockResolvedValue(20);
  Reservation.findAll.mockResolvedValue([1, 1, 2].map(room_id => ({
    room_id, date_debut: new Date('2026-09-21T23:30Z'), date_fin: new Date('2026-09-21T23:59Z')
  })));
  const { body } = await request(server).get('/rooms/stats/semaine').expect(200);
  expect(body.semaine).toHaveLength(7);
  expect(body.semaine[0].salles_libres).toBe(20);
  expect(body.semaine[6]).toEqual({ date: '2026-09-21', salles_occupées: 2, salles_libres: 18 });
  expect(Room.count).toHaveBeenCalledTimes(1);
  expect(Reservation.findAll).toHaveBeenCalledTimes(1);
  expect(Reservation.findAll.mock.calls[0][0].where.date_debut).toEqual({
    [Op.gte]: new Date('2026-09-15T00:00Z'), [Op.lt]: new Date('2026-09-22T00:00Z')
  });
});

test('une date impossible est refusée avant la lecture', async () => {
  jest.clearAllMocks();
  await request(server).get('/rooms/stats?date=2026-02-29').expect(400);
  expect(Reservation.findAll).not.toHaveBeenCalled();
  expect(Room.findAll).not.toHaveBeenCalled();
});
