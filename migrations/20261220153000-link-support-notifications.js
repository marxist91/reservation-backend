'use strict';

// Les anciens messages ne contiennent pas d'identifiant fiable du signalement.
// Ne jamais déduire le ticket à partir d'un sujet ou du nom d'un demandeur.
module.exports = {
  async up(qi, S) {
    const columns = await qi.describeTable('notifications');
    if (!columns.support_ticket_id) {
      await qi.addColumn('notifications', 'support_ticket_id', {
        type: S.INTEGER, allowNull: true,
        references: { model: 'support_tickets', key: 'id' },
        onUpdate: 'CASCADE', onDelete: 'SET NULL'
      });
    }
  },

  async down(qi) {
    await qi.removeColumn('notifications', 'support_ticket_id');
  }
};
