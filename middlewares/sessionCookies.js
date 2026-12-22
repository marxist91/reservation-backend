const crypto = require('crypto');

const SESSION_COOKIE_NAME = 'pal_session';
const CSRF_COOKIE_NAME = 'pal_csrf';
const DEFAULT_MAX_AGE_MS = 8 * 60 * 60 * 1000;

const parseCookies = (cookieHeader = '') => cookieHeader
  .split(';')
  .map((part) => part.trim())
  .filter(Boolean)
  .reduce((cookies, part) => {
    const separatorIndex = part.indexOf('=');
    if (separatorIndex < 1) return cookies;

    const name = part.slice(0, separatorIndex);
    const rawValue = part.slice(separatorIndex + 1);
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      cookies[name] = rawValue;
    }
    return cookies;
  }, {});

const getCookieOptions = (httpOnly) => ({
  httpOnly,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict',
  path: '/',
  maxAge: Number(process.env.SESSION_COOKIE_MAX_AGE_MS) || DEFAULT_MAX_AGE_MS
});

const setSessionCookies = (res, token) => {
  const csrfToken = crypto.randomBytes(32).toString('hex');
  res.cookie(SESSION_COOKIE_NAME, token, getCookieOptions(true));
  res.cookie(CSRF_COOKIE_NAME, csrfToken, getCookieOptions(false));
};

const clearSessionCookies = (res) => {
  const options = {
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/'
  };
  res.clearCookie(SESSION_COOKIE_NAME, { ...options, httpOnly: true });
  res.clearCookie(CSRF_COOKIE_NAME, { ...options, httpOnly: false });
};

const getSessionToken = (req) => {
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME]) return cookies[SESSION_COOKIE_NAME];

  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) return authHeader.slice(7);
  return null;
};

const csrfProtection = (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.path === '/api/login' || req.path === '/api/logout') return next();

  // Même priorité que getSessionToken : dès qu'un cookie de session est
  // présent, un en-tête Bearer ne doit jamais désactiver la protection CSRF.
  // Les clients sans cookie restent soumis à l'authentification Bearer en aval.
  const cookies = parseCookies(req.headers.cookie);
  if (!cookies[SESSION_COOKIE_NAME]) return next();

  const cookieToken = cookies[CSRF_COOKIE_NAME];
  const headerToken = req.get('X-CSRF-Token');
  if (!cookieToken || !headerToken) {
    return res.status(403).json({ error: 'Requête non autorisée (protection CSRF)' });
  }

  const cookieBuffer = Buffer.from(cookieToken);
  const headerBuffer = Buffer.from(headerToken);
  if (cookieBuffer.length !== headerBuffer.length || !crypto.timingSafeEqual(cookieBuffer, headerBuffer)) {
    return res.status(403).json({ error: 'Requête non autorisée (protection CSRF)' });
  }

  return next();
};

module.exports = {
  SESSION_COOKIE_NAME,
  CSRF_COOKIE_NAME,
  parseCookies,
  setSessionCookies,
  clearSessionCookies,
  getSessionToken,
  csrfProtection
};
