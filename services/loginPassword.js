'use strict';

const os = require('node:os');
const { Worker, isMainThread, parentPort } = require('node:worker_threads');
const bcrypt = require('bcryptjs');

// Un petit nombre de calculs en parallèle laisse le serveur traiter les autres
// requêtes pendant les connexions. Aucun changement du coût bcrypt des comptes.
const capacity = Math.max(1, Math.min(4, os.availableParallelism() - 1));
const pending = [];
const workers = new Set();

if (!isMainThread && require.main === module) {
  parentPort.on('message', ({ password, hash }) => {
    parentPort.postMessage(bcrypt.compareSync(password, hash));
  });
}

function createWorker() {
  const worker = new Worker(__filename);
  const slot = { worker, job: null };
  workers.add(slot);
  worker.on('message', matches => {
    const job = slot.job;
    slot.job = null;
    worker.unref();
    job.resolve(matches === true);
    dispatch();
  });
  // Une erreur de calcul termine le worker. Ne jamais journaliser ses entrées.
  worker.on('error', () => {});
  worker.once('exit', () => {
    workers.delete(slot);
    if (slot.job) slot.job.reject(new Error('Vérification de connexion indisponible'));
    dispatch();
  });
  return slot;
}

function dispatch() {
  while (pending.length) {
    let slot = [...workers].find(item => !item.job);
    if (!slot && workers.size >= capacity) return;
    const job = pending.shift();
    try {
      if (!slot) slot = createWorker();
      slot.job = job;
      slot.worker.ref();
      slot.worker.postMessage({ password: job.password, hash: job.hash });
    } catch (error) {
      if (slot) {
        workers.delete(slot);
        slot.job = null;
        slot.worker.terminate();
      }
      job.reject(error);
    }
  }
}

function compareLoginPassword(password, hash) {
  if (pending.length >= 64) {
    const error = new Error('Connexions en attente. Réessayez dans quelques instants.');
    error.statusCode = 503;
    error.code = 'LOGIN_BUSY';
    error.isOperational = true;
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    pending.push({ password, hash, resolve, reject });
    dispatch();
  });
}

module.exports = { compareLoginPassword };
