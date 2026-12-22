'use strict';
const { createHash } = require('node:crypto');
const { QueryTypes } = require('sequelize');
const { ReservationIntegrityError } = require('./reservationIntegrity');

function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])]));
}

// La clé est propre au compte. La prise du verrou et le reçu appartiennent
// à la transaction métier. Un rollback libère aussi la clé pour un nouvel envoi.
async function bookingReceipt(req, transaction) {
  const key = req.get('Idempotency-Key');
  if (key === undefined) return null; // compatibilité des anciens clients
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(key)) {
    throw new ReservationIntegrityError('Identifiant de demande invalide.');
  }
  const fingerprint = createHash('sha256').update(JSON.stringify([req.path, ordered(req.body)])).digest('hex');
  const replacements = { user: req.user.id, key, fingerprint };
  const query = (sql, type, extra = {}) => transaction.sequelize.query(sql, {
    type, transaction, replacements: { ...replacements, ...extra }
  });
  await query(`INSERT INTO booking_requests (user_id, request_id, fingerprint, created_at)
    VALUES (:user, :key, :fingerprint, UTC_TIMESTAMP())
    ON DUPLICATE KEY UPDATE request_id = request_id`, QueryTypes.INSERT);
  const [receipt] = await query(`SELECT fingerprint, reservation_ids FROM booking_requests
    WHERE user_id = :user AND request_id = :key FOR UPDATE`, QueryTypes.SELECT);
  if (receipt.fingerprint !== fingerprint) {
    throw new ReservationIntegrityError('Cet identifiant correspond à une autre demande.', 409, { reused: true });
  }
  if (receipt.reservation_ids) return { ids: JSON.parse(receipt.reservation_ids) };
  return {
    save(ids) {
      return query(`UPDATE booking_requests SET reservation_ids = :ids
        WHERE user_id = :user AND request_id = :key`, QueryTypes.UPDATE, { ids: JSON.stringify(ids) });
    }
  };
}

function replay(res, ids) {
  return res.status(200).json({ success: true, replayed: true, reservation_ids: ids,
    message: 'Demande déjà enregistrée. Consultez Mes réservations pour son état actuel.' });
}

module.exports = { bookingReceipt, replay };
