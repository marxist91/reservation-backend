process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "test-jwt-secret-with-at-least-32-characters";

const express = require("express");
const jwt = require("jsonwebtoken");
const request = require("supertest");

jest.mock('../services/accessSessions', () => ({ findOpenSession: async () => 1 }));
jest.mock("../models", () => ({
  User: {
    findByPk: jest.fn()
  }
}));

const { User } = require("../models");
const authMiddleware = require("../middlewares/authMiddleware");
const {
  JWT_AUDIENCE,
  JWT_ISSUER,
  getJwtSecret
} = require("../config/jwt");

const buildApp = () => {
  const app = express();
  app.get("/protected", authMiddleware, (req, res) => res.json({ user: req.user }));
  return app;
};

const createToken = (overrides = {}, optionOverrides = {}) => jwt.sign(
  { id: 5, email: "ancien@pal.tg", role: "admin", sv: 0, ...overrides },
  process.env.JWT_SECRET,
  {
    algorithm: "HS256",
    audience: JWT_AUDIENCE,
    issuer: JWT_ISSUER,
    subject: "5",
    jwtid: "session-test-5",
    expiresIn: "1h",
    ...optionOverrides
  }
);

describe("Middleware JWT durci", () => {
  test("utilise l'état et le rôle actuels du compte en base", async () => {
    User.findByPk.mockResolvedValue({
      id: 5,
      nom: "Mensah",
      prenom: "Ama",
      email: "ama.mensah@pal.tg",
      role: "user",
      actif: true,
      session_version: 0
    });

    const response = await request(buildApp())
      .get("/protected")
      .set("Authorization", `Bearer ${createToken()}`)
      .expect(200);

    expect(response.body.user.role).toBe("user");
    expect(response.body.user.email).toBe("ama.mensah@pal.tg");
    expect(response.body.user.sessionId).toBe("session-test-5");
  });

  test("accepte aussi le JWT depuis le cookie HttpOnly", async () => {
    User.findByPk.mockResolvedValue({
      id: 5,
      nom: "Mensah",
      prenom: "Ama",
      email: "ama.mensah@pal.tg",
      role: "user",
      actif: true,
      session_version: 0
    });

    const response = await request(buildApp())
      .get("/protected")
      .set("Cookie", `pal_session=${createToken()}`)
      .expect(200);

    expect(response.body.user.id).toBe(5);
  });

  test.each([
    ["compte supprimé", null],
    ["compte désactivé", { id: 5, role: "user", actif: false }]
  ])("refuse immédiatement un %s", async (_label, databaseUser) => {
    User.findByPk.mockResolvedValue(databaseUser);

    await request(buildApp())
      .get("/protected")
      .set("Authorization", `Bearer ${createToken()}`)
      .expect(401);
  });

  test("refuse un jeton d'un autre émetteur", async () => {
    const token = createToken({}, { issuer: "autre-application" });

    await request(buildApp())
      .get("/protected")
      .set("Authorization", `Bearer ${token}`)
      .expect(401);

    expect(User.findByPk).not.toHaveBeenCalled();
  });

  test("refuse immédiatement une session dont la version a été révoquée", async () => {
    User.findByPk.mockResolvedValue({
      id: 5,
      role: "user",
      actif: true,
      session_version: 2
    });

    await request(buildApp())
      .get("/protected")
      .set("Authorization", `Bearer ${createToken({ sv: 1 })}`)
      .expect(401);
  });

  test("refuse les anciens jetons sans version de session", async () => {
    await request(buildApp())
      .get("/protected")
      .set("Authorization", `Bearer ${createToken({ sv: undefined })}`)
      .expect(401);

    expect(User.findByPk).not.toHaveBeenCalled();
  });

  test("bloque l'accès lorsque la base ne peut pas vérifier le compte", async () => {
    User.findByPk.mockRejectedValue(new Error("base indisponible"));

    await request(buildApp())
      .get("/protected")
      .set("Authorization", `Bearer ${createToken()}`)
      .expect(503);
  });

  test("n'accepte aucune clé JWT de secours", () => {
    const configuredSecret = process.env.JWT_SECRET;
    delete process.env.JWT_SECRET;

    expect(() => getJwtSecret()).toThrow("JWT_SECRET est obligatoire");

    process.env.JWT_SECRET = configuredSecret;
  });
});
