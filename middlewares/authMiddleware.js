const { unavailable } = require('../services/continuity');
const { track } = require('../services/auditContext');
const { findOpenSession } = require('../services/accessSessions');
const jwt = require("jsonwebtoken");
const logger = require('../helpers/logger');
const { User } = require("../models");
const { getJwtSecret, JWT_VERIFY_OPTIONS } = require("../config/jwt");
const { getSessionToken, clearSessionCookies } = require('./sessionCookies');

module.exports = async function (req, res, next) {
  const token = getSessionToken(req);

  if (!token) {
    return res.status(401).json({ error: "⛔ Token manquant ou invalide" });
  }

  try {
    const decoded = jwt.verify(token, getJwtSecret(), JWT_VERIFY_OPTIONS);

    const { id, sub, jti, sv } = decoded;

    if (!id || !sub || String(id) !== String(sub) || !jti || !Number.isInteger(sv) || sv < 0) {
      if (req.headers.cookie) clearSessionCookies(res);
      return res.status(401).json({ error: "⛔ Token invalide ou incomplet" });
    }

    try {
      const userFromDB = await User.findByPk(id, {
        attributes: ["id", "nom", "prenom", "email", "role", "poste", "telephone", "actif", "session_version"]
      });

      if (!userFromDB || !userFromDB.actif) {
        if (req.headers.cookie) clearSessionCookies(res);
        return res.status(401).json({
          error: "⛔ Session invalide ou compte désactivé"
        });
      }

      if (sv !== Number(userFromDB.session_version || 0)) {
        if (req.headers.cookie) clearSessionCookies(res);
        return res.status(401).json({
          error: "⛔ Session révoquée. Veuillez vous reconnecter"
        });
      }

      req.accessId = await findOpenSession(id, jti, !['GET', 'HEAD', 'OPTIONS'].includes(req.method));
      if (!req.accessId) {
        if (req.headers.cookie) clearSessionCookies(res);
        return res.status(401).json({ error: 'Session terminée. Veuillez vous reconnecter.' });
      }
      // Le rôle courant vient de la base, jamais du jeton seul.
      req.user = {
        id: userFromDB.id,
        nom: userFromDB.nom,
        prenom: userFromDB.prenom,
        role: userFromDB.role,
        email: userFromDB.email,
        poste: userFromDB.poste,
        telephone: userFromDB.telephone,
        sessionId: jti
      };
    } catch (dbError) {
      logger.error("Vérification du compte impossible", dbError);
      return unavailable(res);
    }

    return track(req, next);
  } catch (error) {
    logger.warn('Jeton JWT refusé', { code: error.name });
    if (req.headers.cookie) clearSessionCookies(res);
    return res.status(401).json({ error: "⛔ Token expiré ou non valide" });
  }
};

