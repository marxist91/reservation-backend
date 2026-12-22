const express = require("express");
const request = require("supertest");

jest.mock("../models", () => ({
  AuditLog: { logAction: jest.fn() },
  User: {
    count: jest.fn(),
    findOne: jest.fn(),
    create: jest.fn(),
    findAll: jest.fn(),
    findByPk: jest.fn()
  },
  Reservation: {
    findOne: jest.fn(),
    findAll: jest.fn(),
    create: jest.fn(),
    findByPk: jest.fn(),
    sequelize: {
      transaction: jest.fn()
    }
  },
  History: {
    create: jest.fn(),
    findAll: jest.fn()
  },
  Notification: {
    create: jest.fn(),
    findByPk: jest.fn(),
    findAll: jest.fn(),
    update: jest.fn()
  },
  SupportTicket: {
    create: jest.fn(),
    findAll: jest.fn(),
    findByPk: jest.fn()
  },
  Setting: {
    getSettings: jest.fn(),
    findOne: jest.fn(),
    updateSettings: jest.fn(),
    rawAttributes: {}
  },
  Room: {
    findAll: jest.fn(),
    findByPk: jest.fn()
  },
  Department: {
    findByPk: jest.fn(),
    findOne: jest.fn()
  },
  ProposedAlternative: {
    findAll: jest.fn(),
    findByPk: jest.fn(),
    create: jest.fn()
  },
  sequelize: {
    authenticate: jest.fn(),
    getDialect: jest.fn(() => "mysql"),
    databaseVersion: jest.fn(),
    transaction: jest.fn(async (options, work) => {
      const callback = typeof options === "function" ? options : work;
      const transaction = {
        LOCK: { UPDATE: "UPDATE" },
        finished: false,
        commit: jest.fn(async () => { transaction.finished = "commit"; }),
        rollback: jest.fn(async () => { transaction.finished = "rollback"; })
      };
      return callback ? callback(transaction) : transaction;
    }),
    config: { database: "reservation_test", host: "db-interne", port: 3306 }
  }
}));

jest.mock("../middlewares/authMiddleware", () => (req, res, next) => {
  const role = req.get("x-test-role");
  if (!role) {
    return res.status(401).json({ error: "Token manquant" });
  }

  req.user = {
    id: Number.parseInt(req.get("x-test-user-id") || "1", 10),
    email: "admin@pal.tg",
    role
  };
  return next();
});

jest.mock("../services/emailService", () => ({
  isReady: jest.fn(() => false),
  sendEmail: jest.fn(),
  sendReservationValidated: jest.fn(() => Promise.resolve()),
  sendReservationRejected: jest.fn(() => Promise.resolve()),
  getBaseTemplate: jest.fn()
}));

const { User, Reservation, History, Notification, SupportTicket, Setting, Room, ProposedAlternative, sequelize } = require("../models");
const authRouter = require("../routes/auth");
const usersRouter = require("../routes/users");
const clearHistoryRouter = require("../routes/clearHistory");
const settingsRouter = require("../routes/settings");
const reservationsRouter = require("../routes/reservations");
const alternativesRouter = require("../routes/alternatives");
const historyRouter = require("../routes/history");
const notificationsRouter = require("../routes/notifications");
const supportRouter = require("../routes/support");
const metaRouter = require("../routes/meta");
const fs = require("fs");
const path = require("path");
const { Op } = require("sequelize");

const validUser = {
  nom: "Mensah",
  prenom: "Ama",
  email: "ama.mensah@pal.tg",
  password: "Motdepasse1!",
  role: "responsable"
};

const buildApp = () => {
  const app = express();
  app.use(express.json());
  app.use("/api", authRouter);
  app.use("/api/users", usersRouter);
  app.use(clearHistoryRouter);
  app.use("/api/settings", settingsRouter);
  app.use("/api/reservations", reservationsRouter);
  app.use("/api/alternatives", alternativesRouter);
  app.use("/api/history", historyRouter);
  app.use("/api/notifications", notificationsRouter);
  app.use("/api/support", supportRouter);
  app.use("/api", metaRouter);
  return app;
};
const server = require("./httpServer.cjs")(buildApp());

