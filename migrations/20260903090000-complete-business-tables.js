'use strict';

// Schéma figé : ne pas importer les modèles applicatifs dans une migration.
module.exports = {
  async up(qi, S) {
    const id = () => ({ type: S.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false });
    const dates = () => ({
      created_at: { type: S.DATE, allowNull: false },
      updated_at: { type: S.DATE, allowNull: false }
    });
    const reference = (table, nullable = true) => ({
      type: S.INTEGER, allowNull: nullable, references: { model: table, key: 'id' },
      onUpdate: 'CASCADE', onDelete: nullable ? 'SET NULL' : 'CASCADE'
    });
    const definitions = {
      historique: {
        id: id(), user_id: reference('users', false),
        type: { type: S.STRING(50), allowNull: false },
        action: { type: S.STRING(255), allowNull: false },
        description: { type: S.TEXT, allowNull: true },
        details: { type: S.JSON, allowNull: true },
        reservation_id: reference('reservations'), ...dates()
      },
      support_tickets: {
        id: id(), user_id: reference('users', false),
        subject: { type: S.STRING(255), allowNull: false },
        category: { type: S.STRING(50), defaultValue: 'general' },
        message: { type: S.TEXT, allowNull: false },
        priority: { type: S.STRING(20), defaultValue: 'normal' },
        status: { type: S.STRING(20), defaultValue: 'open' },
        // Le modèle fournit [] à la création ; pas de DEFAULT JSON incompatible
        // avec les versions MySQL anciennes encore utilisées en local.
        responses: { type: S.JSON, allowNull: true }, ...dates()
      },
      proposed_alternatives: {
        id: id(), original_reservation_id: reference('reservations', false),
        proposed_room_id: reference('rooms', false),
        proposed_date_debut: { type: S.DATE, allowNull: false },
        proposed_date_fin: { type: S.DATE, allowNull: false },
        status: { type: S.ENUM('pending', 'accepted', 'rejected'), allowNull: false, defaultValue: 'pending' },
        motif: { type: S.TEXT, allowNull: true }, proposed_by: reference('users'),
        proposed_at: { type: S.DATE, allowNull: false, defaultValue: S.literal('CURRENT_TIMESTAMP') },
        responded_at: { type: S.DATE, allowNull: true },
        createdAt: { type: S.DATE, allowNull: false }, updatedAt: { type: S.DATE, allowNull: false }
      },
      recurring_meetings: {
        id: id(), name: { type: S.STRING(255), allowNull: false },
        day_of_week: { type: S.INTEGER, allowNull: false },
        start_time: { type: S.TIME, allowNull: false }, end_time: { type: S.TIME, allowNull: false },
        room_id: reference('rooms', false), description: { type: S.TEXT, allowNull: true },
        organizer_id: reference('users'), department_id: reference('departments'),
        start_date: { type: S.DATEONLY, allowNull: false }, end_date: { type: S.DATEONLY, allowNull: true },
        is_active: { type: S.BOOLEAN, allowNull: false, defaultValue: true },
        auto_validate: { type: S.BOOLEAN, allowNull: false, defaultValue: true },
        color: { type: S.STRING(20), allowNull: true, defaultValue: '#1976d2' }, ...dates()
      }
    };
    const existing = new Set((await qi.showAllTables()).map(table => String(table).toLowerCase()));
    for (const [table, columns] of Object.entries(definitions)) {
      if (!existing.has(table)) {
        await qi.createTable(table, columns, { charset: 'utf8mb4', collate: 'utf8mb4_unicode_ci' });
      }
    }

    const reservations = await qi.describeTable('reservations');
    const additions = {
      rejection_reason: { type: S.TEXT, allowNull: true },
      group_id: { type: S.STRING(36), allowNull: true },
      recurring_meeting_id: reference('recurring_meetings')
    };
    for (const [column, definition] of Object.entries(additions)) {
      if (!reservations[column]) await qi.addColumn('reservations', column, definition);
    }
  },

  async down() {
    throw new Error('Retour arrière manuel requis : les tables et colonnes peuvent préexister à cette migration.');
  }
};
