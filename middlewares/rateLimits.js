const rateLimit = require("express-rate-limit");

const standardOptions = {
  standardHeaders: true,
  legacyHeaders: false
};

const loginIpLimiter = rateLimit({
  ...standardOptions,
  windowMs: 15 * 60 * 1000,
  max: 20,
  skipSuccessfulRequests: true,
  message: {
    success: false,
    message: "Trop de tentatives de connexion. Réessayez dans 15 minutes."
  }
});

const loginAccountLimiter = rateLimit({
  ...standardOptions,
  windowMs: 15 * 60 * 1000,
  max: 5,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => String(req.body?.email || "email-invalide").trim().toLowerCase(),
  message: {
    success: false,
    message: "Trop de tentatives de connexion. Réessayez dans 15 minutes."
  }
});

const supportTicketCreationLimiter = rateLimit({
  ...standardOptions,
  windowMs: 60 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => `user:${req.user.id}`,
  message: {
    success: false,
    message: "Trop de demandes de support. Réessayez plus tard."
  }
});

const emailTestLimiter = rateLimit({
  ...standardOptions,
  windowMs: 15 * 60 * 1000,
  max: 3,
  keyGenerator: (req) => `admin:${req.user.id}`,
  message: {
    success: false,
    message: "Trop de tests d'email. Réessayez dans 15 minutes."
  }
});

module.exports = {
  emailTestLimiter,
  loginAccountLimiter,
  loginIpLimiter,
  supportTicketCreationLimiter
};
