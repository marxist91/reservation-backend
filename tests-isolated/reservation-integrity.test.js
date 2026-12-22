const { Op } = require("sequelize");
const fs = require("fs");
const path = require("path");
const {
  BLOCKING_RESERVATION_STATUSES,
  ReservationIntegrityError,
  parseLomeDateTime,
  validateBookingWindow,
  lockBookableRoom,
  findReservationConflict,
  resolveDepartmentId
} = require("../utils/reservationIntegrity");
const {
  RESERVATION_TRANSITIONS,
  ReservationTransitionError,
  canTransitionReservation,
  assertReservationTransition
} = require("../utils/reservationStatus");

describe("Intégrité des réservations", () => {
  const transaction = { LOCK: { UPDATE: "UPDATE" } };

  test("verrouille la salle et accepte une capacité suffisante", async () => {
    const room = { id: 3, statut: "disponible", capacite: 12 };
    const Room = { findByPk: jest.fn().mockResolvedValue(room) };

    await expect(lockBookableRoom({
      Room,
      roomId: 3,
      transaction,
      participants: 12
    })).resolves.toBe(room);

    expect(Room.findByPk).toHaveBeenCalledWith(3, {
      transaction,
      lock: "UPDATE"
    });
  });

  test.each([
    [null, 404],
    [{ id: 3, statut: "maintenance", capacite: 20 }, 409],
    [{ id: 3, statut: "disponible", capacite: 5 }, 400]
  ])("refuse une salle absente, indisponible ou trop petite", async (room, statusCode) => {
    const Room = { findByPk: jest.fn().mockResolvedValue(room) };

    await expect(lockBookableRoom({
      Room,
      roomId: 3,
      transaction,
      participants: 10
    })).rejects.toMatchObject({
      name: "ReservationIntegrityError",
      statusCode
    });
  });

  test("cherche les chevauchements avec des bornes qui autorisent deux créneaux adjacents", async () => {
    const Reservation = { findOne: jest.fn().mockResolvedValue(null) };
    const startDateTime = new Date("2026-09-10T09:00:00");
    const endDateTime = new Date("2026-09-10T10:00:00");

    await findReservationConflict({
      Reservation,
      roomId: 3,
      startDateTime,
      endDateTime,
      transaction
    });

    const query = Reservation.findOne.mock.calls[0][0];
    expect(query.where.statut[Op.in]).toEqual(["en_attente", "validee"]);
    expect(BLOCKING_RESERVATION_STATUSES).toEqual(["en_attente", "validee"]);
    expect(query.where.date_debut[Op.lt]).toBe(endDateTime);
    expect(query.where.date_fin[Op.gt]).toBe(startDateTime);
    expect(query.transaction).toBe(transaction);
  });

  test("n'autorise pas la création implicite d'un département", async () => {
    const Department = {
      findByPk: jest.fn(),
      findOne: jest.fn().mockResolvedValue(null)
    };

    await expect(resolveDepartmentId({
      Department,
      departmentName: "Département inventé",
      transaction
    })).rejects.toBeInstanceOf(ReservationIntegrityError);

    expect(Department.findOne).toHaveBeenCalledWith({
      where: { name: "Département inventé" },
      transaction
    });
  });

  test("interprète strictement les dates et heures dans le fuseau de Lomé", () => {
    expect(parseLomeDateTime("2026-09-10", "09:30").toISOString())
      .toBe("2026-09-10T09:30:00.000Z");
    expect(() => parseLomeDateTime("2026-02-30", "09:30"))
      .toThrow("La date indiquée n'existe pas");
    expect(() => parseLomeDateTime("2026-09-10", "25:00"))
      .toThrow("Format d'heure invalide");
  });

  test("applique les jours, horaires, pause, durée et avance configurés", () => {
    const settings = {
      working_days: [1, 2, 3, 4, 5],
      opening_time: "08:00",
      closing_time: "18:00",
      break_start_time: "12:00",
      break_end_time: "13:00",
      max_booking_duration_hours: 4,
      max_days_in_advance: 30
    };
    const now = new Date("2026-09-03T07:00:00.000Z");

    expect(() => validateBookingWindow({
      startDateTime: new Date("2026-09-04T08:00:00.000Z"),
      endDateTime: new Date("2026-09-04T09:00:00.000Z"),
      settings,
      now
    })).not.toThrow();

    const invalidWindows = [
      ["2026-09-04T06:00:00.000Z", "2026-09-04T07:00:00.000Z"],
      ["2026-09-04T11:30:00.000Z", "2026-09-04T12:30:00.000Z"],
      ["2026-09-05T09:00:00.000Z", "2026-09-05T10:00:00.000Z"],
      ["2026-09-04T08:00:00.000Z", "2026-09-04T13:00:00.000Z"],
      ["2026-10-09T08:00:00.000Z", "2026-10-09T09:00:00.000Z"]
    ];

    for (const [start, end] of invalidWindows) {
      expect(() => validateBookingWindow({
        startDateTime: new Date(start),
        endDateTime: new Date(end),
        settings,
        now
      })).toThrow(ReservationIntegrityError);
    }
  });

  test("refuse explicitement une réservation passée", () => {
    expect(() => validateBookingWindow({
      startDateTime: new Date("2026-09-04T08:00:00.000Z"),
      endDateTime: new Date("2026-09-04T09:00:00.000Z"),
      now: new Date("2026-09-04T10:00:00.000Z")
    })).toThrow("ne peut pas commencer dans le passé");
  });
});

