const express = require('express');
const router = express.Router();
const authMiddleware = require('../middlewares/authMiddleware');
const { sequelize, Sequelize } = require('../models');
const { validators } = require('../middleware/validation');

const { getProcessingMetrics } = require('../services/processingMetrics');
const { verifyRole } = require('../middlewares/auth');
const { ROLES_ANALYTICS_ACCESS } = require('../constants/permissions');

router.use(authMiddleware, verifyRole(...ROLES_ANALYTICS_ACCESS));

router.get('/processing', validators.validateProcessingQuery, async (req, res, next) => {
  try {
    res.set('Cache-Control', 'private, no-store');
    res.json(await getProcessingMetrics(sequelize, req.query, req.app.locals.decisionTargetHours));
  } catch (error) {
    next(error);
  }
});

// Les dates de Lomé sont en UTC. Une borne exclusive inclut toute la dernière journée.
const period = 'r.date_debut >= :startDate AND r.date_debut < DATE_ADD(:endDate, INTERVAL 1 DAY)';
function filters({ startDate, endDate, statut }) {
  const clauses = [];
  const replacements = {};
  if (startDate) {
    clauses.push('r.date_debut >= :startDate');
    replacements.startDate = startDate;
  }
  if (endDate) {
    clauses.push('r.date_debut < DATE_ADD(:endDate, INTERVAL 1 DAY)');
    replacements.endDate = endDate;
  }
  if (statut) {
    clauses.push('r.statut = :statut');
    replacements.statut = { pending: 'en_attente', validated: 'validee', rejected: 'rejetee' }[statut] || statut;
  }
  return { whereSQL: clauses.length ? 'WHERE ' + clauses.join(' AND ') : '', replacements };
}

// Les compteurs et l’évolution utilisent exactement les mêmes lignes journalières.
function totalsByDay(rows) {
  const totals = { total: 0, validees: 0, en_attente: 0, rejetees: 0, annulees: 0, terminees: 0 };
  const keys = Object.keys(totals);
  for (const row of rows) {
    for (const key of keys) totals[key] += Number(row[key] ?? 0);
  }
  return totals;
}

const rate = (value, total) => total ? (100 * value / total).toFixed(1) : '0';

const breakdown = `
  COUNT(CASE WHEN r.statut = 'validee' THEN 1 END) AS validees,
  COUNT(CASE WHEN r.statut = 'en_attente' THEN 1 END) AS en_attente,
  COUNT(CASE WHEN r.statut = 'rejetee' THEN 1 END) AS rejetees,
  COUNT(CASE WHEN r.statut = 'annulee' THEN 1 END) AS annulees,
  COUNT(CASE WHEN r.statut = 'terminee' THEN 1 END) AS terminees`;

