
const { Op } = require("sequelize");
const verifyRole = require("../middlewares/verifyRole");
const express = require("express");
const router = express.Router();
const { User, History, sequelize } = require("../models");
const authMiddleware = require("../middlewares/authMiddleware");
const { validators } = require("../middleware/validation");

const {ROLES_USER_UPDATE} = require("../constants/permissions");

const safeResponse = require("../utils/safeResponse");

const serializeUser = (user) => ({
  id: user.id,
  nom: user.nom,
  prenom: user.prenom,
  email: user.email,
  role: user.role,
  poste: user.poste,
  telephone: user.telephone,
  actif: user.actif,
  createdAt: user.createdAt,
  updatedAt: user.updatedAt
});

// Création d'un membre et attribution de son rôle (admin uniquement)
router.post("/", authMiddleware, verifyRole(["admin"]), validators.validateAdminCreateUser, async (req, res) => {
  const { nom, prenom, email, password, role, poste, telephone } = req.body;

  try {
    const existingUser = await User.findOne({ where: { email } });
    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: "Un utilisateur avec cet email existe déjà"
      });
    }

    // Le modèle User chiffre le mot de passe avec son hook beforeCreate.
    const user = await User.create({
      nom,
      prenom,
      email,
      password,
      role,
      poste,
      telephone,
      actif: true
    });

    if (History) {
      try {
        await History.create({
          user_id: req.user.id,
          type: "CREATION_UTILISATEUR",
          action: "Création d'un utilisateur",
          description: `${req.user.email || `Administrateur #${req.user.id}`} a créé le compte ${user.email}`,
          details: {
            created_user_id: user.id,
            created_user_role: user.role
          }
        });
      } catch (auditError) {
        console.error("Erreur journalisation création utilisateur:", auditError);
      }
    }

    return res.status(201).json({
      success: true,
      message: "Utilisateur créé avec succès",
      user: serializeUser(user)
    });
  } catch (error) {
    if (error?.name === "SequelizeUniqueConstraintError") {
      return res.status(409).json({
        success: false,
        message: "Un utilisateur avec cet email existe déjà"
      });
    }

    console.error("Erreur création utilisateur:", error);
    return res.status(500).json({
      success: false,
      message: "Erreur lors de la création de l'utilisateur"
    });
  }
});

// La suppression destructive est volontairement désactivée afin de préserver la traçabilité.
router.delete("/:id/full", authMiddleware, verifyRole(["admin"]), validators.validateId, async (req, res) => {
  return res.status(410).json({
    error: "La suppression définitive est désactivée. Désactivez le compte pour conserver les réservations et les journaux."
  });
});


//const { Reservation, User } = require("../models");
//const authMiddleware = require("../middlewares/authMiddleware");
//const { horairesValides, dureeMinimale } = require("../utils/validations");



// Compatibilité avec les anciens clients : une demande de suppression archive le compte.
router.delete("/:id", authMiddleware, verifyRole(["admin"]), validators.validateId, async (req, res) => {
  const { id } = req.params;
  if (Number(id) === req.user.id) {
    return res.status(409).json({ error: "Vous ne pouvez pas désactiver votre propre compte." });
  }

  let transaction;
  try {
    transaction = await sequelize.transaction();
    const user = await User.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!user) {
      await transaction.rollback();
      return res.status(404).json({ error: "Utilisateur introuvable" });
    }

    user.actif = false;
    user.session_version = Number(user.session_version || 0) + 1;
    await user.save({ transaction });
    await History.create({
      user_id: req.user.id,
      type: "DESACTIVATION_UTILISATEUR",
      action: "Désactivation d'un utilisateur",
      description: `${req.user.email || `Administrateur #${req.user.id}`} a désactivé le compte ${user.email || `#${user.id}`}`,
      details: { target_user_id: user.id, ancien_actif: true, nouveau_actif: false, sessions_revoquees: true }
    }, { transaction });

    await transaction.commit();
    return res.json({
      success: true,
      id: user.id,
      actif: false,
      message: "Utilisateur désactivé; ses données et son historique sont conservés."
    });
  } catch (error) {
    if (transaction && !transaction.finished) {
      await transaction.rollback();
    }
    console.error("Erreur archivage utilisateur:", error);
    return res.status(500).json({ error: "Erreur lors de la désactivation de l'utilisateur" });
  }
});

