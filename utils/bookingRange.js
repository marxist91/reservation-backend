'use strict';

const { Op } = require('sequelize');
const { parseLomeDateTime } = require('./reservationIntegrity');

const DAY = 86_400_000;

// La journée de Lomé commence à 00:00 UTC, indépendamment du fuseau du serveur.
// Filtrer les colonnes physiques sans DATE(date_debut) dans la clause WHERE.
function startsDuring(date, days = 1) {
  const start = parseLomeDateTime(date, '00:00');
  return { [Op.gte]: start, [Op.lt]: new Date(start.getTime() + days * DAY) };
}

function weekDates() {
  const now = Date.now();
  return Array.from({ length: 7 }, (_, i) => new Date(now + i * DAY).toISOString().slice(0, 10));
}

const dayKey = instant => instant.toISOString().slice(0, 10);
const timeKey = instant => instant.toISOString().slice(11, 16);

// Seuls les horaires sont nécessaires pour les agrégats d’occupation.
function readSlots(Reservation, date, days = 1, statut) {
  return Reservation.findAll({
    attributes: ['room_id', 'date_debut', 'date_fin'],
    where: { date_debut: startsDuring(date, days), ...(statut && { statut }) },
    raw: true
  });
}

module.exports = { startsDuring, weekDates, dayKey, timeKey, readSlots };
