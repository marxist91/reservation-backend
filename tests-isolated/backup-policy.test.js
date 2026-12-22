const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { listCopies, policy, retain, writeReceipt, exclusive, hour } = require('../tools/backupPolicy.cjs');
const { verify, restore, command } = require('../tools/backup.cjs');
const { destination, parseDump, importDump } = require('../tools/restore.cjs');
const { readBackup, recordBackup } = require('../services/backupStatus');
const mysql = require('mysql2/promise');
jest.mock('mysql2/promise', () => ({ createConnection: jest.fn() }));

const now = Date.now();
const day = 24 * hour;
const config = { database: 'pal', username: 'app' };
const env = { PAL_RESTORE_USER: 'reprise', PAL_RESTORE_PASSWORD: 'test' };
const settings = policy({ PAL_BACKUP_MIN_COPIES: '2' });
const tables = ['users', 'rooms', 'departments', 'reservations', 'notifications', 'historique',
  'sequelizemeta', 'booking_requests', 'settings', 'support_tickets', 'proposed_alternatives', 'recurring_meetings', 'audit_logs'];
function dump(extra = '') {
  return gzipSync('-- Host: localhost    Database: pal\r\n' + tables.map(t =>
    'DROP TABLE IF EXISTS `' + t + '`;\r\nCREATE TABLE `' + t + '` (\r\n  `id` int NOT NULL\r\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;\r\n' +
    'INSERT INTO `' + t + '` VALUES (1);\r\n').join('') + extra + '-- Dump completed on 2026-12-21 13:00:00\r\n');
}
let folder;
beforeEach(async () => { folder = await fs.mkdtemp(path.join(os.tmpdir(), 'pal-policy-')); });
afterEach(async () => { await fs.rm(folder, { recursive: true, force: true }); });

async function copy(age) {
  const at = now - age * day;
  const name = 'pal-auto-' + new Date(at).toISOString().replace(/[:.]/g, '-') + '-' + randomUUID() + '.sql.gz';
  const file = path.join(folder, name);
  await fs.writeFile(file, dump());
  const receipt = await writeReceipt(file, await verify(file), { tables: tables.length });
  await fs.writeFile(file + '.json', JSON.stringify({ ...receipt, at }));
  return file;
}

