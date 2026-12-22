const migration = require('../migrations/20261220150000-align-booking-integrity');

function legacySchema() {
  return {
    sequelize: { query: jest.fn().mockResolvedValue([[]]) },
    showIndex: jest.fn().mockResolvedValue([]),
    describeTable: jest.fn(async table => ({
      users: { prenom: { type: 'VARCHAR(100)', allowNull: true } },
      rooms: { nom: { type: 'VARCHAR(255)', allowNull: true }, capacite: { type: 'INT', allowNull: true } },
      reservations: { nombre_participants: { type: 'INT', allowNull: true } }
    })[table]),
    getForeignKeyReferencesForTable: jest.fn().mockResolvedValue([]),
    addConstraint: jest.fn(), addIndex: jest.fn(), changeColumn: jest.fn()
  };
}

test.each([
  ['GROUP BY slug', /en double/],
  ['WHERE prenom IS NULL', /users.prenom/],
  ['WHERE capacite IS NULL', /rooms.capacite/],
  ['WHERE nombre_participants IS NULL', /reservations.nombre_participants/],
  ['LEFT JOIN departments', /orpheline dans recurring_meetings.department_id/]
])('interrompt avant le premier changement si une anomalie est détectée par %s', async (sql, message) => {
  const qi = legacySchema();
  qi.sequelize.query.mockImplementation(async query => [query.includes(sql) ? [{}] : []]);
  await expect(migration.up(qi)).rejects.toThrow(message);
  expect(qi.addConstraint).not.toHaveBeenCalled();
  expect(qi.changeColumn).not.toHaveBeenCalled();
  expect(qi.addIndex).not.toHaveBeenCalled();
});

test('refuse une référence incompatible sans la remplacer', async () => {
  const qi = legacySchema();
  qi.getForeignKeyReferencesForTable.mockResolvedValue([{ columnName: 'room_id', referencedTableName: 'users' }]);
  await expect(migration.up(qi)).rejects.toThrow(/inattendue pour reservations.room_id/);
  expect(qi.addConstraint).not.toHaveBeenCalled();
  expect(qi.addIndex).not.toHaveBeenCalled();
  expect(qi.changeColumn).not.toHaveBeenCalled();
});

test('reprend un schéma partiellement migré et conserve les règles de suppression', async () => {
  const qi = legacySchema();
  qi.showIndex.mockResolvedValue([{ unique: true, fields: [{ attribute: 'slug' }] }]);
  qi.getForeignKeyReferencesForTable.mockResolvedValueOnce([{
    columnName: 'room_id', referencedTableName: 'rooms', referencedColumnName: 'id', constraintName: 'ancien_nom'
  }]);
  await migration.up(qi);
  expect(qi.addIndex).not.toHaveBeenCalled();
  expect(qi.changeColumn).toHaveBeenCalledWith('rooms', 'nom', { type: 'VARCHAR(255)', allowNull: false });
  expect(qi.addConstraint.mock.calls.map(([table, c]) => [table, c.fields[0], c.references.table, c.onDelete])).toEqual([
    ['reservations', 'user_id', 'users', 'CASCADE'],
    ['reservations', 'recurring_meeting_id', 'recurring_meetings', 'SET NULL'],
    ['recurring_meetings', 'department_id', 'departments', 'SET NULL']
  ]);
});
