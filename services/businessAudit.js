const { actor } = require('./auditContext');
const logger = require('../helpers/logger');

// Aucun corps de requête, secret, texte libre ou donnée de contact dans les nouvelles traces.
const resources = {
  User: ['USER', ['role', 'actif']],
  Reservation: ['RESERVATION', ['statut', 'room_id', 'department_id', 'date_debut', 'date_fin']],
  Room: ['ROOM', ['capacite', 'statut']],
  Department: ['DEPARTMENT', ['responsable_id']],
  SupportTicket: ['TICKET', ['status', 'priority']],
  ProposedAlternative: ['ALTERNATIVE', ['status']],
  RecurringMeeting: ['RECURRENCE', ['room_id']],
  Setting: ['SETTINGS', ['max_reservations_per_user', 'max_days_in_advance', 'max_booking_duration_hours']]
};

function snapshot(type, values) {
  if (!values || !Object.hasOwn(resources, type)) return null;
  return Object.fromEntries(resources[type][1].filter(key => values[key] !== undefined)
    .map(key => [key, values[key]]));
}

function registerBusinessAudit(models) {
  const write = async (action, type, row, options, fields = []) => {
    const user = actor();
    try {
      await models.AuditLog.logAction({
        action, user_id: user?.id ?? options.user_id ?? null,
        ip_address: user?.ip, metadata: { source: 'server', session: user?.session, role: user?.role },
        cible_type: type, cible_id: row?.id,
        details: { champs_modifies: fields.filter(f => !/password|secret|token|session|updated/i.test(f)) },
        ancien_etat: action.startsWith('CREATE_') ? null : snapshot(type, row?._previousDataValues),
        nouvel_etat: action.startsWith('DELETE_') ? null : snapshot(type, row?.dataValues)
      }, { transaction: options.transaction });
    } catch (error) {
      if (options.transaction) throw error;
      logger.error('Échec de journalisation métier', { action, type });
    }
  };
  for (const [type, [resource]] of Object.entries(resources)) {
    const model = models[type];
    model.addHook('afterCreate', (row, options) => write('CREATE_' + resource, type, row, options));
    model.addHook('afterUpdate', (row, options) => {
      const fields = row.changed() || [];
      let action = 'UPDATE_' + resource;
      if (type === 'User' && fields.includes('password')) action = 'CHANGE_PASSWORD';
      if (type === 'SupportTicket' && fields.includes('responses')) action = 'REPLY_TICKET';
      if (type === 'Reservation' && fields.includes('statut')) {
        action = { validee: 'APPROVE_RESERVATION', rejetee: 'REJECT_RESERVATION', annulee: 'CANCEL_RESERVATION' }[row.statut] || action;
      }
      return write(action, type, row, options, fields);
    });
    model.addHook('afterDestroy', (row, options) => write('DELETE_' + resource, type, row, options));
  }
  // Les notifications automatiques ne sont pas des envois manuels de l’agent.
  models.Notification.addHook('afterCreate', (row, options) => {
    if (options.manual) return write('CREATE_NOTIFICATION', 'Notification', row, options);
  });
  models.Notification.addHook('afterDestroy', (row, options) => write('DELETE_NOTIFICATION', 'Notification', row, options));
  models.Reservation.addHook('afterBulkDestroy', options => {
    if (actor() && !options.individualHooks) return write('CLEAR_RESERVATIONS', 'Reservation', null, options);
  });
}

module.exports = { registerBusinessAudit, snapshot };
