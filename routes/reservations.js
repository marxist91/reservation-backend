const express = require("express");
const router = express.Router();

const { Reservation, User, Room, Notification, History, Department, Setting, ProposedAlternative, sequelize } = require("../models");
const { Op } = require("sequelize");
const { startsDuring, weekDates, dayKey, timeKey, readSlots } = require('../utils/bookingRange');
const authMiddleware = require("../middlewares/authMiddleware");
const verifyRole = require("../middlewares/verifyRole");
const verifyMinimumRole = require("../middlewares/verifyMinimumRole");
const {ROLES_RESERVATION_VALIDATION} = require("../constants/permissions");
const { ROLES_ROOM_VIEW,ROLES_RESERVATION_VIEW , } = require("../constants/permissions");
const { enqueue, queueDecision } = require('../services/bookingEmails');
const logger = require('../helpers/logger');
const { withDevelopmentDetails } = require('../utils/publicError');
const { validators } = require('../middleware/validation');
const sendNotification = require("../utils/sendNotification");
const safeResponse = require("../utils/safeResponse");
const { bookingReceipt, replay } = require('../utils/bookingReceipt');
const { trackWrite, unavailable, isDatabaseOutage } = require('../services/continuity');
const {
  ReservationIntegrityError,
  parseLomeDateTime,
  validateBookingWindow,
  BOOKING_TRANSACTION,
  lockBookableRoom,
  findReservationConflict,
  resolveDepartmentId
} = require("../utils/reservationIntegrity");
const {
  ReservationTransitionError,
  assertReservationTransition
} = require("../utils/reservationStatus");

const RESERVATION_EDITABLE_FIELDS = [
  "motif",
  "nombre_participants",
  "equipements_supplementaires",
  "department_id",
  "commentaire_admin"
];

const pickFields = (source, fields) => Object.fromEntries(
  fields.filter((field) => source?.[field] !== undefined).map((field) => [field, source[field]])
);

// Calendrier public : uniquement les réservations validées.
router.get("/all-public", validators.validateReservationListQuery, async (req, res) => {
  const { date, room_id } = req.query;

  const filtre = {
    statut: "validee"
  };
  
  if (date) filtre.date_debut = startsDuring(date);
  if (room_id) filtre.room_id = room_id;

  try {
    const reservations = await Reservation.findAll({
      where: filtre,
      attributes: ['id', 'room_id', 'date_debut', 'date_fin', 'statut', 'motif', 'group_id'],
      include: [
        { model: Room, as: "salle", attributes: ["id", "nom", "statut"] },
        { model: Department, as: "department", attributes: ["name"], required: false }
      ],
      order: [["date_debut", "ASC"], ["id", "ASC"]],
      raw: true,
      nest: true
    });

    const data = reservations.map(r => ({
      id: r.id,
      room_id: r.room_id,
      date: dayKey(r.date_debut),
      date_debut: r.date_debut,
      date_fin: r.date_fin,
      heure_debut: timeKey(r.date_debut),
      heure_fin: timeKey(r.date_fin),
      statut: r.statut,
      motif: r.motif,
      group_id: r.group_id,
      salle: r.salle?.id == null ? null : r.salle,
      department: r.department?.name == null ? null : r.department
    }));

    return res.json({ data });
  } catch (error) {
    console.error("Erreur GET /api/reservations/all-public :", error);
    return res.status(500).json(withDevelopmentDetails({ error: "Erreur serveur" }, error));
  }
});

/**
 * @swagger
 * /api/reservations/occupation:
 *   get:
 *     summary: Récupère les statistiques d'occupation des salles
 *     tags: [Reservations]
 *     security:
 *       - bearerAuth: []
 *     x-rbac:
 *       roles: ["admin", "responsable_salle", "chef_service"]
 *       action: "VIEW_ROOM_OCCUPATION"
 *     parameters:
 *       - in: query
 *         name: date
 *         schema:
 *           type: string
 *           format: date
 *         description: Date pour les statistiques (YYYY-MM-DD)
 *       - in: query
 *         name: statut
 *         schema:
 *           type: string
 *           enum: [validée, en_attente, annulée]
 *         description: Filtrer par statut de réservation
 *     responses:
 *       200:
 *         description: Statistiques d'occupation
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   id:
 *                     type: integer
 *                   nom:
 *                     type: string
 *                   capacite:
 *                     type: integer
 *                   taux_occupation:
 *                     type: string
 *       400:
 *         description: Statut invalide
 *       401:
 *         description: Authentification requise
 *       403:
 *         description: Permissions insuffisantes
 */
// Conserver le calcul historique sur les repères horaires entiers de 07 h à 19 h.
const markers = Array.from({ length: 13 }, (_, i) => String(i + 7).padStart(2, '0') + ':00');
const occupancyRate = (count, rooms = 1) => Math.round(100 * count / (rooms * markers.length)) + '%';

async function occupancyByRoom(date, days, statut) {
  const rows = await readSlots(Reservation, date, days, statut);
  const totals = new Map();
  for (const row of rows) {
    const start = markers.indexOf(timeKey(row.date_debut));
    const end = markers.indexOf(timeKey(row.date_fin));
    if (start === -1 || end === -1) continue;
    const key = row.room_id + '/' + dayKey(row.date_debut);
    totals.set(key, (totals.get(key) || 0) + end - start);
  }
  return (roomId, day) => totals.get(roomId + '/' + day) || 0;
}

router.get("/occupation", authMiddleware, verifyRole(ROLES_ROOM_VIEW), validators.validateDateStatusQuery, async (req, res) => {
  const { date, statut } = req.query;
  const dateCible = date || new Date().toISOString().slice(0, 10);

  try {
    const rooms = await Room.findAll({ attributes: ['id', 'nom', 'capacite'], raw: true });
    const occupied = await occupancyByRoom(dateCible, 1, statut);
    return res.json(rooms.map(room => {
      const count = occupied(room.id, dateCible);
      return {
        id: room.id, nom: room.nom, capacite: room.capacite, date: dateCible,
        statut: statut || 'tous', creneaux_disponibles: markers.length,
        creneaux_occupés: count, taux_occupation: occupancyRate(count)
      };
    }));
  } catch (error) {
    console.error("Erreur GET /api/reservations/occupation :", error);
    return res.status(500).json({ error: "Erreur serveur" });
  }
});

/**
 * @swagger
 * /api/reservations/validate/{id}:
 *   put:
 *     summary: Valide une réservation
 *     tags: [Reservations]
 *     security:
 *       - bearerAuth: []
 *     x-rbac:
 *       roles: ["admin", "responsable_salle", "chef_service"]
 *       action: "VALIDATE_RESERVATION"
 *       resource: "reservation"
 *     x-audit:
 *       action: "VALIDATE_RESERVATION"
 *       type: "Reservation"
 *       sensitivity: "medium"
 *       requires_snapshot: true
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: ID de la réservation à valider
 *     responses:
 *       200:
 *         description: Réservation validée avec succès
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 updated:
 *                   $ref: '#/components/schemas/Reservation'
 *       404:
 *         description: Réservation introuvable
 *       401:
 *         description: Authentification requise
 *       403:
 *         description: Permissions insuffisantes
 *       500:
 *         description: Erreur serveur
 */
