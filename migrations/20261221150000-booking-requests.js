'use strict';

module.exports = {
  async up(qi, S) {
    await qi.createTable('booking_requests', {
      user_id: { type: S.INTEGER, allowNull: false, primaryKey: true,
        references: { model: 'users', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
      request_id: { type: S.STRING(36), allowNull: false, primaryKey: true },
      fingerprint: { type: S.STRING(64), allowNull: false },
      reservation_ids: { type: S.TEXT, allowNull: true },
      created_at: { type: S.DATE, allowNull: false }
    }, { engine: 'InnoDB' });
  },
  async down(qi) {
    await qi.dropTable('booking_requests');
  }
};
