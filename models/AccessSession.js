module.exports = (sequelize, T) => sequelize.define('AccessSession', {
  id: { type: T.INTEGER.UNSIGNED, primaryKey: true, autoIncrement: true },
  token_id: T.STRING(36), user_id: T.INTEGER, role: T.STRING(24),
  started_at: T.DATE(3), last_seen: T.DATE(3), expires_at: T.DATE(3),
  ended_at: T.DATE(3), reason: T.STRING(24), ended_by: T.INTEGER,
  ip: T.STRING(45), browser: T.STRING(50)
}, { tableName: 'access_sessions', timestamps: false });
