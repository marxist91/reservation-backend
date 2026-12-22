// Recette sur la base de TEST locale explicitement confirmée. Aucun service planifié.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require(process.env.PAL_PLAYWRIGHT || 'playwright');
const root = path.resolve(process.env.PAL_CANDIDATE || path.join(__dirname, '../..'));
const folder = path.join(root, 'reservation-frontend/dist');
const load = require('node:module').createRequire(path.join(root, 'reservation-backend/package.json'));
const base = 'http://127.0.0.1:41876';
require('./environment');
Object.assign(process.env, { CORS_ORIGINS: base, APP_URL: base, FRONTEND_URL: base, TZ: 'Africa/Lome' });
const api = load('./server');
const models = load('./models');
const { sequelize, User, Room, Department, Setting, Reservation, History, AuditLog, Notification, SupportTicket } = models;
const { listen } = load('./services/continuity');
const { validateBookingWindow } = load('./utils/reservationIntegrity');
const express = load('express');
const app = express();
app.use(express.static(folder));
app.get(/^(?!\/api(?:\/|$)).*/, (_, res) => res.sendFile(path.join(folder, 'index.html')));
app.use(api);
app.locals.monitor = api.locals.monitor;

const tag = randomUUID().slice(0, 12);
const password = 'Pal1!' + randomUUID();
const email = role => role + '.' + tag + '@example.com';
const ids = {};
const report = { debut: new Date(), controles: [], pages: [], nettoyage: false };
const errors = [];
let browser, service, room, department;
const button = (p, name) => p.getByRole('button', { name, exact: typeof name === 'string' });
function ok(label) {
  report.controles.push(label);
  console.log('CHECK', label);
}
async function http(p, url, status = 200, data) {
  const csrf = (await p.context().cookies()).find(c => c.name === 'pal_csrf');
  const response = data ? await p.request.post(base + '/api' + url, { data, headers: { 'X-CSRF-Token': csrf.value } })
    : await p.request.get(base + '/api' + url);
  assert.equal(response.status(), status, url + ' HTTP ' + response.status());
  if (response.ok() && status !== 204) return response.json();
}
async function submit(p, label, endpoint) {
  const [res] = await Promise.all([
    p.waitForResponse(r => r.url().endsWith('/api/' + endpoint) && ['POST', 'PUT'].includes(r.request().method())),
    button(p, label).click()
  ]);
  assert(res.ok(), endpoint + ' HTTP ' + res.status());
  return res.json();
}
async function page(role) {
  const p = await browser.newPage({ locale: 'fr-FR', timezoneId: 'Africa/Lome', reducedMotion: 'reduce',
    viewport: { width: 1440, height: 960 } });
  p.setDefaultTimeout(8000);
  await p.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  p.on('pageerror', err => errors.push(err.name + ' ' + new URL(p.url()).pathname));
  p.on('response', r => {
    if (r.status() >= 400 && !(r.status() === 401 && r.url().endsWith('/api/profile'))) {
      errors.push(r.status() + ' ' + new URL(r.url()).pathname);
    }
  });
  if (role) {
    await p.goto(base + '/login');
    await p.locator('#email').fill(email(role));
    await p.locator('#password').fill(password);
    await button(p, 'Se connecter').click();
    await p.waitForURL('**/dashboard');
    ok('Connexion ' + role);
  }
  return p;
}
async function findSlots() {
  const settings = await Setting.findOne();
  for (let day = 1; day <= 30; day++) {
    for (let hour = 8; hour <= 15; hour++) {
      const slots = [0, 1, 2].map(offset => {
        const date = new Date();
        date.setUTCDate(date.getUTCDate() + day);
        date.setUTCHours(hour + offset, 0, 0, 0);
        return date;
      });
      try {
        for (const startDateTime of slots) validateBookingWindow({ startDateTime,
          endDateTime: new Date(startDateTime.getTime() + 3600000), settings });
        return slots;
      } catch { /* Ne pas changer les horaires autorisés. */ }
    }
  }
  throw new Error('Aucun créneau disponible pour cette recette');
}
async function book(p, date) {
  const [day, time] = date.toISOString().split('T');
  await p.goto(base + '/rooms/' + room.id + '?date=' + day + '&time=' + time.slice(0, 5) + '&duration=60');
  await button(p, 'Réserver cette salle').click();
  await p.getByRole('combobox', { name: /Département organisateur/ }).click();
  await p.getByRole('option', { name: department.name }).click();
  await p.getByRole('textbox', { name: /Motif de la réservation/ }).fill('Préparation recette ' + tag);
  await submit(p, 'Réserver', 'reservations/create');
}
async function decide(p, id, approve) {
  await p.goto(base + '/admin/reservations?reservation=' + id);
  await button(p, approve ? 'Valider' : 'Refuser').click();
  if (!approve) await p.getByRole('textbox', { name: /Motif du refus/ }).fill('Complément requis pour la recette');
  await submit(p, approve ? 'Confirmer la validation' : 'Confirmer le refus', 'reservations/validate/' + id);
}
async function support(user, admin) {
  await user.goto(base + '/my-tickets');
  await button(user, 'Signaler un problème').click();
  await user.getByRole('combobox', { name: /Catégorie/ }).click();
  await user.getByRole('option', { name: /dysfonctionnement/ }).click();
  await user.getByRole('textbox', { name: /Sujet/ }).fill('Recette support ' + tag);
  await user.getByRole('textbox', { name: /Description/ }).fill('Vérification du suivi de la demande');
  const { ticket } = await submit(user, 'Envoyer le signalement', 'support/tickets');
  await admin.goto(base + '/admin/support?ticket=' + ticket.id);
  const reply = 'Demande traitée ' + tag;
  await admin.getByRole('textbox', { name: /Votre réponse/ }).fill(reply);
  await admin.getByRole('checkbox', { name: /Marquer comme résolu/ }).check();
  await submit(admin, 'Envoyer la réponse', 'support/tickets/' + ticket.id + '/respond');
  assert(await Notification.count({ where: { user_id: ids.user, support_ticket_id: ticket.id } }));
  await user.goto(base + '/notifications');
  await user.getByRole('button', { name: new RegExp('^Ouvrir .*Recette support ' + tag) }).click();
  await user.waitForURL(base + '/my-tickets?ticket=' + ticket.id);
  await user.getByText(reply, { exact: true }).first().waitFor();
  await user.getByText('Résolu', { exact: true }).first().waitFor();
  ok('Signalement, résolution par l’admin, ouverture de la réponse depuis la notification du demandeur');
}
async function visit(p, role, paths) {
  for (const route of paths) {
    console.log('PAGE', role, route);
    await p.goto(base + route);
    await p.locator('main').getByRole('heading').first().waitFor();
    assert.equal(new URL(p.url()).pathname, route);
    for (const width of [1440, 375]) {
      await p.setViewportSize({ width, height: 920 });
      await p.waitForTimeout(300);
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Débordement ' + route + ' ' + width);
    }
    await p.setViewportSize({ width: 1440, height: 960 });
    report.pages.push({ role, route, largeurs: [1440, 375] });
  }
}
async function run() {
  fs.accessSync(path.join(folder, 'index.html'));
  assert.equal(process.env.EMAIL_ENABLED, 'false');
  assert(!/prod/i.test(process.env.DB_TEST_NAME));
  assert(['localhost', '127.0.0.1', '::1'].includes(sequelize.config.host));
  const [[db]] = await sequelize.query('SELECT DATABASE() AS name');
  assert.equal(db.name, process.env.MYSQL_TEST_DATABASE_CONFIRMED);
  const [applied] = await sequelize.query('SELECT name FROM SequelizeMeta');
  const files = fs.readdirSync(path.join(root, 'reservation-backend/migrations')).filter(f => f.endsWith('.js'));
  assert.deepEqual(files.filter(f => !applied.some(row => row.name === f)), []);
  ok(files.length + ' migrations appliquées');
  const slots = await findSlots();
  ids.admin = (await User.create({ nom: 'Recette', prenom: 'Admin', email: email('admin'), password, role: 'admin', actif: true })).id;
  department = await Department.create({ name: 'Département recette ' + tag });
  room = await Room.create({ nom: 'Salle recette ' + tag, capacite: 20, responsable_id: ids.admin });
  load('./services/businessAudit').registerBusinessAudit(models);
  // Isoler les destinataires de diffusion dans ce seul processus de test.
  User.addHook('beforeFind', opts => {
    if (opts.where?.role) opts.where = { [models.Sequelize.Op.and]: [opts.where, { id: Object.values(ids) }] };
  });
  const checkRecipient = row => assert(Object.values(ids).includes(row.user_id), 'Destinataire hors recette');
  Notification.addHook('beforeCreate', checkRecipient);
  Notification.addHook('beforeBulkCreate', rows => rows.forEach(checkRecipient));
  service = listen(app, { sequelize, port: 41876, host: '127.0.0.1', startScheduler: () => ({ stop() {}, run() {} }) });
  api.locals.continuity = app.locals.continuity;
  await once(service.server, 'listening');
  await app.locals.continuity.check();
  browser = await chromium.launch({ headless: true, executablePath: process.env.PAL_CHROMIUM || undefined });
  report.chromium = browser.version();
  const guest = await page();
  await http(guest, '/healthcheck');
  assert.equal((await http(guest, '/ready')).status, 'ready');
  ok('API disponible et base prête');
  await guest.goto(base + '/');
  await guest.getByRole('heading').first().waitFor();
  const admin = await page('admin');
  for (const role of ['user', 'responsable']) {
    const { user } = await http(admin, '/users', 201, { nom: 'Recette', prenom: role === 'user' ? 'Agent' : 'Gestion',
      role, password, email: email(role) });
    ids[role] = user.id;
  }
  ok('Création des comptes et attribution des rôles par l’admin');
  const user = await page('user'), manager = await page('responsable');
  for (const p of [user, manager]) {
    await http(p, '/admin/access?view=open', 403);
    await http(p, '/users/registry', 403);
    await http(p, '/users', 403, {});
    await http(p, '/admin/health', 403);
  }
  await http(user, '/stats/overview', 403);
  await http(manager, '/stats/overview');
  await http(admin, '/users/registry');
  await http(admin, '/admin/health');
  ok('Séparation des droits sur comptes, sessions, santé et statistiques');
  const publicList = async () => (await http(guest, '/reservations/all-public?room_id=' + room.id)).data;
  for (const slot of slots) await book(user, slot);
  const rows = () => Reservation.findAll({ where: { room_id: room.id }, order: [['date_debut', 'ASC']] });
  const pending = await rows();
  assert.equal(pending.length, 3);
  assert(pending.every(r => r.user_id === ids.user && r.department_id === department.id && r.statut === 'en_attente'));
  assert.deepEqual(await publicList(), []);
  ok('Trois demandes du département, invisibles au public avant validation');
  const [first, second, third] = pending.map(row => row.id);
  await decide(manager, first, true);
  await decide(admin, second, false);
  await user.goto(base + '/reservations?reservation=' + third);
  await button(user, 'Annuler ce créneau').click();
  await submit(user, 'Confirmer l’annulation', 'reservations/cancel/' + third);
  assert.deepEqual((await rows()).map(r => r.statut), ['validee', 'rejetee', 'annulee']);
  const visible = await publicList();
  assert.deepEqual(visible.map(r => r.id), [first]);
  assert.equal(visible[0].department.name, department.name);
  ok('Validation hors affectation, refus motivé, annulation et calendrier public');
  for (const p of [user, manager, admin]) {
    await p.goto(base + '/calendar?date=' + slots[0].toISOString().slice(0, 10));
    await button(p, 'Agenda').click();
    const entries = p.getByRole('region', { name: 'Agenda du mois' }).getByRole('listitem').filter({ hasText: room.nom });
    await entries.first().waitFor();
    assert.equal(await entries.count(), p === user ? 1 : 3);
    assert((await entries.first().innerText()).includes(department.name));
  }
  ok('Agenda des trois profils et département organisateur');
  await support(user, admin);
  const audit = await http(admin, '/admin/access?view=audit');
  for (const [action, targetId, userId] of [['APPROVE_RESERVATION', first, ids.responsable],
    ['REJECT_RESERVATION', second, ids.admin], ['CANCEL_RESERVATION', third, ids.user]]) {
    assert(audit.rows.some(r => r.action === action && +r.targetId === targetId && r.userId === userId && r.session), action);
  }
  ok('Actions de réservation attribuées aux trois sessions');
  const shared = ['/dashboard', '/rooms', '/reservations', '/calendar', '/notifications', '/history', '/my-tickets', '/profile'];
  const management = ['/admin', '/admin/reservations', '/admin/notifications', '/admin/history', '/admin/statistics'];
  const restricted = ['/admin/users', '/admin/rooms', '/admin/departments', '/admin/access', '/admin/settings',
    '/admin/settings/maintenance', '/admin/health', '/admin/support'];
  await Promise.all([visit(user, 'user', shared), visit(manager, 'responsable', shared.concat(management)),
    visit(admin, 'admin', shared.concat(management, restricted))]);
  ok(report.pages.length + ' ouvertures de pages à 1440 et 375 px');
  const openSessions = async () => (await http(admin, '/admin/access?view=open&search=Recette')).rows
    .filter(row => row.userId === ids.responsable);
  const sessions = await openSessions();
  assert.equal(sessions.length, 1);
  const original = sessions[0];
  const otherBrowser = await page('responsable');
  assert.equal((await openSessions()).length, 2);
  await http(admin, '/admin/access/' + original.id + '/revoke', 204, {});
  assert.equal((await models.AccessSession.findByPk(original.id)).reason, 'revoked');
  await http(manager, '/profile', 401);
  await http(otherBrowser, '/profile');
  assert.equal((await openSessions()).length, 1);
  await http(otherBrowser, '/logout', 200, {});
  await http(user, '/logout', 200, {});
  await http(user, '/profile', 401);
  await http(admin, '/profile');
  assert.deepEqual(errors, []);
  ok('Révocation d’une des deux sessions du responsable, maintien de la seconde, déconnexions et session admin conservée');
}
async function clean() {
  await browser?.close().catch(() => { process.exitCode = 1; });
  if (!ids.admin) return;
  await sequelize.transaction(async transaction => {
    const emails = ['user', 'responsable', 'admin'].map(email);
    const users = await User.findAll({ where: { email: emails }, transaction });
    const user_id = users.map(row => row.id);
    const remove = (model, where) => model.destroy({ where, transaction, hooks: false, force: true });
    for (const model of [Notification, History, AuditLog, SupportTicket]) await remove(model, { user_id });
    if (room) {
      await remove(Reservation, { room_id: room.id });
      await remove(Room, { id: room.id });
    }
    if (department) await remove(Department, { id: department.id });
    await remove(User, { id: user_id });
    assert.equal(await User.count({ where: { email: emails }, transaction }), 0);
    for (const model of [Notification, History, AuditLog, SupportTicket, models.AccessSession, Reservation]) {
      assert.equal(await model.count({ where: { user_id }, transaction }), 0, model.name);
    }
  });
  report.nettoyage = true;
  console.log('CHECK Nettoyage transactionnel terminé');
}
(async () => {
  try { await run(); }
  finally {
    try { await clean(); }
    finally { if (service) await service.shutdown(); else await sequelize.close(); }
  }
  if (process.env.PAL_REPORT) fs.writeFileSync(process.env.PAL_REPORT, JSON.stringify({ ...report, fin: new Date() }, null, 2));
  console.log('RECETTE OK');
})().catch(err => {
  console.error('FAIL', err.message.slice(0, 450), err.stack?.split('\n').filter(line => line.includes('rehearsal.cjs')).slice(0, 2), errors.slice(0, 6));
  process.exitCode = 1;
});