router.put( "/validate/:id", authMiddleware, verifyRole(ROLES_RESERVATION_VALIDATION), validators.validateId, validators.validateReservationDecision, async (req, res) => {
    const { id } = req.params;
    const { action, rejection_reason, proposed_alternative } = req.body; // 'valider' ou 'refuser', avec option d'alternative

    if (!['valider', 'refuser'].includes(action)) {
      return res.status(400).json({ error: "Action invalide : utilisez 'valider' ou 'refuser'" });
    }
    if (action === 'refuser' && (!rejection_reason || rejection_reason.trim() === '')) {
      return res.status(400).json({ error: "Le motif du refus est obligatoire" });
    }

    const targetStatus = action === 'refuser' ? 'rejetee' : 'validee';
    const hasAlternative = Boolean(
      proposed_alternative &&
      proposed_alternative.proposed_room_id &&
      proposed_alternative.proposed_date_debut &&
      proposed_alternative.proposed_date_fin
    );
    if (proposed_alternative && !hasAlternative) {
      return res.status(400).json({ error: "La proposition alternative est incomplète" });
    }

    let transaction;

    try {
      // Même ordre que la création : salle d'abord, réservation ensuite.
      // La lecture initiale ne prend aucun verrou et sera revérifiée plus bas.
      const target = await Reservation.findByPk(id, { attributes: ['id', 'room_id'] });
      if (!target) return res.status(404).json({ error: 'Réservation introuvable' });
      transaction = await sequelize.transaction(BOOKING_TRANSACTION);
      // Pour deux propositions croisées, toujours verrouiller les salles dans le même ordre.
      const roomIds = new Set([target.room_id]);
      if (action === 'refuser' && hasAlternative) roomIds.add(proposed_alternative.proposed_room_id);
      let alternativeRoom;
      for (const roomId of [...roomIds].sort((a, b) => a - b)) {
        if (hasAlternative && action === 'refuser' && roomId === proposed_alternative.proposed_room_id) {
          alternativeRoom = await lockBookableRoom({ Room, roomId, transaction });
        } else {
          const room = await Room.findByPk(roomId, { transaction, lock: transaction.LOCK.UPDATE });
          if (!room) throw new ReservationIntegrityError('Salle introuvable', 404);
        }
      }
      // Récupérer la réservation avec les relations pour les notifications
      const reservation = await Reservation.findByPk(id, {
        include: [
          { 
            model: User, 
            as: "utilisateur", 
            attributes: ["id", "nom", "prenom", "email"] 
          },
          { 
            model: Room, 
            as: "salle", 
            attributes: ["id", "nom"] 
          }
        ],
        transaction,
        lock: transaction.LOCK.UPDATE
      });

      if (!reservation) {
        await transaction.rollback();
        return res.status(404).json({ error: "🚫 Réservation introuvable" });
      }

      if (reservation.room_id !== target.room_id) {
        throw new ReservationIntegrityError('La salle a changé pendant la décision. Veuillez réessayer.', 409);
      }

      const previousStatus = reservation.statut;
      const decisionDate = new Date();
      assertReservationTransition(previousStatus, targetStatus);

      if (action === 'refuser') {
        reservation.statut = "rejetee";
        reservation.rejection_reason = rejection_reason.trim();

        if (hasAlternative) {
          const proposedStart = new Date(proposed_alternative.proposed_date_debut);
          const proposedEnd = new Date(proposed_alternative.proposed_date_fin);
          if (Number.isNaN(proposedStart.getTime()) || Number.isNaN(proposedEnd.getTime()) || proposedEnd <= proposedStart) {
            await transaction.rollback();
            return res.status(400).json({ error: "Le créneau alternatif est invalide" });
          }

          validateBookingWindow({
            startDateTime: proposedStart, endDateTime: proposedEnd,
            settings: await Setting.findOne({ transaction })
          });
          if (reservation.nombre_participants > alternativeRoom.capacite) {
            throw new ReservationIntegrityError('Capacité insuffisante pour cette proposition.');
          }
          if (reservation.room_id === proposed_alternative.proposed_room_id &&
              +proposedStart === +reservation.date_debut && +proposedEnd === +reservation.date_fin) {
            throw new ReservationIntegrityError('Choisissez une autre salle ou un autre créneau.');
          }
          const occupied = await findReservationConflict({
            Reservation, roomId: proposed_alternative.proposed_room_id,
            startDateTime: proposedStart, endDateTime: proposedEnd, transaction,
            excludeId: reservation.id
          });
          if (occupied) throw new ReservationIntegrityError('Ce créneau alternatif est déjà occupé.', 409);

          await ProposedAlternative.create({
            original_reservation_id: reservation.id,
            proposed_room_id: proposed_alternative.proposed_room_id,
            proposed_date_debut: proposedStart,
            proposed_date_fin: proposedEnd,
            motif: proposed_alternative.motif || 'Salle alternative proposée',
            proposed_by: req.user.id,
            status: 'pending'
          }, { transaction });
        }

        await reservation.save({ transaction });
        await History.create({
          user_id: req.user.id,
          type: 'REFUS',
          action: 'Refus de réservation',
          description: `La réservation a été refusée par ${req.user.nom || 'un responsable'}. Motif: ${rejection_reason.trim()}`,
          reservation_id: reservation.id,
          details: {
            ancien_statut: previousStatus,
            nouveau_statut: 'rejetee',
            motif_refus: rejection_reason.trim(),
            alternative_proposee: hasAlternative,
            decideur_id: req.user.id,
            decide_le: decisionDate.toISOString()
          }
        }, { transaction });

        await History.create({
          user_id: reservation.user_id,
          type: 'REFUS',
          action: 'Refus reçu',
          description: `Votre réservation a été refusée par ${req.user.nom || 'un responsable'}. Motif: ${rejection_reason.trim()}`,
          reservation_id: reservation.id,
          details: {
            ancien_statut: previousStatus,
            nouveau_statut: 'rejetee',
            motif_refus: rejection_reason.trim(),
            decideur_id: req.user.id,
            decideur_nom: req.user.nom,
            decide_le: decisionDate.toISOString()
          }
        }, { transaction });

        await Notification.create({
          user_id: reservation.user_id,
          type: hasAlternative ? 'alternative_proposed' : 'reservation_rejected',
          titre: hasAlternative ? 'Proposition de salle alternative' : 'Réservation refusée',
          message: hasAlternative
            ? 'Votre réservation a été refusée. Une salle alternative vous a été proposée.'
            : `Votre réservation pour la salle "${reservation.salle?.nom || 'N/A'}" a été refusée. Motif: ${rejection_reason.trim()}`,
          reservation_id: reservation.id,
          lu: false
        }, { transaction });

        if (!hasAlternative) await queueDecision(transaction, reservation, 'rejected');
        await transaction.commit();

        res.json({ 
          success: true, 
          updated: reservation,
          alternative_proposed: hasAlternative,
          message: hasAlternative ? "Réservation refusée avec proposition alternative" : "Réservation refusée avec succès"
        });

        return;
      } else {
        // Lecture courante sous verrou : ne pas réutiliser un ancien snapshot
        // MySQL après l'attente d'une validation concurrente.
        const conflict = await Reservation.findOne({
          where: {
            id: { [Op.ne]: reservation.id },
            room_id: reservation.room_id,
            statut: 'validee',
            date_debut: { [Op.lt]: reservation.date_fin },
            date_fin: { [Op.gt]: reservation.date_debut }
          },
          transaction,
          lock: transaction.LOCK.UPDATE
        });
        if (conflict) {
          throw new ReservationIntegrityError('Cette salle possède déjà une réservation validée sur ce créneau.', 409);
        }
        reservation.statut = "validee";
        reservation.rejection_reason = null;
        reservation.validee_par = req.user.id;
        reservation.validee_le = decisionDate;
        await reservation.save({ transaction });

        await History.create({
          user_id: req.user.id,
          type: 'VALIDATION',
          action: 'Validation de réservation',
          description: `La réservation a été validée par ${req.user.nom || 'un responsable'}.`,
          reservation_id: reservation.id,
          details: {
            ancien_statut: previousStatus,
            nouveau_statut: 'validee',
            decideur_id: req.user.id,
            decide_le: decisionDate.toISOString()
          }
        }, { transaction });

        await History.create({
          user_id: reservation.user_id,
          type: 'VALIDATION',
          action: 'Validation reçue',
          description: `Votre réservation a été validée par ${req.user.nom || 'un responsable'}.`,
          reservation_id: reservation.id,
          details: {
            ancien_statut: previousStatus,
            nouveau_statut: 'validee',
            validateur_id: req.user.id,
            validateur_nom: req.user.nom,
            decide_le: decisionDate.toISOString()
          }
        }, { transaction });

        await Notification.create({
          user_id: reservation.user_id,
          type: 'reservation_validated',
          titre: 'Réservation validée',
          message: `Votre réservation pour la salle "${reservation.salle?.nom || 'N/A'}" a été validée.`,
          reservation_id: reservation.id,
          lu: false
        }, { transaction });

        await queueDecision(transaction, reservation, 'validated');
        await transaction.commit();

        res.json({ 
          success: true, 
          updated: reservation,
          message: "Réservation validée avec succès"
        });

        return;
      }
    } catch (error) {
      if (transaction && !transaction.finished) {
        await transaction.rollback();
      }
      if (isDatabaseOutage(error)) return unavailable(res);
      if (error instanceof ReservationTransitionError) {
        return res.status(error.statusCode).json({
          error: error.message,
          current_status: error.currentStatus,
          target_status: error.targetStatus
        });
      }
      if (error instanceof ReservationIntegrityError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error("⚠️ Erreur PUT /reservations/validate/:id :", error);
      return res.status(500).json({ error: "Erreur serveur" });
    }
  }
);

/**
 * @swagger
 * /api/reservations/occupation/roles:
 *   get:
 *     summary: Statistiques d'occupation par rôle de responsable
 *     tags: [Reservations]
 *     security:
 *       - bearerAuth: []
 *     x-rbac:
 *       roles: ["admin", "responsable_salle", "chef_service"]
 *       action: "VIEW_ROOM_OCCUPATION_BY_ROLE"
 *     parameters:
 *       - in: query
 *         name: date
 *         schema:
 *           type: string
 *           format: date
 *       - in: query
 *         name: statut
 *         schema:
 *           type: string
 *           enum: [validée, en_attente, annulée]
 *     responses:
 *       200:
 *         description: Statistiques par rôle
 */
router.get("/occupation/roles", authMiddleware, verifyRole(ROLES_ROOM_VIEW), validators.validateDateStatusQuery, async (req, res) => {
  const { date, statut } = req.query;
  const dateCible = date || new Date().toISOString().slice(0, 10);

  try {
    const rooms = await Room.findAll({
      attributes: ['id', 'capacite'],
      include: { model: User, as: 'responsable', attributes: ['role'] }
    });
    const occupied = await occupancyByRoom(dateCible, 1, statut);
    const statsParRole = {};
    for (const room of rooms) {
      const role = room.responsable?.role;
      if (!role) continue;
      if (!statsParRole[role]) {
        statsParRole[role] = {
          rôle: role,
          salles: 0,
          capacité_totale: 0,
          occupation_creneaux: 0
        };
      }

      statsParRole[role].salles += 1;
      statsParRole[role].capacité_totale += room.capacite ?? 0;
      statsParRole[role].occupation_creneaux += occupied(room.id, dateCible);
    }

    // Calcul des taux
    for (const role in statsParRole) {
      const { salles, occupation_creneaux } = statsParRole[role];
      statsParRole[role].taux_occupation_moyen = occupancyRate(occupation_creneaux, salles);
    }

    return res.json(Object.values(statsParRole));
  } catch (error) {
    console.error("Erreur GET /api/reservations/occupation/roles :", error);
    return res.status(500).json({ error: "Erreur serveur" });
  }
});

/**
 * @swagger
 * /api/reservations/occupation/semaine:
 *   get:
 *     summary: Historique d'occupation sur 7 jours
 *     tags: [Reservations]
 *     security:
 *       - bearerAuth: []
 *     x-rbac:
 *       roles: ["admin", "responsable_salle", "chef_service"]
 *       action: "VIEW_WEEKLY_OCCUPATION"
 *     parameters:
 *       - in: query
 *         name: statut
 *         schema:
 *           type: string
 *           enum: [validée, en_attente, annulée]
 *     responses:
 *       200:
 *         description: Statistiques hebdomadaires
 */
router.get("/occupation/semaine", authMiddleware, verifyRole(ROLES_ROOM_VIEW), validators.validateDateStatusQuery, async (req, res) => {
  const { statut } = req.query;
  const dates = weekDates();
  try {
    const rooms = await Room.findAll({ attributes: ['id', 'nom', 'capacite'], raw: true });
    const occupied = await occupancyByRoom(dates[0], dates.length, statut);
    return res.json(rooms.map(room => ({
      id: room.id, nom: room.nom, capacite: room.capacite,
      semaine: dates.map(date => {
        const count = occupied(room.id, date);
        return { date, creneaux_occupés: count, taux_occupation: occupancyRate(count) };
      })
    })));
  } catch (error) {
    console.error("Erreur GET /api/reservations/occupation/semaine :", error);
    return res.status(500).json({ error: "Erreur serveur" });
  }
});

// GET /api/reservations : vue filtrée et pagination
// Statuts UX et classe CSS
const BADGES_STATUT = {
  validee: { emoji: "Validée", css: "row-validee" },
  en_attente: { emoji: "En attente", css: "row-attente" },
  annulee: { emoji: "Annulée", css: "row-annulee" },
  rejetee: { emoji: "Refusée", css: "row-rejetee" },
  terminee: { emoji: "Terminée", css: "row-terminee" }
};

// Libellés par rôle
const ICONES_ROLE = {
  admin: "Administrateur",
  responsable: "Responsable",
  user: "Utilisateur",
  responsable_salle: "Responsable",
  utilisateur: "Utilisateur",
  chef_service: "Chef de service"
};

// Badge du moment de la journée
const badgeCreneau = (h) => {
  if (h >= "06:00" && h <= "12:00") return "Matin";
  if (h >= "12:01" && h <= "18:00") return "Après-midi";
  if (h >= "18:01") return "Soir";
  return "Inconnu";
};

// Durée humaine
const calculerDurée = (debut, fin) => {
  if (!debut || !fin) return "N/A";
  
  // Si ce sont des strings de temps (HH:MM ou HH:MM:SS)
  if (typeof debut === 'string' && debut.includes(':')) {
    const [h1, m1] = debut.split(":").map(Number);
    const [h2, m2] = fin.split(":").map(Number);
    const minutes = (h2 * 60 + m2) - (h1 * 60 + m1);
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return `${h > 0 ? `${h}h` : ""}${m > 0 ? `${m}min` : ""}` || "0min";
  }
  
  // Si ce sont des objets Date
  const d1 = new Date(debut);
  const d2 = new Date(fin);
  const diffMs = d2 - d1;
  const minutes = Math.floor(diffMs / (1000 * 60));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h > 0 ? `${h}h` : ""}${m > 0 ? `${m}min` : ""}` || "0min";
};

// L’espace personnel reste limité au compte connecté, y compris pour les gestionnaires.
router.get('/mine', authMiddleware, verifyRole(ROLES_RESERVATION_VIEW), async (req, res) => {
  try {
    const rows = await Reservation.findAll({
      where: { user_id: req.user.id },
      attributes: ['id', 'user_id', 'room_id', 'date_debut', 'date_fin', 'date', 'heure_debut',
        'heure_fin', 'motif', 'statut', 'nombre_participants', 'rejection_reason', 'group_id', 'createdAt', 'updatedAt'],
      include: [
        { model: Room, as: 'salle', attributes: ['id', 'nom'] },
        { model: Department, as: 'department', attributes: ['id', 'name'] }
      ],
      order: [['date_debut', 'ASC'], ['id', 'ASC']]
    });
    return res.json(rows);
  } catch (error) {
    logger.error('Lecture des réservations personnelles impossible', { error });
    return res.status(500).json({ error: 'Impossible de charger vos réservations.' });
  }
});

/**
 * @swagger
 * /api/reservations/all:
 *   get:
 *     summary: Liste toutes les réservations avec filtrage
 *     tags: [Reservations]
 *     security:
 *       - bearerAuth: []
 *     x-rbac:
 *       roles: ["admin", "responsable_salle", "chef_service", "utilisateur"]
 *       action: "VIEW_RESERVATIONS"
 *     parameters:
 *       - in: query
 *         name: date
 *         schema:
 *           type: string
 *           format: date
 *       - in: query
 *         name: room_id
 *         schema:
 *           type: integer
 *       - in: query
 *         name: statut
 *         schema:
 *           type: string
 *           enum: [validée, en_attente, annulée]
 *     responses:
 *       200:
 *         description: Liste des réservations
 */
router.get("/all", authMiddleware, verifyRole(ROLES_RESERVATION_VIEW), validators.validateReservationListQuery, async (req, res) => {
  const { date, room_id, statut } = req.query;
  // Le calendrier du demandeur suit la visibilité publique. /mine garde tous ses statuts.
  const globalView = ROLES_RESERVATION_VALIDATION.includes(req.user.role);
  if (!globalView && statut && statut !== 'validee') return res.json([]);
  const filtre = globalView ? {} : { statut: 'validee' };
  if (date) filtre.date_debut = startsDuring(date);
  if (room_id) filtre.room_id = room_id;
  if (statut) filtre.statut = statut;

  try {
    const reservations = await Reservation.findAll({
      where: filtre,
      attributes: ['id', 'room_id', 'user_id', 'date_debut', 'date_fin', 'statut', 'motif', 'group_id',
        'nombre_participants', 'rejection_reason', 'createdAt', 'updatedAt'],
      include: [
        { model: Room, as: "salle", attributes: ["id", "nom"] },
        { model: User, as: "utilisateur", attributes: globalView ? ["id", "nom", "prenom", "email", "role"] : ["nom", "prenom"] },
        { model: Department, as: 'department', attributes: ['id', 'name'] }
      ],
      order: [["date_debut", "ASC"]]
    });

    const enrichies = reservations.map(r => {
      const statObj = BADGES_STATUT[r.statut] || { emoji: `❌ ${r.statut}`, css: "row-inconnu" };
      const role = r.utilisateur?.role;
      const icone_role = ICONES_ROLE[role] ?? `👤 ${role || "inconnu"}`;
      return {
        id: r.id,
        user_id: r.user_id,
        room_id: r.room_id,
        date: r.date,
        date_debut: r.date_debut,
        date_fin: r.date_fin,
        nombre_participants: r.nombre_participants,
        heure_debut: r.heure_debut,
        heure_fin: r.heure_fin,
        statut: r.statut,
        motif: r.motif,
        rejection_reason: r.rejection_reason,
        group_id: r.group_id,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        badge_statut: statObj.emoji,
        html_row_class: statObj.css,
        badge_creneau: badgeCreneau(r.heure_debut),
        durée_humaine: calculerDurée(r.heure_debut, r.heure_fin),
        résumé: `${r.utilisateur?.nom} a réservé ${r.salle?.nom} le ${r.date} à ${r.heure_debut}`,
        icone_role,
        salle: r.salle,
        utilisateur: r.utilisateur
        ,
        department: r.department ? ({ id: r.department.id, name: r.department.name }) : null
      };
    });

    return safeResponse(res, enrichies, 200, { 
      endpoint: "/api/reservations/list", 
      userId: req.user?.id
    });

  } catch (error) {
    console.error("Erreur GET /api/reservations/list :", error);
    return safeResponse(res, { error: "Erreur serveur" }, 500, {
      endpoint: "/api/reservations/list",
      userId: req.user?.id
    });
  }
});

/**
 * @swagger
 * /api/reservations/create:
 *   post:
 *     summary: Crée une nouvelle réservation
 *     tags: [Reservations]
 *     security:
 *       - bearerAuth: []
 *     x-rbac:
 *       roles: ["admin", "responsable_salle", "chef_service", "utilisateur"]
 *       action: "CREATE_RESERVATION"
 *       resource: "reservation"
 *     x-audit:
 *       action: "CREATE_RESERVATION"
 *       type: "Reservation"
 *       sensitivity: "medium"
 *       requires_snapshot: false
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - room_id
 *               - date
 *               - heure_debut
 *               - heure_fin
 *             properties:
 *               room_id:
 *                 type: integer
 *               date:
 *                 type: string
 *                 format: date
 *               heure_debut:
 *                 type: string
 *                 format: time
 *               heure_fin:
 *                 type: string
 *                 format: time
 *               equipements_attribues:
 *                 type: array
 *                 items:
 *                   type: string
 *     responses:
 *       201:
 *         description: Réservation créée avec succès
 *       400:
 *         description: Paramètres invalides
 *       409:
 *         description: Conflit - salle déjà réservée
 */
router.post("/create", authMiddleware, verifyMinimumRole("user"), validators.validateCreateReservation, trackWrite(async (req, res) => {
  logger.info('Création de réservation demandée', { userId: req.user.id });
  const { room_id, date, heure_debut, heure_fin, equipements_attribues, equipements_supplementaires, motif, description, nombre_participants, departement, department_id } = req.body;
  const user_id = req.user.id;

  try {
    if (!room_id || !date || !heure_debut || !heure_fin) {
      console.log("Paramètres manquants");
      return res.status(400).json({ error: "Paramètres requis manquants" });
    }

    // Les valeurs sont interprétées explicitement dans le fuseau de Lomé (UTC+0).
    const startDateTime = parseLomeDateTime(date, heure_debut);
    const endDateTime = parseLomeDateTime(date, heure_fin);

    if (endDateTime <= startDateTime) {
      console.log("Créneau invalide");
      return res.status(400).json({
        error: "Créneau invalide : l'heure de fin doit être après l'heure de début"
      });
    }

    // Vérification de la durée minimale (30 min)
    const durationMinutes = (endDateTime - startDateTime) / (1000 * 60);
    if (durationMinutes < 30) {
      console.log("Durée trop courte");
      return res.status(400).json({
        error: "Durée trop courte : minimum 30 minutes requises"
      });
    }

    const result = await sequelize.transaction(BOOKING_TRANSACTION, async (transaction) => {
      const receipt = await bookingReceipt(req, transaction);
      if (receipt?.ids) return receipt;
      const bookingSettings = await Setting.findOne({ transaction });
      validateBookingWindow({ startDateTime, endDateTime, settings: bookingSettings });

      const room = await lockBookableRoom({
        Room,
        roomId: room_id,
        transaction,
        participants: nombre_participants ?? 1
      });

      const chevauchement = await findReservationConflict({
        Reservation,
        roomId: room_id,
        startDateTime,
        endDateTime,
        transaction
      });

      if (chevauchement) {
        console.log("Chevauchement detecte avec reservation ID:", chevauchement.id);
        const heureDebutExistante = new Date(chevauchement.date_debut).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
        const heureFinExistante = new Date(chevauchement.date_fin).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
        throw new ReservationIntegrityError(
          "Ce creneau est deja reserve de " + heureDebutExistante + " a " + heureFinExistante + ". Veuillez choisir un autre horaire.",
          409,
          {
            id: chevauchement.id,
            date_debut: chevauchement.date_debut,
            date_fin: chevauchement.date_fin,
            statut: chevauchement.statut
          }
        );
      }

      const departmentId = await resolveDepartmentId({
        Department,
        departmentId: department_id,
        departmentName: departement,
        transaction
      });

      console.log("📝 Création de la réservation...");
      const reservation = await Reservation.create({
        user_id,
        room_id,
        date_debut: startDateTime,
        date_fin: endDateTime,
        statut: "en_attente",
        equipements_supplementaires: equipements_attribues || equipements_supplementaires,
        motif: description ? `${motif || "Réunion"}\n\n${description}` : (motif || "Réunion"),
        nombre_participants: nombre_participants ?? 1,
        department_id: departmentId
      }, { transaction });

      console.log("✅ Réservation créée:", reservation.id);

      await History.create({
        user_id,
        type: 'CREATION',
        action: 'Création de réservation',
        description: `La réservation a été créée par ${req.user.nom || 'un utilisateur'}.`,
        reservation_id: reservation.id,
        details: {
          room_id,
          date,
          heure_debut,
          heure_fin,
          motif,
          nombre_participants,
          departmentId
        }
      }, { transaction });

      // Les notifications internes sont durables dès la confirmation HTTP.
      const roles = ['responsable', 'responsable_salle'];
      if (!bookingSettings?.suppress_admin_if_responsable_notified) roles.push('admin');
      const recipients = await User.findAll({
        where: { role: { [Op.in]: roles } }, attributes: ['id', 'email'], transaction
      });
      if (recipients.length) {
        await Notification.bulkCreate(recipients.map(recipient => ({
          user_id: recipient.id, type: 'new_reservation', titre: 'Nouvelle demande de réservation',
          message: `Nouvelle demande de réservation pour la salle ${room.nom || '#' + room_id} le ${date}.`,
          reservation_id: reservation.id, lu: false
        })), { transaction });
      }
      await enqueue(transaction, reservation, 'created', recipients);
      await receipt?.save([reservation.id]);
      return { reservation };
    });

    if (result.ids) return replay(res, result.ids);
    res.status(201).json({ message: "Réservation créée", reservation: result.reservation });
  } catch (error) {
    if (error instanceof ReservationIntegrityError) {
      return res.status(error.statusCode).json({
        error: error.message,
        ...(error.details ? { conflict: error.details } : {})
      });
    }
    if (isDatabaseOutage(error)) return unavailable(res);
    logger.error("Création de réservation impossible", error);
    console.error("Stack:", error.stack);
    return res.status(500).json(withDevelopmentDetails({ error: "Erreur serveur" }, error));
  }
}));

/**
 * @swagger
 * /api/reservations/delete/{id}:
 *   delete:
 *     summary: Supprime une réservation (Admin uniquement)
 *     tags: [Reservations]
 *     security:
 *       - bearerAuth: []
 *     x-rbac:
 *       roles: ["admin"]
 *       action: "DELETE_RESERVATION"
 *       resource: "reservation"
 *     x-audit:
 *       action: "DELETE_RESERVATION"
 *       type: "Reservation"
 *       sensitivity: "high"
 *       requires_snapshot: true
 *       critical: true
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: ID de la réservation à supprimer
 *     responses:
 *       200:
 *         description: Réservation supprimée avec succès
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 deletedId:
 *                   type: integer
 *       404:
 *         description: Réservation introuvable
 *       401:
 *         description: Authentification requise
 *       403:
 *         description: Permissions insuffisantes (Admin requis)
 *       500:
 *         description: Erreur serveur
 */
router.delete( "/delete/:id", authMiddleware, verifyRole("admin"), validators.validateId, async (req, res) => {
    try {
      const { id } = req.params;
      const reservation = await Reservation.findByPk(id);

      if (!reservation) {
        return res.status(404).json({ error: "Réservation introuvable" });
      }

      await reservation.destroy();

      // Créer historique
      try {
        await History.create({
            user_id: req.user.id,
            type: 'SUPPRESSION',
            action: 'Suppression de réservation',
            description: `La réservation #${id} a été supprimée définitivement par l'administrateur.`,
            reservation_id: null, // La réservation n'existe plus
            details: { 
                ancien_id: id,
                salle_id: reservation.room_id,
                date: reservation.date_debut
            }
        });
      } catch (e) {
        console.error("Erreur création historique delete:", e);
      }

      res.json({ success: true, deletedId: id });
    } catch (error) {
      console.error("Erreur DELETE /reservations/delete/:id :", error);
      res.status(500).json({ error: "Erreur serveur" });
    }
  }
);