describe("Création de membres réservée à l'administrateur", () => {
  test("l'ancienne inscription publique n'existe plus", async () => {
    await request(server)
      .post("/api/register")
      .send(validUser)
      .expect(404);
  });

  test("refuse une création sans authentification", async () => {
    await request(server)
      .post("/api/users")
      .send(validUser)
      .expect(401);
  });

  test.each(["user", "responsable"])("refuse le rôle connecté %s", async (role) => {
    await request(server)
      .post("/api/users")
      .set("x-test-role", role)
      .send(validUser)
      .expect(403);
  });

  test("autorise l'admin, conserve le rôle choisi et masque le mot de passe", async () => {
    User.findOne.mockResolvedValue(null);
    User.create.mockResolvedValue({
      id: 42,
      ...validUser,
      actif: true,
      createdAt: new Date("2026-09-03T10:00:00Z"),
      updatedAt: new Date("2026-09-03T10:00:00Z")
    });
    History.create.mockResolvedValue({ id: 7 });

    const response = await request(server)
      .post("/api/users")
      .set("x-test-role", "admin")
      .send(validUser)
      .expect(201);

    expect(User.create).toHaveBeenCalledWith(expect.objectContaining({
      email: validUser.email,
      role: "responsable"
    }));
    expect(response.body.user.password).toBeUndefined();
    expect(History.create).toHaveBeenCalledWith(expect.objectContaining({
      user_id: 1,
      details: expect.objectContaining({
        created_user_id: 42,
        created_user_role: "responsable"
      })
    }));
  });
});

describe("Conservation des données lors du retrait d'un compte", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("désactive la suppression complète", async () => {
    const response = await request(server)
      .delete("/api/users/12/full")
      .set("x-test-role", "admin")
      .expect(410);

    expect(response.body.error).toMatch(/suppression définitive est désactivée/i);
    expect(User.findByPk).not.toHaveBeenCalled();
  });

  test("convertit une ancienne suppression en désactivation auditée", async () => {
    const targetUser = {
      id: 12,
      email: "agent@pal.tg",
      actif: true,
      save: jest.fn()
    };
    User.findByPk.mockResolvedValue(targetUser);
    History.create.mockResolvedValue({ id: 91 });

    const response = await request(server)
      .delete("/api/users/12")
      .set("x-test-role", "admin")
      .set("x-test-user-id", "1")
      .expect(200);

    expect(targetUser.actif).toBe(false);
    expect(targetUser.save).toHaveBeenCalledWith(expect.objectContaining({ transaction: expect.any(Object) }));
    expect(History.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 1,
        type: "DESACTIVATION_UTILISATEUR",
        details: expect.objectContaining({ target_user_id: 12, nouveau_actif: false })
      }),
      expect.objectContaining({ transaction: expect.any(Object) })
    );
    expect(response.body).toEqual(expect.objectContaining({ id: 12, actif: false }));
  });

  test("empêche un administrateur de désactiver son propre compte", async () => {
    await request(server)
      .delete("/api/users/1")
      .set("x-test-role", "admin")
      .set("x-test-user-id", "1")
      .expect(409);

    expect(User.findByPk).not.toHaveBeenCalled();
  });
});

describe("Conservation de l'historique d'audit", () => {
  test("refuse la suppression sans authentification", async () => {
    await request(server)
      .delete("/admin/history/clear")
      .expect(401);
  });

  test.each(["user", "responsable"])("refuse la suppression au rôle %s", async (role) => {
    await request(server)
      .delete("/admin/history/clear")
      .set("x-test-role", role)
      .expect(403);
  });

  test("désactive aussi la suppression globale pour l'admin", async () => {
    const response = await request(server)
      .delete("/admin/history/clear")
      .set("x-test-role", "admin")
      .expect(410);

    expect(response.body.success).toBe(false);
    expect(History.destroy).toBeUndefined();
  });
});

describe("Diagnostics d'email", () => {
  test("les trois routes publiques ont été retirées du serveur", () => {
    const serverSource = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");

    expect(serverSource).not.toContain('app.get("/api/test-email"');
    expect(serverSource).not.toContain('app.get("/api/test-resend"');
    expect(serverSource).not.toContain('app.get("/api/test-sendgrid"');
  });

  test("le diagnostic restant refuse un visiteur", async () => {
    await request(server)
      .post("/api/settings/test-email")
      .expect(401);
  });

  test.each(["user", "responsable"])("le diagnostic restant refuse le rôle %s", async (role) => {
    await request(server)
      .post("/api/settings/test-email")
      .set("x-test-role", role)
      .expect(403);
  });

  test("limite le diagnostic admin à trois tentatives par fenêtre", async () => {
    const app = server;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await request(app)
        .post("/api/settings/test-email")
        .set("x-test-role", "admin")
        .expect(400);
    }

    await request(app)
      .post("/api/settings/test-email")
      .set("x-test-role", "admin")
      .expect(429);
  });
});

