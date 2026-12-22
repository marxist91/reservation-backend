const { QueryTypes } = require('sequelize');

// Identifiants et critères internes fixes. Aucune opération d'écriture.
const rules = {
  audit: ['audit_logs', 'created_at', 'TRUE'],
  sessions: ['access_sessions', 'COALESCE(ended_at, expires_at)', 'ended_at IS NOT NULL OR expires_at <= UTC_TIMESTAMP(3)'],
  history: ['historique', 'created_at', "type NOT IN ('VALIDATION','REFUS')"],
  notifications: ['notifications', 'created_at', 'lu = 1'],
  support: ['support_tickets', 'updated_at', "status IN ('resolved','closed')"]
};

async function retentionPreview(sequelize, { retentionDays }, now = new Date()) {
  const replacements = {};
  const parts = Object.entries(rules).map(([key, [table, date, eligible]]) => {
    replacements[key] = new Date(now.getTime() - retentionDays[key] * 86400000);
    return `SELECT '${key}' AS resource, COUNT(*) AS total,
      COUNT(CASE WHEN ${date} < :${key} THEN 1 END) AS expired,
      COUNT(CASE WHEN ${date} < :${key} AND (${eligible}) THEN 1 END) AS review
      FROM ${table}`;
  });
  const rows = await sequelize.query(parts.join(' UNION ALL '), { type: QueryTypes.SELECT, replacements });
  return {
    asOf: now, automaticPurgeEnabled: false,
    resources: rows.map(({ resource, total, expired, review }) => ({
      resource, days: retentionDays[resource], total: Number(total),
      review: Number(review), protected: Number(expired) - Number(review)
    }))
  };
}
module.exports = { retentionPreview };