/**
 * @swagger
 * /api/reservations/assign/{id}:
 *   put:
 *     summary: Assigne un responsable à une réservation (Admin uniquement)
 *     tags: [Reservations]
 *     security:
 *       - bearerAuth: []
 *     x-rbac:
 *       roles: ["admin"]
 *       action: "ASSIGN_RESPONSABLE"
 *       resource: "reservation"
 *     x-audit:
 *       action: "ASSIGN_RESPONSABLE"
 *       type: "Reservation"
 *       sensitivity: "medium"
 *       requires_snapshot: true
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: ID de la réservation
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - responsable_id
 *             properties:
 *               responsable_id:
 *                 type: integer
 *                 description: ID de l'utilisateur à assigner comme responsable
 *     responses:
 *       200:
 *         description: Responsable assigné avec succès
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 updated:
 *                   $ref: '#/components/schemas/Reservation'
 *       404:
 *         description: Réservation introuvable
 *       401:
 *         description: Authentification requise
 *       403:
 *         description: Permissions insuffisantes (Admin requis)
 *       500:
 *         description: Erreur serveur
 */
router.put("/assign/:id", authMiddleware, verifyRole("admin"), validators.validateId, validators.validateAssignResponsible, async (req, res) => {
    const { id } = req.params;
    const { responsable_id } = req.body;

    try {
      const reservation = await Reservation.findByPk(id);
      if (!reservation) {
        return res.status(404).json({ error: "Réservation introuvable" });
      }

      reservation.responsable_id = responsable_id;
      await reservation.save();

      res.json({ success: true, updated: reservation });
    } catch (error) {
      console.error("Erreur PUT /reservations/assign/:id :", error);
      res.status(500).json({ error: "Erreur serveur" });
    }
  }
);

