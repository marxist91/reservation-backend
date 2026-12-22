'use strict';

// Sauvegarde en flux sans fichier SQL en clair intermédiaire ni changement du serveur.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { backupDirectory, recordBackup, readBackup } = require('../services/backupStatus');
const { randomUUID, createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const { createGzip, createGunzip } = require('node:zlib');
const { Transform, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { once } = require('node:events');

const { parseDump, importDump, destination } = require('./restore.cjs');
const { policy, exclusive, listCopies, retain, plan, writeReceipt, hour } = require('./backupPolicy.cjs');
const required = ['users', 'rooms', 'departments', 'reservations', 'notifications', 'historique', 'SequelizeMeta'];

async function verify(file) {
  const remaining = new Set(required.map(name => name.toLowerCase()));
  const hash = createHash('sha256');
  let tail = '';
  await pipeline(fs.createReadStream(file), createGunzip(), new Writable({
    write(chunk, _, done) {
      hash.update(chunk);
      const block = tail + chunk.toString('latin1');
      if (remaining.size) {
        for (const match of block.matchAll(/^CREATE TABLE `(\w+)`/gmi)) remaining.delete(match[1].toLowerCase());
      }
      tail = block.slice(-512);
      done();
    }
  }));
  if (remaining.size || !/-- Dump completed on [^\n]+\s*$/.test(tail)) {
    throw new Error('Archive incomplète, structure ou fin du dump absente');
  }
  return hash.digest('hex');
}

function options(config) {
  if (!config.use_env_variable) return config;
  const url = new URL(process.env[config.use_env_variable]);
  if (url.protocol !== 'mysql:' || url.search) throw new Error('URL MySQL avec options non prise en charge');
  return { username: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)), host: url.hostname, port: url.port || 3306 };
}

function configuration() {
  const profiles = require('../config/sequelize-cli.cjs');
  const env = process.env.NODE_ENV || 'development';
  const config = options(profiles[env]);
  if (!config.username || !/^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/.test(config.database || '')) {
    throw new Error('Compte ou base MySQL non configuré');
  }
  return config;
}

async function directory() {
  const folder = backupDirectory();
  await fsp.mkdir(folder, { mode: 0o700, recursive: true });
  const root = await fsp.realpath(path.resolve(__dirname, '../..'));
  const dest = await fsp.realpath(folder);
  const relative = path.relative(root, dest);
  if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) {
    throw new Error('Placer les sauvegardes hors du projet');
  }
  return dest;
}

async function backup(automatic) {
  const config = configuration();
  const dest = await directory();
  const database = config.database;
  return exclusive(dest, database, async () => {
    let stage = 'export';
    try {
      const settings = automatic && policy();
      if (automatic) {
        const last = (await listCopies(dest, database))[0];
        const previous = await readBackup(database, dest);
        if (last && last.at > Date.now()) throw new Error('Horloge à vérifier');
        if (last && !previous.automation?.failedAt && previous.automation?.at === last.at &&
            previous.state !== 'missing' && previous.state !== 'changed' &&
            last.at + settings.interval * hour > Date.now()) {
          console.log('Prochaine échéance', new Date(last.at + settings.interval * hour).toISOString());
          return;
        }
      }
      const { file, expected } = await dump(dest, config, automatic);
      let restored = null;
      if (automatic) {
        stage = 'restore';
        restored = await validatedImport(file, config, expected);
      }
      const receipt = await writeReceipt(file, expected, restored);
      let automation;
      if (automatic) {
        stage = 'retention';
        const results = await retain(dest, database, settings, file, verify);
        automation = { ...settings, ...results, at: receipt.at, restored };
        console.log('Contrôle automatique', automation);
      }
      stage = 'report';
      await recordBackup(dest, database, file, automation);
      console.log('Archive vérifiée', file, 'SHA-256 du SQL', expected);
    } catch (error) {
      await recordBackup(dest, database, null, automatic ? { failure: stage } : undefined)
        .catch(() => console.error('État de sauvegarde inaccessible'));
      throw error;
    }
  });
}

async function restore(file, config, expected, target, folder = path.dirname(file)) {
  // Travailler sur une copie privée de l’archive, y compris pour un essai.
  // Un remplacement du fichier d’origine pendant le contrôle ne modifie pas l’import.
  const work = await fsp.mkdtemp(path.join(folder, '.restore-'));
  const copy = path.join(work, 'archive.sql.gz');
  try {
    await pipeline(fs.createReadStream(file), fs.createWriteStream(copy, { flags: 'wx', mode: 0o600 }));
    return await validatedImport(copy, config, expected, target);
  } finally {
    await fsp.rm(work, { recursive: true, force: true });
  }
}

