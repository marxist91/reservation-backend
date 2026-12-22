const express = require("express");
const request = require("supertest");
const {
  loginAccountLimiter,
  supportTicketCreationLimiter
} = require("../middlewares/rateLimits");
const { createLoginProgressiveDelay } = require("../middlewares/loginProtection");

describe("Limites contre les abus", () => {
  test("limite les échecs répétés pour un même identifiant de connexion", async () => {
    const app = express();
    app.use(express.json());
    app.post("/login", loginAccountLimiter, (_req, res) => {
      res.status(401).json({ message: "Email ou mot de passe incorrect" });
    });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await request(app)
        .post("/login")
        .send({ email: "agent@pal.tg" })
        .expect(401);
    }

    const blocked = await request(app)
      .post("/login")
      .send({ email: "AGENT@PAL.TG" })
      .expect(429);

    expect(blocked.body.message).toBe("Trop de tentatives de connexion. Réessayez dans 15 minutes.");
  });

  test("limite la création de tickets par utilisateur connecté", async () => {
    const app = express();
    app.post(
      "/tickets",
      (req, _res, next) => {
        req.user = { id: 17 };
        next();
      },
      supportTicketCreationLimiter,
      (_req, res) => res.sendStatus(201)
    );

    for (let attempt = 0; attempt < 10; attempt += 1) {
      await request(app).post("/tickets").expect(201);
    }

    await request(app).post("/tickets").expect(429);
  });

  test("ralentit progressivement les échecs sans transmettre l'identifiant à l'alerte", async () => {
    const schedule = jest.fn((callback) => callback());
    const onRepeatedFailure = jest.fn();
    const progressiveDelay = createLoginProgressiveDelay({
      delaySteps: [0, 0, 250, 500],
      schedule,
      onRepeatedFailure
    });
    const app = express();
    app.use(express.json());
    app.post("/login", progressiveDelay, (_req, res) => {
      res.status(401).json({ message: "Email ou mot de passe incorrect" });
    });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await request(app)
        .post("/login")
        .send({ email: "agent@pal.tg" })
        .expect(401);
    }

    expect(schedule).toHaveBeenCalledWith(expect.any(Function), 250);
    expect(onRepeatedFailure).toHaveBeenCalledWith({ attempts: 3 });
    expect(JSON.stringify(onRepeatedFailure.mock.calls)).not.toContain("agent@pal.tg");
  });

  test("le serveur impose une limite aux corps JSON et formulaires", () => {
    const fs = require("fs");
    const path = require("path");
    const source = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");

    expect(source).toContain('express.json({ limit: "100kb" })');
    expect(source).toContain('limit: "100kb", parameterLimit: 100');
  });
});