/**
 * @swagger
 * /api/reservations/update/{id}:
 *   put:
 *     summary: Met à jour une réservation et envoie des notifications
 *     tags: [Reservations]
 *     security:
 *       - bearerAuth: []
 *     x-rbac:
 *       roles: ["admin", "responsable_salle", "chef_service"]
 *       action: "UPDATE_RESERVATION"
 *       resource: "reservation"
 *     x-audit:
 *       action: "UPDATE_RESERVATION"
 *       type: "Reservation"
 *       sensitivity: "medium"
 *       requires_snapshot: true
 *       notifications: true
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: ID de la réservation à modifier
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               statut:
 *                 type: string
 *                 enum: [validée, en_attente, annulée]
 *                 description: Nouveau statut de la réservation
 *               date:
 *                 type: string
 *                 format: date
 *               heure_debut:
 *                 type: string
 *                 format: time
 *               heure_fin:
 *                 type: string
 *                 format: time
 *               equipements_attribues:
 *                 type: array
 *                 items:
 *                   type: string
 *     responses:
 *       200:
 *         description: Réservation mise à jour avec succès
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 message:
 *                   type: string
 *                 updated:
 *                   $ref: '#/components/schemas/Reservation'
 *       404:
 *         description: Réservation introuvable
 *       401:
 *         description: Authentification requise
 *       403:
 *         description: Permissions insuffisantes
 *       500:
 *         description: Erreur serveur
 */

