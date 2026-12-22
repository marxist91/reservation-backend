'use strict';

const net = require('node:net');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
jest.mock('../models', () => ({}));
jest.mock('../helpers/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));

test('le relais local répond 451 puis 250, la file attend son échéance et livre une seule copie', async () => {
  const relay = net.createServer(socket => {
    socket.on('error', () => {});
    socket.write('220 localhost SMTP\r\n');
    let receiving = false;
    createInterface({ input: socket }).on('line', line => {
      if (receiving) {
        if (line !== '.') return;
        receiving = false;
        submissions++;
        socket.write(submissions === 1 ? '451 temporary failure\r\n' : '250 accepted\r\n');
      } else if (line.startsWith('EHLO')) socket.write('250-localhost\r\n250 AUTH PLAIN\r\n');
      else if (line.startsWith('AUTH')) socket.write('235 authenticated\r\n');
      else if (line === 'DATA') {
        receiving = true;
        socket.write('354 go ahead\r\n');
      } else if (line === 'QUIT') socket.end('221 bye\r\n');
      else socket.write('250 OK\r\n');
    });
  });
  let submissions = 0;
  const previous = process.env;
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  try {
    // Configuration intégralement fictive, limitée à la boucle locale.
    process.env = { NODE_ENV: 'test', EMAIL_ENABLED: 'true', EMAIL_HOST: '127.0.0.1',
      EMAIL_PORT: String(relay.address().port), EMAIL_USER: 'local@example.invalid', EMAIL_PASSWORD: 'local' };
    const { processNext } = require('../services/emailQueue');
    const row = { id: 5, attempts: 0, state: 'pending', due_at: new Date(0) };
    let at = 0;
    const model = {
      findOne: async () => row.state === 'pending' && +row.due_at <= at ? { ...row } : null,
      update: async changes => { Object.assign(row, changes); return [1]; }
    };
    const prepare = async () => ({ to: 'test@example.invalid', subject: 'Recette', html: '<p>Test</p>' });
    const run = () => processNext({ model, prepare, now: () => at });
    await run();
    expect(submissions).toBe(1);
    expect(row).toMatchObject({ state: 'pending', attempts: 1, due_at: new Date(60000) });
    at = 59999;
    expect(await run()).toBe(false);
    at++;
    await run();
    expect(row).toMatchObject({ state: 'sent', attempts: 2 });
    expect(await run()).toBe(false);
    expect(submissions).toBe(2);
  } finally {
    process.env = previous;
    await new Promise(resolve => relay.close(resolve));
  }
});
