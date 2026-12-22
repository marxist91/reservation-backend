'use strict';

// Lecture des exports tabulaires InnoDB de la plateforme. Le client mysql
// n’est jamais lancé et les commandes de suppression du dump sont ignorées.
const fs = require('node:fs');
const { createGunzip } = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const { randomBytes } = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const mysql = require('mysql2/promise');

const required = ['users', 'rooms', 'departments', 'reservations', 'notifications', 'historique',
  'sequelizemeta', 'audit_logs', 'booking_requests', 'settings', 'support_tickets', 'proposed_alternatives', 'recurring_meetings'];
const quote = name => {
  if (!/^[a-zA-Z0-9_]{1,64}$/.test(name)) throw new Error('Identifiant SQL non pris en charge');
  return '`' + name + '`';
};

async function* lines(source) {
  const decoder = new StringDecoder('utf8');
  let text = '';
  for await (const chunk of source) {
    const list = (text + decoder.write(chunk)).split('\n');
    text = list.pop();
    if (text.length > 64 * 1024 * 1024) throw new Error('Ligne SQL trop volumineuse');
    for (const line of list) yield line.replace(/\r$/, '');
  }
  text += decoder.end();
  if (text) yield text;
}

// Le même lecteur sert à la prévalidation et à l’import. Aucun USE, DROP,
// changement de session du fichier, déclencheur ou programme stocké n’est rejoué.
async function parseDump(file, emit = async () => {}) {
  const tables = new Map(), refs = [];
  let current = null, definition = null, source;
  const input = createGunzip();
  const reading = pipeline(fs.createReadStream(file), input);
  reading.catch(() => {});
  try {
    for await (const line of lines(input)) {
      if (definition) {
        if (/^\) ENGINE=InnoDB [^;]+;$/.test(line)) {
          await emit({ type: 'table', name: current, definition, ending: line });
          definition = null;
          continue;
        }
        const fk = /^ {2}CONSTRAINT `\w+` FOREIGN KEY \(`(\w+)`\) REFERENCES `(\w+)` \(`(\w+)`\)(?: ON (?:DELETE|UPDATE) (?:SET NULL|RESTRICT|CASCADE|NO ACTION))*,?$/.exec(line);
        if (fk) refs.push({ table: current, field: fk[1], parent: fk[2], key: fk[3] });
        else if (!/^ {2}(?:`\w+` |PRIMARY KEY |UNIQUE KEY |KEY )/.test(line)) {
          throw new Error('Structure SQL non prise en charge');
        }
        definition.push({ line: line.replace(/,$/, ''), foreign: !!fk });
        continue;
      }
      const header = /^-- Host: .*\sDatabase: ([\w-]+)\s*$/.exec(line);
      if (header && source) throw new Error('Plusieurs en-têtes de base');
      if (header) source = header[1];
      if (!line || line === '--' || line.startsWith('-- ') || /^\/\*!\d+ (SET |ALTER TABLE `\w+` (DISABLE|ENABLE) KEYS )/.test(line) ||
          /^(?:DROP TABLE IF EXISTS `\w+`|LOCK TABLES `\w+` WRITE|UNLOCK TABLES);$/.test(line)) continue;
      const table = /^CREATE TABLE `(\w+)` \($/.exec(line);
      if (table) {
        current = table[1];
        if (tables.has(current.toLowerCase())) throw new Error('Table en double');
        tables.set(current.toLowerCase(), current);
        definition = [];
        continue;
      }
      const insert = /^INSERT INTO `(\w+)` VALUES (\(.*\));$/.exec(line);
      if (insert && insert[1] === current) {
        await emit({ type: 'row', name: current, values: insert[2] });
        continue;
      }
      throw new Error('Instruction SQL non prise en charge. Import interrompu.');
    }
    await reading;
  } finally { input.destroy(); }
  if (!source || definition || required.some(name => !tables.has(name)) ||
      refs.some(ref => !tables.has(ref.parent.toLowerCase()))) throw new Error('Structure de sauvegarde incomplète');
  return { source, tables, refs };
}

function destination(config, target, env = process.env) {
  if (!/^[a-zA-Z0-9_]{1,64}$/.test(target || '') ||
      target.toLowerCase() === config.database.toLowerCase() ||
      ['mysql', 'sys', 'information_schema', 'performance_schema'].includes(target.toLowerCase())) {
    throw new Error('La restauration exige une autre base vide');
  }
  if (!env.PAL_RESTORE_USER || !env.PAL_RESTORE_PASSWORD || env.PAL_RESTORE_USER === config.username ||
      env.PAL_RESTORE_USER.toLowerCase() === 'root') throw new Error('Compte dédié de restauration requis');
  return { ...config, database: target, username: env.PAL_RESTORE_USER, password: env.PAL_RESTORE_PASSWORD };
}

