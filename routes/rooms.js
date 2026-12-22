const express = require("express");
const router = express.Router();
const { Room, Reservation, User, Setting } = require("../models");
const { BLOCKING_RESERVATION_STATUSES, normalizeBookingPolicy, parseLomeDateTime, ReservationIntegrityError, validateBookingWindow } = require("../utils/reservationIntegrity");
const authMiddleware = require("../middlewares/authMiddleware");

const verifyRole = require("../middlewares/verifyRole");
const { ROLES_ROOM_VIEW, RESERVATION_STATUTS } = require("../constants/permissions");
const { Op } = require("sequelize");
const { startsDuring, weekDates, dayKey, timeKey, readSlots } = require('../utils/bookingRange');
const safeResponse = require("../utils/safeResponse");
const { withDevelopmentDetails } = require('../utils/publicError');
const { validators } = require('../middleware/validation');

// 📋 Route publique - Liste de toutes les salles (pour page d'accueil)
router.get("/public", async (req, res) => {
  try {
    const rooms = await Room.findAll({
      where: {
        statut: 'disponible' // Afficher uniquement les salles disponibles
      },
      attributes: ['id', 'nom', 'description', 'capacite', 'equipements', 'batiment', 'etage', 'superficie', 'statut', 'image_url'],
      order: [["nom", "ASC"]]
    });

    return res.json(rooms);
  } catch (error) {
    console.error("Erreur récupération salles publiques:", error);
    return res.status(500).json(withDevelopmentDetails({ error: "Erreur serveur" }, error));
  }
});

// Proposer un horaire autorisé, sans promettre une salle libre. La sélection
// de cette suggestion relance la vérification des chevauchements.
function suggestBookingWindow(settings, now, requested, requestedStart) {
  const step = 15 * 60000;
  const first = (Math.floor(now.getTime() / step) + 1) * step;
  const last = now.getTime() + settings.max_days_in_advance * 86400000;
  const preferred = requestedStart.getTime() <= last ? Math.max(first, requestedStart.getTime()) : first;
  // Privilégier la date demandée, puis les sept jours suivants.
  for (let offset = 0; offset <= 7; offset++) {
    const date = new Date(preferred + offset * 86400000).toISOString().slice(0, 10);
    const candidates = new Set([settings.opening_time, settings.break_end_time,
      requestedStart.toISOString().slice(11, 16),
      date === new Date(first).toISOString().slice(0, 10) && new Date(first).toISOString().slice(11, 16)]);
    const times = [...candidates].filter(Boolean).sort();
    if (offset === 0) {
      const target = new Date(preferred).toISOString().slice(11, 16);
      times.sort((a, b) => Number(a < target) - Number(b < target));
    }
    for (const time of times) {
      const startDateTime = parseLomeDateTime(date, time);
      if (startDateTime.getTime() < first) continue;
      for (const duration of new Set([requested, 60, 30])) {
        const endDateTime = new Date(startDateTime.getTime() + duration * 60000);
        if (endDateTime.getUTCDate() !== startDateTime.getUTCDate()) continue;
        try {
          validateBookingWindow({ startDateTime, endDateTime, settings, now });
          return { date, time, duration };
        } catch (error) {
          if (!(error instanceof ReservationIntegrityError)) throw error;
        }
      }
    }
  }
  return null;
}

