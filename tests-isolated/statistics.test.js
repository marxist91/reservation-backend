const express = require('express');
const request = require('supertest');
jest.mock('../models', () => ({
  sequelize: { query: jest.fn() },
  Sequelize: { QueryTypes: { SELECT: 'SELECT' } }
}));
let mockRole = 'responsable';
jest.mock('../middlewares/authMiddleware', () => (req, res, next) => {
  req.user = { role: mockRole };
  next();
});
const { sequelize } = require('../models');
const app = express();
app.use('/stats', require('../routes/stats'));
const get = (path, query = {}) => request(app).get('/stats/' + path).query(query);
const range = { startDate: '2026-09-07', endDate: '2026-09-07' };

beforeEach(() => {
  mockRole = 'responsable';
  sequelize.query.mockReset().mockResolvedValue([]);
});

test.each(['overview', 'reservations-by-department', 'weekly-report'])('accès et bornes de %s', async path => {
  mockRole = 'user';
  await get(path).expect(403);
  expect(sequelize.query).not.toHaveBeenCalled();
  for (const role of ['admin', 'responsable']) {
    mockRole = role;
    await get(path, { ...range, startDate: '2026-02-30' }).expect(400);
    await get(path, { ...range, endDate: '2026-09-06' }).expect(400);
    await get(path, range).expect(200);
  }
  for (const [sql] of sequelize.query.mock.calls) {
    expect(sql).toContain('r.date_debut < DATE_ADD(:endDate, INTERVAL 1 DAY)');
    expect(sql).not.toContain("IN ('rejetee','annulee')");
  }
});

test.each(['annulee', 'rejetee', 'validee', 'en_attente', 'terminee'])('le statut %s est identique pour chaque série', async statut => {
  await get('overview', { ...range, statut }).expect(200);
  await get('reservations-by-department', { ...range, statut }).expect(200);
  for (const [sql, options] of sequelize.query.mock.calls) {
    expect(sql).toContain('r.statut = :statut');
    expect(options.replacements).toMatchObject({ ...range, statut });
  }
});

test('les refus et annulations restent distincts dans la synthèse et le rapport', async () => {
  const daily = [
    { total: 5, validees: 2, en_attente: 0, rejetees: 2, annulees: 1, terminees: 0 },
    { total: '5', validees: '2', en_attente: 0, rejetees: 0, annulees: 2, terminees: 1 }
  ];
  sequelize.query.mockResolvedValueOnce(daily);
  const overview = await get('overview', range).expect(200);
  expect(sequelize.query).toHaveBeenCalledTimes(3);
  expect(overview.body).toMatchObject({ total: 10, confirmed: 4, pending: 0, rejected: 2,
    cancelled: 3, completed: 1, tauxRejet: '20.0', tauxValidation: '40.0' });
  expect(overview.body.statutData).toEqual([
    { name: 'validee', value: 4 }, { name: 'rejetee', value: 2 },
    { name: 'annulee', value: 3 }, { name: 'terminee', value: 1 }
  ]);
  sequelize.query.mockClear().mockResolvedValueOnce([]).mockResolvedValueOnce([])
    .mockResolvedValueOnce([]).mockResolvedValueOnce(daily);
  const report = await get('weekly-report', range).expect(200);
  expect(sequelize.query).toHaveBeenCalledTimes(5);
  expect(report.body.resume).toMatchObject({ rejetees: 2, annulees: 3, terminees: 1 });
  expect(report.body.evolution.total).toBeNull();
});

test('un mois complet se compare au mois civil précédent', async () => {
  await get('weekly-report', { startDate: '2024-03-01' }).expect(400);
  const response = await get('weekly-report', { startDate: '2024-03-01', endDate: '2024-03-31', type: 'month' }).expect(200);
  expect(response.body.periode.semainePrecedente).toEqual({ debut: '2024-02-01', fin: '2024-02-29' });
});

test('délais par dépôt, plage obligatoire, indicateurs vides sans faux zéro', async () => {
  mockRole = 'user';
  await get('processing', range).expect(403);
  mockRole = 'responsable';
  await get('processing').expect(400);
  await get('processing', { ...range, endDate: '2026-09-01' }).expect(400);
  await get('processing', { ...range, startDate: '2026-02-30' }).expect(400);
  expect(sequelize.query).not.toHaveBeenCalled();
  const response = await get('processing', range).expect(200);
  expect(response.body.summary).toMatchObject({ total: 0, medianSeconds: null, p90Seconds: null, withinPercent: null });
  expect(response.headers['cache-control']).toContain('no-store');
});

test('objectif inclus, médiane paire, couverture et attente globale indépendante de la plage', () => {
  const { processingMetrics, decisionTargetHours } = require('../services/processingMetrics');
  expect(decisionTargetHours({})).toBe(24);
  for (const value of ['0', '12.5', 'abc', '8761']) {
    expect(() => decisionTargetHours({ BOOKING_DECISION_TARGET_HOURS: value })).toThrow();
  }
  const slot = { inPeriod: 1, departmentId: 2, departmentName: 'A', active: 1, pending: 0, missing: 0 };
  const result = processingMetrics([
    ...[0, 5, 3600, 3601].map(seconds => ({ ...slot, seconds })),
    { ...slot, active: 0 }, { ...slot, seconds: 18, missing: 1 },
    { ...slot, pending: 1, ageSeconds: 3600, departmentId: null, departmentName: null },
    { ...slot, pending: 1, ageSeconds: 7200, inPeriod: 0 }
  ], 1);
  expect(result.summary).toEqual({ total: 7, pending: 1, cancelled: 1, missing: 1, measured: 4, within: 3,
    withinPercent: 75, medianSeconds: 1802.5, p90Seconds: 3601 });
  expect(result.departments.map(x => x.total)).toEqual([6, 1]);
  expect(result.backlog).toEqual({ pending: 2, overdue: 1, oldestSeconds: 7200 });
});