// PUT /api/reservations/update/:id - Modification avec notifications (MEDIUM)
router.put("/update/:id", authMiddleware, verifyRole(ROLES_RESERVATION_VALIDATION), validators.validateId, validators.validateUpdateReservation, async (req, res) => {
    const { id } = req.params;
    const requestedFields = Object.keys(req.body || {});

    if (requestedFields.includes("statut")) {
      return res.status(400).json({
        error: "Le statut doit être modifié avec la route de validation dédiée"
      });
    }

    const forbiddenFields = requestedFields.filter(
      (field) => !RESERVATION_EDITABLE_FIELDS.includes(field)
    );
    if (forbiddenFields.length > 0) {
      return res.status(400).json({
        error: "Certains champs ne peuvent pas être modifiés",
        fields: forbiddenFields
      });
    }

    if (requestedFields.length === 0) {
      return res.status(400).json({ error: "Aucune modification autorisée fournie" });
    }

    const statut = undefined;
    const autresChamps = pickFields(req.body, RESERVATION_EDITABLE_FIELDS);

    try {
      // Récupérer la réservation avec les relations
      const reservation = await Reservation.findByPk(id, {
        include: [
          { 
            model: User, 
            as: "utilisateur", 
            attributes: ["id", "nom", "email"] 
          },
          { 
            model: Room, 
            as: "salle", 
            attributes: ["id", "nom"] 
          }
        ]
      });

      if (!reservation) {
        return res.status(404).json({ 
          error: "Réservation introuvable"
        });
      }

      // Capturer l'état avant modification pour l'audit
      req.auditSnapshot = reservation.toJSON();

      // Sauvegarder les valeurs actuelles pour les notifications
      const ancienStatut = reservation.statut;
      const ancienneDate = reservation.date;
      const ancienneHeureDebut = reservation.heure_debut;
      const ancienneHeureFin = reservation.heure_fin;

      // Appliquer les modifications
      reservation.set({ ...autresChamps });
      if (statut) {
        reservation.statut = statut;
      }

      // Validation avant sauvegarde
      await reservation.validate();
      await reservation.save();

      // Préparer les données pour les notifications
      const utilisateur = reservation.utilisateur;
      const salle = reservation.salle;
      const notifications = [];
      let historyAction = "Mise à jour";
      let historyType = "MODIFICATION";

      // Notification pour changement de statut
      if (statut && statut !== ancienStatut) {
        const messageStatut = `Bonjour ${utilisateur.nom},

Votre réservation pour "${salle.nom}" le ${reservation.date} à ${reservation.heure_debut} a été ${statut}.

Statut précédent : ${ancienStatut}
Modifiée le ${new Date().toLocaleString("fr-FR", { timeZone: "Africa/Lome" })}`;

        notifications.push({
          type: 'status_change',
          message: messageStatut,
          subject: 'Mise à jour de votre réservation - Changement de statut'
        });

        // Log spécifique pour les changements de statut
        logger.info('Changement de statut de réservation', {
          reservationId: reservation.id,
          previousStatus: ancienStatut,
          newStatus: statut
        });

        // --- AJOUT: Notification BDD et Historique ---
        let notifType = 'status_change';
        let notifTitre = 'Statut modifié';
        
        if (statut === 'annulee') {
            notifType = 'reservation_cancelled';
            notifTitre = 'Réservation annulée';
            historyType = 'ANNULATION';
            historyAction = 'Annulation de réservation';
        } else if (statut === 'validee') {
            notifType = 'reservation_validated';
            notifTitre = 'Réservation validée';
            historyType = 'VALIDATION';
            historyAction = 'Validation de réservation';
        } else if (statut === 'rejetee') {
            notifType = 'reservation_rejected';
            notifTitre = 'Réservation refusée';
            historyType = 'REFUS';
            historyAction = 'Refus de réservation';
        } else {
             historyAction = `Changement de statut: ${statut}`;
        }

        try {
            await Notification.create({
                user_id: reservation.user_id,
                type: notifType,
                titre: notifTitre,
                message: `Le statut de votre réservation est passé de "${ancienStatut}" à "${statut}".`,
                reservation_id: reservation.id,
                lu: false
            });
        } catch (e) {
            console.error("Erreur création notif BDD update:", e);
        }


      }

      // Notification pour changement de date
      if (autresChamps.date && autresChamps.date !== ancienneDate) {
        const messageDate = `Bonjour ${utilisateur.nom},

La date de votre réservation pour "${salle.nom}" a été modifiée.

Ancienne date : ${ancienneDate}
Nouvelle date : ${autresChamps.date}
Horaire : ${reservation.heure_debut} - ${reservation.heure_fin}
Modifiée le ${new Date().toLocaleString("fr-FR", { timeZone: "Africa/Lome" })}`;

        notifications.push({
          type: 'date_change',
          message: messageDate,
          subject: 'Mise à jour de votre réservation - Changement de date'
        });

        // Notif BDD pour date
        try {
            await Notification.create({
                user_id: reservation.user_id,
                type: 'reservation_modified',
                titre: 'Date modifiée',
                message: `La date de votre réservation a été modifiée de ${ancienneDate} à ${autresChamps.date}.`,
                reservation_id: reservation.id,
                lu: false
            });
        } catch (e) { console.error(e); }
        
        historyAction += `, Date modifiée`;
      }

      // Notification pour changement d'horaire
      if ((autresChamps.heure_debut && autresChamps.heure_debut !== ancienneHeureDebut) ||
          (autresChamps.heure_fin && autresChamps.heure_fin !== ancienneHeureFin)) {
        const messageHoraire = `Bonjour ${utilisateur.nom},

L'horaire de votre réservation pour "${salle.nom}" le ${reservation.date} a été modifié.

Ancien horaire : ${ancienneHeureDebut} - ${ancienneHeureFin}
Nouvel horaire : ${reservation.heure_debut} - ${reservation.heure_fin}
Modifiée le ${new Date().toLocaleString("fr-FR", { timeZone: "Africa/Lome" })}`;

        notifications.push({
          type: 'time_change',
          message: messageHoraire,
          subject: 'Mise à jour de votre réservation - Changement d\'horaire'
        });

         // Notif BDD pour horaire
         try {
            await Notification.create({
                user_id: reservation.user_id,
                type: 'reservation_modified',
                titre: 'Horaire modifié',
                message: `L'horaire de votre réservation a été modifié.`,
                reservation_id: reservation.id,
                lu: false
            });
        } catch (e) { console.error(e); }

        historyAction += `, Horaire modifié`;
      }

      // Création historique GLOBAL pour la modification
      try {
        // Si on a juste changé des champs sans changer le statut, c'est une MODIFICATION
        if (!statut || statut === ancienStatut) {
            historyType = 'MODIFICATION';
        }

        await History.create({
            user_id: req.user.id,
            type: historyType,
            action: historyAction,
            description: `Modification de la réservation ${reservation.id}.`,
            reservation_id: reservation.id,
            details: {
                champs_modifies: Object.keys(autresChamps),
                avant: pickFields(req.auditSnapshot, Object.keys(autresChamps)),
                apres: pickFields(reservation.toJSON(), Object.keys(autresChamps)),
                ancien_statut: ancienStatut, 
                nouveau_statut: reservation.statut,
                ancienne_date: ancienneDate,
                nouvelle_date: reservation.date,
                ancien_horaire: `${ancienneHeureDebut}-${ancienneHeureFin}`,
                nouvel_horaire: `${reservation.heure_debut}-${reservation.heure_fin}`
            }
        });
      } catch (e) {
        console.error("Erreur création historique update:", e);
      }

      // Envoyer toutes les notifications
      for (const notification of notifications) {
        try {
          // Envoi via le système de notification interne
          await sendNotification({
            to: utilisateur.email,
            subject: notification.subject,
            message: notification.message,
            meta: {
              reservation_id: reservation.id,
              ancien_statut: ancienStatut,
              nouveau_statut: statut,
              ancienne_date: ancienneDate,
              nouvelle_date: reservation.date,
              ancien_horaire: `${ancienneHeureDebut}-${ancienneHeureFin}`,
              nouvel_horaire: `${reservation.heure_debut}-${reservation.heure_fin}`,
              salle: salle.nom,
              date: reservation.date,
              heure: reservation.heure_debut,
              modifie_par_id: req.user?.id,
              type_modification: notification.type
            }
          });

        } catch (notificationError) {
          logger.error("Notification de réservation impossible", notificationError);
          // Les erreurs de notification ne doivent pas faire échouer la mise à jour
        }
      }

      // Log général des modifications
      if (notifications.length > 0) {
        logger.info('Notifications de modification préparées', {
          reservationId: reservation.id,
          modificationCount: notifications.length,
          types: notifications.map((notification) => notification.type),
          actorId: req.user?.id
        });
      }

      return res.json({
        success: true,
        message: "Réservation mise à jour",
        updated: reservation,
        notifications_sent: notifications.length,
        modifications_detected: notifications.map(n => n.type)
      });

    } catch (error) {
      console.error("Erreur PUT /api/reservations/update/:id :", error);
      
      // Gestion des erreurs de validation Sequelize
      if (error.name === 'SequelizeValidationError') {
        return res.status(400).json(withDevelopmentDetails(
          { error: "Données de réservation invalides" },
          new Error(error.errors.map(e => e.message).join('; '))
        ));
      }

      // Gestion des erreurs de contraintes
      if (error.name === 'SequelizeUniqueConstraintError') {
        return res.status(409).json({
          error: "Conflit de réservation détecté"
        });
      }

      return res.status(500).json({ 
        error: "Erreur serveur lors de la mise à jour"
      });
    }
  }
);
/**
 * @swagger
 * /api/reservations/create-multiple:
 *   post:
 *     summary: Créer plusieurs réservations (multi-créneaux ou multi-jours)
 *     tags: [Reservations]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               room_id:
 *                 type: integer
 *               motif:
 *                 type: string
 *               description:
 *                 type: string
 *               isMultiDay:
 *                 type: boolean
 *               date_debut:
 *                 type: string
 *                 format: date
 *               date_fin:
 *                 type: string
 *                 format: date
 *               timeSlots:
 *                 type: array
 *                 items:
 *                   type: object
 *                   properties:
 *                     heure_debut:
 *                       type: string
 *                     heure_fin:
 *                       type: string
 *     responses:
 *       201:
 *         description: Réservations créées avec succès
 *       400:
 *         description: Données invalides
 *       409:
 *         description: Conflit de créneaux
 */
