const express = require('express');
const router = express.Router();
const { ProposedAlternative, Reservation, Room, User, Department, Notification, Setting, sequelize } = require('../models');
const { authenticateToken } = require('../middleware/auth');
const { enqueue } = require('../services/bookingEmails');
const {
  ReservationIntegrityError,
  parseLomeDateTime,
  BLOCKING_RESERVATION_STATUSES,
  validateBookingWindow,
  BOOKING_TRANSACTION,
  lockBookableRoom,
  findReservationConflict
} = require('../utils/reservationIntegrity');
const { withDevelopmentDetails } = require('../utils/publicError');
const { validators } = require('../middleware/validation');

// GET /api/alternatives/pending - Récupérer les propositions en attente pour l'utilisateur connecté
router.get('/pending', authenticateToken, async (req, res) => {
  try {
    const alternatives = await ProposedAlternative.findAll({
      where: { status: 'pending' },
      include: [
        {
          model: Reservation,
          as: 'originalReservation',
          required: true,
          where: { user_id: req.user.id },
          attributes: ['id', 'user_id', 'date_debut', 'date_fin', 'motif', 'rejection_reason', 'room_id'],
          include: [
            { model: Room, as: 'salle', attributes: ['id', 'nom'] },
            { model: Department, as: 'department', attributes: ['id', 'name'] }
          ]
        },
        { model: Room, as: 'proposedRoom', attributes: ['id', 'nom', 'capacite'] },
        {
          model: User,
          as: 'proposer',
          attributes: ['id', 'nom', 'prenom']
        }
      ],
      order: [['createdAt', 'DESC']]
    });

    res.json(alternatives);
  } catch (error) {
    console.error('❌ Erreur lors de la récupération des propositions alternatives:', error);
    res.status(500).json(withDevelopmentDetails({ error: 'Erreur serveur' }, error));
  }
});

// POST /api/alternatives/:id/accept - Accepter une proposition alternative
router.post('/:id/accept', authenticateToken, validators.validateId, validators.validateEmptyAction, async (req, res) => {
  let transaction;
  try {
    transaction = await sequelize.transaction(BOOKING_TRANSACTION);
    const alternativeId = parseInt(req.params.id);

    // Récupérer la proposition avec les détails
    const alternative = await ProposedAlternative.findByPk(alternativeId, {
      include: [
        {
          model: Reservation,
          as: 'originalReservation'
        },
        {
          model: Room,
          as: 'proposedRoom'
        },
        {
          model: User,
          as: 'proposer',
          attributes: ['id', 'prenom', 'nom', 'email', 'role']
        }
      ],
      transaction,
      lock: transaction.LOCK.UPDATE
    });

    if (!alternative?.originalReservation) {
      await transaction.rollback();
      return res.status(404).json({ message: 'Proposition non trouvée' });
    }

    // Vérifier que l'utilisateur est bien le propriétaire de la réservation originale
    if (alternative.originalReservation.user_id !== req.user.id) {
      await transaction.rollback();
      return res.status(403).json({ message: 'Non autorisé à accepter cette proposition' });
    }

    // Vérifier que la proposition est toujours en attente
    if (alternative.status !== 'pending') {
      await transaction.rollback();
      return res.status(400).json({ message: 'Cette proposition a déjà été traitée' });
    }

    const bookingSettings = await Setting.findOne({ transaction });
    validateBookingWindow({
      startDateTime: new Date(alternative.proposed_date_debut),
      endDateTime: new Date(alternative.proposed_date_fin),
      settings: bookingSettings
    });

    await lockBookableRoom({
      Room,
      roomId: alternative.proposed_room_id,
      transaction,
      participants: alternative.originalReservation.nombre_participants ?? 1
    });

    const conflict = await findReservationConflict({
      Reservation,
      roomId: alternative.proposed_room_id,
      startDateTime: alternative.proposed_date_debut,
      endDateTime: alternative.proposed_date_fin,
      transaction
    });
    if (conflict) {
      throw new ReservationIntegrityError(
        'Le créneau proposé vient d’être réservé. Veuillez demander une autre proposition.',
        409
      );
    }

    // Créer une nouvelle réservation avec la salle alternative
    const newReservation = await Reservation.create({
      user_id: req.user.id,
      room_id: alternative.proposed_room_id,
      date_debut: alternative.proposed_date_debut,
      date_fin: alternative.proposed_date_fin,
      statut: 'validee', // Directement validée car c'est une proposition administrative
      motif: alternative.originalReservation.motif || 'Réservation alternative acceptée',
      nombre_participants: alternative.originalReservation.nombre_participants,
      department_id: alternative.originalReservation.department_id
    }, { transaction });

    // Mettre à jour le statut de la proposition
    alternative.status = 'accepted';
    alternative.responded_at = new Date();
    await alternative.save({ transaction });

    // Charger l'utilisateur complet pour les notifications
    const currentUser = await User.findByPk(req.user.id, { transaction });

    // Créer des notifications
    // 1. Pour l'utilisateur
    await Notification.create({
      user_id: req.user.id,
      type: 'alternative_accepted',
      titre: 'Alternative acceptée',
      message: `Votre nouvelle réservation a été créée automatiquement. Salle: ${alternative.proposedRoom.nom}, Date: ${new Date(alternative.proposed_date_debut).toLocaleDateString('fr-FR')}`,
      reservation_id: newReservation.id,
      lu: false
    }, { transaction });

    // 2. Pour l'admin qui a proposé l'alternative
    if (alternative.proposed_by && alternative.proposer) {
      await Notification.create({
        user_id: alternative.proposed_by,
        type: 'alternative_accepted',
        titre: 'Proposition alternative acceptée',
        message: `${currentUser.prenom} ${currentUser.nom} a accepté votre proposition alternative pour la salle ${alternative.proposedRoom.nom}`,
        reservation_id: newReservation.id,
        lu: false
      }, { transaction });

      const managers = await User.findAll({
        where: { role: ['admin', 'responsable'], actif: true }, attributes: ['id'], transaction
      });
      await enqueue(transaction, newReservation, 'accepted', [alternative.proposer, ...managers]);
    }
    await transaction.commit();

    res.json({
      message: 'Proposition acceptée avec succès',
      newReservation
    });
  } catch (error) {
    if (transaction && !transaction.finished) await transaction.rollback();
    console.error('Erreur lors de l\'acceptation de la proposition:', error);
    res.status(error instanceof ReservationIntegrityError ? error.statusCode : 500).json({
      error: error instanceof ReservationIntegrityError ? error.message : 'Erreur serveur'
    });
  }
});

