const DEFAULT_RETENTION_DAYS = Object.freeze({
  audit: 365,
  sessions: 365,
  history: 365,
  notifications: 180,
  support: 730
});

const ACCESS_SCOPES = Object.freeze({
  sessions: Object.freeze({ admin: 'global', responsable: 'none', user: 'none' }),
  audit: Object.freeze({ admin: 'global', responsable: 'none', user: 'none' }),
  history: Object.freeze({ admin: 'global', responsable: 'reservations_globales', user: 'personnel' }),
  notifications: Object.freeze({ admin: 'personnel', responsable: 'personnel', user: 'personnel' }),
  notification_logs: Object.freeze({ admin: 'global', responsable: 'none', user: 'none' }),
  support: Object.freeze({ admin: 'global', responsable: 'personnel', user: 'personnel' })
});

const readRetentionDays = (environment, variableName, fallback) => {
  const rawValue = environment[variableName];
  if (rawValue === undefined || rawValue === '') return fallback;

  const value = Number(rawValue);
  if (!Number.isInteger(value) || value < 30 || value > 3650) {
    throw new Error(`${variableName} doit être un nombre entier compris entre 30 et 3650`);
  }
  return value;
};

const buildDataGovernancePolicy = (environment = process.env) => {
  if (environment.DATA_RETENTION_PURGE_ENABLED === 'true') {
    throw new Error('La purge automatique reste bloquée tant que la validation PAL et la sauvegarde contrôlée ne sont pas en place');
  }

  return {
    automaticPurgeEnabled: false,
    retentionDays: Object.freeze({
      sessions: readRetentionDays(environment, 'SESSION_RETENTION_DAYS', DEFAULT_RETENTION_DAYS.sessions),
      audit: readRetentionDays(environment, 'AUDIT_RETENTION_DAYS', DEFAULT_RETENTION_DAYS.audit),
      history: readRetentionDays(environment, 'HISTORY_RETENTION_DAYS', DEFAULT_RETENTION_DAYS.history),
      notifications: readRetentionDays(environment, 'NOTIFICATION_RETENTION_DAYS', DEFAULT_RETENTION_DAYS.notifications),
      support: readRetentionDays(environment, 'SUPPORT_RETENTION_DAYS', DEFAULT_RETENTION_DAYS.support)
    }),
    accessScopes: ACCESS_SCOPES
  };
};

const getDataAccessScope = (resource, role) => ACCESS_SCOPES[resource]?.[role] || 'none';

module.exports = {
  ACCESS_SCOPES,
  DEFAULT_RETENTION_DAYS,
  buildDataGovernancePolicy,
  getDataAccessScope
};