router.post("/create-multiple", authMiddleware, validators.validateCreateMultipleReservations, trackWrite(async (req, res) => {
  const { room_id, motif, description, isMultiDay, date_debut, date_fin, timeSlots, departement, department_id, nombre_participants } = req.body;
  const userId = req.user.id;
  const crypto = require('crypto');

  if (!room_id || !motif || !timeSlots || timeSlots.length === 0) {
    return res.status(400).json({ error: "Données manquantes (salle, motif, créneaux)" });
  }

  let t;
  try {
    t = await Reservation.sequelize.transaction(BOOKING_TRANSACTION);
    const receipt = await bookingReceipt(req, t);
    if (receipt?.ids) {
      await t.commit();
      return replay(res, receipt.ids);
    }
    const bookingSettings = await Setting.findOne({ transaction: t });

    await lockBookableRoom({
      Room,
      roomId: room_id,
      transaction: t,
      participants: nombre_participants ?? 1
    });

    const groupId = crypto.randomUUID();
    const reservationsToCreate = [];
    
    // Calcul des dates
    let dates = [];
    if (isMultiDay && date_debut && date_fin) {
      let current = parseLomeDateTime(date_debut, "00:00");
      const end = parseLomeDateTime(date_fin, "00:00");
      // Sécurité pour éviter boucle infinie
      if (current > end) {
         throw new Error("La date de début doit être avant la date de fin");
      }
      
      // Limite de sécurité (ex: 30 jours max)
      const diffTime = Math.abs(end - current);
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)); 
      if (diffDays > 31) {
          throw new Error("La période de réservation ne peut pas dépasser 31 jours");
      }

      while (current <= end) {
        dates.push(new Date(current));
        current.setDate(current.getDate() + 1);
      }
    } else {
      dates.push(parseLomeDateTime(date_debut, "00:00"));
    }

    const departmentId = await resolveDepartmentId({
      Department,
      departmentId: department_id,
      departmentName: departement,
      transaction: t
    });

    // Génération des objets de réservation
    for (const date of dates) {
      const dateStr = date.toISOString().split('T')[0];
      
      for (const slot of timeSlots) {
        // Construction des dates complètes
        // Attention: slot.heure_debut est "HH:mm:ss" ou "HH:mm"
        const startDateTime = parseLomeDateTime(dateStr, slot.heure_debut);
        const endDateTime = parseLomeDateTime(dateStr, slot.heure_fin);

        validateBookingWindow({
          startDateTime,
          endDateTime,
          settings: bookingSettings
        });

        // Validation basique
        if (endDateTime <= startDateTime) {
           throw new Error(`Heure de fin invalide pour le créneau ${slot.heure_debut} - ${slot.heure_fin} le ${dateStr}`);
        }

        reservationsToCreate.push({
          user_id: userId,
          room_id,
          date_debut: startDateTime,
          date_fin: endDateTime,
          motif: description ? `${motif}\n\n${description}` : motif,
          statut: 'en_attente',
          group_id: groupId,
          department_id: departmentId,
          nombre_participants: nombre_participants ?? 1
        });
      }
    }

    const orderedReservations = [...reservationsToCreate].sort(
      (left, right) => left.date_debut - right.date_debut
    );
    for (let index = 1; index < orderedReservations.length; index += 1) {
      if (orderedReservations[index].date_debut < orderedReservations[index - 1].date_fin) {
        throw new ReservationIntegrityError(
          "Deux créneaux de la demande multiple se chevauchent.",
          409
        );
      }
    }

    // Vérification des conflits pour TOUTES les réservations
    for (const resData of reservationsToCreate) {
      const conflict = await findReservationConflict({
        Reservation,
        roomId: resData.room_id,
        startDateTime: resData.date_debut,
        endDateTime: resData.date_fin,
        transaction: t
      });

      if (conflict) {
        throw new ReservationIntegrityError(
          `Conflit de réservation le ${resData.date_debut.toLocaleString()} avec une réservation existante.`,
          409
        );
      }
    }

    // Création en masse
    const createdReservations = await Reservation.bulkCreate(reservationsToCreate, { transaction: t });

    // Création de la notification pour l'utilisateur
    await Notification.create({
      user_id: userId,
      type: 'reservation_created_group',
      titre: 'Réservation multiple créée',
      message: `Votre demande de réservation multiple (${createdReservations.length} créneaux) pour la salle ${room_id} a été enregistrée et est en attente de validation.`,
      reservation_id: createdReservations[0].id 
    }, { transaction: t });

    // Notification pour les admins (ceux qui ont le rôle 'admin' ou 'responsable')
    // Respecter le setting `suppress_admin_if_responsable_notified` si activé
    let admins = [];
    // Réutiliser la lecture de la transaction. Quand le pool est plein,
    // chaque création doit pouvoir terminer sans attendre une seconde connexion.
    const settings = bookingSettings;

    // Si suppression activée et que la salle a un responsable, notifier uniquement le responsable
    let notifiedAdminIds = [];
    if (settings && settings.suppress_admin_if_responsable_notified) {
      try {
        const room = await Room.findByPk(room_id, {
          include: [{ model: User, as: 'responsable', attributes: ['id', 'email'] }],
          transaction: t
        });
        if (room && room.responsable && room.responsable.id) {
          // Créer une notification seulement pour le responsable
          await Notification.create({
            user_id: room.responsable.id,
            type: 'admin_new_reservation_group',
            titre: 'Nouvelle demande de réservation multiple',
            message: `Une nouvelle demande de réservation multiple (${createdReservations.length} créneaux) a été créée par l'utilisateur ${userId}.`,
            reservation_id: createdReservations[0].id
          }, { transaction: t });
          notifiedAdminIds.push(room.responsable.id);
        }
      } catch (err) {
        console.warn('⚠️ Erreur récupération responsable pour suppression admin:', err && err.message);
      }
    }

    // Si on n'a pas encore notifié quelqu'un (ou suppression non activée), notifier tous les admins/responsables
    if (notifiedAdminIds.length === 0) {
      admins = await User.findAll({
        where: { role: { [Op.in]: ['admin', 'responsable'] } },
        attributes: ['id', 'email', 'prenom', 'nom'],
        transaction: t
      });

      const adminNotifications = admins.map(admin => ({
        user_id: admin.id,
        type: 'admin_new_reservation_group',
        titre: 'Nouvelle demande de réservation multiple',
        message: `Une nouvelle demande de réservation multiple (${createdReservations.length} créneaux) a été créée par l'utilisateur ${userId}.`,
        reservation_id: createdReservations[0].id
      }));

      if (adminNotifications.length > 0) {
        await Notification.bulkCreate(adminNotifications, { transaction: t });
        notifiedAdminIds = admins.map(a => a.id);
      }
    } else {
      // si on a notifié uniquement le responsable, charger ses infos pour l'envoi d'email
      admins = await User.findAll({ where: { id: notifiedAdminIds }, attributes: ['id', 'email', 'prenom', 'nom'], transaction: t });
    }

    // L'historique fait partie de la même transaction que les réservations.
    const historyRecords = createdReservations.map((r, index) => ({
      user_id: userId,
      type: 'CREATION',
      action: 'Demande de réservation (Groupe)',
      description: `Réservation multiple - Créneau ${index + 1}/${createdReservations.length} : ${r.date} de ${r.heure_debut} à ${r.heure_fin}`,
      reservation_id: r.id,
      details: { group_id: groupId, motif, total_count: createdReservations.length }
    }));

    await History.bulkCreate(historyRecords, { transaction: t });
    await enqueue(t, createdReservations[0], 'receipt', [{ id: userId }]);
    await enqueue(t, createdReservations[0], 'created', admins);
    await receipt?.save(createdReservations.map(row => row.id));
    await t.commit();

    res.status(201).json({
      success: true,
      message: `${createdReservations.length} réservations créées avec succès`,
      group_id: groupId,
      reservations: createdReservations
    });

  } catch (error) {
    if (t && !t.finished) {
      await t.rollback().catch(err => logger.error('Annulation de transaction impossible', err));
    }
    if (isDatabaseOutage(error)) return unavailable(res);
    console.error("Erreur create-multiple:", error);
    if (error instanceof ReservationIntegrityError) {
      return res.status(error.statusCode).json({ error: error.message, conflict: error.details });
    }
    return res.status(500).json(withDevelopmentDetails(
      { error: "Erreur lors de la création des réservations multiples" },
      error
    ));
  }
}));