test('rotation limitée aux archives automatiques restaurées, anciennes et excédentaires', async () => {
  const latest = await copy(0);
  const atLimit = await copy(30);
  const old = await copy(31);
  const changed = await copy(35);
  await fs.appendFile(changed, 'x');
  const manual = path.join(folder, 'pal-manuel.sql.gz');
  await fs.writeFile(manual, dump());
  await writeReceipt(manual, await verify(manual));
  const unverified = await copy(36);
  await fs.unlink(unverified + '.json');
  expect(await listCopies(folder, 'pal')).toHaveLength(3);
  expect(await retain(folder, 'pal', settings, latest, verify, now)).toEqual({ count: 2, removed: 1 });
  for (const file of [latest, atLimit, manual, unverified, changed]) await fs.access(file);
  for (const file of [old, old + '.json']) await expect(fs.access(file)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('les sept copies minimales restent protégées, même après expiration', async () => {
  const latest = await copy(0);
  for (let i = 1; i < 7; i++) await copy(30 + i);
  expect(await retain(folder, 'pal', policy({}), latest, verify, now)).toEqual({ count: 7, removed: 0 });
  expect(() => policy({ PAL_BACKUP_RETENTION_DAYS: '0' })).toThrow();
  expect(() => policy({ PAL_BACKUP_MIN_COPIES: '1' })).toThrow();
});

test('un défaut d’intégrité interrompt la rotation avant le premier retrait', async () => {
  const latest = await copy(0);
  await copy(1);
  await copy(42);
  const last = await copy(43);
  const check = file => file === last ? '0'.repeat(64) : verify(file);
  await expect(retain(folder, 'pal', settings, latest, check, now)).rejects.toThrow('empreinte');
  expect(await listCopies(folder, 'pal')).toHaveLength(4);
});

test('verrou partagé entre les commandes et libéré après une erreur', async () => {
  await expect(exclusive(folder, 'pal', async () => {
    await expect(exclusive(folder, 'pal', jest.fn())).rejects.toMatchObject({ code: 'EEXIST' });
    throw new Error('arrêt');
  })).rejects.toThrow('arrêt');
  await expect(exclusive(folder, 'pal', () => 42)).resolves.toBe(42);
});

test('état de santé en retard, en échec puis rétabli sans divulgation du chemin', async () => {
  const latest = await copy(0);
  const cycle = { at: now, ...settings, count: 1, restored: { tables: 13, references: 6 }, path: folder };
  await recordBackup(folder, 'pal', latest, cycle);
  const read = time => readBackup('pal', folder, time);
  expect(await read(now + 7 * hour)).toMatchObject({ state: 'late' });
  await recordBackup(folder, 'pal', null, { failure: 'restore' });
  await recordBackup(folder, 'pal', latest);
  expect(await read()).toMatchObject({ state: 'failed', automation: { failure: 'restore', at: now } });
  await recordBackup(folder, 'pal', latest, cycle);
  expect(await read()).toMatchObject({ state: 'ok', automation: { dueAt: now + 6 * hour } });
  expect(JSON.stringify(await read())).not.toContain(folder);
});

test('refuse la base active, les comptes privilégiés, une empreinte différente et une confirmation absente', async () => {
  const file = await copy(0);
  const hash = await verify(file);
  for (const db of ['PAL', 'mysql', 'sys', 'pal.copie']) expect(() => destination(config, db, env)).toThrow();
  for (const user of ['app', 'root', '']) {
    expect(() => destination(config, 'vide', { ...env, PAL_RESTORE_USER: user })).toThrow();
  }
  await expect(restore(file, config, '0'.repeat(64))).rejects.toThrow('Empreinte');
  await expect(restore(file, { database: 'autre' }, hash)).rejects.toThrow('autre base');
  await expect(command(['restore', file, hash, 'vide'])).rejects.toThrow('Arguments');
  expect(mysql.createConnection).not.toHaveBeenCalled();
});

test('rejette une commande de changement de base dans un export', async () => {
  const file = await copy(0);
  await fs.writeFile(file, dump('USE autre;\n'));
  await expect(parseDump(file)).rejects.toThrow('Instruction SQL');
});

test.each([true, false])('import permanent simulé, cible occupée = %s', async occupied => {
  const file = await copy(0);
  await fs.writeFile(file, dump('CREATE TABLE `access_sessions` (\n  `id` int NOT NULL\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;\nINSERT INTO `access_sessions` VALUES (1);\nCREATE TABLE `email_outbox` (\n  `state` varchar(16) NOT NULL\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;\nINSERT INTO `email_outbox` VALUES (\'pending\');\n'));
  const db = { destroy: jest.fn(), query: jest.fn(async sql => {
    if (sql.startsWith('SELECT DATABASE')) return [[{ db: 'vide' }]];
    if (sql.startsWith('SHOW')) return [occupied ? [{ table: 'existing' }] : []];
    if (sql.startsWith('INSERT')) return [{ affectedRows: 1, warningStatus: 0 }];
    if (sql.startsWith('SELECT COUNT')) return [[{ n: 1 }]];
    return [[]];
  }) };
  mysql.createConnection.mockResolvedValueOnce(db);
  const result = importDump(file, destination(config, 'vide', env), { temporary: false, source: 'pal' });
  if (occupied) await expect(result).rejects.toThrow('vide');
  else await expect(result).resolves.toMatchObject({ tables: tables.length + 2, migrations: 1 });
  const commands = db.query.mock.calls.map(([sql]) => sql);
  expect(commands.filter(sql => sql.startsWith('CREATE TABLE'))).toHaveLength(occupied ? 0 : tables.length + 2);
  expect(commands.filter(sql => sql.startsWith('UPDATE'))).toEqual(occupied ? [] :
    ["UPDATE `access_sessions` SET reason='restore', ended_at=UTC_TIMESTAMP(3) WHERE ended_at IS NULL AND expires_at > UTC_TIMESTAMP(3)",
      "UPDATE `email_outbox` SET state = 'held' WHERE state IN ('pending','sending')"]);
  expect(commands.some(sql => /^(DROP|DELETE|TRUNCATE|USE)/.test(sql))).toBe(false);
  expect(db.destroy).toHaveBeenCalled();
});
