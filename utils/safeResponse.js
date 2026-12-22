const logger = require('../helpers/logger');
const { randomUUID } = require('node:crypto');

module.exports = function safeResponse(res, payload, status = 200, meta = {}) {
  const horodatage = new Date().toISOString();
  const trace_id = `res-${randomUUID()}`;
  const endpoint = meta.endpoint || 'inconnu';

  if (res.headersSent) {
    logger.warn('Double réponse bloquée', { traceId: trace_id, endpoint });
    return;
  }

  logger.info('Réponse API', {
    traceId: trace_id,
    endpoint,
    status,
    actorId: meta.userId || null,
    timestamp: horodatage
  });

  // Si le payload est un tableau, on l'envoie directement
  if (Array.isArray(payload)) {
    return res.status(status).json(payload);
  }
  
  // Sinon on ajoute le trace_id
  return res.status(status).json({
    trace_id,
    ...payload
  });
};
