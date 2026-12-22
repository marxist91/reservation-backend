'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.query(
      "UPDATE reservations SET statut = 'validee' WHERE statut = 'confirmee'"
    );
    await queryInterface.changeColumn('reservations', 'statut', {
      type: Sequelize.ENUM(
        'en_attente',
        'validee',
        'rejetee',
        'annulee',
        'terminee'
      ),
      allowNull: false,
      defaultValue: 'en_attente'
    });
  },

  async down(queryInterface, Sequelize) {
    // Le retour réautorise l'ancien statut, sans pouvoir deviner quelles lignes étaient confirmées.
    await queryInterface.changeColumn('reservations', 'statut', {
      type: Sequelize.ENUM(
        'en_attente',
        'validee',
        'rejetee',
        'confirmee',
        'annulee',
        'terminee'
      ),
      allowNull: false,
      defaultValue: 'en_attente'
    });
  }
};
