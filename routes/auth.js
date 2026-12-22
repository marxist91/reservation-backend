const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const { compareLoginPassword } = require('../services/loginPassword');
const jwt = require('jsonwebtoken');
const { register, endSession } = require('../services/accessSessions');
const { getJwtSecret, getJwtSignOptions } = require('../config/jwt');

// Middlewares
const { validators } = require('../middleware/validation');
const { catchAsync, AppError } = require('../middleware/errorHandler');
const { loginIpLimiter, loginAccountLimiter } = require('../middlewares/rateLimits');
const { loginProgressiveDelay } = require('../middlewares/loginProtection');
const { setSessionCookies, clearSessionCookies } = require('../middlewares/sessionCookies');

// Models
const { User, History, sequelize } = require('../models');
const authMiddleware = require('../middlewares/authMiddleware');

// Helpers
const logger = require('../helpers/logger');

// Hash factice public : il égalise le coût de vérification lorsque l'adresse n'existe pas.
const DUMMY_PASSWORD_HASH = '$2a$10$qE62Uc9g2uYhs84eX3ipkeLOufJ9brFxsEIvILf3zz4Okp2dvbneW';

/**
 * @route POST /api/auth/login
 * @desc Connexion utilisateur
 * @access Public
 */
router.post('/login',
  loginIpLimiter,
  validators.validateLogin,
  loginAccountLimiter,
  loginProgressiveDelay,
  catchAsync(async (req, res) => {
    const { email, password } = req.body;

    const user = await User.findOne({
      where: { email },
      attributes: ['id', 'nom', 'prenom', 'email', 'password', 'role', 'poste', 'telephone', 'actif', 'session_version']
    });

    const passwordMatches = await compareLoginPassword(password, user?.password || DUMMY_PASSWORD_HASH);
    if (!user || !passwordMatches || !user.actif) {
      await register(req, user, null);
      throw new AppError('Email ou mot de passe incorrect', 401, 'INVALID_CREDENTIALS');
    }



    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role, sv: user.session_version || 0 },
      getJwtSecret(),
      getJwtSignOptions(user.id)
    );

    if (!await register(req, user, token)) {
      throw new AppError('Veuillez vous reconnecter.', 401, 'INVALID_SESSION');
    }
    logger.info('Connexion utilisateur réussie', { userId: user.id, role: user.role });
    setSessionCookies(res, token);

    res.json({
      success: true,
      message: 'Connexion réussie',
      data: {
        user: {
          id: user.id,
          nom: user.nom,
          prenom: user.prenom,
          email: user.email,
          role: user.role,
          poste: user.poste,
          telephone: user.telephone
        }
      }
    });
  })
);

router.post('/logout', async (req, res) => {
  clearSessionCookies(res);
  try {
    await endSession(req);
  } catch (error) {
    logger.error('Fin de session non enregistrée', error);
    return res.status(503).json({ error: 'Fermeture locale effectuée, serveur indisponible.' });
  }
  return res.json({ success: true, message: 'Déconnexion réussie' });
});

router.post('/session/presence', authMiddleware, validators.validateEmptyAction, (_req, res) => res.sendStatus(204));

router.put('/profile/password',
  authMiddleware,
  validators.validatePasswordChange,
  catchAsync(async (req, res) => {
    const { oldPassword, newPassword } = req.body;
    const transaction = await sequelize.transaction();

    try {
      const user = await User.findByPk(req.user.id, {
        attributes: ['id', 'password', 'session_version'],
        transaction,
        lock: transaction.LOCK.UPDATE
      });

      if (!user) {
        throw new AppError('Session invalide', 401, 'INVALID_SESSION');
      }

      const currentPasswordMatches = await bcrypt.compare(oldPassword, user.password);
      if (!currentPasswordMatches) {
        throw new AppError('Mot de passe actuel incorrect', 400, 'INVALID_CURRENT_PASSWORD');
      }

      const reusesCurrentPassword = await bcrypt.compare(newPassword, user.password);
      if (reusesCurrentPassword) {
        throw new AppError('Le nouveau mot de passe doit être différent du mot de passe actuel', 400, 'PASSWORD_UNCHANGED');
      }

      user.password = newPassword;
      user.session_version = Number(user.session_version || 0) + 1;
      await user.save({ transaction });

      await History.create({
        user_id: user.id,
        type: 'SECURITE_COMPTE',
        action: 'Modification du mot de passe',
        description: 'Le mot de passe du compte a été modifié et toutes les sessions ont été révoquées.',
        details: {
          sessions_revoquees: true,
          nouvelle_version_session: user.session_version
        }
      }, { transaction });

      await transaction.commit();
      return res.json({
        success: true,
        message: 'Mot de passe modifié. Veuillez vous reconnecter.',
        session_revoked: true
      });
    } catch (error) {
      if (!transaction.finished) await transaction.rollback();
      throw error;
    }
  })
);

router.put('/profile', authMiddleware, validators.validateProfileUpdate, catchAsync(async (req, res) => {
  const transaction = await sequelize.transaction();
  try {
    const user = await User.findByPk(req.user.id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!user) throw new AppError('Session invalide', 401, 'INVALID_SESSION');
    const fields = ['nom', 'prenom', 'telephone'].filter(field => req.body[field] !== undefined);
    for (const field of fields) user[field] = req.body[field];
    await user.save({ transaction });
    await History.create({
      user_id: user.id,
      type: 'UTILISATEUR',
      action: 'Modification de son profil',
      description: 'Les informations personnelles du compte ont été mises à jour.',
      details: { champs_modifies: fields }
    }, { transaction });
    await transaction.commit();
    return res.json({ success: true, data: {
      id: user.id, nom: user.nom, prenom: user.prenom, email: user.email,
      role: user.role, poste: user.poste, telephone: user.telephone
    } });
  } catch (error) {
    if (!transaction.finished) await transaction.rollback();
    throw error;
  }
}));

router.get('/profile', authMiddleware, (req, res) => {
  return res.json({
    success: true,
    data: {
      id: req.user.id,
      nom: req.user.nom,
      prenom: req.user.prenom,
      email: req.user.email,
      role: req.user.role,
      poste: req.user.poste,
      telephone: req.user.telephone
    }
  });
});

module.exports = router;
