const {
  buildAllowedOrigins,
  buildCorsOptions,
  normalizeOrigin
} = require('../middleware/corsPolicy');

const evaluateOrigin = (options, origin) => new Promise(resolve => {
  options.origin(origin, (error, allowed) => resolve({ error, allowed }));
});

describe('Politique CORS', () => {
  test('normalise, déduplique et complète les origines configurées', () => {
    expect(normalizeOrigin('https://app.pal.tg/chemin')).toBe('https://app.pal.tg');
    expect(normalizeOrigin('javascript:alert(1)')).toBeNull();

    expect(buildAllowedOrigins({
      NODE_ENV: 'production',
      CORS_ORIGINS: 'https://app.pal.tg, https://app.pal.tg/',
      FRONTEND_URL: 'https://agents.pal.tg/accueil',
      APP_URL: ''
    })).toEqual(['https://app.pal.tg', 'https://agents.pal.tg']);
  });

  test('refuse de démarrer en production sans origine web configurée', () => {
    expect(() => buildAllowedOrigins({ NODE_ENV: 'production' })).toThrow(
      'CORS_ORIGINS ou FRONTEND_URL doit être configuré en production'
    );
  });

  test('autorise explicitement les appels sans Origin et les origines connues', async () => {
    const options = buildCorsOptions(['https://app.pal.tg']);

    await expect(evaluateOrigin(options, undefined)).resolves.toEqual({ error: null, allowed: true });
    await expect(evaluateOrigin(options, 'https://app.pal.tg')).resolves.toEqual({ error: null, allowed: true });
  });

  test('refuse une origine web inconnue sans révéler la liste autorisée', async () => {
    const onBlockedOrigin = jest.fn();
    const options = buildCorsOptions(['https://app.pal.tg'], onBlockedOrigin);
    const result = await evaluateOrigin(options, 'https://attaque.example');

    expect(result.allowed).toBeUndefined();
    expect(result.error).toMatchObject({ status: 403, code: 'CORS_ORIGIN_DENIED' });
    expect(result.error.message).not.toContain('https://app.pal.tg');
    expect(onBlockedOrigin).toHaveBeenCalledWith('https://attaque.example');
  });
});
