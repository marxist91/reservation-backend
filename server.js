/* eslint-disable no-console */
// ========================================
// 🚀 SERVEUR PRINCIPAL - Réservation de Salles
// ========================================

// Chargement des variables d'environnement
const path = require('path');
if (process.env.NODE_ENV === 'test') {
  require('dotenv').config({ path: path.join(__dirname, '.env.test') });
} else {
  require('dotenv').config({ path: path.join(__dirname, '.env') });
}

// Le Port autonome de Lomé opère sur le fuseau GMT sans changement saisonnier.
process.env.TZ = 'Africa/Lome';

const { assertJwtConfiguration } = require('./config/jwt');
const logger = require('./helpers/logger');
assertJwtConfiguration();

logger.info('Configuration chargée', {
  environment: process.env.NODE_ENV || 'development',
  databaseConfigured: Boolean(process.env.DATABASE_URL || process.env.DB_NAME),
  emailConfigured: Boolean(process.env.EMAIL_HOST && process.env.EMAIL_USER)
});

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const { buildAllowedOrigins, buildCorsOptions } = require('./middleware/corsPolicy');
const { buildDataGovernancePolicy } = require('./middleware/dataGovernance');
const { buildHelmetOptions } = require('./middleware/securityHeaders');
const { csrfProtection } = require('./middlewares/sessionCookies');
const { sequelize } = require("./models");
const { startAutoRejectScheduler } = require("./schedulers/autoRejectExpired");

const { listen, gate, unavailable, isDatabaseOutage } = require('./services/continuity');
const app = express();
app.locals.monitor = require('./services/monitoring').createMonitor();
app.use(app.locals.monitor.middleware);
const PORT = process.env.PORT || 3000;
const dataGovernancePolicy = buildDataGovernancePolicy();
app.locals.dataGovernancePolicy = dataGovernancePolicy;
app.locals.decisionTargetHours = require('./services/processingMetrics').decisionTargetHours();

logger.info('Politique de conservation chargée', {
  automaticPurgeEnabled: dataGovernancePolicy.automaticPurgeEnabled,
  managedResourceCount: Object.keys(dataGovernancePolicy.retentionDays).length
});

// ========================================
// 🔧 MIDDLEWARES DE BASE
// ========================================
// L'API ne sert ni HTML, ni script, ni média : aucune ressource active ne doit
// pouvoir être chargée depuis une réponse JSON. HSTS reste réservé à la production HTTPS.
app.use(helmet(buildHelmetOptions()));

const allowedOrigins = buildAllowedOrigins();
logger.info('Politique CORS chargée', { allowedOriginCount: allowedOrigins.length });
app.use(cors(buildCorsOptions(allowedOrigins, () => {
  logger.warn('Origine web refusée par CORS');
})));
app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: true, limit: "100kb", parameterLimit: 100 }));
app.use(csrfProtection);
app.use(gate);

// Logging simple
app.use((req, res, next) => {
  console.log(`${req.method} ${req.path}`);
  next();
});

// ========================================
// 📂 CHARGEMENT DES ROUTES
// Route suppression historique
try {
  const clearHistoryRoutes = require('./routes/clearHistory');
  app.use(clearHistoryRoutes);
  console.log('✅ Route clearHistory montée');
} catch (error) {
  console.error('❌ ERREUR clearHistory:', error.message);
}
// ========================================
// Route import utilisateurs (temporaire)

// Routes métadonnées (pas d'auth requise)
try {
  console.log("📊 Chargement routes meta...");
  const metaRoutes = require('./routes/meta');
  app.use("/api", metaRoutes);
  console.log("✅ Meta monté sur /api");
} catch (error) {
  console.error("❌ ERREUR meta:", error.message);
  process.exit(1);
}

// Routes audit
try {
  console.log("🔍 Chargement routes audit...");
  app.use('/api/admin/access', require('./routes/access'));
  const auditRoutes = require('./routes/audit');
  app.use("/api/audit", auditRoutes);
  console.log("✅ Audit monté sur /api/audit");
} catch (error) {
  console.error("❌ ERREUR audit:", error.message);
  process.exit(1);
}

// Routes notifications
try {
  console.log("📧 Chargement routes notifications...");
  const notificationsRoutes = require("./routes/notifications");
  app.use("/api/notifications", notificationsRoutes);
  console.log("✅ Notifications monté sur /api/notifications");
} catch (error) {
  console.error("❌ ERREUR notifications:", error.message);
  process.exit(1);
}

// Routes historique
try {
  console.log("📜 Chargement routes historique...");
  const historyRoutes = require("./routes/history");
  app.use("/api/history", historyRoutes);
  console.log("✅ Historique monté sur /api/history");
} catch (error) {
  console.error("❌ ERREUR historique:", error.message);
  process.exit(1);
}

// Routes authentification
try {
  console.log("🔐 Chargement routes auth...");
  const authRoutes = require("./routes/auth");
  app.use("/api", authRoutes);
  console.log("✅ Auth monté sur /api");
} catch (error) {
  console.error("❌ ERREUR auth:", error.message);
  process.exit(1);
}

// Routes utilisateurs
try {
  console.log("👥 Chargement routes users...");
  const usersRoutes = require("./routes/users");
  app.use("/api/users", usersRoutes);
  console.log("✅ Users monté sur /api/users");
} catch (error) {
  console.error("❌ ERREUR users:", error.message);
  process.exit(1);
}

