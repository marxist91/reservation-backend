'use strict';

// API enfant de la recette. Aucun port public, e-mail ou traitement planifié.
if (!process.send || !process.env.PAL_TEST_PORT) throw new Error('Exécution réservée à la recette de reprise');
require('./environment');
process.env.JWT_SECRET = process.env.PAL_TEST_SECRET;
process.env.DB_SOCKET = '';
process.env.DB_TEST_HOST = '127.0.0.1';
process.env.DB_TEST_PORT = process.env.PAL_TEST_PORT;
process.env.EMAIL_HOST = '';
const { Op } = require('sequelize');
const app = require('../server');
const { sequelize, User, History } = require('../models');
const { listen } = require('../services/continuity');
const email = require('../services/emailService');
email.sendNewReservationToAdmins = async () => true;
User.addHook('beforeFind', options => {
  if (options.where?.role) options.where = { [Op.and]: [options.where, { id: Number(process.env.PAL_TEST_MANAGER) }] };
});
let release;
if (process.env.PAL_TEST_PAUSE === 'yes') {
  History.addHook('afterCreate', async () => {
    process.send('writing');
    await new Promise(resolve => { release = resolve; });
  });
}
const service = listen(app, { sequelize, host: '127.0.0.1', port: 0, interval: 250,
  startScheduler: () => ({ run() {}, stop() {} }) });
service.server.once('listening', () => process.send(service.server.address().port));
process.on('message', message => {
  if (message === 'release') release?.();
  if (message === 'stop') {
    service.shutdown().then(() => process.exit(0)).catch(() => process.exit(1));
    process.send('stopping');
  }
});
process.on('disconnect', () => process.exit(1));
