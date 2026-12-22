'use strict';

const repairMigration = require('./20260904130000-repair-legacy-text-encoding');

module.exports = {
  async up(queryInterface, Sequelize) {
    await repairMigration.up(queryInterface, Sequelize);
  },

  async down() {
    // Voir la sauvegarde créée avant la première migration de réparation.
  },
};
