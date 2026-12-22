const { AsyncLocalStorage } = require('node:async_hooks');
const context = new AsyncLocalStorage();

function actor() {
  return context.getStore();
}

function track(req, next) {
  return context.run({
    id: req.user.id, role: req.user.role, session: req.accessId,
    ip: req.ip?.replace(/^::ffff:/, '')
  }, next);
}

module.exports = { actor, track };
