const {
  ACCESS_SCOPES,
  DEFAULT_RETENTION_DAYS,
  buildDataGovernancePolicy,
  getDataAccessScope
} = require('../middleware/dataGovernance');

describe('Politique de conservation et d’accès aux données', () => {
  test('charge les durées proposées sans activer une purge destructive', () => {
    const policy = buildDataGovernancePolicy({});

    expect(policy.retentionDays).toEqual(DEFAULT_RETENTION_DAYS);
    expect(policy.automaticPurgeEnabled).toBe(false);
  });

  test('accepte des durées configurées et refuse les valeurs dangereuses', () => {
    const policy = buildDataGovernancePolicy({
      AUDIT_RETENTION_DAYS: '730',
      SESSION_RETENTION_DAYS: '180',
      HISTORY_RETENTION_DAYS: '540',
      NOTIFICATION_RETENTION_DAYS: '90',
      SUPPORT_RETENTION_DAYS: '1095'
    });

    expect(policy.retentionDays).toEqual({
      audit: 730,
      sessions: 180,
      history: 540,
      notifications: 90,
      support: 1095
    });
    expect(() => buildDataGovernancePolicy({ AUDIT_RETENTION_DAYS: '0' })).toThrow();
    expect(() => buildDataGovernancePolicy({ SUPPORT_RETENTION_DAYS: 'illimite' })).toThrow();
    expect(() => buildDataGovernancePolicy({ DATA_RETENTION_PURGE_ENABLED: 'true' })).toThrow(
      'La purge automatique reste bloquée'
    );
  });

  test('réserve l’audit complet et les journaux de livraison à l’administrateur', () => {
    expect(getDataAccessScope('sessions', 'responsable')).toBe('none');
    expect(getDataAccessScope('audit', 'admin')).toBe('global');
    expect(getDataAccessScope('audit', 'responsable')).toBe('none');
    expect(getDataAccessScope('notification_logs', 'user')).toBe('none');
    expect(ACCESS_SCOPES.notification_logs.admin).toBe('global');
  });

  test('conserve les notifications personnelles et les vues métier prévues', () => {
    expect(getDataAccessScope('notifications', 'admin')).toBe('personnel');
    expect(getDataAccessScope('notifications', 'responsable')).toBe('personnel');
    expect(getDataAccessScope('history', 'responsable')).toBe('reservations_globales');
    expect(getDataAccessScope('history', 'user')).toBe('personnel');
    expect(getDataAccessScope('support', 'admin')).toBe('global');
    expect(getDataAccessScope('support', 'user')).toBe('personnel');
  });
});