/**
 * @swagger
 * /api/reservations/cancel/{id}:
 *   put:
 *     summary: Annule une réservation (par le créateur ou admin)
 *     tags: [Reservations]
 *     security:
 *       - bearerAuth: []
 *     x-rbac:
 *       roles: ["admin", "utilisateur"]
 *       action: "CANCEL_RESERVATION"
 *       resource: "reservation"
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: ID de la réservation à annuler
 *     responses:
 *       200:
 *         description: Réservation annulée
 *       401:
 *         description: Authentification requise
 *       403:
 *         description: Permissions insuffisantes
 *       404:
 *         description: Réservation introuvable
 */
router.put('/cancel/:id', authMiddleware, verifyMinimumRole('user'), validators.validateId, async (req, res) => {
  const { id } = req.params;
  let transaction;
  try {
    transaction = await sequelize.transaction();
    const reservation = await Reservation.findByPk(id, {
      include: [
        { model: User, as: 'utilisateur', attributes: ['id', 'nom', 'prenom', 'email'] },
        { model: Room, as: 'salle', attributes: ['id', 'nom'] }
      ],
      transaction,
      lock: transaction.LOCK.UPDATE
    });

    if (!reservation) {
      await transaction.rollback();
      return res.status(404).json({ error: 'Réservation introuvable' });
    }

    // Autoriser uniquement le créateur ou un admin
    if (reservation.user_id !== req.user.id && req.user.role !== 'admin') {
      await transaction.rollback();
      return res.status(403).json({ error: "Vous n'êtes pas autorisé à annuler cette réservation" });
    }

    const ancienStatut = reservation.statut;
    assertReservationTransition(ancienStatut, 'annulee');
    reservation.statut = 'annulee';
    await reservation.save({ transaction });

    await Notification.create({
      user_id: reservation.user_id,
      type: 'reservation_cancelled',
      titre: 'Réservation annulée',
      message: `Votre réservation pour la salle "${reservation.salle?.nom || 'N/A'}" le ${reservation.date || ''} a été annulée.`,
      reservation_id: reservation.id,
      lu: false
    }, { transaction });

    await History.create({
      user_id: req.user.id,
      type: 'ANNULATION',
      action: 'Annulation de réservation',
      description: `Réservation ${reservation.id} annulée par l'utilisateur ${req.user.id}`,
      reservation_id: reservation.id,
      details: { ancien_statut: ancienStatut, nouveau_statut: 'annulee' }
    }, { transaction });

    await transaction.commit();

    return res.json({ success: true, updated: reservation });
  } catch (error) {
    if (transaction && !transaction.finished) {
      await transaction.rollback();
    }
    if (error instanceof ReservationTransitionError) {
      return res.status(error.statusCode).json({
        error: error.message,
        current_status: error.currentStatus,
        target_status: error.targetStatus
      });
    }
    console.error('Erreur PUT /reservations/cancel/:id :', error);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
});

module.exports = router;