// 🕐 GET /rooms/availability - Retourne la disponibilité des salles pour une date/heure donnée
router.get("/availability", authMiddleware, verifyRole(ROLES_ROOM_VIEW), validators.validateRoomAvailabilityQuery, async (req, res) => {
  try {
    const { date, time, duration } = req.query;
    
    const checkTime = time || '00:00';
    const durationMinutes = Number(duration) || 60;
    const checkStart = parseLomeDateTime(date, checkTime);
    const checkEnd = new Date(checkStart.getTime() + durationMinutes * 60000);
    const settings = normalizeBookingPolicy(await Setting.findOne({
      attributes: ['working_days', 'opening_time', 'closing_time', 'break_start_time', 'break_end_time',
        'max_booking_duration_hours', 'max_days_in_advance'], raw: true
    }));
    const now = new Date();
    let bookingIssue = null;
    let suggestion = null;
    try {
      if (checkStart.getUTCDate() !== checkEnd.getUTCDate()) {
        throw new ReservationIntegrityError("Le créneau doit se terminer avant minuit.");
      }
      validateBookingWindow({ startDateTime: checkStart, endDateTime: checkEnd, settings, now });
    } catch (error) {
      if (!(error instanceof ReservationIntegrityError)) throw error;
      bookingIssue = error.message;
      suggestion = suggestBookingWindow(settings, now, durationMinutes, checkStart);
    }

    // Le calendrier reste limité aux validations. Ici, seule la disponibilité
    // est transmise, sans motif, statut, horaire ou auteur de la demande.
    const reservations = bookingIssue ? [] : await Reservation.findAll({
      where: {
        date_debut: { [Op.lt]: checkEnd },
        date_fin: { [Op.gt]: checkStart },
        statut: { [Op.in]: BLOCKING_RESERVATION_STATUSES }
      },
      attributes: ['room_id', 'date_debut', 'date_fin'],
      raw: true
    });
    const occupiedRooms = new Set();
    const partiallyOccupied = new Set();
    for (const reservation of reservations) {
      const id = reservation.room_id;
      if (new Date(reservation.date_debut) <= checkStart && new Date(reservation.date_fin) >= checkEnd) {
        occupiedRooms.add(id);
        partiallyOccupied.delete(id);
      } else if (!occupiedRooms.has(id)) {
        partiallyOccupied.add(id);
      }
    }

    // Récupérer toutes les salles
    const rooms = await Room.findAll({
      attributes: ['id', 'nom', 'capacite', 'statut'],
      raw: true
    });
    
    // Construire la réponse
    const availability = rooms.map(room => ({
      id: room.id,
      nom: room.nom,
      capacite: room.capacite,
      statut: room.statut,
      available: !bookingIssue && room.statut === 'disponible' && !occupiedRooms.has(room.id) && !partiallyOccupied.has(room.id),
      occupied: occupiedRooms.has(room.id),
      partiallyOccupied: partiallyOccupied.has(room.id)
    }));
    
    return res.json({
      date,
      time: checkTime,
      duration: durationMinutes,
      bookingIssue,
      suggestion,
      timeRange: { start: checkTime, end: checkEnd.toISOString().slice(11, 16) },
      rooms: availability,
      summary: {
        total: rooms.length,
        available: availability.filter(r => r.available).length,
        occupied: availability.filter(r => r.occupied).length,
        partiallyOccupied: availability.filter(r => r.partiallyOccupied).length
      }
    });
    
  } catch (error) {
    if (error instanceof ReservationIntegrityError) return res.status(400).json({ error: error.message });
    console.error("Erreur calcul disponibilité salles:", error);
    return res.status(500).json(withDevelopmentDetails({ error: "Erreur serveur" }, error));
  }
});

router.get("/ping", (req, res) => {
  return res.send("✅ Route rooms opérationnelle !");
});

// 📋 Liste de toutes les salles
router.get("/", authMiddleware, verifyRole(ROLES_ROOM_VIEW), async (req, res) => {
  try {
    const rooms = await Room.findAll({
      include: {
        model: User,
        as: "responsable",
        attributes: ["id", "nom", "prenom", "email"]
      },
      order: [["nom", "ASC"]]
    });

    return res.json(rooms);
  } catch (error) {
    console.error("Erreur récupération salles:", error);
    return res.status(500).json(withDevelopmentDetails({ error: "Erreur serveur" }, error));
  }
});

// ➕ Créer une nouvelle salle (admin uniquement)
router.post("/", authMiddleware, verifyRole(["admin"]), validators.validateCreateRoom, async (req, res) => {
  try {
    const { nom, description, capacite, equipements, batiment, etage, superficie, responsable_id, statut, image_url } = req.body;

    // Validation minimale
    if (!nom || !capacite) {
      return res.status(400).json({
        error: "Champs requis manquants",
        required: ["nom", "capacite"]
      });
    }

    const newRoom = await Room.create({
      nom,
      description,
      capacite,
      equipements,
      batiment,
      etage,
      superficie,
      responsable_id: responsable_id || req.user.id,
      statut: statut || 'disponible',
      image_url
    });

    return res.status(201).json(newRoom);
  } catch (error) {
    console.error("Erreur création salle:", error);
    return res.status(500).json(withDevelopmentDetails({ error: "Erreur serveur" }, error));
  }
});

