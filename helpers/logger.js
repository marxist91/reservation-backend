/**
 * Journalisation structurée avec masquage systématique des données sensibles.
 */

const SENSITIVE_KEY = /(password|mot_de_passe|secret|token|authorization|cookie|email|telephone|error_?message|(?:^|_)(?:ip(?:_address)?|user_?agent|stack)(?:$|_))/i;
const CONSOLE_GUARD = Symbol.for('reservation-salle.console-sanitized');
const originalConsole = {
  log: console.log.bind(console),
  warn: console.warn.bind(console),
  error: console.error.bind(console)
};
let structuredEmission = false;

const sanitizeString = (value) => value
  .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[email-masque]')
  .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, 'Bearer [jeton-masque]')
  .replace(/(?:mysql|postgres(?:ql)?):\/\/[^\s]+/gi, '[url-base-masquee]')
  .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[ip-masquee]')
  .replace(/(?:^|\n)[^\n]*(?:Error:)?[^\n]*\n\s+at\s+[\s\S]*/g, '[pile-masquee]');

const sanitize = (value, key = '', seen = new WeakSet()) => {
  if (SENSITIVE_KEY.test(key)) return '[masque]';
  if (value instanceof Error) {
    return {
      name: value.name,
      code: value.code || value.original?.code || undefined,
      ...(process.env.NODE_ENV === 'development' ? { message: sanitizeString(value.message) } : {})
    };
  }
  if (typeof value === 'string') return sanitizeString(value);
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return '[circulaire]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => sanitize(item, '', seen));
  return Object.fromEntries(
    Object.entries(value).map(([entryKey, entryValue]) => [entryKey, sanitize(entryValue, entryKey, seen)])
  );
};

const emit = (level, message, context = {}) => {
  const payload = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    message: sanitizeString(String(message)),
    context: sanitize(context)
  });
  const output = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  structuredEmission = true;
  try {
    output(payload);
  } finally {
    structuredEmission = false;
  }
};

const installConsoleSanitizer = () => {
  if (console[CONSOLE_GUARD]) return;

  for (const level of ['log', 'warn', 'error']) {
    console[level] = (...args) => {
      if (structuredEmission) return originalConsole[level](...args);

      const [first, ...rest] = args;
      const hasTextMessage = typeof first === 'string';
      const payload = JSON.stringify({
        timestamp: new Date().toISOString(),
        level: level === 'log' ? 'info' : level,
        message: sanitizeString(hasTextMessage ? first : 'Trace technique'),
        context: sanitize({ details: hasTextMessage ? rest : args })
      });
      return originalConsole[level](payload);
    };
  }

  Object.defineProperty(console, CONSOLE_GUARD, { value: true });
};

const logger = {
  info: (message, data = {}) => emit('info', message, data),
  error: (message, error = null) => emit('error', message, error ? { error } : {}),
  warn: (message, data = {}) => emit('warn', message, data),
  debug: (message, data = {}) => {
    if (process.env.NODE_ENV === 'development') emit('debug', message, data);
  },
  success: (message, data = {}) => emit('info', message, data)
};

logger.sanitize = sanitize;
logger.installConsoleSanitizer = installConsoleSanitizer;

installConsoleSanitizer();

module.exports = logger;
