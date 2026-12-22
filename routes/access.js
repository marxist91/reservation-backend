const router = require('express').Router();
const { QueryTypes } = require('sequelize');
const { sequelize, AccessSession } = require('../models');
const { authMiddleware, verifyAdmin } = require('../middlewares/auth');
const { validators } = require('../middleware/validation');
const { catchAsync } = require('../middleware/errorHandler');
const { open } = require('../services/accessSessions');
const { snapshot } = require('../services/businessAudit');

router.use(authMiddleware, verifyAdmin, (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

const parse = value => {
  try { return typeof value === 'string' ? JSON.parse(value) : value; }
  catch { return null; }
};

function auditEntry({ previous, newValues, metadata, ...entry }) {
  const meta = parse(metadata);
  const before = snapshot(entry.target, parse(previous));
  const after = snapshot(entry.target, parse(newValues));
  // Ne pas déduire un auteur pour une ancienne trace dont la source est incertaine.
  const changes = [];
  if (before && after) {
    for (const key of Object.keys(after)) {
      if (Object.hasOwn(before, key) && before[key] !== after[key]) {
        changes.push({ field: key, before: before[key], after: after[key] });
      }
    }
  }
  return { ...entry, changes, legacy: meta?.source !== 'server', session: meta?.session ?? null };
}

const summarySql = `SELECT
  COUNT(DISTINCT CASE WHEN ended_at IS NULL AND expires_at > :now AND last_seen >= :idle THEN user_id END) AS people,
  COUNT(CASE WHEN ended_at IS NULL AND expires_at > :now THEN 1 END) AS sessions,
  COUNT(CASE WHEN started_at >= :today AND last_seen IS NOT NULL THEN 1 END) AS logins,
  COUNT(CASE WHEN started_at >= :today AND reason='failed' THEN 1 END) AS failures,
  COUNT(CASE WHEN started_at >= :recent AND reason='failed' THEN 1 END) AS recentFailures
  FROM access_sessions WHERE started_at >= LEAST(:today,:recent) OR ended_at IS NULL AND expires_at > :now`;

const stateSql = `CASE WHEN s.ended_at IS NOT NULL THEN s.reason
  WHEN s.expires_at <= :now THEN 'expired' WHEN s.last_seen >= :idle THEN 'active' ELSE 'idle' END`;

router.get('/', validators.validateTraceQuery, catchAsync(async (req, res) => {
  const { view, search, page, startDate, endDate, state } = req.query;
  const now = new Date();
  const pageSize = 25;
  const audit = view === 'audit';
  const replacements = {
    now, today: now.toISOString().slice(0, 10), recent: new Date(+now - 900000),
    idle: new Date(+now - 300000), startDate, endDate, search, state,
    offset: (page - 1) * pageSize, pageSize, own: req.accessId
  };
  const query = sql => sequelize.query(sql, { type: QueryTypes.SELECT, replacements });
  const name = "TRIM(CONCAT_WS(' ',u.prenom,u.nom))";
  const source = audit ? 'audit_logs' : 'access_sessions';
  const date = audit ? 's.created_at' : 's.started_at';
  const conditions = [];
  if (view === 'open') conditions.push('s.ended_at IS NULL AND s.expires_at > :now');
  if (!audit && state) conditions.push('(' + stateSql + ') = :state');
  if (startDate) conditions.push(date + ' >= :startDate');
  if (endDate) conditions.push(date + ' <= :endOfDay');
  replacements.endOfDay = (endDate || '') + ' 23:59:59.999999';
  if (search) {
    const fields = audit ? 's.action,s.cible_type,s.cible_id,s.ip_address' : 's.ip,s.browser,s.role,s.id';
    conditions.push("LOCATE(:search,CONCAT_WS(' ',u.prenom,u.nom,u.prenom,s.user_id," + fields + ')) > 0');
  }
  const from = ' FROM ' + source + ' s LEFT JOIN users u ON u.id=s.user_id ' +
    (audit ? '' : 'LEFT JOIN users e ON e.id=s.ended_by ') +
    (conditions.length ? 'WHERE ' + conditions.join(' AND ') : '');
  const fields = audit
    ? `s.action,s.cible_type AS target,s.cible_id AS targetId,s.statut AS result,s.ip_address AS ip,
       s.ancien_etat AS previous,s.nouvel_etat AS newValues,s.metadata`
    : `s.role,s.browser,s.ip,s.last_seen AS lastSeen,s.expires_at AS expiresAt,
      COALESCE(s.ended_at,IF(s.expires_at <= :now,s.expires_at,NULL)) AS endedAt,
      TRIM(CONCAT_WS(' ',e.prenom,e.nom)) AS endedBy, s.id = :own AS own, ${stateSql} AS state`;
  const order = view === 'open' ? 's.last_seen' : date;
  const [[summary], [count], rows] = await Promise.all([
    query(summarySql), query('SELECT COUNT(*) AS total' + from),
    query(`SELECT s.id,s.user_id AS userId,${name} AS name,${date} AS startedAt,${fields}` +
      from + ' ORDER BY ' + order + ' DESC,s.id DESC LIMIT :pageSize OFFSET :offset')
  ]);
  res.json({ now, summary, total: Number(count.total), pageSize, rows: audit ? rows.map(auditEntry) : rows });
}));

router.post('/:id/revoke', validators.validateId, validators.validateEmptyAction, catchAsync(async (req, res) => {
  const id = Number(req.params.id);
  if (id === req.accessId) return res.status(409).json({ error: 'Utilisez Déconnexion pour votre session actuelle.' });
  const now = new Date();
  const [changed] = await AccessSession.update({ ended_at: now, reason: 'revoked', ended_by: req.user.id },
    { where: { id, ...open(now) } });
  if (!changed) return res.status(409).json({ error: 'Cette session est déjà fermée ou indisponible.' });
  res.sendStatus(204);
}));

module.exports = router;