// 🔧 Fonction utilitaire : regroupe les réservations en créneaux horaires
const classerParCreneaux = (reservations) => {
  const planning = { matin: [], apres_midi: [], soir: [] };
  for (const r of reservations) {
    const h = r.heure_debut;
    if (h >= "06:00" && h <= "12:00") planning.matin.push(r);
    else if (h >= "12:01" && h <= "18:00") planning.apres_midi.push(r);
    else if (h >= "18:01" && h <= "23:59") planning.soir.push(r);
  }
  return planning;
};

// 🔒 Test accès admin-only
router.post("/admin-only", authMiddleware, verifyRole(["admin"]), (req, res) => {
   return res.send("✅ Accès admin OK");
});

// 🔍 Liste des salles avec leur responsable
router.get("/responsables", authMiddleware, verifyRole(ROLES_ROOM_VIEW), async (req, res) => {
  try {
    const rooms = await Room.findAll({
      include: {
        model: User,
        as: "responsable",
        attributes: ["id", "nom", "email", "role"]
      }
    });
    // ERREUR CORRIGÉE : res.status() était utilisé avec les données au lieu du code de statut
    return res.status(200).json(rooms);
  } catch (error) {
    console.error("❌ Erreur fetch rooms + responsables :", error);
    // ERREUR CORRIGÉE : res.status() était utilisé avec un objet au lieu du code de statut
    return res.status(500).json({ error: "Erreur serveur" });
  }
});

// 🔹 Vue planning par salle — toutes les salles
router.get("/overview", authMiddleware, verifyRole(ROLES_ROOM_VIEW), validators.validateDateQuery, async (req, res) => {
  const { date } = req.query;
  const dateCible = date || new Date().toISOString().slice(0, 10);

  try {
    const rooms = await Room.findAll({
      attributes: ["id", "nom", "capacite"],
      order: [["nom", "ASC"], [{ model: Reservation, as: "reservations" }, "date_debut", "ASC"]],
      include: {
        model: Reservation,
        as: "reservations",
        where: { date_debut: startsDuring(dateCible) },
        required: false,
        attributes: ["id", "date_debut", "date_fin", "statut"],
        include: {
          model: User,
          as: "utilisateur",
          attributes: ["id", "nom", "email", "role"]
        }
      }
    });

    const planning = rooms.map(room => {
      const reservations = room.reservations || [];

      return {
        id: room.id,
        nom: room.nom,
        capacite: room.capacite,
        date: dateCible,
        total_reservations: reservations.length,
        créneaux: reservations.map(r => ({
          id: r.id,
          heure_debut: r.heure_debut,
          heure_fin: r.heure_fin,
          statut: r.statut,
          utilisateur: r.utilisateur
        }))
      };
    });

    return safeResponse(res, planning, 200, {
      endpoint: "/api/rooms/list",
      user: req.user?.email,
      ip: req.ip
    });

  } catch (error) {
    console.error("❌ Erreur GET /api/rooms (planning) :", error);

    return safeResponse(res, {
      error: "Erreur serveur planning salles"
    }, 500, {
      endpoint: "/api/rooms",
      user: req.user?.email,
      ip: req.ip
    });
  }
});

