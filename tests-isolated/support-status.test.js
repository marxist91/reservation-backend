const express = require('express');
const request = require('supertest');
jest.mock('../models', () => ({
  SupportTicket: { findByPk: jest.fn(), findAll: jest.fn() },
  User: { findByPk: jest.fn() },
  Notification: { create: jest.fn() }
}));
jest.mock('../middlewares/authMiddleware', () => (req, res, next) => {
  req.user = { id: 1, role: req.get('x-test-role') || 'admin' };
  next();
});
jest.mock('../helpers/logger', () => ({ info: jest.fn(), error: jest.fn() }));
const { SupportTicket, User, Notification } = require('../models');
const app = express();
app.use(express.json());
app.use('/support', require('../routes/support'));
const server = require('./httpServer.cjs')(app);
let ticket;
beforeEach(() => {
  jest.clearAllMocks();
  ticket = { id: 1, user_id: 2, subject: 'Test', status: 'open', responses: [],
    update: jest.fn(async data => Object.assign(ticket, data)),
    toJSON: () => ({ id: ticket.id, status: ticket.status, responses: ticket.responses }) };
  SupportTicket.findByPk.mockResolvedValue(ticket);
  User.findByPk.mockResolvedValue({ prenom: 'Admin', nom: 'Test' });
});
test.each(['open', 'in_progress', 'resolved', 'closed'])('admin can set %s', async status => {
  const result = await request(server).put('/support/tickets/1/status').send({ status });
  expect(result.status).toBe(200);
  expect(result.body.ticket.status).toBe(status);
});
test.each(['user', 'responsable'])('rejects status change by %s', async role => {
  expect((await request(server).put('/support/tickets/1/status').set('x-test-role', role).send({ status: 'resolved' })).status).toBe(403);
  expect(ticket.update).not.toHaveBeenCalled();
});
test('rejects unknown status', async () => {
  expect((await request(server).put('/support/tickets/1/status').send({ status: 'invented' })).status).toBe(400);
});
test('returns 404 for missing ticket', async () => {
  SupportTicket.findByPk.mockResolvedValue(null);
  expect((await request(server).put('/support/tickets/1/status').send({ status: 'resolved' })).status).toBe(404);
});
test('resolves while sending an explicit resolution response', async () => {
  const result = await request(server).post('/support/tickets/1/respond').send({ response: 'Problème résolu', resolve_ticket: true });
  expect(result.status).toBe(200);
  expect(ticket.status).toBe('resolved');
  expect(ticket.responses).toHaveLength(1);
  expect(Notification.create).toHaveBeenCalledWith(expect.objectContaining({
    type: 'support_response', user_id: ticket.user_id, support_ticket_id: ticket.id
  }));
});
test.each(['resolved', 'closed'])('ordinary reply preserves %s', async status => {
  ticket.status = status;
  expect((await request(server).post('/support/tickets/1/respond').send({ response: 'Complément' })).status).toBe(200);
  expect(ticket.status).toBe(status);
});
test('ordinary first reply starts processing, not semantic resolution', async () => {
  await request(server).post('/support/tickets/1/respond').send({ response: 'Problème résolu' });
  expect(ticket.status).toBe('in_progress');
});

test('les statistiques additionnent les groupes SQL sans lire les messages', async () => {
  SupportTicket.findAll.mockResolvedValue([
    { status: 'open', category: 'general', priority: 'normal', count: '3' },
    { status: 'resolved', category: 'general', priority: 'high', count: 2 }
  ]);
  const { body } = await request(server).get('/support/stats').expect(200);
  expect(body).toEqual({
    total: 5, open: 3, resolved: 2, closed: 0, in_progress: 0,
    by_category: { general: 5 }, by_priority: { normal: 3, high: 2 }
  });
  expect(SupportTicket.findAll.mock.calls[0][0].attributes).toEqual([
    'status', 'category', 'priority', [expect.anything(), 'count']
  ]);
});
