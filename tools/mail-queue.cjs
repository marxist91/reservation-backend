'use strict';

// Aucune connexion au relais. Les décisions de reprise sont limitées à une ligne.
async function command(model, args) {
  const [action = 'list', id, confirmation] = args;
  if (action === 'list' && args.length <= 1) {
    return model.findAll({
      attributes: ['id', 'reservation_id', 'event', 'state', 'attempts', 'updatedAt'],
      where: { state: ['held', 'failed'] }, order: [['id', 'ASC']], limit: 50, raw: true
    });
  }
  const retry = action === 'retry';
  if (args.length !== 3 || (!retry && action !== 'skip') || !/^[1-9]\d{0,9}$/.test(id) ||
      confirmation !== (retry ? 'RELANCER-' : 'CLASSER-') + id) {
    throw new Error('Commande invalide. Voir DEPLOIEMENT_WINDOWS_LOCAL.md');
  }
  const changes = retry ? { state: 'pending', attempts: 0, due_at: new Date() } : { state: 'skipped' };
  const [changed] = await model.update(changes, { where: { id: Number(id), state: ['held', 'failed'] } });
  if (changed !== 1) throw new Error('Aucun envoi suspendu ou en échec avec cet identifiant.');
  return { id: Number(id), state: changes.state };
}

if (require.main === module) {
  require('dotenv').config({ path: require('node:path').resolve(__dirname, '../.env') });
  const { sequelize, EmailOutbox } = require('../models');
  command(EmailOutbox, process.argv.slice(2)).then(result => console.table(result))
    .catch(error => {
      console.error(error.name === 'Error' ? error.message : 'Contrôle de la file impossible.');
      process.exitCode = 1;
    }).finally(() => sequelize.close());
}

module.exports = { command };
