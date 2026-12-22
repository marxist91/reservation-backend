const express = require("express");
const router = express.Router();
const { Op } = require("sequelize");
const { sequelize, Setting, Reservation, Notification, ActionLog } = require("../models");
const authMiddleware = require("../middlewares/authMiddleware");
const verifyRole = require("../middlewares/verifyRole");
const safeResponse = require("../utils/safeResponse");
const emailService = require("../services/emailService");
const { emailTestLimiter } = require("../middlewares/rateLimits");
const logger = require('../helpers/logger');
const { withDevelopmentDetails } = require('../utils/publicError');
const { validators } = require('../middleware/validation');

const { retentionPreview } = require('../services/retentionPreview');

router.get('/retention', authMiddleware, verifyRole(['admin']), async (req, res, next) => {
  try {
    res.set('Cache-Control', 'private, no-store');
    res.json(await retentionPreview(sequelize, req.app.locals.dataGovernancePolicy));
  } catch (error) {
    next(error);
  }
});

const serializePublicAppearance = (settings) => ({
  primary_color: settings.primary_color,
  secondary_color: settings.secondary_color,
  dark_mode: Boolean(settings.dark_mode),
  compact_mode: Boolean(settings.compact_mode)
});

const serializeAdminSettings = (settings) => {
  const data = typeof settings.toJSON === "function" ? settings.toJSON() : { ...settings };
  const smtpPasswordConfigured = Boolean(data.smtp_password);
  delete data.smtp_password;
  return {
    ...data,
    smtp_password_configured: smtpPasswordConfigured
  };
};

// GET /api/settings/appearance - Thème public, sans aucun paramètre sensible
router.get("/appearance", async (_req, res) => {
  try {
    const settings = await Setting.getSettings();
    res.set("Cache-Control", "public, max-age=300");
    return res.json(serializePublicAppearance(settings));
  } catch (error) {
    console.error("❌ Erreur lors de la récupération du thème public:", error.message);
    return res.status(503).json({
      message: "Le thème personnalisé est temporairement indisponible"
    });
  }
});

// GET /api/settings - Récupérer les paramètres
router.get("/", authMiddleware, verifyRole(["admin"]), async (req, res) => {
  try {
    const settings = await Setting.getSettings();
    const settingsData = serializeAdminSettings(settings);
    
    return safeResponse(res, settingsData, 200, {
      action: "get_settings",
      userId: req.user?.id
    });
  } catch (error) {
    console.error("❌ Erreur lors de la récupération des paramètres:", error);
    return safeResponse(res, withDevelopmentDetails({
      message: "Erreur lors de la récupération des paramètres"
    }, error), 500, {
      action: "get_settings",
      userId: req.user?.id,
      errorMessage: error.message
    });
  }
});

// PUT /api/settings - Mettre à jour les paramètres
router.put("/", authMiddleware, verifyRole(["admin"]), validators.validateSettingsUpdate, async (req, res) => {
  try {
    const updates = req.body;
    console.log('💾 PUT /api/settings - Champs reçus:', Object.keys(updates || {}));
    
    // Valider que les données ne sont pas vides
    if (!updates || Object.keys(updates).length === 0) {
      return safeResponse(res, {
        message: "Aucune donnée à mettre à jour"
      }, 400, {
        action: "update_settings",
        userId: req.user?.id
      });
    }

    // Filtrer les champs envoyés pour n'inclure que ceux existant dans le modèle Setting
    const allowedAttrs = Object.keys(Setting.rawAttributes || {}).filter(k => !['id', 'created_at', 'updated_at'].includes(k));
    const payload = {};
    for (const key of allowedAttrs) {
      if (Object.prototype.hasOwnProperty.call(updates, key)) payload[key] = updates[key];
    }
    // Une valeur vide signifie « conserver le secret actuel ».
    if (payload.smtp_password === '') {
      delete payload.smtp_password;
    }

    if (Object.keys(payload).length === 0) {
      return safeResponse(res, { message: 'Aucun champ modifiable fourni ou champs non autorisés' }, 400, {
        action: 'update_settings',
        userId: req.user?.id
      });
    }

    const settings = await Setting.updateSettings(payload);
    console.log('✅ Paramètres mis à jour:', Object.keys(payload));
    const settingsData = serializeAdminSettings(settings);
    
    return safeResponse(res, {
      message: "Paramètres mis à jour avec succès",
      settings: settingsData
    }, 200, {
      action: "update_settings",
      userId: req.user?.id,
      updatedFields: Object.keys(updates)
    });
  } catch (error) {
    console.error("❌ Erreur lors de la mise à jour des paramètres:", error);
    return safeResponse(res, withDevelopmentDetails({
      message: "Erreur lors de la mise à jour des paramètres"
    }, error), 500, {
      action: "update_settings",
      userId: req.user?.id,
      errorMessage: error.message
    });
  }
});

// PATCH /api/settings/suppress-admin - activer/désactiver la suppression des notifications admins
router.patch("/suppress-admin", authMiddleware, verifyRole(["admin"]), validators.validateSuppressAdminSetting, async (req, res) => {
  try {
    const { suppress_admin_if_responsable_notified } = req.body;

    if (typeof suppress_admin_if_responsable_notified !== 'boolean') {
      return safeResponse(res, { message: 'Le champ suppress_admin_if_responsable_notified doit être un booléen' }, 400, {
        action: 'update_suppress_admin',
        userId: req.user?.id
      });
    }

    const settings = await Setting.updateSettings({ suppress_admin_if_responsable_notified });
    const settingsData = serializeAdminSettings(settings);

    return safeResponse(res, { message: 'Paramètre mis à jour', settings: settingsData }, 200, {
      action: 'update_suppress_admin',
      userId: req.user?.id,
      newValue: suppress_admin_if_responsable_notified
    });
  } catch (error) {
    console.error('❌ Erreur update suppress-admin:', error);
    return safeResponse(res, withDevelopmentDetails({ message: 'Erreur mise à jour paramètre' }, error), 500, {
      action: 'update_suppress_admin',
      userId: req.user?.id,
      errorMessage: error.message
    });
  }
});

