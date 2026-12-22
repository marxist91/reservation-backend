'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');

function backupDirectory() {
  const folder = process.env.PAL_BACKUP_DIR || path.join(os.homedir(), 'Backups', 'reservation-salle');
  if (!path.isAbsolute(folder)) throw new Error('PAL_BACKUP_DIR doit être un chemin absolu');
  return folder;
}

function statusFile(folder, database) {
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/.test(database || '')) throw new Error('Nom de base invalide');
  return path.join(folder, database + '-backup.json');
}

async function publish(file, value) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
  try { await fs.rename(tmp, file); }
  catch (error) {
    await fs.unlink(tmp).catch(() => {});
    throw error;
  }
}

async function recordBackup(folder, database, archive, cycle) {
  const target = statusFile(folder, database);
  let previous = {};
  try { previous = JSON.parse(await fs.readFile(target, 'utf8')) || {}; }
  catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  let success = previous.success ?? null;
  if (archive) {
    const stat = await fs.stat(archive);
    success = { name: path.basename(archive), bytes: stat.size, modified: stat.mtimeMs, at: Date.now() };
  }
  let automation = cycle ?? previous.automation;
  if (cycle?.failure) automation = { ...previous.automation, failure: cycle.failure, failedAt: Date.now() };
  await publish(target, { success, failedAt: archive ? null : Date.now(), automation });
}

function summary(cycle, now) {
  if (!cycle) return null;
  const output = {};
  for (const key of ['at', 'interval', 'days', 'minimum', 'count', 'removed', 'failedAt']) {
    if (Number.isSafeInteger(cycle[key]) && cycle[key] >= 0) output[key] = cycle[key];
  }
  if (['export', 'restore', 'retention', 'report'].includes(cycle.failure)) output.failure = cycle.failure;
  if (output.at && output.interval) {
    output.dueAt = output.at + output.interval * 3600000;
    output.late = now > output.dueAt + 1800000 || output.at > now;
  }
  if (cycle.restored) {
    for (const key of ['tables', 'references', 'elapsedMs']) {
      if (Number.isSafeInteger(cycle.restored[key])) output[key] = cycle.restored[key];
    }
  }
  return output;
}

// Le serveur ne décompresse aucune archive et ne communique aucun chemin au navigateur.
async function readBackup(database, directory, now = Date.now()) {
  const limit = Number(process.env.PAL_BACKUP_MAX_HOURS);
  const result = { state: 'unknown', maxHours: Number.isInteger(limit) && limit > 0 ? limit : 24,
    verifiedAt: null, bytes: null, failedAt: null };
  try {
    const folder = directory || backupDirectory();
    const { success, failedAt, automation } = JSON.parse(await fs.readFile(statusFile(folder, database), 'utf8'));
    result.automation = summary(automation, now);
    if (Number.isSafeInteger(failedAt) && failedAt > 0) result.failedAt = failedAt;
    if (!success) return { ...result, state: result.failedAt ? 'failed' : 'unknown' };
    if (typeof success.name !== 'string' || !success.name.startsWith(database + '-') ||
        !/^[a-zA-Z0-9_-]+\.sql\.gz$/.test(success.name) ||
        !Number.isSafeInteger(success.at) || success.at > now || success.at <= 0) return result;
    result.verifiedAt = success.at;
    const stat = await fs.lstat(path.join(folder, success.name));
    if (!stat.isFile() || stat.size !== success.bytes || stat.mtimeMs !== success.modified) {
      return { ...result, state: 'changed' };
    }
    result.bytes = stat.size;
    result.state = result.failedAt || result.automation?.failedAt ? 'failed' :
      result.automation?.late || now - success.at > result.maxHours * 3600000 ? 'late' : 'ok';
  } catch (error) {
    if (error.code === 'ENOENT') result.state = result.verifiedAt ? 'missing' : 'unknown';
    else result.state = 'unreadable';
  }
  return result;
}

module.exports = { backupDirectory, recordBackup, readBackup, publish };
