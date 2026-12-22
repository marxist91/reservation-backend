const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const S = require('sequelize');
const models = require('../models');
const { sequelize } = models;
const qi = sequelize.getQueryInterface();
const prefix = `mc${crypto.randomBytes(3).toString('hex')}_`;
const names = ['users', 'rooms', 'reservations', 'audit_logs', 'actionlogs', 'departments', 'settings',
  'notifications', 'historique', 'support_tickets', 'proposed_alternatives', 'recurring_meetings', 'booking_requests', 'email_outbox', 'access_sessions', 'actionlog'];
const created = new Set();
const target = name => {
  if (!names.includes(String(name).toLowerCase())) throw new Error(`Table de migration inconnue : ${name}`);
  return prefix + String(name).toLowerCase();
};
const definition = value => value.references
  ? { ...value, references: { ...value.references, model: target(value.references.model) } }
  : value;

afterAll(async () => {
  try {
    const actual = (await qi.showAllTables()).filter(name => created.has(name));
    // Ne retirer que les contraintes et tables de cette exécution.
    for (const table of actual) {
      const references = await qi.getForeignKeyReferencesForTable(table);
      for (const name of new Set(references.map(reference => reference.constraintName))) {
        await qi.removeConstraint(table, name);
      }
    }
    for (const table of actual.reverse()) await qi.dropTable(table);
  } finally {
    await sequelize.close();
  }
});

test('rejoue toutes les migrations sur des tables vides sans synchronisation automatique', async () => {
  const adapter = {
    sequelize: {
      transaction: (...args) => sequelize.transaction(...args),
      query: (sql, options) => {
        // Réécriture limitée aux noms de tables connus dans les SQL historiques.
        const scoped = sql.replace(new RegExp(`\\b(${names.join('|')})\\b`, 'gi'), name => target(name));
        if (/^CREATE TABLE access_sessions /i.test(sql)) created.add(target('access_sessions'));
        if (/^CREATE TABLE email_outbox /i.test(sql)) created.add(target('email_outbox'));
        return sequelize.query(scoped.replace(/CONSTRAINT (email_booking|email_recipient|session_owner|session_actor) /g, 'CONSTRAINT ' + prefix + '$1 '), options);
      }
    },
    showAllTables: async () => (await qi.showAllTables()).filter(name => created.has(name)).map(name => name.slice(prefix.length)),
    describeTable: name => qi.describeTable(target(name)),
    getForeignKeyReferencesForTable: async name => {
      const refs = await qi.getForeignKeyReferencesForTable(target(name));
      return refs.map(ref => ({
        ...ref, referencedTableName: ref.referencedTableName.replace(new RegExp('^' + prefix), '')
      }));
    },
    addConstraint: (name, options) => qi.addConstraint(target(name), {
      ...options, name: prefix + options.name,
      references: { ...options.references, table: target(options.references.table) }
    }),
    createTable: async (name, columns, options) => {
      created.add(target(name));
      return qi.createTable(target(name), Object.fromEntries(Object.entries(columns).map(([key, value]) => [key, definition(value)])), options);
    },
    addColumn: (name, column, value, options) => qi.addColumn(target(name), column, definition(value), options),
    changeColumn: (name, column, value, options) => qi.changeColumn(target(name), column, definition(value), options)
  };
  for (const method of ['removeColumn', 'renameColumn', 'showIndex', 'addIndex', 'removeIndex', 'bulkInsert', 'bulkUpdate']) {
    adapter[method] = (name, ...args) => qi[method](target(name), ...args);
  }
  const directory = path.resolve(__dirname, '../migrations');
  for (const file of fs.readdirSync(directory).filter(file => file.endsWith('.js')).sort()) {
    try {
      await require(path.join(directory, file)).up(adapter, S);
    } catch (error) {
      throw new Error(`Migration ${file} : ${error.message}`);
    }
  }
  expect(await adapter.getForeignKeyReferencesForTable('access_sessions')).toHaveLength(2);
  const outbox = require('../migrations/20261221170000-email-outbox');
  expect(await adapter.getForeignKeyReferencesForTable('email_outbox')).toHaveLength(2);
  await outbox.down({ ...adapter, dropTable: name => qi.dropTable(target(name)) });
  await outbox.up(adapter);
  const perf = require('../migrations/20261221130000-optimize-calendar-queries');
  const performanceIndexes = async () => {
    const tables = ['reservations', 'notifications', 'historique'];
    const indexes = await Promise.all(tables.map(table => adapter.showIndex(table)));
    return indexes.flat().map(i => i.name).filter(name => /^idx_pal_(?!fk_)/.test(name)).sort();
  };
  const installed = await performanceIndexes();
  expect(installed).toContain('idx_pal_period');
  await perf.up(adapter);
  expect(await performanceIndexes()).toEqual(installed);
  await perf.down(adapter);
  expect(await performanceIndexes()).toEqual([]);
  await perf.up(adapter);
  expect(await performanceIndexes()).toEqual(installed);

  for (const model of Object.values(models).filter(model => model.rawAttributes)) {
    const columns = await qi.describeTable(target(model.getTableName()));
    for (const attribute of Object.values(model.rawAttributes)) {
      if (attribute.type.key !== 'VIRTUAL') expect(columns).toHaveProperty(attribute.field);
    }
  }
  expect(created).not.toContain(prefix + 'actionlogs');

  const notificationRefs = await adapter.getForeignKeyReferencesForTable('notifications');
  expect(notificationRefs).toContainEqual(expect.objectContaining({
    columnName: 'support_ticket_id', referencedTableName: 'support_tickets'
  }));
  const indexes = await adapter.showIndex('departments');
  expect(indexes.some(i => i.unique && i.fields.length === 1 && i.fields[0].attribute === 'slug')).toBe(true);
  expect((await adapter.describeTable('users')).prenom.allowNull).toBe(false);
  const rooms = await adapter.describeTable('rooms');
  expect(rooms.nom.allowNull).toBe(false);
  expect(rooms.capacite.allowNull).toBe(false);
  const participants = (await adapter.describeTable('reservations')).nombre_participants;
  expect(participants.allowNull).toBe(false);
  expect(Number(participants.defaultValue)).toBe(1);

  // Simuler une installation ancienne uniquement dans les tables de cette recette.
  const links = [
    ['reservations', 'user_id', 'users'], ['reservations', 'room_id', 'rooms'],
    ['reservations', 'recurring_meeting_id', 'recurring_meetings'],
    ['recurring_meetings', 'department_id', 'departments']
  ];
  for (const [table, column] of links) {
    const refs = await adapter.getForeignKeyReferencesForTable(table);
    const ref = refs.find(key => key.columnName === column);
    await qi.removeConstraint(target(table), ref.constraintName);
  }
  const migration = require('../migrations/20261220150000-align-booking-integrity');
  await migration.up(adapter, S);
  await migration.up(adapter, S);
  for (const [table, column, parent] of links) {
    const refs = await qi.getForeignKeyReferencesForTable(target(table));
    expect(refs.filter(key => key.columnName === column)).toEqual([
      expect.objectContaining({ referencedTableName: target(parent), referencedColumnName: 'id' })
    ]);
  }
}, 60000);