// POST /api/alternatives/:id/reject - Refuser une proposition alternative
router.post('/:id/reject', authenticateToken, validators.validateId, validators.validateEmptyAction, async (req, res) => {
  try {
    // Le refus et l’acceptation verrouillent la même ligne avant de lire le statut.
    const result = await sequelize.transaction(async transaction => {
      const alternative = await ProposedAlternative.findByPk(req.params.id, {
        include: [{ model: Reservation, as: 'originalReservation', attributes: ['user_id'] }],
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (!alternative?.originalReservation) return { status: 404, message: 'Proposition non trouvée' };
      if (alternative.originalReservation.user_id !== req.user.id) return { status: 403, message: 'Non autorisé à refuser cette proposition' };
      if (alternative.status !== 'pending') return { status: 400, message: 'Cette proposition a déjà été traitée' };
      alternative.status = 'rejected';
      alternative.responded_at = new Date();
      await alternative.save({ transaction });

      if (alternative.proposed_by) {
        await Notification.create({
          user_id: alternative.proposed_by,
          type: 'alternative_rejected',
          titre: 'Proposition alternative refusée',
          message: `${req.user.prenom} ${req.user.nom} a refusé votre proposition alternative`,
          lu: false
        }, { transaction });
      }
      return { status: 200, message: 'Proposition refusée' };
    });
    return res.status(result.status).json({ message: result.message });
  } catch (error) {
    console.error('Erreur lors du refus de la proposition:', error);
    res.status(500).json(withDevelopmentDetails({ error: 'Erreur serveur' }, error));
  }
});

// GET /api/alternatives/available-rooms - Récupérer les salles disponibles pour une date/heure donnée
router.get('/available-rooms', authenticateToken, validators.validateAlternativeAvailabilityQuery, async (req, res) => {
  try {
    const { date, startTime, endTime, excludeReservationId } = req.query;

    if (!date || !startTime || !endTime) {
      return res.status(400).json({ error: 'Date, heure de début et heure de fin sont obligatoires' });
    }

    const dateDebut = parseLomeDateTime(date, startTime);
    const dateFin = parseLomeDateTime(date, endTime);
    if (dateFin <= dateDebut) return res.status(400).json({ error: "Créneau invalide" });

    const allRooms = await Room.findAll({ where: { statut: 'disponible' } });
    // Deux réunions consécutives peuvent partager la même heure de fin et de début.
    const { Op } = require('sequelize');
    const conflictingReservations = await Reservation.findAll({
      where: {
        ...(excludeReservationId && { id: { [Op.ne]: excludeReservationId } }),
        statut: { [Op.in]: BLOCKING_RESERVATION_STATUSES },
        date_debut: { [Op.lt]: dateFin },
        date_fin: { [Op.gt]: dateDebut }
      },
      attributes: ['room_id']
    });

    // Extraire les IDs de salles occupées
    const occupiedRoomIds = conflictingReservations.map(r => r.room_id);

    // Filtrer les salles disponibles
    const availableRooms = allRooms.filter(room => !occupiedRoomIds.includes(room.id));

    res.json(availableRooms);
  } catch (error) {
    if (error instanceof ReservationIntegrityError) return res.status(error.statusCode).json({ error: error.message });
    console.error('Erreur lors de la récupération des salles disponibles:', error);
    res.status(500).json(withDevelopmentDetails({ error: 'Erreur serveur' }, error));
  }
});

module.exports = router;
