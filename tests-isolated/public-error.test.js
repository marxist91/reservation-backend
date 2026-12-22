const { withDevelopmentDetails } = require('../utils/publicError');

describe('Réponses d’erreur publiques', () => {
  const originalEnvironment = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = originalEnvironment;
  });

  test('ne révèle aucun détail technique en production', () => {
    process.env.NODE_ENV = 'production';
    const payload = withDevelopmentDetails(
      { error: 'Erreur serveur' },
      new Error('SQLSTATE accès refusé pour secret@interne.tg')
    );

    expect(payload).toEqual({ error: 'Erreur serveur' });
  });

  test('conserve le détail pour le diagnostic local en développement', () => {
    process.env.NODE_ENV = 'development';
    const payload = withDevelopmentDetails(
      { error: 'Erreur serveur' },
      new Error('Diagnostic local')
    );

    expect(payload).toEqual({ error: 'Erreur serveur', details: 'Diagnostic local' });
  });
});
