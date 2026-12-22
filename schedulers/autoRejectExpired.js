const { Reservation, Room, User, Notification, History, sequelize } = require('../models');
const { Op } = require('sequelize');
const { assertReservationTransition } = require('../utils/reservationStatus');

/**
 * Annule automatiquement les réservations en attente dont l'heure est dépassée
 * 
 * Chaque expiration est verrouillée et enregistrée avec sa notification et son historique.
 */
const autoRejectExpiredReservations = async () => {
  try {
    const now = new Date();

    // Trouver toutes les réservations en attente dont date_debut est passée
    const expiredReservations = await Reservation.findAll({
      where: {
        statut: 'en_attente',
        date_debut: {
          [Op.lt]: now // Comparaison directe avec la date/heure actuelle
        }
      },
      attributes: ['id'],
      raw: true
    });

    let expiredCount = 0;

    if (expiredReservations.length > 0) {
      console.log(`🕐 [AUTO-REJECT] ${expiredReservations.length} réservation(s) expirée(s) trouvée(s)`);

      for (const candidate of expiredReservations) {
        const transaction = await sequelize.transaction();
        try {
          const reservation = await Reservation.findByPk(candidate.id, {
            include: [
              { model: Room, as: 'salle', attributes: ['id', 'nom'] },
              { model: User, as: 'utilisateur', attributes: ['id', 'nom', 'prenom', 'email'] }
            ],
            transaction,
            lock: transaction.LOCK.UPDATE
          });

          // La réservation peut avoir été traitée entre la recherche et le verrouillage.
          if (
            !reservation ||
            reservation.statut !== 'en_attente' ||
            new Date(reservation.date_debut).getTime() >= now.getTime()
          ) {
            await transaction.rollback();
            continue;
          }

          const previousStatus = reservation.statut;
          assertReservationTransition(previousStatus, 'annulee');
          reservation.statut = 'annulee';
          await reservation.save({ transaction });

          await Notification.create({
            user_id: reservation.user_id,
            type: 'reservation_expired',
            titre: 'Demande de réservation expirée',
            message: `Votre demande pour la salle "${reservation.salle?.nom || 'N/A'}" a été annulée automatiquement car son heure de début est dépassée.`,
            reservation_id: reservation.id,
            lu: false
          }, { transaction });

          await History.create({
            user_id: reservation.user_id,
            type: 'EXPIRATION',
            action: 'Expiration automatique de réservation',
            description: `La demande de réservation ${reservation.id} a expiré avant validation.`,
            reservation_id: reservation.id,
            details: {
              ancien_statut: previousStatus,
              nouveau_statut: 'annulee',
              origine: 'scheduler'
            }
          }, { transaction });

          await transaction.commit();
          expiredCount += 1;

          console.log(`   ✅ Réservation #${reservation.id} annulée automatiquement`);
        } catch (reservationError) {
          if (!transaction.finished) {
            await transaction.rollback();
          }
          console.error(`❌ [AUTO-REJECT] Échec pour la réservation #${candidate.id}:`, reservationError.message);
        }
      }

      console.log(`🎯 [AUTO-REJECT] ${expiredCount} réservation(s) annulée(s) avec succès`);
    }

    return expiredCount;
  } catch (error) {
    console.error('❌ [AUTO-REJECT] Erreur lors de l\'annulation automatique:', error);
    return 0;
  }
};

/**
 * Démarre le scheduler pour vérifier toutes les 5 minutes
 */
const startAutoRejectScheduler = (available = () => true) => {
  let running;
  let stopped = false;
  function run() {
    if (!stopped && available() && !running) {
      running = autoRejectExpiredReservations().finally(() => { running = null; });
    }
    return running;
  }
  const timer = setInterval(run, 5 * 60 * 1000);
  run();
  return { run, stop() {
    stopped = true;
    clearInterval(timer);
    return running;
  } };
};

module.exports = {
  autoRejectExpiredReservations,
  startAutoRejectScheduler
};
