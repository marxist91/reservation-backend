const { actor } = require('../services/auditContext');
const { Op } = require('sequelize');
// models/associations.js - Configuration des associations avec audit

// Fonction qui sera appelée après l'initialisation des modèles
const setupAssociations = (models) => {
  const { User, Reservation, AuditLog, SupportTicket, RecurringMeeting } = models;

  // ⚠️ IMPORTANT : Les associations principales sont déjà définies dans les modèles individuels
  // On ajoute seulement l'association AuditLog -> User qui n'est pas définie ailleurs

  // Association entre AuditLog et User (seule association supplémentaire nécessaire)
  AuditLog.belongsTo(User, { 
    foreignKey: 'user_id', 
    as: 'auteur', // Alias unique pour éviter les conflits
    constraints: false // Permet les valeurs nulles pour les actions système
  });

  // Association entre SupportTicket et User
  if (SupportTicket) {
    SupportTicket.belongsTo(User, {
      foreignKey: 'user_id',
      as: 'user',
      constraints: false
    });
    User.hasMany(SupportTicket, {
      foreignKey: 'user_id',
      as: 'tickets'
    });
  }

  // Association entre RecurringMeeting et ses réservations
  if (RecurringMeeting) {
    // hasMany Reservation est le seul qui n'est pas défini ailleurs
    RecurringMeeting.hasMany(Reservation, {
      foreignKey: 'recurring_meeting_id',
      as: 'reservations'
    });
  }

  // Note: ProposedAlternative.associate() est déjà appelé automatiquement par models/index.js
  // Pas besoin de l'appeler ici pour éviter les associations en double

  // Note : Toutes les autres associations sont déjà définies dans :
  // - User.js : User.hasMany(Reservation), User.hasMany(AuditLog), User.hasMany(Room)
  // - Reservation.js : Reservation.belongsTo(User), Reservation.belongsTo(Room)
  // - Room.js devrait avoir : Room.hasMany(Reservation)

  User.addHook('afterUpdate', async (user, options) => {
    if (!user.changed('session_version')) return;
    const now = new Date();
    await models.AccessSession.update({
      ended_at: now, reason: 'account', ended_by: actor()?.id ?? null
    }, {
      where: { user_id: user.id, ended_at: null, expires_at: { [Op.gt]: now } },
      transaction: options.transaction
    });
  });

  // Hooks d'audit automatique pour les modèles principaux
  // Skip audit hooks in test environment
  if (process.env.NODE_ENV === 'test' && process.env.AUDIT_ENABLED === 'false') {
    console.log('🧪 Audit hooks désactivés pour les tests');
    return;
  }

  require('../services/businessAudit').registerBusinessAudit(models);

  console.log('✅ Associations de modèles avec audit configurées');
};

// Fonction utilitaire pour passer l'ID utilisateur aux hooks
const withAuditUser = (userId) => {
  return { user_id: userId };
};

module.exports = {
  setupAssociations,
  withAuditUser
};
