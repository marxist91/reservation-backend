'use strict';

module.exports = {
  async up(qi) {
    // Une seule instruction pour ne pas laisser une table sans ses index.
    await qi.sequelize.query(`CREATE TABLE email_outbox (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT,
      reservation_id INT NOT NULL,
      recipient_id INT NOT NULL,
      event VARCHAR(32) NOT NULL,
      state VARCHAR(16) NOT NULL DEFAULT 'pending',
      attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
      due_at DATETIME(3) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY email_event (reservation_id, event, recipient_id),
      KEY email_due (state, due_at, id),
      KEY email_retention (state, updated_at),
      CONSTRAINT email_booking FOREIGN KEY (reservation_id) REFERENCES reservations(id) ON DELETE CASCADE,
      CONSTRAINT email_recipient FOREIGN KEY (recipient_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  },
  async down(qi) {
    const [pending] = await qi.sequelize.query("SELECT id FROM email_outbox WHERE state NOT IN ('sent','skipped') LIMIT 1");
    if (pending.length) throw new Error('Examiner la file des e-mails avant le retour arrière.');
    await qi.dropTable('email_outbox');
  }
};
