'use strict';

const logger = require('../helpers/logger');
const outages = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH',
  'ENOTFOUND', 'PROTOCOL_CONNECTION_LOST', 'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR', 'ER_CON_COUNT_ERROR']);

function isDatabaseOutage(error) {
  return /^Sequelize(Connection|HostNot|InvalidConnection)/.test(error?.name) ||
    [error, error?.parent, error?.original].some(e => outages.has(e?.code));
}

function unavailable(res, markOffline = true) {
  if (markOffline) res.app?.locals?.continuity?.offline();
  return res.set({ 'Retry-After': '3', 'Cache-Control': 'no-store' }).status(503).json({
    code: 'SERVICE_UNAVAILABLE', error: 'Service temporairement indisponible. Réessayez dans quelques instants.'
  });
}

// Un seul contrôle en vol, même si plusieurs postes consultent la disponibilité.
function createContinuity({ sequelize, startScheduler, monitor, interval = 3000 }) {
  let ready = false, closing = false, checking, timer, scheduler, lastFailure = 0;
  const pending = new Set();
  function offline() {
    lastFailure++;
    monitor?.database(false);
    if (ready) logger.warn('Base indisponible, reprise automatique en attente');
    ready = false;
  }
  function check() {
    if (closing) return Promise.resolve(false);
    if (checking) return checking;
    const generation = lastFailure;
    const started = performance.now();
    checking = (async () => {
      try {
        // Vérifier le schéma utile sans créer de tables ni lire de données métier.
        await sequelize.query(`SELECT r.id, r.date_debut, b.request_id, e.due_at, u.session_version, a.token_id, n.support_ticket_id, s.id
          FROM access_sessions a, reservations r, booking_requests b, email_outbox e, users u, notifications n, rooms s LIMIT 0`);
        if (closing || generation !== lastFailure) return false;
        monitor?.database(true, performance.now() - started);
        if (!ready) {
          logger.info('Base disponible, reprise des opérations');
          ready = true;
          if (!scheduler) scheduler = startScheduler(() => ready && !closing);
          else scheduler.run();
        }
        return true;
      } catch (error) {
        if (!lastFailure || ready) logger.error('Contrôle MySQL en échec', error);
        offline();
        return false;
      }
    })().finally(() => { checking = null; });
    return checking;
  }
  function start() {
    if (timer || closing) return;
    void check();
    timer = setInterval(check, interval);
    timer.unref();
  }
  function track(task) {
    pending.add(task);
    const done = () => pending.delete(task);
    task.then(done, done);
    return task;
  }
  async function stop() {
    closing = true;
    ready = false;
    clearInterval(timer);
    await Promise.allSettled([checking, scheduler?.stop(), ...pending]);
  }
  return { start, check, stop, track, offline, available: () => ready && !closing };
}

function gate(req, res, next) {
  const state = req.app.locals.continuity;
  if (!state || req.path === '/api/healthcheck' || req.path === '/api/logout') return next();
  if (req.path === '/api/ready') {
    res.set('Cache-Control', 'no-store');
    if (state.available()) return res.json({ status: 'ready' });
    return res.set('Retry-After', '3').status(503).json({ status: 'unavailable' });
  }
  if (!state.available()) return unavailable(res, false);
  return next();
}

// Une déconnexion du navigateur ne signifie pas que la transaction est terminée.
function trackWrite(handler) {
  return (req, res, next) => {
    const task = handler(req, res, next);
    req.app.locals.continuity?.track(task);
    return task.catch(next);
  };
}

function listen(app, { sequelize, port, host, startScheduler, interval, shutdownMs = 25000 }) {
  const state = createContinuity({ sequelize, startScheduler, interval, monitor: app.locals.monitor });
  app.locals.continuity = state;
  // Limite d’inactivité par requête, notamment si le réseau disparaît sans FIN TCP.
  const timers = new WeakMap();
  sequelize.addHook('beforeQuery', 'palDeadline', (_options, query) => {
    const socket = query.connection.stream;
    const timeout = () => {
      state.offline();
      socket.destroy(Object.assign(new Error('MySQL sans réponse'), { code: 'ETIMEDOUT' }));
    };
    socket.once('timeout', timeout);
    socket.setTimeout(7000);
    timers.set(query, timeout);
  });
  sequelize.addHook('afterQuery', 'palDeadline', (_options, query) => {
    const socket = query.connection.stream;
    const timeout = timers.get(query);
    if (timeout) {
      socket.off('timeout', timeout);
      socket.setTimeout(0);
      timers.delete(query);
    }
  });
  const server = app.listen(port, host, () => {
    logger.info('API en écoute, vérification de la base');
    state.start();
  });
  let stopping;
  function shutdown() {
    if (stopping) return stopping;
    stopping = (async () => {
      logger.info('Arrêt demandé, fin des opérations en cours');
      const timeout = setTimeout(() => {
        logger.error('Délai maximal d’arrêt dépassé');
        process.exit(1);
      }, shutdownMs);
      timeout.unref();
      const drained = new Promise(resolve => server.close(resolve));
      server.closeIdleConnections?.();
      await Promise.all([state.stop(), drained]);
      await sequelize.close();
      clearTimeout(timeout);
      logger.info('Arrêt terminé');
    })();
    return stopping;
  }
  return { server, shutdown };
}

module.exports = { createContinuity, gate, listen, trackWrite, unavailable, isDatabaseOutage };