// Désactiver ou réactiver un utilisateur (admin)
router.put("/:id/actif", authMiddleware, verifyRole(["admin"]), validators.validateId, validators.validateActiveUser, async (req, res) => {
  const { id } = req.params;
  const { actif } = req.body;
  if (typeof actif !== "boolean") {
    return res.status(400).json({ error: "Le champ 'actif' doit être un booléen." });
  }
  if (Number(id) === req.user.id && actif === false) {
    return res.status(409).json({ error: "Vous ne pouvez pas désactiver votre propre compte." });
  }

  let transaction;
  try {
    transaction = await sequelize.transaction();
    const user = await User.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE
    });
    if (!user) {
      await transaction.rollback();
      return res.status(404).json({ error: "Utilisateur introuvable" });
    }
    const previousActive = user.actif;
    user.actif = actif;
    if (previousActive !== actif) {
      user.session_version = Number(user.session_version || 0) + 1;
    }
    await user.save({ transaction });
    await History.create({
      user_id: req.user.id,
      type: actif ? "REACTIVATION_UTILISATEUR" : "DESACTIVATION_UTILISATEUR",
      action: actif ? "Réactivation d'un utilisateur" : "Désactivation d'un utilisateur",
      description: `${req.user.email || `Administrateur #${req.user.id}`} a ${actif ? 'réactivé' : 'désactivé'} le compte ${user.email || `#${user.id}`}`,
      details: {
        target_user_id: user.id,
        ancien_actif: previousActive,
        nouveau_actif: actif,
        sessions_revoquees: previousActive !== actif
      }
    }, { transaction });
    await transaction.commit();
    return res.json({ success: true, id: user.id, actif: user.actif });
  } catch (error) {
    if (transaction && !transaction.finished) {
      await transaction.rollback();
    }
    console.error("Erreur désactivation utilisateur:", error);
    return res.status(500).json({ error: "Erreur lors de la désactivation" });
  }
});

// 🔹 GET /api/reservations : Vue filtrée + pagination



router.get("/registry", authMiddleware, verifyRole(["admin"]), validators.validateUserRegistryQuery, async (req, res) => {
  const { role, email, nom, actif, limit, offset } = req.query;
  // Construction du filtre dynamique pour la recherche
  const filtre = {};
  if (role) filtre.role = role;
  if (actif !== undefined) filtre.actif = actif;
  if (email) filtre.email = { [Op.like]: `%${email}%` };
  if (nom) {
    // Recherche sur nom OU prénom OU email (fréquent en admin)
    filtre[Op.or] = [
      { nom: { [Op.like]: `%${nom}%` } },
      { prenom: { [Op.like]: `%${nom}%` } },
      { email: { [Op.like]: `%${nom}%` } }
    ];
  }

  try {
    // Pagination sécurisée
    const pageLimit = Math.max(1, Math.min(parseInt(limit) || 10, 100));
    const pageOffset = Math.max(0, parseInt(offset) || 0);

    // Compter le total filtré
    const total = await User.count({ where: filtre });
    // Récupérer les utilisateurs paginés
    const utilisateurs = await User.findAll({
      where: filtre,
      attributes: ["id", "nom", "prenom", "email", "role", "telephone", "actif", "createdAt", "updatedAt"],
      order: [["nom", "ASC"], ["prenom", "ASC"], ["id", "ASC"]],
      limit: pageLimit,
      offset: pageOffset
    });

    // Mapper les noms de champs Sequelize vers le format attendu par le frontend
    const formattedUsers = utilisateurs.map(user => ({
      id: user.id,
      nom: user.nom,
      prenom: user.prenom,
      email: user.email,
      role: user.role,
      telephone: user.telephone,
      actif: user.actif,
      created_at: user.createdAt,
      updated_at: user.updatedAt
    }));

    return safeResponse(res, {
      total,
      count: utilisateurs.length,
      offset: pageOffset,
      limit: pageLimit,
      utilisateurs: formattedUsers
    }, 200, {
      endpoint: "/api/users/registry",
      user: req.user?.email,
      ip: req.ip
    });
  } catch (error) {
    console.error("Erreur /registry:", error);
    return res.status(500).json({ error: "Erreur lors de la récupération des utilisateurs" });
  }
});
router.put("/update/:userId", authMiddleware, verifyRole(ROLES_USER_UPDATE), validators.validateUserId, validators.validateUpdateUser, async (req, res) => {
  const { userId } = req.params;
  try {
    const user = await User.findByPk(userId);
    if (!user) {
      return res.status(404).json({ error: "Utilisateur introuvable" });
    }
    const previousRole = user.role;
    const previousActive = user.actif;

    // Met à jour uniquement les champs présents dans req.body
    const updatableFields = ["role", "nom", "prenom", "email", "telephone", "actif"];
    updatableFields.forEach(field => {
      if (req.body[field] !== undefined) {
        user[field] = req.body[field];
      }
    });
    if (user.role !== previousRole || user.actif !== previousActive) {
      user.session_version = Number(user.session_version || 0) + 1;
    }
    await sequelize.transaction(async transaction => user.save({ transaction }));

    return res.json({
      success: true,
      user: serializeUser(user)
    });
  } catch (error) {
    if (error.name === "SequelizeUniqueConstraintError") return res.status(409).json({ error: "Adresse déjà utilisée" });
    console.error("Erreur update user:", error);
    return res.status(500).json({ error: "Erreur lors de la mise à jour de l'utilisateur" });
  }
});

module.exports = router;
