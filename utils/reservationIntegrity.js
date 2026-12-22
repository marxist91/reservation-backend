const { Op, Transaction } = require("sequelize");

// Le verrou exclusif sur la salle sérialise les demandes qui la concernent.
// READ COMMITTED évite que deux lectures de créneaux vides sur des salles
// distinctes verrouillent le même intervalle d’index InnoDB avant insertion.
const BOOKING_TRANSACTION = Object.freeze({
  isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED
});

const BLOCKING_RESERVATION_STATUSES = ["en_attente", "validee"];
const APP_TIME_ZONE = "Africa/Lome";
const DEFAULT_BOOKING_POLICY = {
  working_days: [1, 2, 3, 4, 5],
  opening_time: "08:00",
  closing_time: "18:00",
  break_start_time: "12:00",
  break_end_time: "13:00",
  max_booking_duration_hours: 4,
  max_days_in_advance: 30
};

class ReservationIntegrityError extends Error {
  constructor(message, statusCode = 400, details = null) {
    super(message);
    this.name = "ReservationIntegrityError";
    this.statusCode = statusCode;
    this.details = details;
  }
}

const parseTimeToMinutes = (time) => {
  if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time)) {
    throw new ReservationIntegrityError("Format d'heure invalide. Le format attendu est HH:mm.");
  }
  const [hours, minutes] = time.split(":").map(Number);
  return (hours * 60) + minutes;
};

const parseLomeDateTime = (date, time) => {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new ReservationIntegrityError("Format de date invalide. Le format attendu est AAAA-MM-JJ.");
  }
  parseTimeToMinutes(time);

  const [year, month, day] = date.split("-").map(Number);
  const [hours, minutes, seconds = 0] = time.split(":").map(Number);
  const value = new Date(Date.UTC(year, month - 1, day, hours, minutes, seconds));

  if (
    value.getUTCFullYear() !== year ||
    value.getUTCMonth() !== month - 1 ||
    value.getUTCDate() !== day
  ) {
    throw new ReservationIntegrityError("La date indiquée n'existe pas.");
  }

  return value;
};

const normalizeWorkingDays = (workingDays) => {
  if (Array.isArray(workingDays)) return workingDays.map(Number);
  if (typeof workingDays === "string") {
    try {
      const parsed = JSON.parse(workingDays);
      if (Array.isArray(parsed)) return parsed.map(Number);
    } catch (_error) {
      return DEFAULT_BOOKING_POLICY.working_days;
    }
  }
  return DEFAULT_BOOKING_POLICY.working_days;
};

const normalizeBookingPolicy = (settings) => {
  const source = settings
    ? (typeof settings.toJSON === "function" ? settings.toJSON() : settings)
    : {};
  return {
    ...DEFAULT_BOOKING_POLICY,
    ...source,
    working_days: normalizeWorkingDays(source.working_days)
  };
};