async function importDump(file, config, { temporary, source }) {
  if (!temporary && (!source || source.toLowerCase() === config.database.toLowerCase())) {
    throw new Error('La restauration exige une autre base vide');
  }
  const started = Date.now();
  const db = await mysql.createConnection({
    user: config.username, password: config.password, host: config.host, port: config.port,
    socketPath: config.dialectOptions?.socketPath, database: config.database,
    charset: 'utf8mb4', multipleStatements: false, connectTimeout: 5000
  });
  const prefix = temporary ? 'pal_' + randomBytes(6).toString('hex') + '_' : '';
  const table = name => quote(prefix + name);
  const counts = new Map();
  try {
    const [[identity]] = await db.query('SELECT DATABASE() AS db');
    if (identity.db.toLowerCase() !== config.database.toLowerCase()) throw new Error('Base inattendue');
    if (!temporary) {
      const [existing] = await db.query('SHOW FULL TABLES');
      if (existing.length) throw new Error('La base cible doit être vide');
    }
    await db.query("SET SESSION time_zone = '+00:00', sql_mode = 'STRICT_ALL_TABLES,NO_AUTO_VALUE_ON_ZERO'");
    if (!temporary) await db.query('SET SESSION FOREIGN_KEY_CHECKS=0');
    const parsed = await parseDump(file, async part => {
      if (part.type === 'table') {
        // MySQL ne gère pas les clés étrangères des tables temporaires.
        const columns = part.definition.filter(col => !temporary || !col.foreign).map(col => col.line);
        await db.query('CREATE ' + (temporary ? 'TEMPORARY ' : '') + 'TABLE ' +
          table(part.name) + ' (\n' + columns.join(',\n') + '\n' + part.ending);
        counts.set(part.name, 0);
      } else {
        const [result] = await db.query('INSERT INTO ' + table(part.name) + ' VALUES ' + part.values);
        if (result.warningStatus) throw new Error('Avertissement MySQL pendant la restauration');
        counts.set(part.name, counts.get(part.name) + result.affectedRows);
      }
    });
    if (parsed.source !== source) throw new Error('Base source incohérente');
    if (!temporary) await db.query('SET SESSION FOREIGN_KEY_CHECKS=1');
    for (const [name, expected] of counts) {
      const [[row]] = await db.query('SELECT COUNT(*) AS n FROM ' + table(name));
      if (row.n !== expected) throw new Error('Effectif restauré incohérent');
    }
    for (const ref of parsed.refs) {
      const parent = parsed.tables.get(ref.parent.toLowerCase());
      const [orphans] = await db.query('SELECT 1 FROM ' + table(ref.table) + ' c LEFT JOIN ' + table(parent) +
        ' p ON c.' + quote(ref.field) + '=p.' + quote(ref.key) + ' WHERE c.' + quote(ref.field) +
        ' IS NOT NULL AND p.' + quote(ref.key) + ' IS NULL LIMIT 1');
      if (orphans.length) throw new Error('Référence orpheline dans ' + ref.table);
    }
    // Ne jamais réactiver une session depuis une sauvegarde ancienne.
    const sessions = parsed.tables.get('access_sessions');
    if (!temporary && sessions) {
      await db.query("UPDATE " + table(sessions) + " SET reason='restore', ended_at=UTC_TIMESTAMP(3) WHERE ended_at IS NULL AND expires_at > UTC_TIMESTAMP(3)");
    }
    // Une archive peut précéder un envoi déjà accepté par le relais SMTP.
    const outbox = parsed.tables.get('email_outbox');
    if (!temporary && outbox) {
      await db.query("UPDATE " + table(outbox) + " SET state = 'held' WHERE state IN ('pending','sending')");
    }
    const n = key => counts.get(parsed.tables.get(key));
    if (!n('sequelizemeta')) throw new Error('Historique des migrations vide');
    return { tables: counts.size, references: parsed.refs.length, reservations: n('reservations'),
      users: n('users'), migrations: n('sequelizemeta'), elapsedMs: Date.now() - started };
  } finally {
    // La fermeture de la session détruit toutes ses tables temporaires, même en cas d’erreur.
    db.destroy();
  }
}

module.exports = { parseDump, importDump, destination };