describe("Thème public sans paramètres sensibles", () => {
  test("expose uniquement les quatre réglages visuels sans authentification", async () => {
    Setting.getSettings.mockResolvedValue({
      primary_color: "#003b73",
      secondary_color: "#f5a623",
      dark_mode: false,
      compact_mode: true,
      smtp_host: "smtp.example.test",
      smtp_password: "ne-doit-jamais-sortir",
      min_password_length: 12
    });

    const response = await request(server)
      .get("/api/settings/appearance")
      .expect(200);

    expect(response.body).toEqual({
      primary_color: "#003b73",
      secondary_color: "#f5a623",
      dark_mode: false,
      compact_mode: true
    });
    expect(response.body.smtp_host).toBeUndefined();
    expect(response.body.smtp_password).toBeUndefined();
    expect(response.body.min_password_length).toBeUndefined();
    expect(response.headers["cache-control"]).toContain("max-age=300");
  });

  test("ne renvoie jamais le mot de passe SMTP dans les paramètres admin", async () => {
    Setting.getSettings.mockResolvedValue({
      toJSON: () => ({
        id: 1,
        smtp_host: "smtp.example.test",
        smtp_password: "secret-stocke",
        primary_color: "#003b73"
      })
    });

    const response = await request(server)
      .get("/api/settings")
      .set("x-test-role", "admin")
      .expect(200);

    expect(response.body.smtp_password).toBeUndefined();
    expect(response.body.smtp_password_configured).toBe(true);
  });

  test("un mot de passe SMTP vide conserve le secret existant", async () => {
    Setting.rawAttributes = { id: {}, smtp_host: {}, smtp_password: {} };
    Setting.updateSettings.mockResolvedValue({
      toJSON: () => ({ smtp_host: "smtp.nouveau.test", smtp_password: "secret-stocke" })
    });

    await request(server)
      .put("/api/settings")
      .set("x-test-role", "admin")
      .send({ smtp_host: "smtp.nouveau.test", smtp_password: "" })
      .expect(200);

    expect(Setting.updateSettings).toHaveBeenCalledWith({
      smtp_host: "smtp.nouveau.test"
    });
  });
});

describe("Statut initial d'une réservation", () => {
  // Garder le créneau du jeudi 10 septembre dans la fenêtre de réservation.
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout'] });
    jest.setSystemTime(new Date('2026-09-07T08:00:00Z'));
    Room.findByPk.mockResolvedValue({ id: 3, statut: "disponible", capacite: 20 });
    Setting.findOne.mockResolvedValue(null);
  });

  afterEach(() => jest.useRealTimers());

  test("ignore un statut privilégié envoyé par le client", async () => {
    Reservation.findOne.mockResolvedValue(null);
    Reservation.create.mockImplementation(async (payload) => ({ id: 81, ...payload }));
    Reservation.findByPk.mockResolvedValue({
      id: 81,
      date_debut: new Date("2026-09-10T09:00:00"),
      date_fin: new Date("2026-09-10T10:00:00"),
      motif: "Réunion de service",
      salle: { nom: "Salle Togo" },
      utilisateur: { nom: "Mensah", prenom: "Ama", email: "ama.mensah@pal.tg" },
      department: null
    });
    User.findAll.mockResolvedValue([]);
    Setting.getSettings.mockResolvedValue(null);

    const response = await request(server)
      .post("/api/reservations/create")
      .set("x-test-role", "user")
      .send({
        room_id: 3,
        date: "2026-09-10",
        heure_debut: "09:00",
        heure_fin: "10:00",
        motif: "Réunion de service",
        statut: "validee"
      })
      .expect(201);

    expect(Reservation.create).toHaveBeenCalledWith(
      expect.objectContaining({ statut: "en_attente" }),
      expect.objectContaining({ transaction: expect.any(Object) })
    );
    expect(response.body.reservation.statut).toBe("en_attente");
  });

  test("verrouille la salle avant de vérifier le conflit", async () => {
    Reservation.findOne.mockResolvedValue({
      id: 82,
      date_debut: new Date("2026-09-10T09:30:00"),
      date_fin: new Date("2026-09-10T10:30:00"),
      statut: "validee"
    });

    await request(server)
      .post("/api/reservations/create")
      .set("x-test-role", "user")
      .send({
        room_id: 3,
        date: "2026-09-10",
        heure_debut: "09:00",
        heure_fin: "10:00",
        motif: "Réunion de contrôle"
      })
      .expect(409);

    expect(sequelize.transaction.mock.calls.at(-1)[0]).toEqual({ isolationLevel: "READ COMMITTED" });
    const transaction = Room.findByPk.mock.calls.at(-1)[1].transaction;
    expect(Room.findByPk).toHaveBeenCalledWith(3, {
      transaction,
      lock: "UPDATE"
    });
    expect(Reservation.findOne.mock.calls.at(-1)[0].transaction).toBe(transaction);
    expect(Reservation.create).not.toHaveBeenCalled();
  });

  test("refuse un nombre de participants supérieur à la capacité", async () => {
    await request(server)
      .post("/api/reservations/create")
      .set("x-test-role", "user")
      .send({
        room_id: 3,
        date: "2026-09-10",
        heure_debut: "09:00",
        heure_fin: "10:00",
        nombre_participants: 21
      })
      .expect(400);

    expect(Reservation.findOne).not.toHaveBeenCalled();
    expect(Reservation.create).not.toHaveBeenCalled();
  });
});

