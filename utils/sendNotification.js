// 📁 utils/sendNotification.js

const logger = require('../helpers/logger');

const MODE = process.env.NOTIFY_MODE || "debug";

module.exports = async ({ to, subject: _subject, message: _message, meta = {} }) => {
  logger.info('Notification applicative préparée', {
    mode: MODE,
    recipientCount: String(to).split(',').length,
    reservationId: meta.reservation_id || null,
    notificationType: meta.type_modification || null
  });

  // 📢 Affichage terminal (debug ou prod)
  if (MODE === "production") {
    logger.debug('Notification applicative traitée en mode production');
  } else {
    logger.debug('Notification applicative traitée en mode test');
  }
};