// 🔹 Vue planning d'une seule salle
router.get("/:id/planning", authMiddleware, verifyRole(ROLES_ROOM_VIEW), validators.validateId, validators.validateDateStatusQuery, async (req, res) => {
  const { id } = req.params;
  const { date, statut } = req.query;

  try {
    const filtreReservation = { room_id: id };
    if (date) filtreReservation.date_debut = startsDuring(date);
    if (statut) {
      if (!RESERVATION_STATUTS.includes(statut)) {
        return res.status(400).json({ error: `⛔ Statut invalide. Autorisés : ${RESERVATION_STATUTS.join(", ")}` });
      }
      filtreReservation.statut = statut;
    }

    const room = await Room.findByPk(id);
    if (!room) {
      return res.status(404).json({ error: "📛 Salle introuvable" });
    }

    const reservations = await Reservation.findAll({
      where: filtreReservation,
      include: {
        model: User,
        as: "utilisateur",
        attributes: ["id", "nom", "email"]
      },
      order: [["date_debut", "ASC"]]
    });

    return res.json({
      id: room.id,
      nom: room.nom,
      capacite: room.capacite,
      planning: classerParCreneaux(reservations)
    });
  } catch (error) {
    console.error("❌ Erreur GET /api/rooms/:id/planning :", error);
    return res.status(500).json({ error: "Erreur serveur" });
  }
});

// ROUTE DÉPLACÉE : /disponibles doit être avant /:id pour éviter les conflits
router.get("/disponibles", authMiddleware, verifyRole(ROLES_ROOM_VIEW), validators.validateAvailableRoomsQuery, async (req, res) => {
  const { date, après } = req.query;
  const dateCible = date || new Date().toISOString().slice(0, 10);
  const heureCible = après || "08:00";

  try {
    const rooms = await Room.findAll({
      attributes: ["id", "nom", "capacite"],
      order: [["nom", "ASC"]],
      raw: true
    });
    const rows = await Reservation.findAll({
      attributes: ["room_id"],
      where: {
        date_debut: startsDuring(dateCible),
        date_fin: { [Op.gt]: parseLomeDateTime(dateCible, heureCible) }
      },
      group: ["room_id"],
      raw: true
    });
    const busy = new Set(rows.map(r => r.room_id));
    const sallesDisponibles = rooms.filter(room => !busy.has(room.id));

    return res.json({
      date: dateCible,
      après: heureCible,
      disponibles: sallesDisponibles
    });
  } catch (error) {
    console.error("❌ Erreur GET /api/rooms/disponibles :", error);
    return res.status(500).json({ error: "Erreur serveur" });
  }
});

router.get("/dashboard", authMiddleware, verifyRole(ROLES_ROOM_VIEW), async (req, res) => {
  const dateCible = new Date().toISOString().slice(0, 10);
  const heureActuelle = timeKey(new Date());

  try {
    const rooms = await Room.findAll({
      attributes: ["id", "nom", "capacite"],
      include: {
        model: User,
        as: "responsable",
        attributes: ["id", "nom", "email"]
      },
      order: [["nom", "ASC"]]
    });

    const rows = await readSlots(Reservation, dateCible);
    const byRoom = new Map();
    for (const row of rows) {
      const summary = byRoom.get(row.room_id) || { count: 0, next: null };
      summary.count++;
      if (timeKey(row.date_fin) > heureActuelle && (!summary.next || row.date_debut < summary.next.date_debut)) {
        summary.next = row;
      }
      byRoom.set(row.room_id, summary);
    }
    const tableauDashboard = rooms.map(room => {
      const summary = byRoom.get(room.id);
      return {
        id: room.id,
        nom: room.nom,
        capacite: room.capacite,
        responsable: room.responsable ?? null,
        date: dateCible,
        reservations_du_jour: summary?.count ?? 0,
        occupée: Boolean(summary),
        créneau_libre: summary?.next ? timeKey(summary.next.date_fin) : "06:00"
      };
    });

    return res.json(tableauDashboard);
  } catch (error) {
    console.error("❌ Erreur GET /api/rooms/dashboard :", error);
    return res.status(500).json({ error: "Erreur serveur" });
  }
});

