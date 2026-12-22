const express = require('express');
const request = require('supertest');
const { csrfProtection, setSessionCookies } = require('../middlewares/sessionCookies');

const buildApp = () => {
  const app = express();
  app.use(csrfProtection);
  app.post('/api/protected', (_req, res) => res.json({ success: true }));
  return app;
};

describe('Protection CSRF des sessions par cookie', () => {
  test('active Secure, HttpOnly et SameSite strict en production', () => {
    const previousEnvironment = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const response = { cookie: jest.fn() };

    setSessionCookies(response, 'jwt-de-test');

    expect(response.cookie).toHaveBeenNthCalledWith(1, 'pal_session', 'jwt-de-test', expect.objectContaining({
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: '/'
    }));
    expect(response.cookie).toHaveBeenNthCalledWith(2, 'pal_csrf', expect.any(String), expect.objectContaining({
      httpOnly: false,
      secure: true,
      sameSite: 'strict'
    }));
    process.env.NODE_ENV = previousEnvironment;
  });

  test('refuse une modification sans preuve CSRF', async () => {
    await request(buildApp())
      .post('/api/protected')
      .set('Cookie', 'pal_session=jwt; pal_csrf=preuve')
      .expect(403);
  });

  test('refuse une preuve CSRF différente du cookie', async () => {
    await request(buildApp())
      .post('/api/protected')
      .set('Cookie', 'pal_session=jwt; pal_csrf=preuve')
      .set('X-CSRF-Token', 'autre-preuve')
      .expect(403);
  });

  test('accepte une modification lorsque le cookie et l en-tête correspondent', async () => {
    await request(buildApp())
      .post('/api/protected')
      .set('Cookie', 'pal_session=jwt; pal_csrf=preuve-solide')
      .set('X-CSRF-Token', 'preuve-solide')
      .expect(200);
  });

  test('laisse les clients Bearer indépendants de la protection cookie', async () => {
    await request(buildApp())
      .post('/api/protected')
      .set('Authorization', 'Bearer jeton-technique')
      .expect(200);
  });

  test.each(['POST', 'PUT', 'PATCH', 'DELETE'])('%s : un en-tête Bearer ne dispense pas une session cookie de preuve CSRF', method => {
    const req = {
      method, path: '/api/protected',
      headers: { cookie: 'pal_session=jwt; pal_csrf=preuve', authorization: 'Bearer invalide' },
      get: () => undefined
    };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();
    csrfProtection(req, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  test('une requête mixte avec preuve CSRF correcte reste autorisée', async () => {
    await request(buildApp()).post('/api/protected')
      .set('Cookie', 'pal_session=jwt; pal_csrf=preuve')
      .set('Authorization', 'Bearer invalide')
      .set('X-CSRF-Token', 'preuve')
      .expect(200);
  });
});
