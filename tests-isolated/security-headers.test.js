const express = require('express');
const helmet = require('helmet');
const request = require('supertest');
const { buildHelmetOptions } = require('../middleware/securityHeaders');

const buildApp = (environment = 'test') => {
  const app = express();
  app.use(helmet(buildHelmetOptions(environment)));
  app.get('/api/test', (_req, res) => res.json({ success: true }));
  return app;
};

describe('En-têtes de sécurité HTTP', () => {
  test('applique une politique CSP restrictive aux réponses de l’API', async () => {
    const response = await request(buildApp()).get('/api/test').expect(200);
    const csp = response.headers['content-security-policy'];

    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain("object-src 'none'");
  });

  test('renvoie les protections complémentaires attendues', async () => {
    const response = await request(buildApp()).get('/api/test').expect(200);

    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('DENY');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(response.headers['cross-origin-resource-policy']).toBe('same-site');
    expect(response.headers['x-powered-by']).toBeUndefined();
    expect(response.headers['strict-transport-security']).toBeUndefined();
  });

  test('active HSTS uniquement dans la configuration de production', async () => {
    const response = await request(buildApp('production')).get('/api/test').expect(200);

    expect(response.headers['strict-transport-security']).toBe(
      'max-age=31536000; includeSubDomains; preload'
    );
  });
});
