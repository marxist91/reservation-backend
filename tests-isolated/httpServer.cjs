const { once } = require('node:events');
const { createServer } = require('node:http');

// Réutiliser le même serveur pendant une suite, sans réattribuer un port à chaque requête.
module.exports = function suiteServer(app) {
  const server = createServer(app);
  beforeAll(async () => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  });
  afterAll(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));
  return server;
};