// Routes réservations
try {
  console.log("📅 Chargement routes reservations...");
  const reservationsRoutes = require("./routes/reservations");
  app.use("/api/reservations", reservationsRoutes);
  console.log("✅ Reservations monté sur /api/reservations");
} catch (error) {
  console.error("❌ ERREUR reservations:", error.message);
  process.exit(1);
}

// Routes salles
try {
  console.log("🏢 Chargement routes rooms...");
  const roomsRoutes = require("./routes/rooms");
  app.use("/api/rooms", roomsRoutes);
  console.log("✅ Rooms monté sur /api/rooms");
} catch (error) {
  console.error("❌ ERREUR rooms:", error.message);
  process.exit(1);
}

// Routes départements (gestion des départements)
try {
  console.log("🏷️ Chargement routes departments...");
  const departmentsRoutes = require('./routes/departments');
  app.use('/api/departments', departmentsRoutes);
  console.log("✅ Departments monté sur /api/departments");
} catch (error) {
  console.warn("⚠️ Route departments non trouvée ou erreur au chargement:", error.message);
  // Ne pas exit: la suite du serveur peut quand même fonctionner sans cette route
}

// Routes statistiques
try {
  console.log("📈 Chargement routes stats...");
  const statsRoutes = require('./routes/stats');
  app.use('/api/stats', statsRoutes);
  console.log("✅ Stats monté sur /api/stats");
} catch (error) {
  console.warn("⚠️ Route stats non trouvée ou erreur au chargement:", error.message);
}

// Routes paramètres
try {
  console.log("⚙️ Chargement routes settings...");
  const settingsRoutes = require('./routes/settings');
  app.use('/api/settings', settingsRoutes);
  console.log("✅ Settings monté sur /api/settings");
} catch (error) {
  console.warn("⚠️ Route settings non trouvée ou erreur au chargement:", error.message);
}

// Routes alternatives (propositions de salles alternatives)
try {
  console.log("🔄 Chargement routes alternatives...");
  const alternativesRoutes = require('./routes/alternatives');
  app.use('/api/alternatives', alternativesRoutes);
  console.log("✅ Alternatives monté sur /api/alternatives");
} catch (error) {
  logger.error('Chargement de la route alternatives impossible', error);
}

// Routes support (signalement de problèmes)
try {
  console.log("🔄 Chargement routes support...");
  const supportRoutes = require('./routes/support');
  app.use('/api/support', supportRoutes);
  console.log("✅ Support monté sur /api/support");
} catch (error) {
  console.warn("⚠️ Route support non trouvée ou erreur au chargement:", error.message);
}

// Routes réunions récurrentes
try {
  console.log("🔄 Chargement routes réunions récurrentes...");
  const recurringMeetingsRoutes = require('./routes/recurringMeetings');
  app.use('/api/recurring-meetings', recurringMeetingsRoutes);
  console.log("✅ Réunions récurrentes monté sur /api/recurring-meetings");
} catch (error) {
  console.warn("⚠️ Route recurring-meetings non trouvée ou erreur au chargement:", error.message);
}

console.log("🎉 Toutes les routes chargées");

// ========================================
// 🛣️ ROUTES DE SANTÉ ET ERREURS
// ========================================

// Route 404 - doit être après toutes les routes
app.use("*", (req, res) => {
  return res.status(404).json({ 
    error: "Route non trouvée",
    path: req.originalUrl,
    method: req.method
  });
});

// Middleware de gestion des erreurs
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof require('./middleware/errorHandler').AppError && [400, 401].includes(err.statusCode)) {
    return res.status(err.statusCode).json({ error: { code: err.code, message: err.message } });
  }
  console.error("❌ Erreur serveur:", err);
  if (isDatabaseOutage(err)) return unavailable(res);
  if (err?.code === 'LOGIN_BUSY') return res.set('Retry-After', '3').status(503).json({ error: err.message });
  if (err?.code === 'CORS_ORIGIN_DENIED') {
    return res.status(403).json({ error: 'Origine web non autorisée' });
  }
  return res.status(500).json({ 
    error: "Erreur serveur interne",
    message: process.env.NODE_ENV === 'development' ? err.message : undefined
  });
});

// ========================================
// 🚀 DÉMARRAGE DU SERVEUR
// ========================================

// Les migrations sont exécutées avant livraison, jamais à chaque redémarrage.
if (process.env.NODE_ENV !== 'test') {
  const emailService = require('./services/emailService');
  const { User, Setting } = require('./models');
  emailService.setUserModel(User);
  emailService.setSettingModel(Setting);
  const { startEmailQueue } = require('./services/emailQueue');
  const service = listen(app, { sequelize, port: PORT, startScheduler(available) {
    const tasks = [startAutoRejectScheduler(available), startEmailQueue(available)];
    return {
      run() { for (const task of tasks) task.run(); },
      stop() { return Promise.allSettled(tasks.map(task => task.stop())); }
    };
  } });
  const stop = () => service.shutdown().then(() => process.exit(0)).catch(error => {
    logger.error('Arrêt incomplet', error);
    process.exit(1);
  });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  if (process.platform === 'win32') process.once('SIGBREAK', stop);
  process.on('message', message => { if (message === 'shutdown') stop(); });
}

module.exports = app;