describe("Calendrier public", () => {
  test("ne demande à la base que les réservations validées", async () => {
    Reservation.findAll.mockResolvedValue([]);

    await request(server)
      .get("/api/reservations/all-public")
      .expect(200, { data: [] });

    const query = Reservation.findAll.mock.calls[0][0];
    expect(query.where.statut).toBe("validee");
  });
});

describe("Accès à l'historique d'une réservation", () => {
  beforeEach(() => {
    Reservation.findByPk.mockResolvedValue({ id: 77, user_id: 2 });
    History.findAll.mockResolvedValue([{ id: 10, reservation_id: 77 }]);
  });

  test("refuse un autre utilisateur", async () => {
    await request(server)
      .get("/api/history/reservation/77")
      .set("x-test-role", "user")
      .set("x-test-user-id", "1")
      .expect(403);

    expect(History.findAll).not.toHaveBeenCalled();
  });

  test.each([
    ["propriétaire", "user", "2"],
    ["responsable global", "responsable", "1"],
    ["administrateur", "admin", "1"]
  ])("autorise le %s", async (_label, role, userId) => {
    await request(server)
      .get("/api/history/reservation/77")
      .set("x-test-role", role)
      .set("x-test-user-id", userId)
      .expect(200);

    expect(History.findAll).toHaveBeenCalledWith(expect.objectContaining({
      where: { reservation_id: 77 }
    }));
  });
});

describe("Portée de l'historique global", () => {
  test("un responsable reçoit uniquement les événements liés aux réservations", async () => {
    History.findAll.mockResolvedValue([]);

    await request(server)
      .get("/api/history")
      .set("x-test-role", "responsable")
      .expect(200, []);

    const query = History.findAll.mock.calls[0][0];
    expect(query.where.reservation_id[Op.ne]).toBeNull();
  });

  test("l'administrateur conserve l'historique complet", async () => {
    History.findAll.mockResolvedValue([]);

    await request(server)
      .get("/api/history")
      .set("x-test-role", "admin")
      .expect(200, []);

    expect(History.findAll.mock.calls[0][0].where).toBeUndefined();
  });
});

describe("Notifications personnelles", () => {
  test("un responsable ne peut pas lire la notification d'un autre destinataire", async () => {
    Notification.findByPk.mockResolvedValue({ user_id: 2, save: jest.fn() });

    await request(server)
      .put("/api/notifications/8/read")
      .set("x-test-role", "responsable")
      .set("x-test-user-id", "1")
      .expect(403);
  });

  test("marquer tout comme lu ne touche que les notifications du compte", async () => {
    Notification.update.mockResolvedValue([2]);

    await request(server)
      .put("/api/notifications/read-all")
      .set("x-test-role", "responsable")
      .set("x-test-user-id", "1")
      .expect(200);

    expect(Notification.update).toHaveBeenCalledWith(
      { lu: true },
      { where: { user_id: 1, lu: false } }
    );
  });

  test("même un admin ne supprime pas la notification personnelle d'un autre compte", async () => {
    Notification.findByPk.mockResolvedValue({ user_id: 2, destroy: jest.fn() });

    await request(server)
      .delete("/api/notifications/8")
      .set("x-test-role", "admin")
      .set("x-test-user-id", "1")
      .expect(403);
  });
});

describe("Tickets de support", () => {
  test("un utilisateur ne consulte pas le ticket d'un autre utilisateur", async () => {
    SupportTicket.findByPk.mockResolvedValue({ id: 12, user_id: 2 });

    await request(server)
      .get("/api/support/tickets/12")
      .set("x-test-role", "user")
      .set("x-test-user-id", "1")
      .expect(403);
  });

  test("un utilisateur ne ferme pas le ticket d'un autre utilisateur", async () => {
    SupportTicket.findByPk.mockResolvedValue({ id: 12, user_id: 2, update: jest.fn() });

    await request(server)
      .put("/api/support/tickets/12/close")
      .set("x-test-role", "user")
      .set("x-test-user-id", "1")
      .expect(403);
  });

  test("l'administrateur conserve la vue globale des tickets", async () => {
    SupportTicket.findAll.mockResolvedValue([]);

    await request(server)
      .get("/api/support/tickets")
      .set("x-test-role", "admin")
      .expect(200, []);

    expect(SupportTicket.findAll).toHaveBeenCalledWith(expect.objectContaining({
      where: {}
    }));
  });
});

