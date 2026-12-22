'use strict';

// Placée avant la création de l'index historique. Sur les installations
// existantes, la table créée autrefois hors migrations reste intacte.
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    if (tables.some(table => String(table).toLowerCase() === 'notifications')) return;

    await queryInterface.createTable('notifications', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      user_id: {
        type: Sequelize.INTEGER, allowNull: false,
        references: { model: 'users', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'CASCADE'
      },
      type: { type: Sequelize.STRING(50), allowNull: false },
      titre: { type: Sequelize.STRING(255), allowNull: false },
      message: { type: Sequelize.TEXT, allowNull: false },
      lu: { type: Sequelize.BOOLEAN, defaultValue: false, allowNull: true },
      reservation_id: {
        type: Sequelize.INTEGER, allowNull: true,
        references: { model: 'reservations', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'SET NULL'
      },
      created_at: { type: Sequelize.DATE, allowNull: false },
      updated_at: { type: Sequelize.DATE, allowNull: false }
    }, { charset: 'utf8mb4', collate: 'utf8mb4_unicode_ci' });
  },

  async down() {
    // La table pouvait préexister à cette migration : ne jamais la supprimer
    // automatiquement au risque d'effacer des notifications historiques.
    throw new Error('Retour arrière manuel requis : la table notifications peut préexister à cette migration.');
  }
};