describe("Fusion des statuts validée et confirmée", () => {
  test("le modèle actif ne permet plus le statut confirmee", () => {
    const modelSource = fs.readFileSync(
      path.join(__dirname, "..", "models", "reservation.js"),
      "utf8"
    );

    const enumDeclaration = modelSource.match(/DataTypes\.ENUM\([^\n]+\)/)?.[0] || "";
    expect(enumDeclaration).toContain("'validee'");
    expect(enumDeclaration).not.toContain("'confirmee'");
  });

  test("la migration convertit les données avant de resserrer l'ENUM", () => {
    const migrationSource = fs.readFileSync(
      path.join(__dirname, "..", "migrations", "20260904090000-merge-confirmed-into-validated.js"),
      "utf8"
    );

    const conversionPosition = migrationSource.indexOf("UPDATE reservations SET statut = 'validee'");
    const enumChangePosition = migrationSource.indexOf("changeColumn('reservations', 'statut'");
    expect(conversionPosition).toBeGreaterThan(-1);
    expect(enumChangePosition).toBeGreaterThan(conversionPosition);
  });
});

describe("Transitions de statut", () => {
  test("autorise uniquement les transitions métier prévues", () => {
    expect(RESERVATION_TRANSITIONS).toEqual({
      en_attente: ["validee", "rejetee", "annulee"],
      validee: ["annulee", "terminee"],
      rejetee: [],
      annulee: [],
      terminee: []
    });
    expect(canTransitionReservation("en_attente", "validee")).toBe(true);
    expect(canTransitionReservation("validee", "annulee")).toBe(true);
  });

  test.each([
    ["validee", "rejetee"],
    ["rejetee", "validee"],
    ["annulee", "validee"],
    ["terminee", "annulee"],
    ["validee", "validee"]
  ])("refuse la transition %s vers %s", (currentStatus, targetStatus) => {
    expect(() => assertReservationTransition(currentStatus, targetStatus))
      .toThrow(ReservationTransitionError);
  });
});

describe("Audit transactionnel", () => {
  test("les hooks d'audit réutilisent la transaction de la mutation", async () => {
    const logAction = jest.fn();
    const models = { AuditLog: { logAction } };
    const transaction = {};
    const hooks = [];
    for (const type of ['User', 'Room', 'Reservation', 'SupportTicket', 'RecurringMeeting', 'Setting', 'Department', 'ProposedAlternative', 'Notification']) {
      models[type] = { addHook: (event, fn) => hooks.push({ event, fn, type }) };
    }
    require('../services/businessAudit').registerBusinessAudit(models);
    for (const type of Object.keys(models).filter(type => type !== 'AuditLog')) {
      for (const event of ['afterCreate', 'afterUpdate', 'afterDestroy']) {
        if (type === 'Notification' && event === 'afterUpdate') continue;
        const { fn } = hooks.find(h => h.type === type && h.event === event);
        await fn({ id: 8, changed: () => [] }, { manual: true, transaction });
        expect(logAction).toHaveBeenLastCalledWith(expect.objectContaining({ cible_type: type }), { transaction });
      }
    }
  });

  test("AuditLog transmet les options à la création du journal", () => {
    const auditLogSource = fs.readFileSync(
      path.join(__dirname, "..", "models", "AuditLog.js"),
      "utf8"
    );

    expect(auditLogSource).toContain("AuditLog.logAction = async function(actionData, options = {})");
    expect(auditLogSource).toContain("AuditLog.create(logData, options)");
  });
});

describe("Traçabilité des décisions", () => {
  test("le refus est aussi enregistré dans l'historique du demandeur", () => {
    const routeSource = fs.readFileSync(
      path.join(__dirname, "..", "routes", "reservations.js"),
      "utf8"
    );

    expect(routeSource).toContain("action: 'Refus reçu'");
    expect(routeSource).toContain("user_id: reservation.user_id");
    expect(routeSource).toContain("motif_refus: rejection_reason.trim()");
  });
});