describe("Modification contrôlée d'une réservation", () => {
  test.each([
    ["propriétaire", { user_id: 99 }],
    ["validateur", { validee_par: 99 }],
    ["groupe", { group_id: "groupe-falsifie" }],
    ["récurrence", { recurring_meeting_id: 99 }]
  ])("refuse la modification du champ système %s", async (_label, payload) => {
    await request(server)
      .put("/api/reservations/update/81")
      .set("x-test-role", "responsable")
      .send(payload)
      .expect(400);

    expect(Reservation.findByPk).not.toHaveBeenCalled();
  });

  test("refuse un changement de statut hors de la route de décision", async () => {
    await request(server)
      .put("/api/reservations/update/81")
      .set("x-test-role", "responsable")
      .send({ statut: "validee" })
      .expect(400);
  });

  test("accepte un champ métier autorisé et journalise avant/après", async () => {
    const state = {
      id: 81,
      user_id: 2,
      statut: "en_attente",
      motif: "Ancien motif",
      date: "2026-09-10",
      heure_debut: "09:00",
      heure_fin: "10:00",
      utilisateur: { nom: "Ama", email: "ama@pal.tg" },
      salle: { nom: "Salle Togo" }
    };
    const reservation = {
      ...state,
      toJSON: jest.fn(() => ({ ...state, motif: reservation.motif })),
      set: jest.fn((updates) => Object.assign(reservation, updates)),
      validate: jest.fn(),
      save: jest.fn()
    };
    Reservation.findByPk.mockResolvedValue(reservation);
    History.create.mockResolvedValue({ id: 90 });

    await request(server)
      .put("/api/reservations/update/81")
      .set("x-test-role", "responsable")
      .send({ motif: "Nouveau motif" })
      .expect(200);

    expect(reservation.set).toHaveBeenCalledWith({ motif: "Nouveau motif" });
    expect(History.create).toHaveBeenCalledWith(expect.objectContaining({
      details: expect.objectContaining({
        champs_modifies: ["motif"],
        avant: { motif: "Ancien motif" },
        apres: { motif: "Nouveau motif" }
      })
    }));
  });
});