// GET /api/stats/reservations-by-department
// Accepts optional query params: startDate (YYYY-MM-DD), endDate (YYYY-MM-DD), statut
// Pagination: page (1-based) and pageSize OR limit & offset
router.get('/reservations-by-department', validators.validateStatisticsQuery, async (req, res) => {
  try {
    const { page, pageSize, limit, offset } = req.query;
    const { whereSQL, replacements } = filters(req.query);

    // Pagination defaults
    let limitNum = 100; // default page size
    let offsetNum = 0;
    if (limit) {
      limitNum = Math.max(1, parseInt(limit, 10) || 100);
    } else if (pageSize) {
      limitNum = Math.max(1, parseInt(pageSize, 10) || 100);
    }

    if (typeof offset !== 'undefined') {
      offsetNum = Math.max(0, parseInt(offset, 10) || 0);
    } else if (page) {
      const pageNum = Math.max(1, parseInt(page, 10) || 1);
      offsetNum = (pageNum - 1) * limitNum;
    }

    replacements.limit = limitNum;
    replacements.offset = offsetNum;

    const baseQuery = `
      SELECT 
        d.id AS department_id,
        COALESCE(d.name, 'Non renseigné') AS department_name,
        COUNT(r.id) AS count
      FROM reservations r
      LEFT JOIN departments d ON r.department_id = d.id
      ${whereSQL}
      GROUP BY d.id, d.name
      ORDER BY count DESC, d.name, d.id
    `;

    // Limited results with pagination
    const pagedQuery = `${baseQuery} LIMIT :limit OFFSET :offset`;

    const results = await sequelize.query(pagedQuery, { replacements, type: Sequelize.QueryTypes.SELECT });

    // Total count of distinct departments for the same filter (for pagination UI)
    const countQuery = `
      SELECT COUNT(DISTINCT COALESCE(d.id, 0)) AS total
      FROM reservations r
      LEFT JOIN departments d ON r.department_id = d.id
      ${whereSQL}
    `;

    const countRes = await sequelize.query(countQuery, { replacements, type: Sequelize.QueryTypes.SELECT });
    const total = (countRes && countRes[0] && Number(countRes[0].total)) || 0;

    return res.json({ data: results, total });
  } catch (error) {
    console.error('Erreur GET /api/stats/reservations-by-department:', error);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
});

// New endpoint: GET /api/stats/overview
// Returns a consolidated statistics object for the frontend (KPIs, top rooms, evolution, status distribution, departments, room occupancy)
router.get('/overview', validators.validateStatisticsQuery, async (req, res) => {
  try {
    const { whereSQL, replacements } = filters(req.query);
    const evolutionQuery = `
      SELECT DATE_FORMAT(r.date_debut, '%Y-%m-%d') AS day, COUNT(*) AS total,
        ${breakdown}
      FROM reservations r
      ${whereSQL}
      GROUP BY day
      ORDER BY day ASC
    `;
    const evolutionRows = await sequelize.query(evolutionQuery, { replacements, type: Sequelize.QueryTypes.SELECT });

    const totals = totalsByDay(evolutionRows);
    const statutData = [
      ['en_attente', totals.en_attente], ['validee', totals.validees], ['rejetee', totals.rejetees],
      ['annulee', totals.annulees], ['terminee', totals.terminees]
    ].filter(([, value]) => value > 0).map(([name, value]) => ({ name, value }));

    // Top departments (reuse existing query logic but limit 5)
    const deptQuery = `
      SELECT d.id AS department_id, COALESCE(d.name, 'Non renseigné') AS department_name, COUNT(r.id) AS count
      FROM reservations r
      LEFT JOIN departments d ON r.department_id = d.id
      ${whereSQL}
      GROUP BY d.id, d.name
      ORDER BY count DESC, d.name, d.id
      LIMIT 5
    `;
    const topDepartments = await sequelize.query(deptQuery, { replacements, type: Sequelize.QueryTypes.SELECT });

    // Conserver les salles sans activité dans l’occupation non filtrée uniquement.
    const roomsQuery = `
      SELECT rm.id AS room_id, rm.nom, rm.capacite, COUNT(r.id) AS count,
        SUM(CASE WHEN r.statut = 'validee' THEN 1 ELSE 0 END) AS reservations
      FROM rooms rm
      LEFT JOIN reservations r ON r.room_id = rm.id
      ${whereSQL}
      GROUP BY rm.id, rm.nom, rm.capacite
      ORDER BY count DESC, rm.nom, rm.id
    `;
    const rooms = await sequelize.query(roomsQuery, { replacements, type: Sequelize.QueryTypes.SELECT });
    const topSalles = rooms.filter(row => row.count > 0).slice(0, 5)
      .map(({ room_id, nom, count }) => ({ room_id, nom, count }));
    const roomOccupancy = rooms.map(({ room_id, nom, capacite, reservations }) =>
      ({ room_id, nom, capacite, reservations })).sort((a, b) => b.reservations - a.reservations);

    return res.json({
      total: totals.total,
      confirmed: totals.validees,
      pending: totals.en_attente,
      rejected: totals.rejetees,
      cancelled: totals.annulees,
      completed: totals.terminees,
      tauxValidation: rate(totals.validees, totals.total),
      tauxRejet: rate(totals.rejetees, totals.total),
      topSalles,
      evolutionData: evolutionRows.map(({ en_attente, ...row }) => ({ ...row, enAttente: en_attente })),
      statutData,
      topDepartments,
      roomOccupancy,
    });
  } catch (error) {
    console.error('Erreur GET /api/stats/overview:', error);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
});

// GET /api/stats/weekly-report
// Rapport hebdomadaire/mensuel pour les réunions des directeurs
// Accepte des paramètres optionnels: startDate, endDate, type (week/month)
router.get('/weekly-report', validators.validateWeeklyReportQuery, async (req, res) => {
  try {
    const { startDate: queryStart, endDate: queryEnd, type = 'week' } = req.query;
    
    const dateKey = date => date.toISOString().slice(0, 10);
    const shiftDays = (date, n) => new Date(date.getTime() + n * 86400000);
    const today = new Date();
    const monthStart = (day, delta) => new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + delta, 1));
    const monday = shiftDays(today, -((today.getUTCDay() + 6) % 7));
    const monthly = type === 'month';
    const start = queryStart ? new Date(queryStart) : monthly ? monthStart(today, -1) : shiftDays(monday, -7);
    const end = queryEnd ? new Date(queryEnd) : shiftDays(monthly ? monthStart(today, 0) : monday, -1);
    const fullMonth = monthly && start.getUTCDate() === 1 && dateKey(end) === dateKey(shiftDays(monthStart(start, 1), -1));
    const lastWeekStart = dateKey(start);
    const lastWeekEnd = dateKey(end);
    const prevWeekStart = dateKey(fullMonth ? monthStart(start, -1) : shiftDays(start, -1 - (end - start) / 86400000));
    const prevWeekEnd = dateKey(shiftDays(start, -1));

    const kpiQuery = `SELECT COUNT(*) AS total,
      COUNT(CASE WHEN r.statut = 'validee' THEN 1 END) AS confirmed
      FROM reservations r WHERE ${period}`;
    const [prevWeekKpis] = await sequelize.query(kpiQuery, { 
      replacements: { startDate: prevWeekStart, endDate: prevWeekEnd }, 
      type: Sequelize.QueryTypes.SELECT 
    });

    // Calculer l'évolution en pourcentage
    const calcEvolution = (current, previous) => {
      const curr = Number(current) || 0;
      const prev = Number(previous) || 0;
      if (prev === 0) return curr > 0 ? null : '0';
      return ((curr - prev) / prev * 100).toFixed(1);
    };

    // 2. Top 5 salles les plus réservées
    const topSallesQuery = `
      SELECT rm.id, rm.nom, COUNT(r.id) AS reservations,
        ${breakdown}
      FROM reservations r
      LEFT JOIN rooms rm ON r.room_id = rm.id
      WHERE ${period}
      GROUP BY rm.id, rm.nom
      ORDER BY reservations DESC, rm.nom, rm.id
      LIMIT 5
    `;
    const topSalles = await sequelize.query(topSallesQuery, { 
      replacements: { startDate: lastWeekStart, endDate: lastWeekEnd }, 
      type: Sequelize.QueryTypes.SELECT 
    });

    // 3. Top 5 départements les plus actifs
    const topDeptQuery = `
      SELECT d.id, COALESCE(d.name, 'Non renseigné') AS name, COUNT(r.id) AS reservations,
        ${breakdown}
      FROM reservations r
      LEFT JOIN departments d ON r.department_id = d.id
      WHERE ${period}
      GROUP BY d.id, d.name
      ORDER BY reservations DESC, d.name, d.id
      LIMIT 5
    `;
    const topDepartments = await sequelize.query(topDeptQuery, { 
      replacements: { startDate: lastWeekStart, endDate: lastWeekEnd }, 
      type: Sequelize.QueryTypes.SELECT 
    });

    // 4. Évolution jour par jour de la semaine
    const dailyQuery = `
      SELECT 
        DATE_FORMAT(r.date_debut, '%Y-%m-%d') AS date,
        DAYNAME(r.date_debut) AS jour,
        COUNT(*) AS total,
        ${breakdown}
      FROM reservations r
      WHERE ${period}
      GROUP BY 1, 2
      ORDER BY 1 ASC
    `;
    const dailyStats = await sequelize.query(dailyQuery, { 
      replacements: { startDate: lastWeekStart, endDate: lastWeekEnd }, 
      type: Sequelize.QueryTypes.SELECT 
    });

    // 5. Liste détaillée des réservations de la semaine
    const reservationsQuery = `
      SELECT 
        r.id,
        r.motif,
        r.statut,
        DATE_FORMAT(r.date_debut, '%Y-%m-%d') AS date,
        DATE_FORMAT(r.date_debut, '%H:%i') AS heure_debut,
        DATE_FORMAT(r.date_fin, '%H:%i') AS heure_fin,
        rm.nom AS salle,
        CONCAT(u.prenom, ' ', u.nom) AS demandeur,
        d.name AS departement,
        DATE_FORMAT(r.createdAt, '%Y-%m-%d %H:%i') AS date_demande
      FROM reservations r
      LEFT JOIN rooms rm ON r.room_id = rm.id
      LEFT JOIN users u ON r.user_id = u.id
      LEFT JOIN departments d ON r.department_id = d.id
      WHERE ${period}
      ORDER BY r.date_debut ASC
    `;
    const reservations = await sequelize.query(reservationsQuery, { 
      replacements: { startDate: lastWeekStart, endDate: lastWeekEnd }, 
      type: Sequelize.QueryTypes.SELECT 
    });

    const totals = totalsByDay(dailyStats);
    const report = {
      periode: {
        debut: lastWeekStart,
        fin: lastWeekEnd,
        semainePrecedente: { debut: prevWeekStart, fin: prevWeekEnd }
      },
      resume: { ...totals, tauxValidation: rate(totals.validees, totals.total) },
      evolution: {
        total: calcEvolution(totals.total, prevWeekKpis?.total),
        validees: calcEvolution(totals.validees, prevWeekKpis?.confirmed),
      },
      topSalles,
      topDepartments,
      dailyStats,
      reservations,
      generatedAt: new Date().toISOString()
    };

    return res.json(report);
  } catch (error) {
    console.error('Erreur GET /api/stats/weekly-report:', error);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
});

module.exports = router;
