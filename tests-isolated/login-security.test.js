process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-with-at-least-32-characters';

const express = require('express');
const request = require('supertest');

jest.mock('../services/accessSessions', () => ({ register: jest.fn(async () => ({ id: 1 })) }));
jest.mock('../models', () => ({
  User: { findOne: jest.fn(), findByPk: jest.fn() },
  History: { create: jest.fn() },
  sequelize: {
    transaction: jest.fn(async () => {
      const transaction = {
        LOCK: { UPDATE: 'UPDATE' },
        finished: false,
        commit: jest.fn(async () => { transaction.finished = 'commit'; }),
        rollback: jest.fn(async () => { transaction.finished = 'rollback'; })
      };
      return transaction;
    })
  }
}));

jest.mock('bcryptjs', () => ({
  compare: jest.fn()
}));

jest.mock('../services/loginPassword', () => ({
  compareLoginPassword: (...args) => require('bcryptjs').compare(...args)
}));

jest.mock('../middlewares/rateLimits', () => ({
  loginIpLimiter: (_req, _res, next) => next(),
  loginAccountLimiter: (_req, _res, next) => next()
}));

jest.mock('../middlewares/loginProtection', () => ({
  loginProgressiveDelay: (_req, _res, next) => next()
}));

jest.mock('../middlewares/authMiddleware', () => (req, _res, next) => {
  req.user = {
    id: 8,
    nom: 'Mensah',
    prenom: 'Ama',
    email: 'ama@pal.tg',
    role: 'user',
    poste: 'Agent',
    telephone: '+22890000000'
  };
  next();
});

const bcrypt = require('bcryptjs');
const { User, History } = require('../models');
const authRouter = require('../routes/auth');
const { globalErrorHandler } = require('../middleware/errorHandler');

const buildApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api', authRouter);
  app.use(globalErrorHandler);
  return app;
};

describe('Confidentialité des échecs de connexion', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("effectue une comparaison coûteuse même lorsque l'adresse n'existe pas", async () => {
    User.findOne.mockResolvedValue(null);
    bcrypt.compare.mockResolvedValue(false);

    const response = await request(buildApp())
      .post('/api/login')
      .send({ email: 'inconnu@pal.tg', password: 'Motdepasse1!' })
      .expect(401);

    expect(bcrypt.compare).toHaveBeenCalledWith('Motdepasse1!', expect.stringMatching(/^\$2a\$10\$/));
    expect(response.body.error).toMatchObject({
      code: 'INVALID_CREDENTIALS',
      message: 'Email ou mot de passe incorrect'
    });
  });

  test('renvoie exactement la même réponse pour un compte désactivé', async () => {
    User.findOne.mockResolvedValue({
      id: 8,
      email: 'agent@pal.tg',
      password: 'hash-en-base',
      actif: false
    });
    bcrypt.compare.mockResolvedValue(true);

    const response = await request(buildApp())
      .post('/api/login')
      .send({ email: 'agent@pal.tg', password: 'Motdepasse1!' })
      .expect(401);

    expect(response.body.error).toMatchObject({
      code: 'INVALID_CREDENTIALS',
      message: 'Email ou mot de passe incorrect'
    });
  });

  test('place la session dans un cookie HttpOnly sans exposer le JWT dans la réponse', async () => {
    User.findOne.mockResolvedValue({
      id: 8,
      nom: 'Mensah',
      prenom: 'Ama',
      email: 'agent@pal.tg',
      password: 'hash-en-base',
      role: 'user',
      poste: 'Agent',
      telephone: '+22890000000',
      actif: true,
      session_version: 0
    });
    bcrypt.compare.mockResolvedValue(true);

    const response = await request(buildApp())
      .post('/api/login')
      .send({ email: 'agent@pal.tg', password: 'Motdepasse1!' })
      .expect(200);

    expect(response.body.data).not.toHaveProperty('token');
    expect(response.body.data.user.email).toBe('agent@pal.tg');
    expect(response.headers['set-cookie']).toEqual(expect.arrayContaining([
      expect.stringMatching(/^pal_session=.*HttpOnly.*SameSite=Strict/),
      expect.stringMatching(/^pal_csrf=.*SameSite=Strict/)
    ]));
  });

  test('révoque toutes les sessions après un changement de mot de passe', async () => {
    const user = {
      id: 8,
      password: 'hash-en-base',
      session_version: 4,
      save: jest.fn()
    };
    User.findByPk.mockResolvedValue(user);
    bcrypt.compare
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    History.create.mockResolvedValue({ id: 1 });

    const response = await request(buildApp())
      .put('/api/profile/password')
      .send({ oldPassword: 'Ancien1!', newPassword: 'Nouveau2!' })
      .expect(200);

    expect(user.password).toBe('Nouveau2!');
    expect(user.session_version).toBe(5);
    expect(user.save).toHaveBeenCalledWith({ transaction: expect.any(Object) });
    expect(History.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 8,
        details: expect.objectContaining({ sessions_revoquees: true, nouvelle_version_session: 5 })
      }),
      expect.objectContaining({ transaction: expect.any(Object) })
    );
    expect(response.body.session_revoked).toBe(true);
  });

  test('retourne le profil courant uniquement après validation du middleware', async () => {
    const response = await request(buildApp())
      .get('/api/profile')
      .expect(200);

    expect(response.body.data).toEqual({
      id: 8,
      nom: 'Mensah',
      prenom: 'Ama',
      email: 'ama@pal.tg',
      role: 'user',
      poste: 'Agent',
      telephone: '+22890000000'
    });
    expect(response.body.data).not.toHaveProperty('session_version');
  });
});