router.put( "/update/:roomId", authMiddleware, verifyRole(["admin"]), validators.validateRoomId, validators.validateUpdateRoom, // admin uniquement
  async (req, res) => {
    try {
      const { roomId } = req.params;
      const salle = await Room.findByPk(roomId);

      if (!salle) {
        return res.status(404).json({ error: "📛 Salle introuvable" });
      }

      const { nom, capacite, responsable_id, description, statut, batiment, etage, superficie, equipements, image_url } = req.body;
      
      // Mettre à jour tous les champs fournis
      if (nom !== undefined) salle.nom = nom;
      if (capacite !== undefined) salle.capacite = capacite;
      if (responsable_id !== undefined) salle.responsable_id = responsable_id;
      if (description !== undefined) salle.description = description;
      if (statut !== undefined) salle.statut = statut;
      if (batiment !== undefined) salle.batiment = batiment;
      if (etage !== undefined) salle.etage = etage;
      if (superficie !== undefined) salle.superficie = superficie;
      if (equipements !== undefined) salle.equipements = equipements;
      if (image_url !== undefined) salle.image_url = image_url || null;

      await salle.save();

      return res.json({ success: true, updated: salle });
    } catch (error) {
      console.error("❌ Erreur PUT /rooms/update/:id :", error);
      return res.status(500).json({ error: "Erreur serveur" });
    }
  }
);



router.get("/stats", authMiddleware, verifyRole(ROLES_ROOM_VIEW), validators.validateDateQuery, async (req, res) => {
  const { date } = req.query;
  const dateCible = date || new Date().toISOString().slice(0, 10);

  try {
    const occupées = await Reservation.count({
      distinct: true,
      col: "room_id",
      where: { date_debut: startsDuring(dateCible) }
    });
    const roomsAvecResponsable = await Room.findAll({
      attributes: ["id"],
      include: {
        model: User,
        as: "responsable",
        attributes: ["role"]
      }
    });

    const totalSalles = roomsAvecResponsable.length;
    const libres = totalSalles - occupées;
    const répartition = {};
    for (const room of roomsAvecResponsable) {
      const role = room.responsable?.role;
      if (role) {
        répartition[role] = (répartition[role] || 0) + 1;
      }
    }

    return res.json({
      date: dateCible,
      total_salles: totalSalles,
      salles_occupées: occupées,
      salles_libres: libres,
      responsables_par_rôle: répartition
    });
  } catch (error) {
    console.error("❌ Erreur GET /api/rooms/stats :", error);
    return res.status(500).json({ error: "Erreur serveur" });
  }
});

router.get("/stats/by-hour", authMiddleware, verifyRole(ROLES_ROOM_VIEW), validators.validateDateQuery, async (req, res) => {
  const { date } = req.query;
  const dateCible = date || new Date().toISOString().slice(0, 10);

  const tranches = {
    matin: { start: "06:00", end: "12:00" },
    apres_midi: { start: "12:01", end: "18:00" },
    soir: { start: "18:01", end: "23:59" }
  };

  try {
    const résultats = {};
    const rows = await readSlots(Reservation, dateCible);
    for (const [tranche, { start, end }] of Object.entries(tranches)) {
      const inRange = time => start <= time && time <= end;
      const occupied = new Set();
      for (const row of rows) {
        if (inRange(timeKey(row.date_debut)) || inRange(timeKey(row.date_fin))) {
          occupied.add(row.room_id);
        }
      }
      résultats[tranche] = { salles_occupées: occupied.size };
    }

    const totalSalles = await Room.count();

    // Ajout du total de salles pour ratio horaire
    for (const tranche of Object.keys(tranches)) {
      résultats[tranche].salles_libres = totalSalles - résultats[tranche].salles_occupées;
    }

    return res.json({
      date: dateCible,
      total_salles: totalSalles,
      horaires: résultats
    });
  } catch (error) {
    console.error("❌ Erreur stats par heure :", error);
    return res.status(500).json({ error: "Erreur serveur" });
  }
});

router.get("/stats/roles", authMiddleware, verifyRole(ROLES_ROOM_VIEW), async (req, res) => {
  try {
    const rooms = await Room.findAll({
      include: {
        model: User,
        as: "responsable",
        attributes: ["role"]
      }
    });

    const statsParRole = {};

    for (const room of rooms) {
      const role = room.responsable?.role;
      if (role) {
        if (!statsParRole[role]) {
          statsParRole[role] = { salles: 0, capacité_totale: 0 };
        }
        statsParRole[role].salles += 1;
        statsParRole[role].capacité_totale += room.capacite ?? 0;
      }
    }

    return res.json(statsParRole);
  } catch (error) {
    console.error("❌ Erreur stats par rôle responsable :", error);
    return res.status(500).json({ error: "Erreur serveur" });
  }
});

