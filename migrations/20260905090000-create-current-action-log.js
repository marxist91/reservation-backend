'use strict';

module.exports = {
  async up(qi, S) {
    const tables = await qi.showAllTables();
    if (tables.some(name => String(name).toLowerCase() === 'actionlog')) return;
    // actionlogs (pluriel) est une ancienne table distincte, laissée intacte.
    await qi.createTable('actionlog', {
      id: { type: S.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      acteur_id: { type: S.INTEGER, allowNull: false },
      action: { type: S.STRING(255), allowNull: true },
      cible_type: { type: S.STRING(255), allowNull: true },
      cible_id: { type: S.INTEGER, allowNull: true },
      avant: { type: S.JSON, allowNull: true },
      apres: { type: S.JSON, allowNull: true },
      timestamp: { type: S.DATE, defaultValue: S.literal('CURRENT_TIMESTAMP') },
      created_at: { type: S.DATE, allowNull: false },
      updated_at: { type: S.DATE, allowNull: false }
    }, { charset: 'utf8mb4', collate: 'utf8mb4_unicode_ci' });
  },
  async down() {
    throw new Error('Retour arrière manuel requis : le journal des actions peut préexister.');
  }
};