const validateBookingWindow = ({
  startDateTime,
  endDateTime,
  settings,
  now = new Date(),
  enforceAdvanceLimit = true
}) => {
  const policy = normalizeBookingPolicy(settings);

  if (!(startDateTime instanceof Date) || Number.isNaN(startDateTime.getTime()) ||
      !(endDateTime instanceof Date) || Number.isNaN(endDateTime.getTime())) {
    throw new ReservationIntegrityError("Date ou heure invalide.");
  }
  if (endDateTime <= startDateTime) {
    throw new ReservationIntegrityError("L'heure de fin doit être après l'heure de début.");
  }
  if (startDateTime < now) {
    throw new ReservationIntegrityError("Une réservation ne peut pas commencer dans le passé.");
  }

  const durationMinutes = (endDateTime - startDateTime) / 60000;
  if (durationMinutes < 30) {
    throw new ReservationIntegrityError("La durée minimale d'une réservation est de 30 minutes.");
  }
  if (durationMinutes > Number(policy.max_booking_duration_hours) * 60) {
    throw new ReservationIntegrityError(
      `La durée maximale d'une réservation est de ${policy.max_booking_duration_hours} heure(s).`
    );
  }

  if (enforceAdvanceLimit) {
    const latestStart = new Date(now.getTime() + (Number(policy.max_days_in_advance) * 86400000));
    if (startDateTime > latestStart) {
      throw new ReservationIntegrityError(
        `Une réservation ne peut pas être créée plus de ${policy.max_days_in_advance} jours à l'avance.`
      );
    }
  }

  if (!policy.working_days.includes(startDateTime.getUTCDay())) {
    throw new ReservationIntegrityError("Les réservations ne sont pas autorisées ce jour-là.");
  }

  const startMinutes = (startDateTime.getUTCHours() * 60) + startDateTime.getUTCMinutes();
  const endMinutes = (endDateTime.getUTCHours() * 60) + endDateTime.getUTCMinutes();
  const openingMinutes = parseTimeToMinutes(policy.opening_time);
  const closingMinutes = parseTimeToMinutes(policy.closing_time);

  if (startMinutes < openingMinutes || endMinutes > closingMinutes) {
    throw new ReservationIntegrityError(
      `Les réservations sont autorisées de ${policy.opening_time} à ${policy.closing_time}.`
    );
  }

  if (policy.break_start_time && policy.break_end_time) {
    const breakStart = parseTimeToMinutes(policy.break_start_time);
    const breakEnd = parseTimeToMinutes(policy.break_end_time);
    if (startMinutes < breakEnd && endMinutes > breakStart) {
      throw new ReservationIntegrityError(
        `Ce créneau chevauche la pause de ${policy.break_start_time} à ${policy.break_end_time}.`
      );
    }
  }

  return policy;
};

const lockBookableRoom = async ({ Room, roomId, transaction, participants }) => {
  const room = await Room.findByPk(roomId, {
    transaction,
    lock: transaction.LOCK.UPDATE
  });

  if (!room) {
    throw new ReservationIntegrityError("Salle introuvable", 404);
  }

  if (room.statut !== "disponible") {
    throw new ReservationIntegrityError("Cette salle n'est pas disponible à la réservation", 409);
  }

  const participantCount = Number(participants);
  if (participants !== undefined && participants !== null && participants !== "") {
    if (!Number.isInteger(participantCount) || participantCount < 1) {
      throw new ReservationIntegrityError("Le nombre de participants doit être un entier positif");
    }
    if (participantCount > room.capacite) {
      throw new ReservationIntegrityError(
        `La capacité de la salle est limitée à ${room.capacite} participants`,
        400
      );
    }
  }

  return room;
};

const findReservationConflict = ({ Reservation, roomId, startDateTime, endDateTime, transaction, excludeId }) => (
  Reservation.findOne({
    where: {
      ...(excludeId && { id: { [Op.ne]: excludeId } }),
      room_id: roomId,
      statut: { [Op.in]: BLOCKING_RESERVATION_STATUSES },
      date_debut: { [Op.lt]: endDateTime },
      date_fin: { [Op.gt]: startDateTime }
    },
    transaction,
    // Lecture courante après le verrou de salle : une lecture ordinaire peut
    // réutiliser un snapshot antérieur en REPEATABLE READ et manquer le conflit
    // qui vient d'être validé par la transaction concurrente.
    lock: transaction.LOCK.UPDATE
  })
);

const resolveDepartmentId = async ({ Department, departmentId, departmentName, transaction }) => {
  if (departmentId) {
    const department = await Department.findByPk(departmentId, { transaction });
    if (!department) {
      throw new ReservationIntegrityError("Département introuvable", 400);
    }
    return department.id;
  }

  const normalizedName = typeof departmentName === "string" ? departmentName.trim() : "";
  if (!normalizedName) return null;

  const department = await Department.findOne({
    where: { name: normalizedName },
    transaction
  });
  if (!department) {
    throw new ReservationIntegrityError(
      "Département inconnu. Veuillez sélectionner un département existant.",
      400
    );
  }

  return department.id;
};

module.exports = {
  BOOKING_TRANSACTION,
  APP_TIME_ZONE,
  BLOCKING_RESERVATION_STATUSES,
  DEFAULT_BOOKING_POLICY,
  normalizeBookingPolicy,
  ReservationIntegrityError,
  parseLomeDateTime,
  validateBookingWindow,
  lockBookableRoom,
  findReservationConflict,
  resolveDepartmentId
};
