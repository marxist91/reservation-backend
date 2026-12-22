const S = require('sequelize');
const migration = require('../migrations/20260903090000-complete-business-tables');
const names = ['historique', 'support_tickets', 'proposed_alternatives', 'recurring_meetings'];

test('préserve les tables et colonnes déjà présentes', async () => {
  const qi = {
    showAllTables: jest.fn().mockResolvedValue(names),
    describeTable: jest.fn().mockResolvedValue({ rejection_reason: {}, group_id: {}, recurring_meeting_id: {} }),
    createTable: jest.fn(), addColumn: jest.fn()
  };
  await migration.up(qi, S);
  expect(qi.createTable).not.toHaveBeenCalled();
  expect(qi.addColumn).not.toHaveBeenCalled();
});

test('reprend une création partielle sans recréer les objets existants', async () => {
  const qi = {
    showAllTables: jest.fn().mockResolvedValue(['historique', 'support_tickets']),
    describeTable: jest.fn().mockResolvedValue({ group_id: {} }),
    createTable: jest.fn(), addColumn: jest.fn()
  };
  await migration.up(qi, S);
  expect(qi.createTable.mock.calls.map(call => call[0])).toEqual(['proposed_alternatives', 'recurring_meetings']);
  expect(qi.addColumn.mock.calls.map(call => call[1])).toEqual(['rejection_reason', 'recurring_meeting_id']);
});

test('le retour arrière ne supprime pas les données existantes', async () => {
  await expect(migration.down()).rejects.toThrow('Retour arrière manuel requis');
});
