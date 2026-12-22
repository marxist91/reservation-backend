'use strict';

const { Op, QueryTypes } = require('sequelize');
const { EmailOutbox, sequelize } = require('../models');
const { prepareMessage } = require('./bookingEmails');
const mail = require('./emailService');
const logger = require('../helpers/logger');

const minute = 60000;
const retry = [1, 5, 15, 60];
const lease = 2 * minute;
const maxAttempts = retry.length + 1;
const mode = () => process.env.EMAIL_ENABLED === 'false' ? 'disabled' : mail.isReady() ? 'active' : 'unconfigured';

// Le compteur de tentatives identifie le propriétaire du bail. Deux processus
// peuvent lire le même candidat, un seul réussit la mise à jour conditionnelle.
async function processNext({ model = EmailOutbox, prepare = prepareMessage,
  deliver = message => mail.sendEmail(message), now = Date.now } = {}) {
  const at = now();
  const eligible = { state: ['pending', 'sending'], due_at: { [Op.lte]: new Date(at) } };
  const job = await model.findOne({ where: eligible, order: [['due_at', 'ASC'], ['id', 'ASC']], raw: true });
  if (!job) return false;
  const where = { ...eligible, id: job.id, attempts: job.attempts };
  if (job.attempts >= maxAttempts) {
    await model.update({ state: 'failed' }, { where });
    return true;
  }
  const attempts = job.attempts + 1;
  const [won] = await model.update({ attempts, state: 'sending', due_at: new Date(at + lease) }, { where });
  if (!won) return true;

  let state;
  try {
    const message = await prepare(job);
    if (!message) state = 'skipped';
    else if (await deliver(message)) state = 'sent';
  } catch {
    // Ne pas journaliser le destinataire, le contenu ou une réponse SMTP brute.
  }
  if (!state) {
    state = attempts >= maxAttempts ? 'failed' : 'pending';
    logger.warn('Échec de distribution', { jobId: job.id, attempts, state });
  }
  const due_at = new Date(now() + (state === 'pending' ? retry[attempts - 1] * minute : 0));
  await model.update({ state, due_at }, { where: { id: job.id, state: 'sending', attempts } });
  return true;
}

async function queueHealth() {
  const [row] = await sequelize.query(`SELECT
    COUNT(IF(state='pending' AND attempts=0,1,NULL)) AS waiting,
    COUNT(IF(state='pending' AND attempts>0,1,NULL)) AS retrying,
    COUNT(IF(state='sending',1,NULL)) AS sending,
    COUNT(IF(state='failed',1,NULL)) AS failed,
    COUNT(IF(state='held',1,NULL)) AS held,
    COUNT(IF(state='sent' AND updated_at >= UTC_TIMESTAMP() - INTERVAL 24 HOUR,1,NULL)) AS sent,
    COUNT(IF(state IN ('pending','sending') AND due_at < UTC_TIMESTAMP() - INTERVAL 5 MINUTE,1,NULL)) AS late,
    MIN(IF(state='pending',due_at,NULL)) AS nextAt
    FROM email_outbox`, { type: QueryTypes.SELECT });
  return { ...row, nextAt: row.nextAt ? +new Date(row.nextAt) : null, mode: mode() };
}

function startEmailQueue(available, next = processNext) {
  let running, stopped = false, cleanupAt = 0;
  async function drain() {
    if (Date.now() >= cleanupAt) {
      await EmailOutbox.destroy({ where: { state: ['sent', 'skipped'],
        updatedAt: { [Op.lt]: new Date(Date.now() - 7 * 86400000) } } });
      cleanupAt = Date.now() + 3600000;
    }
    for (let i = 0; i < 20 && !stopped && available() && mode() === 'active'; i++) {
      if (!await next()) break;
    }
  }
  function run() {
    if (!stopped && available() && !running && mode() !== 'disabled') {
      running = drain().catch(() => logger.warn('File des e-mails indisponible, reprise au prochain contrôle'))
        .finally(() => { running = null; });
    }
    return running;
  }
  const timer = setInterval(run, 5000);
  run();
  return { run, stop() { stopped = true; clearInterval(timer); return running; } };
}

module.exports = { processNext, startEmailQueue, queueHealth };
