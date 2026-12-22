const logger = require('../helpers/logger');

describe('Journalisation structurée', () => {
  let logSpy;
  let errorSpy;

  beforeEach(() => {
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
  });

  test('masque les secrets et adresses e-mail dans le contexte', () => {
    logger.info('Connexion', {
      email: 'agent@togoport.tg',
      password: 'secret-test',
      nested: { authorization: 'Bearer jeton-test' },
      description: 'Contacter agent@togoport.tg'
    });

    const payload = JSON.parse(logSpy.mock.calls[0][0]);
    expect(payload).toMatchObject({ level: 'info', message: 'Connexion' });
    expect(payload.context.email).toBe('[masque]');
    expect(payload.context.password).toBe('[masque]');
    expect(payload.context.nested.authorization).toBe('[masque]');
    expect(payload.context.description).toBe('Contacter [email-masque]');
  });

  test('ne sérialise ni pile technique ni objet erreur complet', () => {
    const error = new Error('Échec pour agent@togoport.tg');
    error.code = 'TEST_FAILURE';

    logger.error('Opération impossible', error);

    const serialized = errorSpy.mock.calls[0][0];
    const payload = JSON.parse(serialized);
    expect(payload.context.error.code).toBe('TEST_FAILURE');
    expect(serialized).not.toContain('agent@togoport.tg');
    expect(serialized).not.toContain('logger-redaction.test.js');
  });

  test('masque les métadonnées techniques sans effacer une description métier', () => {
    const result = logger.sanitize({
      ip: '192.168.1.20',
      userAgent: 'Navigateur interne',
      stack: 'Error: test\n    at fichier.js:1:1',
      description: 'Réunion de direction'
    });

    expect(result.ip).toBe('[masque]');
    expect(result.userAgent).toBe('[masque]');
    expect(result.stack).toBe('[masque]');
    expect(result.description).toBe('Réunion de direction');
  });
});
