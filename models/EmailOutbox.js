'use strict';

module.exports = (sequelize, T) => sequelize.define('EmailOutbox', {
  id: { type: T.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  reservation_id: { type: T.INTEGER, allowNull: false },
  recipient_id: { type: T.INTEGER, allowNull: false },
  event: { type: T.STRING(32), allowNull: false },
  state: { type: T.STRING(16), defaultValue: 'pending' },
  attempts: { type: T.TINYINT.UNSIGNED, defaultValue: 0 },
  due_at: { type: T.DATE(3), allowNull: false },
  createdAt: { type: T.DATE(3), field: 'created_at' },
  updatedAt: { type: T.DATE(3), field: 'updated_at' }
}, { tableName: 'email_outbox', timestamps: true });
