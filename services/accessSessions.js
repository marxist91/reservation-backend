const jwt = require('jsonwebtoken');
const { Op } = require('sequelize');
const { getJwtSecret, JWT_VERIFY_OPTIONS } = require('../config/jwt');
const { getSessionToken } = require('../middlewares/sessionCookies');
const { AccessSession, sequelize, User } = require('../models');

function connection(req) {
  const ua = req.get('user-agent') || '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox|FxiOS/.test(ua) ? 'Firefox'
    : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'Autre client';
  return { ip: req.ip?.replace(/^::ffff:/, ''), browser };
}

async function register(req, user, token) {
  const now = new Date();
  const claims = token && jwt.decode(token);
  const fields = {
    ...connection(req), user_id: user?.id ?? null, role: user?.role ?? null,
    started_at: now, ...(claims ? {
      token_id: claims.jti, expires_at: new Date(claims.exp * 1000), last_seen: now
    } : { ended_at: now, reason: 'failed' })
  };
  if (!claims) return AccessSession.create(fields);
  // Sérialiser l’ouverture avec une désactivation ou un changement de mot de passe.
  return sequelize.transaction(async transaction => {
    const current = await User.findByPk(user.id, {
      attributes: ['id', 'actif', 'session_version'], transaction, lock: transaction.LOCK.UPDATE
    });
    if (!current?.actif || current.session_version !== claims.sv) return null;
    await endSession(req, transaction);
    return AccessSession.create(fields, { transaction });
  });
}

function open(now = new Date()) {
  return { ended_at: null, expires_at: { [Op.gt]: now } };
}

async function endSession(req, transaction) {
  const token = getSessionToken(req);
  if (!token) return;
  let claims;
  try {
    claims = jwt.verify(token, getJwtSecret(), JWT_VERIFY_OPTIONS);
  } catch {
    return; // La suppression locale reste possible après expiration.
  }
  if (!claims.jti || !claims.id) return;
  const now = new Date();
  await AccessSession.update({ reason: 'logout', ended_at: now, ended_by: claims.id },
    { transaction, where: { ...open(now), user_id: claims.id, token_id: claims.jti } });
}

async function findOpenSession(userId, tokenId, touch) {
  const now = new Date();
  const where = { ...open(now), user_id: userId, token_id: tokenId };
  const session = await AccessSession.findOne({ where, attributes: ['id', 'last_seen'], raw: true });
  if (!session) return null;
  // Les lectures périodiques de la cloche et des tableaux ne prouvent aucune présence.
  if (touch && now - session.last_seen >= 15000) {
    await AccessSession.update({ last_seen: now }, {
      where: { ...where, id: session.id, last_seen: { [Op.lt]: now } }
    });
  }
  return session.id;
}

module.exports = { register, endSession, findOpenSession, open, connection };
