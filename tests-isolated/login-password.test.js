const { randomUUID } = require('node:crypto');
const bcrypt = require('bcryptjs');
const { compareLoginPassword } = require('../services/loginPassword');

test('chaque session reçoit son propre résultat lorsque plusieurs vérifications sont en attente', async () => {
  const samples = Array.from({ length: 12 }, (_, i) => {
    const value = randomUUID();
    return { hash: bcrypt.hashSync(value, 4), input: i % 3 === 0 ? randomUUID() : value };
  });
  const results = await Promise.all(samples.map(({ input, hash }) => compareLoginPassword(input, hash)));
  expect(results).toEqual(samples.map((_, i) => i % 3 !== 0));
});
