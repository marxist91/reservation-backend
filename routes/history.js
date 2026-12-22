const express = require("express");
const router = express.Router();
const { validators } = require('../middleware/validation');
const { History, User, Reservation } = require("../models");
const { Op } = require("sequelize");
const authMiddleware = require("../middlewares/authMiddleware");

// La fiche liée sert uniquement à situer l’événement, sans coordonnées du demandeur.
const booking = {
  model: Reservation, as: 'reservation', attributes: ['id'], required: false,
  include: [
    { association: 'salle', attributes: ['nom'] },
    { association: 'department', attributes: ['name'] }
  ]
};
const order = [['created_at', 'DESC'], ['id', 'DESC']];
const fields = role => role === 'admin' ? {} : { attributes: { exclude: ['details'] } };

router.get("/", authMiddleware, async (req, res) => {
  try {
    const { role, id } = req.user;
    const where = role === 'admin' ? undefined
      : ['responsable', 'responsable_salle'].includes(role) ? { reservation_id: { [Op.ne]: null } }
        : { [Op.or]: [{ user_id: id }, { '$reservation.user_id$': id }] };
    const history = await History.findAll({
      where, order, ...fields(role),
      include: [{ model: User, as: 'utilisateur', attributes: ['nom', 'prenom'] }, booking]
    });
    res.json(history);
  } catch {
    res.status(500).json({ error: "Erreur récupération historique global" });
  }
});

router.get("/mine", authMiddleware, async (req, res) => {
  try {
    const history = await History.findAll({
      where: { user_id: req.user.id }, order, ...fields(req.user.role), include: [booking]
    });
    res.json(history);
  } catch {
    res.status(500).json({ error: "Erreur récupération historique" });
  }
});

// GET /api/history/reservation/:id - Historique d'une réservation spécifique
router.get("/reservation/:id", authMiddleware, validators.validateId, async (req, res) => {
  try {
    const reservationId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(reservationId) || reservationId <= 0) {
      return res.status(400).json({ error: "Identifiant de réservation invalide" });
    }

    const reservation = await Reservation.findByPk(reservationId, {
      attributes: ["id", "user_id"]
    });

    if (!reservation) {
      return res.status(404).json({ error: "Réservation introuvable" });
    }

    const hasGlobalAccess = req.user.role === "admin" || req.user.role === "responsable";
    if (!hasGlobalAccess && reservation.user_id !== req.user.id) {
      return res.status(403).json({ error: "Accès non autorisé" });
    }

    const history = await History.findAll({
      where: { reservation_id: reservationId },
      order, ...fields(req.user.role)
    });
    return res.json(history);
  } catch (error) {
    console.error("Erreur GET /history/reservation/:id:", error);
    res.status(500).json({ error: "Erreur récupération historique réservation" });
  }
});

module.exports = router;