async function validatedImport(file, config, expected, target) {
  const actual = await verify(file);
  if (!/^[0-9a-f]{64}$/.test(expected || '') || actual !== expected) throw new Error('Empreinte SQL différente');
  const parsed = await parseDump(file);
  if (parsed.source !== config.database) throw new Error('Archive d’une autre base');
  const source = config.database;
  if (!target) return importDump(file, config, { temporary: true, source });
  const connection = destination(config, target);
  // Tester les données avec le compte de reprise avant de créer les tables durables.
  const trial = await importDump(file, connection, { temporary: true, source });
  const result = await importDump(file, connection, { temporary: false, source });
  for (const field of ['tables', 'references', 'migrations', 'users', 'reservations']) {
    if (result[field] !== trial[field]) throw new Error('Écart après restauration. Ne pas basculer.');
  }
  return result;
}

async function dump(dest, config, automatic) {
  const base = config.database + (automatic ? '-auto-' : '-') + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID();
  const file = path.join(dest, base + '.sql.gz');
  const partial = file + '.part';
  const socket = config.dialectOptions?.socketPath;
  const connection = socket ? ['--protocol=SOCKET', '--socket=' + socket] :
    ['--protocol=TCP', '--host=' + config.host, '--port=' + config.port];
  const command = process.env.PAL_MYSQLDUMP || 'mysqldump';
  const args = ['--no-defaults', ...connection, '--user=' + config.username, '--single-transaction',
    '--quick', '--hex-blob', '--triggers', '--events', '--routines', '--no-tablespaces',
    '--default-character-set=utf8mb4', '--comments', '--dump-date'];
  if (!path.basename(command).toLowerCase().startsWith('mariadb-dump')) args.push('--set-gtid-purged=OFF');
  const child = spawn(command, [...args, config.database], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, MYSQL_PWD: config.password || '' },
  });
  const hash = createHash('sha256');
  const digest = new Transform({ transform(chunk, _, done) { hash.update(chunk); done(null, chunk); } });
  const stream = pipeline(child.stdout, digest, createGzip(), fs.createWriteStream(partial, { flags: 'wx', mode: 0o600 }));
  try {
    const [[code]] = await Promise.all([once(child, 'close'), stream]);
    if (code !== 0) throw new Error('Échec du dump MySQL');
    const expected = hash.digest('hex');
    if (await verify(partial) !== expected) throw new Error('La relecture diffère du flux MySQL');
    await fsp.rename(partial, file);
    return { file, expected };
  } catch (error) {
    if (child.exitCode === null) child.kill();
    await stream.catch(() => {});
    await fsp.unlink(partial).catch(() => {});
    throw error;
  }
}

async function command([action, file, hash, target, confirmation, ...extra]) {
  if (action === undefined) return backup(false);
  if (action === 'due' && file === undefined) return backup(true);
  if (action === 'plan' && !file) {
    const config = configuration();
    const copies = await listCopies(await directory(), config.database);
    const settings = policy();
    console.log({ ...settings, copies: copies.length, expired: plan(copies, settings, Date.now()).map(c => c.name) });
    return;
  }
  if (action === 'verify' && file && !target) {
    const actual = await verify(file);
    if (hash && hash !== actual) throw new Error('Empreinte SQL différente');
    console.log('Archive lisible, SHA-256 du SQL', actual);
    return;
  }
  if (action === 'restore' && file && hash && !extra.length &&
      ((target === undefined && confirmation === undefined) || (target && confirmation === 'RESTAURER-' + target))) {
    if (!path.isAbsolute(file) || !(await fsp.lstat(file)).isFile()) throw new Error('Fichier absolu régulier requis');
    const config = configuration();
    const folder = await directory();
    const result = await exclusive(folder, config.database, () => restore(file, config, hash, target, folder));
    console.log(target ? 'Restauration terminée dans ' + target : 'Essai temporaire réussi', result);
    return;
  }
  throw new Error('Arguments invalides. Voir DEPLOIEMENT_WINDOWS_LOCAL.md');
}

function report(error) {
  // Les exceptions SQL peuvent contenir des données issues de l’archive.
  console.error('Échec de la sauvegarde ou de la restauration', error.code || error.message);
  process.exitCode = 1;
}

if (require.main === module) {
  if (process.argv[2] === 'watch' && process.argv.length === 3) {
    const tick = async () => {
      try { await backup(true); }
      catch (error) { report(error); }
      setTimeout(tick, 15 * 60000);
    };
    void tick();
  } else {
    command(process.argv.slice(2)).catch(report);
  }
}
module.exports = { verify, restore, command };