describe("Transitions contrôlées des réservations", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Room.findByPk.mockResolvedValue({ id: 44 });
    Reservation.findOne.mockResolvedValue(null);
  });
  test("un responsable peut valider une demande de n'importe quelle salle avec traçabilité", async () => {
    const reservation = {
      id: 91,
      room_id: 44,
      date_debut: new Date('2026-10-01T09:00:00Z'),
      date_fin: new Date('2026-10-01T10:00:00Z'),
      user_id: 7,
      statut: "en_attente",
      rejection_reason: null,
      validee_par: null,
      validee_le: null,
      salle: { id: 44, nom: "Salle extérieure au responsable" },
      utilisateur: { id: 7, nom: "Mensah", prenom: "Ama", email: "ama@pal.tg" },
      save: jest.fn()
    };
    Reservation.findByPk.mockResolvedValue(reservation);
    History.create.mockResolvedValue({ id: 1 });
    Notification.create.mockResolvedValue({ id: 2 });

    await request(server)
      .put("/api/reservations/validate/91")
      .set("x-test-role", "responsable")
      .set("x-test-user-id", "5")
      .send({ action: "valider" })
      .expect(200);

    expect(reservation.statut).toBe("validee");
    expect(reservation.validee_par).toBe(5);
    expect(reservation.validee_le).toBeInstanceOf(Date);
    expect(reservation.save).toHaveBeenCalledWith({ transaction: expect.any(Object) });
    expect(History.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 5,
        details: expect.objectContaining({
          ancien_statut: "en_attente",
          nouveau_statut: "validee",
          decideur_id: 5,
          decide_le: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/)
        })
      }),
      expect.objectContaining({ transaction: expect.any(Object) })
    );
  });

  test("un responsable peut refuser une demande de n'importe quelle salle avec motif et traçabilité", async () => {
    const reservation = {
      id: 94,
      user_id: 7,
      statut: "en_attente",
      rejection_reason: null,
      salle: { id: 45, nom: "Salle sans affectation particulière" },
      utilisateur: { id: 7, nom: "Mensah", prenom: "Ama", email: "ama@pal.tg" },
      save: jest.fn()
    };
    Reservation.findByPk.mockResolvedValue(reservation);
    History.create.mockResolvedValue({ id: 1 });
    Notification.create.mockResolvedValue({ id: 2 });

    await request(server)
      .put("/api/reservations/validate/94")
      .set("x-test-role", "responsable")
      .set("x-test-user-id", "5")
      .send({ action: "refuser", rejection_reason: "Créneau indisponible" })
      .expect(200);

    expect(reservation.statut).toBe("rejetee");
    expect(reservation.rejection_reason).toBe("Créneau indisponible");
    expect(reservation.save).toHaveBeenCalledWith({ transaction: expect.any(Object) });
    expect(History.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 5,
        details: expect.objectContaining({
          ancien_statut: "en_attente",
          nouveau_statut: "rejetee",
          motif_refus: "Créneau indisponible",
          decideur_id: 5,
          decide_le: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/)
        })
      }),
      expect.objectContaining({ transaction: expect.any(Object) })
    );
  });

  test("la recherche de salles autorise les créneaux contigus et exclut la demande examinée", async () => {
    Room.findAll.mockResolvedValueOnce([{ id: 2 }, { id: 3 }]);
    Reservation.findAll.mockResolvedValueOnce([{ room_id: 2 }]);
    const response = await request(server).get("/api/alternatives/available-rooms")
      .set("x-test-role", "responsable")
      .query({ date: "2026-09-07", startTime: "10:00", endTime: "11:00", excludeReservationId: 57 })
      .expect(200);
    expect(response.body).toEqual([{ id: 3 }]);
    expect(Reservation.findAll.mock.calls[0][0].where).toEqual({
      id: { [Op.ne]: 57 },
      statut: { [Op.in]: ["en_attente", "validee"] },
      date_debut: { [Op.lt]: new Date("2026-09-07T11:00:00Z") },
      date_fin: { [Op.gt]: new Date("2026-09-07T10:00:00Z") }
    });
  });

  test.each([false, true])("refus et alternative dans une même transaction, conflit %s", async occupied => {
    const start = new Date();
    start.setUTCDate(start.getUTCDate() + 1);
    start.setUTCHours(9, 0, 0, 0);
    const end = new Date(+start + 3600000);
    Setting.findOne.mockResolvedValue({ working_days: [0, 1, 2, 3, 4, 5, 6] });
    Room.findByPk.mockImplementation(async id => ({ id, statut: "disponible", capacite: 25 }));
    const row = { id: 94, room_id: 45, user_id: 7, statut: "en_attente", save: jest.fn() };
    Reservation.findByPk.mockResolvedValue(row);
    Reservation.findOne.mockResolvedValue(occupied ? { id: 99 } : null);
    await request(server).put("/api/reservations/validate/94")
      .set("x-test-role", "responsable").set("x-test-user-id", "5")
      .send({ action: "refuser", rejection_reason: "Indisponible", proposed_alternative: {
        proposed_room_id: 42, proposed_date_debut: start, proposed_date_fin: end, motif: "  Même étage  "
      } }).expect(occupied ? 409 : 200);
    expect(Room.findByPk.mock.calls.map(([id]) => id)).toEqual([42, 45]);
    expect(Reservation.findOne.mock.calls[0][0].where).toEqual(expect.objectContaining({
      room_id: 42, date_debut: { [Op.lt]: end }, date_fin: { [Op.gt]: start }
    }));
    if (occupied) {
      expect(row.save).not.toHaveBeenCalled();
      expect(ProposedAlternative.create).not.toHaveBeenCalled();
      expect(Notification.create).not.toHaveBeenCalled();
      expect(History.create).not.toHaveBeenCalled();
    } else {
      expect(ProposedAlternative.create).toHaveBeenCalledWith(expect.objectContaining({
        original_reservation_id: 94, proposed_room_id: 42, motif: "Même étage", proposed_by: 5
      }), row.save.mock.calls[0][0]);
      expect(row.statut).toBe("rejetee");
    }
  });

  test("un conflit validé refuse la décision sans notification ni historique", async () => {
    const reservation = { id: 95, room_id: 44, user_id: 7, statut: 'en_attente',
      date_debut: new Date('2026-10-01T09:00:00Z'), date_fin: new Date('2026-10-01T10:00:00Z'), save: jest.fn() };
    Reservation.findByPk.mockResolvedValue(reservation);
    Reservation.findOne.mockResolvedValue({ id: 96, statut: 'validee' });
    await request(server).put('/api/reservations/validate/95')
      .set('x-test-role', 'responsable').send({ action: 'valider' }).expect(409);
    expect(reservation.statut).toBe('en_attente');
    expect(reservation.save).not.toHaveBeenCalled();
    expect(History.create).not.toHaveBeenCalled();
    expect(Notification.create).not.toHaveBeenCalled();
    expect(Reservation.findOne).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ room_id: 44, statut: 'validee' }), lock: 'UPDATE', transaction: expect.any(Object)
    }));
  });

  test.each(["validee", "rejetee", "annulee", "terminee"])(
    "refuse de valider une réservation déjà au statut %s",
    async (statut) => {
      const reservation = {
        id: 92,
        user_id: 7,
        statut,
        salle: { nom: "Salle Togo" },
        utilisateur: { email: "ama@pal.tg" },
        save: jest.fn()
      };
      Reservation.findByPk.mockResolvedValue(reservation);

      await request(server)
        .put("/api/reservations/validate/92")
        .set("x-test-role", "responsable")
        .send({ action: "valider" })
        .expect(409);

      expect(reservation.save).not.toHaveBeenCalled();
    }
  );

  test("refuse une action de décision inconnue", async () => {
    await request(server)
      .put("/api/reservations/validate/92")
      .set("x-test-role", "responsable")
      .send({ action: "confirmer" })
      .expect(400);

    expect(Reservation.findByPk).not.toHaveBeenCalled();
  });

  test("interdit l'annulation d'une réservation terminée", async () => {
    const reservation = {
      id: 93,
      user_id: 1,
      statut: "terminee",
      salle: { nom: "Salle Togo" },
      save: jest.fn()
    };
    Reservation.findByPk.mockResolvedValue(reservation);

    await request(server)
      .put("/api/reservations/cancel/93")
      .set("x-test-role", "user")
      .set("x-test-user-id", "1")
      .expect(409);

    expect(reservation.save).not.toHaveBeenCalled();
  });
});

