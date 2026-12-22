'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { publish } = require('../services/backupStatus');

const hour = 3600000;
function policy(env = process.env) {
  const value = (name, fallback, min, max) => {
    const n = Number(env[name] ?? fallback);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error('Configuration invalide pour ' + name);
    return n;
  };
  return {
    interval: value('PAL_BACKUP_INTERVAL_HOURS', 6, 1, 168),
    days: value('PAL_BACKUP_RETENTION_DAYS', 30, 1, 3650),
    minimum: value('PAL_BACKUP_MIN_COPIES', 7, 2, 1000)
  };
}

async function exclusive(folder, database, run) {
  const lock = path.join(folder, database + '.backup.lock');
  const handle = await fs.open(lock, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }));
    return await run();
  } finally {
    await handle.close();
    await fs.unlink(lock);
  }
}

// Seuls les exports automatiques accompagnés de leur preuve de restauration
// sont éligibles. Les copies manuelles et les archives historiques sont exclues.
async function listCopies(folder, database) {
  const copies = [];
  const prefix = database + '-auto-';
  const pattern = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-[0-9a-f-]{36}\.sql\.gz$/;
  for (const name of await fs.readdir(folder)) {
    if (!name.startsWith(prefix) || !pattern.test(name.slice(prefix.length))) continue;
    const file = path.join(folder, name);
    try {
      const archive = await fs.lstat(file);
      const side = await fs.lstat(file + '.json');
      if (!archive.isFile() || !side.isFile() || side.size > 8192) continue;
      const record = JSON.parse(await fs.readFile(file + '.json', 'utf8'));
      if (record.kind !== 'automatic' || record.name !== name || !Number.isSafeInteger(record.restored?.tables) || record.restored.tables < 1 ||
          !Number.isSafeInteger(record.at) || record.at <= 0 || !/^[0-9a-f]{64}$/.test(record.sha256) ||
          record.bytes !== archive.size || record.modified !== archive.mtimeMs) continue;
      copies.push({ ...record, file });
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
  }
  return copies.sort((a, b) => b.at - a.at);
}

function plan(copies, settings, now) {
  const usable = copies.filter(copy => copy.at <= now);
  return usable.slice(settings.minimum).filter(copy => copy.at < now - settings.days * 24 * hour);
}

async function retain(folder, database, settings, latest, verify, now = Date.now()) {
  const copies = await listCopies(folder, database);
  if (copies[0]?.file !== latest || copies[0].at > now) throw new Error('Dernier export non confirmé');
  const expired = plan(copies, settings, now);
  if (expired.length) {
    // Aucun retrait si une des copies protégées ou à retirer a changé.
    for (const copy of [...copies.slice(0, settings.minimum), ...expired]) {
      if (await verify(copy.file) !== copy.sha256) throw new Error('Conservation suspendue, empreinte différente');
    }
    for (const copy of expired) {
      await fs.unlink(copy.file);
      await fs.unlink(copy.file + '.json');
    }
  }
  return { count: copies.length - expired.length, removed: expired.length };
}

async function writeReceipt(file, expected, restored = null) {
  const stat = await fs.lstat(file);
  const receipt = { name: path.basename(file), at: Date.now(), bytes: stat.size, modified: stat.mtimeMs,
    kind: restored ? 'automatic' : 'manual', sha256: expected, restored };
  await publish(file + '.json', receipt);
  return receipt;
}

module.exports = { policy, exclusive, listCopies, retain, plan, writeReceipt, hour };
