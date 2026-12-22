const { QueryTypes } = require('sequelize');

function decisionTargetHours(env = process.env) {
  const value = Number(env.BOOKING_DECISION_TARGET_HOURS || 24);
  if (!Number.isInteger(value) || value < 1 || value > 8760) {
    throw new Error('BOOKING_DECISION_TARGET_HOURS doit être un entier entre 1 et 8760');
  }
  return value;
}

// Une demande peut traverser minuit et avoir deux traces par décision.
// Ne jamais utiliser updatedAt, ni validee_le pour dater un refus.
const requestsSql = `
  SELECT MIN(s.department_id) AS departmentId, MIN(s.departmentName) AS departmentName,
    MIN(s.createdAt) BETWEEN :startDate AND :endOfDay AS inPeriod,
    TIMESTAMPDIFF(SECOND, MIN(s.createdAt), :now) AS ageSeconds,
    MAX(s.statut = 'en_attente') AS pending,
    MAX(s.statut <> 'annulee') AS active,
    SUM(s.statut <> 'annulee' AND s.decision IS NULL) AS missing,
    TIMESTAMPDIFF(SECOND, MIN(s.createdAt), MAX(s.decision)) AS seconds
  FROM (
    SELECT COALESCE(NULLIF(r.group_id,''), CONCAT('slot:', r.id)) AS requestKey,
      r.createdAt, r.statut, r.department_id, d.name AS departmentName,
      CASE WHEN r.statut IN ('validee','terminee','rejetee') THEN
        COALESCE(
          CASE WHEN r.statut <> 'rejetee' AND r.validee_le BETWEEN r.createdAt AND :now
            THEN r.validee_le END,
          (SELECT MIN(h.created_at) FROM historique h
            WHERE h.reservation_id = r.id
              AND h.type = IF(r.statut = 'rejetee','REFUS','VALIDATION')
              AND h.created_at BETWEEN r.createdAt AND :now)
        ) END AS decision
    FROM reservations r LEFT JOIN departments d ON d.id = r.department_id
    WHERE r.group_id IS NOT NULL OR r.statut = 'en_attente'
      OR r.createdAt BETWEEN :startDate AND :endOfDay
  ) s
  GROUP BY s.requestKey
  HAVING inPeriod OR pending`;

function summarize(rows, targetSeconds) {
  const times = [];
  let pending = 0, cancelled = 0, missing = 0;
  for (const row of rows) {
    if (Number(row.pending)) pending++;
    else if (!Number(row.active)) cancelled++;
    else if (Number(row.missing) || row.seconds == null || !(Number(row.seconds) >= 0)) missing++;
    else times.push(Number(row.seconds));
  }
  times.sort((a, b) => a - b);
  const n = times.length;
  const within = times.filter(time => time <= targetSeconds).length;
  return {
    total: rows.length, pending, cancelled, missing, measured: n, within,
    medianSeconds: n ? (times[Math.floor((n - 1) / 2)] + times[Math.floor(n / 2)]) / 2 : null,
    p90Seconds: n ? times[Math.ceil(n * 0.9) - 1] : null,
    withinPercent: n ? Math.round(1000 * within / n) / 10 : null
  };
}

function processingMetrics(rows, targetHours) {
  const target = targetHours * 3600;
  const period = [];
  const departments = new Map();
  const backlog = { pending: 0, overdue: 0, oldestSeconds: null };
  for (const row of rows) {
    if (Number(row.pending)) {
      backlog.pending++;
      if (row.ageSeconds > target) backlog.overdue++;
      if (row.ageSeconds != null && row.ageSeconds >= 0) {
        backlog.oldestSeconds = Math.max(backlog.oldestSeconds ?? 0, Number(row.ageSeconds));
      }
    }
    if (!Number(row.inPeriod)) continue;
    period.push(row);
    if (!departments.has(row.departmentId)) departments.set(row.departmentId, []);
    departments.get(row.departmentId).push(row);
  }
  return {
    targetHours, backlog, summary: summarize(period, target),
    departments: Array.from(departments, ([id, entries]) => ({
      id, name: entries[0].departmentName || 'Département non renseigné', ...summarize(entries, target)
    })).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'fr'))
  };
}

async function getProcessingMetrics(sequelize, { startDate, endDate }, targetHours = decisionTargetHours()) {
  const rows = await sequelize.query(requestsSql, {
    type: QueryTypes.SELECT,
    replacements: { startDate, endOfDay: endDate + ' 23:59:59.999999', now: new Date() }
  });
  return processingMetrics(rows, targetHours);
}

module.exports = { decisionTargetHours, processingMetrics, getProcessingMetrics };