// DELETE /api/settings/clear-all-reservations - Vider les réservations passées (hors récurrentes)
router.delete("/clear-all-reservations", authMiddleware, verifyRole(["admin"]), async (req, res) => {
  try {
    const now = new Date();

    // Filtre : réservations passées ET non récurrentes
    const whereClause = {
      date_fin: { [Op.lt]: now },
      recurring_meeting_id: { [Op.is]: null }
    };

    // Compter les réservations éligibles
    const count = await Reservation.count({ where: whereClause });

    if (count === 0) {
      return safeResponse(res, { message: "Aucune réservation passée à supprimer", deleted: 0 }, 200, {
        action: "clear_all_reservations",
        userId: req.user?.id
      });
    }

    // Récupérer les IDs des réservations à supprimer pour nettoyer les notifications
    const reservationIds = (await Reservation.findAll({ where: whereClause, attributes: ['id'] }))
      .map(r => r.id);

    // Supprimer les notifications liées à ces réservations
    let notificationsDeleted = 0;
    if (Notification && reservationIds.length > 0) {
      notificationsDeleted = await Notification.destroy({
        where: { reservation_id: { [Op.in]: reservationIds } },
        force: true
      });
    }

    // Supprimer les réservations passées non récurrentes
    const deleted = await Reservation.destroy({ where: whereClause, force: true });

    // Tracer l'action dans les logs
    if (ActionLog) {
      try {
        await ActionLog.create({
          acteur_id: req.user.id,
          action: "CLEAR_ALL_RESERVATIONS",
          cible_type: "Reservation",
          cible_id: null,
          avant: JSON.stringify({ count }),
          apres: JSON.stringify({ deleted, notificationsDeleted }),
        });
      } catch (logError) {
        console.error("Erreur log action:", logError);
      }
    }

    console.log(`🗑️ Admin ${req.user.id} a supprimé ${deleted} réservations et ${notificationsDeleted} notifications`);

    return safeResponse(res, {
      message: `${deleted} réservation(s) supprimée(s) avec succès`,
      deleted,
      notificationsDeleted
    }, 200, {
      action: "clear_all_reservations",
      userId: req.user?.id,
      deletedCount: deleted
    });
  } catch (error) {
    console.error("❌ Erreur lors de la suppression des réservations:", error);
    return safeResponse(res, withDevelopmentDetails({
      message: "Erreur lors de la suppression des réservations"
    }, error), 500, {
      action: "clear_all_reservations",
      userId: req.user?.id,
      errorMessage: error.message
    });
  }
});

// POST /api/settings/test-email - Envoyer un email de test
router.post("/test-email", authMiddleware, verifyRole(["admin"]), emailTestLimiter, validators.validateEmptyAction, async (req, res) => {
  try {
    if (!emailService.isReady()) {
      return safeResponse(res, {
        message: process.env.EMAIL_ENABLED === 'false' ? "Les envois d’e-mails sont désactivés sur ce serveur." :
          "Le service email n'est pas configuré. Vérifiez les variables EMAIL_HOST, EMAIL_PORT, EMAIL_USER et EMAIL_PASSWORD dans le fichier .env"
      }, 400, {
        action: "test_email",
        userId: req.user?.id
      });
    }

    const adminEmail = req.user.email;
    if (!adminEmail) {
      return safeResponse(res, { message: "Aucune adresse email associée à votre compte" }, 400, {
        action: "test_email",
        userId: req.user?.id
      });
    }

    const result = await emailService.sendEmail({
      to: adminEmail,
      subject: "✅ Test - Système de Réservation de Salles",
      html: emailService.getBaseTemplate({
        title: "Email de test",
        content: `
          <p>Bonjour,</p>
          <p>Ceci est un <strong>email de test</strong> envoyé depuis les paramètres du Système de Réservation de Salles du Port Autonome de Lomé.</p>
          <p>Si vous recevez cet email, la configuration SMTP fonctionne correctement.</p>
          <p style="color: #666; font-size: 13px; margin-top: 20px;">
            Envoyé le ${new Date().toLocaleString('fr-FR')} par ${req.user.nom || req.user.email}
          </p>
        `,
      }),
    });

    if (result) {
      return safeResponse(res, {
        message: `Email de test envoyé avec succès à ${adminEmail}`
      }, 200, {
        action: "test_email",
        userId: req.user?.id
      });
    } else {
      return safeResponse(res, {
        message: "L'envoi de l'email a échoué. Vérifiez la configuration SMTP et les logs du serveur."
      }, 500, {
        action: "test_email",
        userId: req.user?.id
      });
    }
  } catch (error) {
    logger.error('Envoi de l’e-mail de test impossible', error);
    return safeResponse(res, withDevelopmentDetails({
      message: "Erreur lors de l'envoi de l'email de test"
    }, error), 500, {
      action: "test_email",
      userId: req.user?.id,
      errorMessage: error.message
    });
  }
});
module.exports = router;
