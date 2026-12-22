const Sequelize = require('sequelize');
const notifications = require('../migrations/20251221120000-create-missing-notifications');

test('la table de notifications existante est conservée', async () => {
  const queryInterface = { showAllTables: jest.fn().mockResolvedValue(['notifications']), createTable: jest.fn() };
  await notifications.up(queryInterface, Sequelize);
  expect(queryInterface.createTable).not.toHaveBeenCalled();
});

test('la table de notifications manquante est créée avant son index historique', async () => {
  const queryInterface = { showAllTables: jest.fn().mockResolvedValue(['users', 'rooms', 'reservations']), createTable: jest.fn() };
  await notifications.up(queryInterface, Sequelize);
  expect(queryInterface.createTable).toHaveBeenCalledWith('notifications', expect.objectContaining({
    user_id: expect.objectContaining({ allowNull: false }),
    reservation_id: expect.objectContaining({ onDelete: 'SET NULL' }),
    created_at: expect.objectContaining({ allowNull: false }),
    updated_at: expect.objectContaining({ allowNull: false })
  }), expect.objectContaining({ charset: 'utf8mb4' }));
});

test('le retour arrière ne détruit pas une table potentiellement préexistante', async () => {
  await expect(notifications.down()).rejects.toThrow('Retour arrière manuel requis');
});
