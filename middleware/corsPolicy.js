const LOCAL_DEVELOPMENT_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:5173'
];

const normalizeOrigin = (value) => {
  const trimmed = value?.trim();
  if (!trimmed) return null;

  try {
    const url = new URL(trimmed);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return url.origin;
  } catch {
    return null;
  }
};

const buildAllowedOrigins = (environment = process.env) => {
  const candidates = (environment.CORS_ORIGINS || '')
    .split(',')
    .concat(environment.FRONTEND_URL || '', environment.APP_URL || '');

  if (environment.NODE_ENV !== 'production') {
    candidates.push(...LOCAL_DEVELOPMENT_ORIGINS);
  }

  const allowedOrigins = [...new Set(candidates.map(normalizeOrigin).filter(Boolean))];

  if (environment.NODE_ENV === 'production' && allowedOrigins.length === 0) {
    throw new Error('CORS_ORIGINS ou FRONTEND_URL doit être configuré en production');
  }

  return allowedOrigins;
};

const buildCorsOptions = (allowedOrigins, onBlockedOrigin = () => {}) => ({
  origin(origin, callback) {
    // Une requête sans Origin provient notamment d'un appel même origine, d'un
    // contrôle de santé ou d'un client non-navigateur. CORS n'étant pas un
    // mécanisme d'authentification, ces appels restent soumis à l'auth/RBAC.
    if (!origin) return callback(null, true);

    if (allowedOrigins.includes(origin)) return callback(null, true);

    onBlockedOrigin(origin);
    const error = new Error('Origine CORS non autorisée');
    error.status = 403;
    error.code = 'CORS_ORIGIN_DENIED';
    return callback(error);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token', 'Idempotency-Key'],
  maxAge: 600,
  optionsSuccessStatus: 204
});

module.exports = {
  buildAllowedOrigins,
  buildCorsOptions,
  normalizeOrigin
};
