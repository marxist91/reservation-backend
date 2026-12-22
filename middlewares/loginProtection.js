const crypto = require('crypto');
const logger = require('../helpers/logger');

const DEFAULT_DELAY_STEPS = [0, 0, 250, 500, 1000, 2000];

const hashIdentifier = (value) => crypto
  .createHash('sha256')
  .update(String(value || 'identifiant-invalide').trim().toLowerCase())
  .digest('hex');

const createLoginProgressiveDelay = ({
  delaySteps = DEFAULT_DELAY_STEPS,
  windowMs = 15 * 60 * 1000,
  maxEntries = 10000,
  schedule = setTimeout,
  now = Date.now,
  onRepeatedFailure = (context) => logger.warn('Échecs répétés de connexion', context)
} = {}) => {
  const failures = new Map();

  const cleanup = (currentTime) => {
    for (const [key, entry] of failures) {
      if (currentTime - entry.lastFailureAt >= windowMs) failures.delete(key);
    }

    while (failures.size > maxEntries) {
      failures.delete(failures.keys().next().value);
    }
  };

  return (req, res, next) => {
    const currentTime = now();
    cleanup(currentTime);

    const key = hashIdentifier(req.body?.email);
    const previous = failures.get(key);
    const failureCount = previous && currentTime - previous.lastFailureAt < windowMs
      ? previous.count
      : 0;
    const delayMs = delaySteps[Math.min(failureCount, delaySteps.length - 1)] || 0;

    res.once('finish', () => {
      if (res.statusCode === 401) {
        const latest = failures.get(key);
        const nextCount = latest && now() - latest.lastFailureAt < windowMs
          ? latest.count + 1
          : 1;
        failures.set(key, { count: nextCount, lastFailureAt: now() });

        if (nextCount === 3 || nextCount === 5) {
          onRepeatedFailure({ attempts: nextCount });
        }
      } else if (res.statusCode >= 200 && res.statusCode < 300) {
        failures.delete(key);
      }
    });

    if (delayMs > 0) {
      schedule(next, delayMs);
      return;
    }

    next();
  };
};

const loginProgressiveDelay = createLoginProgressiveDelay();

module.exports = {
  createLoginProgressiveDelay,
  loginProgressiveDelay
};