describe("Métadonnées et diagnostic public", () => {
  test("le healthcheck public reste minimal", async () => {
    const response = await request(server)
      .get("/api/healthcheck")
      .expect(200);

    expect(response.body).toEqual({
      status: "ok",
      service: "reservation-salles",
      version: expect.any(String)
    });
    expect(response.body.database).toBeUndefined();
    expect(response.body.environment).toBeUndefined();
  });

  test.each(["meta", "version", "info"])("refuse l'accès public à /api/%s", async (endpoint) => {
    await request(server)
      .get(`/api/${endpoint}`)
      .expect(401);
  });

  test.each(["meta", "version", "info"])("refuse le rôle utilisateur sur /api/%s", async (endpoint) => {
    await request(server)
      .get(`/api/${endpoint}`)
      .set("x-test-role", "user")
      .expect(403);
  });

  test("autorise l'administrateur à consulter le diagnostic détaillé", async () => {
    const { sequelize } = require("../models");
    sequelize.authenticate.mockResolvedValue(undefined);
    sequelize.databaseVersion.mockResolvedValue("test-version");

    const response = await request(server)
      .get("/api/meta")
      .set("x-test-role", "admin")
      .expect(200);

    expect(response.body.base_données.statut).toBe("CONNECTÉ");
  });
});

describe("Espace personnel et propositions", () => {
  test.each(["admin", "responsable", "user"])("les lectures du profil %s restent personnelles", async role => {
    Reservation.findAll.mockResolvedValueOnce([]);
    ProposedAlternative.findAll.mockResolvedValueOnce([]);
    for (const path of ["/api/reservations/mine", "/api/alternatives/pending"]) {
      await request(server).get(path).query({ user_id: 4 })
        .set("x-test-role", role).set("x-test-user-id", "7").expect(200, []);
    }
    expect(Reservation.findAll.mock.calls[0][0].where).toEqual({ user_id: 7 });
    const query = ProposedAlternative.findAll.mock.calls[0][0];
    expect(query.where).toEqual({ status: "pending" });
    expect(query.include).toContainEqual(expect.objectContaining({
      as: "originalReservation", required: true, where: { user_id: 7 }
    }));
  });

  test("un refus verrouille la proposition et enregistre la notification dans la même transaction", async () => {
    const offer = { originalReservation: { user_id: 7 }, proposed_by: 4, status: "pending", save: jest.fn() };
    ProposedAlternative.findByPk.mockResolvedValue(offer);
    const respond = () => request(server).post("/api/alternatives/6/reject")
      .set("x-test-role", "user").set("x-test-user-id", "7").send({});
    await respond().expect(200);
    await respond().expect(400);
    expect(offer.status).toBe("rejected");
    expect(offer.save).toHaveBeenCalledTimes(1);
    const { transaction, lock } = ProposedAlternative.findByPk.mock.calls[0][1];
    expect(lock).toBe(transaction.LOCK.UPDATE);
    expect(offer.save).toHaveBeenCalledWith({ transaction });
    expect(Notification.create).toHaveBeenCalledWith(expect.objectContaining({ type: "alternative_rejected", user_id: 4 }), { transaction });
  });

  test.each(["reject", "accept"])("le propriétaire seul peut répondre avec %s", async action => {
    const offer = { originalReservation: { user_id: 7 }, status: "pending", save: jest.fn() };
    ProposedAlternative.findByPk.mockResolvedValueOnce(offer);
    await request(server).post("/api/alternatives/6/" + action)
      .set("x-test-role", "admin").set("x-test-user-id", "3").send({}).expect(403);
    expect(offer.save).not.toHaveBeenCalled();
  });

  test.each([true, false])("acceptation avec contrôle du département et de la disponibilité, conflit %s", async conflict => {
    const start = new Date();
    start.setUTCDate(start.getUTCDate() + 1);
    start.setUTCHours(9, 0, 0, 0);
    Setting.findOne.mockResolvedValueOnce({ working_days: [0, 1, 2, 3, 4, 5, 6] });
    const offer = { originalReservation: { user_id: 7, department_id: 19, motif: "Réunion", nombre_participants: 8 },
      proposed_room_id: 3, proposedRoom: { nom: "Salle A" }, proposed_date_debut: start,
      proposed_date_fin: new Date(+start + 3600000), status: "pending", save: jest.fn() };
    ProposedAlternative.findByPk.mockResolvedValueOnce(offer);
    Room.findByPk.mockResolvedValueOnce({ statut: "disponible", capacite: 12 });
    Reservation.findOne.mockResolvedValueOnce(conflict ? { id: 90 } : null);
    Reservation.create.mockResolvedValue({ id: 123 });
    await request(server).post("/api/alternatives/6/accept").set("x-test-role", "user")
      .set("x-test-user-id", "7").send({}).expect(conflict ? 409 : 200);
    if (conflict) {
      expect(offer.status).toBe("pending");
      expect(Reservation.create).not.toHaveBeenCalled();
      expect(Notification.create).not.toHaveBeenCalled();
    } else {
      expect(offer.status).toBe("accepted");
      expect(Reservation.create).toHaveBeenCalledWith(expect.objectContaining({
        user_id: 7, department_id: 19, room_id: 3, statut: "validee", motif: "Réunion"
      }), offer.save.mock.calls[0][0]);
    }
  });
});