router.get("/stats/semaine", authMiddleware, verifyRole(ROLES_ROOM_VIEW), async (req, res) => {
  try {
    const dates = weekDates();
    const totalSalles = await Room.count();
    const rows = await readSlots(Reservation, dates[0], dates.length);
    const busy = new Map(dates.map(date => [date, new Set()]));
    for (const row of rows) busy.get(dayKey(row.date_debut)).add(row.room_id);
    const stats = dates.map(date => ({
      date,
      salles_occupées: busy.get(date).size,
      salles_libres: totalSalles - busy.get(date).size
    }));

    return res.json({ total_salles: totalSalles, semaine: stats });
  } catch (error) {
    console.error("❌ Erreur GET /api/rooms/stats/semaine :", error);
    return res.status(500).json({ error: "Erreur serveur" });
  }
});


router.delete("/delete/:roomId", authMiddleware, verifyRole("admin"), validators.validateRoomId, async (req, res) => {
    try {
      const { roomId } = req.params;
      const salle = await Room.findByPk(roomId);

      if (!salle) {
        return res.status(404).json({ error: "📛 Salle introuvable" });
      }

      req.auditSnapshot = salle.toJSON(); // 🧠 avant suppression

      await salle.destroy();

      return res.json({ success: true, deletedId: roomId });
    } catch (error) {
      console.error("❌ Erreur DELETE /rooms/delete/:id :", error);
      res.status(500).json({ error: "Impossible de supprimer la salle" });
    }
  }
);
// ROUTE DÉPLACÉE EN DERNIER : /:id doit être après toutes les routes spécifiques
router.get("/:id", authMiddleware, verifyRole(ROLES_ROOM_VIEW), validators.validateId, validators.validateDateQuery, async (req, res) => {
  const { id } = req.params;
  const { date } = req.query;
  const dateCible = date || new Date().toISOString().slice(0, 10);
  const heureActuelle = timeKey(new Date()); // "HH:MM"

  try {
    const room = await Room.findByPk(id, {
      attributes: ["id", "nom", "capacite"],
      include: {
        model: User,
        as: "responsable",
        attributes: ["id", "nom", "email", "role"]
      }
    });

    if (!room) {
      return res.status(404).json({ error: "📛 Salle introuvable" });
    }

    const reservations = await Reservation.findAll({
      attributes: ["id", "date_debut", "date_fin"],
      where: {
        room_id: id,
        date_debut: startsDuring(dateCible)
      },
      include: {
        model: User,
        as: "utilisateur",
        attributes: ["id", "nom", "email"]
      },
      order: [["date_debut", "ASC"]]
    });

    // 🔍 Liste unique des utilisateurs du jour
    const utilisateurs_du_jour = [];
    const emailsDéjàVu = new Set();
    for (const r of reservations) {
      const u = r.utilisateur;
      if (u && !emailsDéjàVu.has(u.email)) {
        emailsDéjàVu.add(u.email);
        utilisateurs_du_jour.push(u);
      }
    }

//view/:id
//Erreur GET /api/rooms/view/:roomid:
    // 🧠 Détermination du prochain créneau disponible
    let créneau_libre = "06:00"; // par défaut
    for (const r of reservations) {
      if (r.heure_fin > heureActuelle) {
        créneau_libre = r.heure_fin;
        break;
      }
    }
    const occupée = reservations.length > 0;

    return res.json({
      id: room.id,
      nom: room.nom,
      capacite: room.capacite,
      responsable: room.responsable ?? null,
      date: dateCible,
      reservations_du_jour: reservations.length,
      occupée,
      créneau_libre,
      utilisateurs_du_jour
    });
  } catch (error) {
    console.error("❌ Erreur GET /api/rooms/:id :", error);
    return res.status(500).json({ error: "Erreur serveur" });
  }
});

module.exports = router;
