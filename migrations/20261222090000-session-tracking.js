'use strict';

module.exports = {
  async up(qi) {
    await qi.sequelize.query(`CREATE TABLE access_sessions (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT,
      token_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
      user_id INT NULL,
      role VARCHAR(24) NULL,
      started_at DATETIME(3) NOT NULL,
      last_seen DATETIME(3) NULL,
      expires_at DATETIME(3) NULL,
      ended_at DATETIME(3) NULL,
      reason VARCHAR(24) NULL,
      ended_by INT NULL,
      ip VARCHAR(45) NULL,
      browser VARCHAR(50) NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY session_token (token_id),
      KEY session_open (ended_at, expires_at, last_seen),
      KEY session_user (user_id, ended_at),
      KEY session_start (started_at),
      CONSTRAINT session_owner FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      CONSTRAINT session_actor FOREIGN KEY (ended_by) REFERENCES users(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  },
  async down(qi) {
    const [rows] = await qi.sequelize.query('SELECT id FROM access_sessions LIMIT 1');
    if (rows.length) throw new Error('Conserver le journal des sessions avant tout retour arrière.');
    await qi.dropTable('access_sessions');
  }
};