test.each([true, false])("registre paginé filtré par rôle et état actif %s", async actif => {
  User.count.mockResolvedValueOnce(0);
  User.findAll.mockResolvedValueOnce([]);
  const { body } = await request(server).get('/api/users/registry')
    .set('x-test-role', 'admin').query({ role: 'responsable', actif, limit: 25, offset: 25 }).expect(200);
  const where = { role: 'responsable', actif };
  expect(body.total).toBe(0);
  expect(User.count).toHaveBeenCalledWith({ where });
  expect(User.findAll).toHaveBeenCalledWith(expect.objectContaining({ where, limit: 25, offset: 25 }));
});

test("journalise le changement de rôle du bon compte sans recopier les coordonnées", async () => {
  const { AuditLog } = require('../models');
  const hooks = {};
  const models = { AuditLog };
  for (const key of ['User', 'Room', 'Reservation', 'SupportTicket', 'RecurringMeeting', 'Setting', 'Department', 'ProposedAlternative', 'Notification']) {
    models[key] = { addHook: (event, fn) => { hooks[key + event] = fn; } };
  }
  require('../services/businessAudit').registerBusinessAudit(models);
  const user = {
    id: 18, role: 'user', actif: true, session_version: 0,
    _previousDataValues: { role: 'user', actif: true, password: 'confidentiel' },
    changed: () => ['role', 'email', 'session_version'],
    save(options) {
      return hooks.UserafterUpdate({ ...this, dataValues: { ...this } }, options);
    }
  };
  User.findByPk.mockResolvedValueOnce(user);
  await request(server).put('/api/users/update/18').set('x-test-role', 'admin')
    .send({ role: 'responsable', email: 'test@exemple.tg' }).expect(200);
  await new Promise(resolve => setImmediate(resolve));
  expect(user.session_version).toBe(1);
  expect(AuditLog.logAction).toHaveBeenCalledWith(expect.objectContaining({
    cible_id: 18, ancien_etat: { role: 'user', actif: true },
    nouvel_etat: { role: 'responsable', actif: true },
    details: { champs_modifies: ['role', 'email'] }
  }), { transaction: expect.any(Object) });
});

describe('Lecture des notifications filtrées', () => {
  beforeEach(() => Notification.update.mockClear());
  test('limite la mise à jour à la sélection et au compte connecté', async () => {
    Notification.update.mockResolvedValue([1]);
    await request(server).put('/api/notifications/read-selection')
      .set('x-test-role', 'admin').set('x-test-user-id', '1')
      .send({ ids: [2, 3], user_id: 9 }).expect(200);
    expect(Notification.update).toHaveBeenCalledWith({ lu: true }, { where: { user_id: 1, lu: false, id: [2, 3] } });
  });
  test.each([[], [0], ['3'], null, [4.1], Array(1001).fill(7)].map(ids => [ids]))('refuse une sélection invalide %#', async ids => {
    await request(server).put('/api/notifications/read-selection')
      .set('x-test-role', 'user').set('x-test-user-id', '1').send({ ids }).expect(400);
    expect(Notification.update).not.toHaveBeenCalled();
  });
});
