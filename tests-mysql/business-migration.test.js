const crypto = require('crypto');
const S = require('sequelize');
const { sequelize, History, SupportTicket, ProposedAlternative, RecurringMeeting } = require('../models');
const migration = require('../migrations/20260903090000-complete-business-tables');
const qi = sequelize.getQueryInterface();
// Les noms d'index générés par MySQL sont limités à 64 caractères.
const prefix = `rt_${crypto.randomBytes(4).toString('hex')}_`;
const created = [];

afterAll(async () => {
  try {
    // La table portant la clé étrangère vers recurring_meetings passe en premier.
    const targets = [...created].sort((a, b) => Number(b.endsWith('_reservations')) - Number(a.endsWith('_reservations')));
    for (const table of targets) await qi.dropTable(table);
  } finally {
    await sequelize.close();
  }
});

test('crée les quatre schémas et les champs manquants sur MySQL réel', async () => {
  await sequelize.authenticate();
  const create = async (table, columns, options) => {
    const target = prefix + table;
    created.push(target);
    await qi.createTable(target, columns, options);
  };
  await create('reservations', { id: { type: S.INTEGER, primaryKey: true } });
  const adapter = {
    showAllTables: async () => [],
    createTable: create,
    describeTable: table => qi.describeTable(prefix + table),
    addColumn: (table, column, definition) => qi.addColumn(prefix + table, column, {
      ...definition,
      ...(definition.references ? { references: { ...definition.references, model: prefix + definition.references.model } } : {})
    })
  };
  await migration.up(adapter, S);
  for (const model of [History, SupportTicket, ProposedAlternative, RecurringMeeting]) {
    const columns = await qi.describeTable(prefix + model.getTableName());
    for (const attribute of Object.values(model.rawAttributes)) {
      expect(columns).toHaveProperty(attribute.field);
    }
  }
  const columns = await qi.describeTable(prefix + 'reservations');
  expect(columns).toHaveProperty('rejection_reason');
  expect(columns).toHaveProperty('group_id');
  expect(columns).toHaveProperty('recurring_meeting_id');
});
