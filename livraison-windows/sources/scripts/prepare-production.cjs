// Poste de préparation uniquement. Aucun déploiement ni migration.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const JSZip = require('../reservation-frontend/node_modules/jszip');
const root = path.resolve(__dirname, '..');
const backend = 'reservation-backend';
const frontend = 'reservation-frontend';
const out = path.join(root, 'artifacts/livraison-pal');
const zip = new JSZip();
const manifest = {};
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function command(cwd, exe, args, extra = {}) {
  const winNpm = process.platform === 'win32' && exe === 'npm';
  const result = spawnSync(winNpm ? 'npm.cmd' : exe, args, {
    cwd, shell: winNpm, stdio: 'inherit', env: { ...process.env, CI: 'true', ...extra }
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, 'Échec de ' + exe + ' ' + args.join(' '));
}
function add(name, bytes) {
  assert(!manifest[name] && !name.includes('..') && !name.includes('\\') && !name.startsWith('/'), name);
  assert(!/(^|\/)((?:node_modules|\.git|backups|uploads)(?:\/|$)|\.env(?!\.production\.example$))|\.(sql|log|map|pem|key)$/i.test(name), name);
  manifest[name] = sha(bytes);
  zip.file(name, bytes);
}
function source(name) {
  const file = path.join(root, name);
  assert(fs.lstatSync(file).isFile() && fs.realpathSync(file).startsWith(fs.realpathSync(root) + path.sep), name);
  const bytes = fs.readFileSync(file);
  if (name.startsWith(frontend + '/dist/') && /\.(html|js)$/.test(name)) {
    assert(!/https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/api|https?:\/\/[^/\s"]+\.(?:railway\.app|vercel\.app)/i.test(bytes.toString()), name);
  }
  add(name, bytes);
}
function files(dir, pattern) {
  for (const name of fs.readdirSync(path.join(root, dir)).sort()) {
    if (pattern.test(name)) source(dir + '/' + name);
  }
}
function offline(cache) {
  // Uniquement les archives désignées par le verrou de production, aucun index ni journal npm.
  const lock = require('../reservation-backend/package-lock.json');
  for (const [id, pkg] of Object.entries(lock.packages)) {
    if (!id || pkg.dev) continue;
    assert(pkg.resolved.startsWith('https://registry.npmjs.org/') && pkg.integrity.startsWith('sha512-'), id);
    const digest = Buffer.from(pkg.integrity.slice(7), 'base64').toString('hex');
    const file = '_cacache/content-v2/sha512/' + digest.slice(0, 2) + '/' + digest.slice(2, 4) + '/' + digest.slice(4);
    const name = 'cache-npm/' + file;
    if (manifest[name]) continue;
    const bytes = fs.readFileSync(path.join(cache, file));
    assert.equal(createHash('sha512').update(bytes).digest('hex'), digest, id);
    add(name, bytes);
  }
}
async function prepare() {
  const cache = process.argv[2];
  assert(cache && process.argv.length === 3, 'Usage : node scripts/prepare-production.cjs <cache-npm>');
  assert(process.env.DB_TEST_NAME && process.env.DB_TEST_NAME === process.env.MYSQL_TEST_DATABASE_CONFIRMED
    && !/prod/i.test(process.env.DB_TEST_NAME), 'Confirmer la base de test locale avant la recette');
  const be = path.join(root, backend), fe = path.join(root, frontend);
  const env = { ...require('../reservation-backend/node_modules/dotenv').parse(fs.readFileSync(path.join(be, '.env'))), ...process.env };
  assert(['localhost', '127.0.0.1', '::1'].includes(env.DB_TEST_HOST || env.DB_HOST || '127.0.0.1'), 'Base de test locale requise');
  offline(cache);
  for (const cwd of [be, fe]) {
    command(cwd, 'npm', ['run', 'lint']);
    command(cwd, 'npm', cwd === fe ? ['test', '--', '--runInBand'] : ['test']);
  }
  command(fe, 'npm', ['run', 'build:prod'], { VITE_API_URL: '/api' });
  command(fe, 'npm', ['run', 'perf:check']);
  command(be, 'npm', ['run', 'test:integration']);
  for (const name of ['package.json', 'package-lock.json', 'server.js', '.sequelizerc', '.env.production.example',
    'config/jwt.js', 'config/sequelize-cli.cjs', 'scripts/install-backup-task.ps1',
    'tools/backup.cjs', 'tools/backupPolicy.cjs', 'tools/restore.cjs', 'tools/monitor.cjs', 'tools/mail-queue.cjs']) {
    source(backend + '/' + name);
  }
  for (const dir of ['models', 'middleware', 'middlewares', 'routes', 'services', 'schedulers',
    'utils', 'constants', 'helpers', 'migrations']) files(backend + '/' + dir, /\.js$/);
  for (const dir of ['data', 'logs']) zip.folder(backend + '/' + dir);
  source(frontend + '/public/images/lome.png');
  source(frontend + '/dist/index.html');
  files(frontend + '/dist/assets', /\.(js|css|woff2|png|webp|svg)$/);
  files(frontend + '/dist/images', /^(Hub\.webp|togo(-840)?\.webp|logo\.png|lome\.png)$/);
  source('DEPLOIEMENT_WINDOWS_LOCAL.md');
  source('RECETTE_MISE_EN_PRODUCTION.md');
  zip.file('MANIFESTE.json', JSON.stringify(manifest, null, 2));
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const hash = sha(bytes);
  const extracted = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pal-recette-'));
  const report = path.join(work, 'recette.json');
  try {
    for (const [name, file] of Object.entries(extracted.files)) {
      const destination = path.join(work, name);
      assert(destination.startsWith(work + path.sep));
      if (file.dir) { fs.mkdirSync(destination, { recursive: true }); continue; }
      const data = await file.async('nodebuffer');
      if (name !== 'MANIFESTE.json') assert.equal(sha(data), manifest[name], name);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, data);
    }
    console.log('Installation depuis le ZIP hors ligne');
    command(path.join(work, backend), 'npm', ['ci', '--offline', '--omit=dev', '--no-audit', '--no-fund', '--cache', '../cache-npm']);
    command(be, process.execPath, ['tests-mysql/rehearsal.cjs'], { PAL_CANDIDATE: work, PAL_REPORT: report, NODE_PATH: '' });
    const results = JSON.parse(fs.readFileSync(report, 'utf8'));
    assert(results.nettoyage);
    fs.mkdirSync(out, { recursive: true });
    const name = 'PAL-Salles-' + hash.slice(0, 12);
    const target = path.join(out, name);
    fs.writeFileSync(target + '.json', JSON.stringify({ sha256: hash, node: process.version, ...results }, null, 2));
    fs.writeFileSync(target + '.sha256', hash + '  ' + name + '.zip\n');
    fs.writeFileSync(target + '.zip', bytes);
    console.log('LIVRAISON VALIDÉE EN LOCAL', target + '.zip');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
prepare().catch(e => { console.error(e.message); process.exitCode = 1; });
