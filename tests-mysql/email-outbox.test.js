'use strict';
const { randomUUID } = require('node:crypto');
const { sequelize, User, Room, Reservation, EmailOutbox } = require('../models');
const { enqueue, queueDecision, prepareMessage } = require('../services/bookingEmails');
const { processNext, queueHealth } = require('../services/emailQueue');
const transport = require('../services/emailService');
const { command } = require('../tools/mail-queue.cjs');
const id = randomUUID();
const users = [];
let room, booking, model;
const future = Date.UTC(2099, 0, 1);
const job = () => model.findOne({ raw: true });

beforeAll(async () => {
  const [[db]] = await sequelize.query('SELECT DATABASE() AS name');
  expect(db.name).toBe(process.env.MYSQL_TEST_DATABASE_CONFIRMED);
  jest.spyOn(transport, 'sendEmail').mockRejectedValue(new Error('Transport interdit en recette'));
  for (const role of ['user', 'responsable']) {
    users.push(await User.create({ email: role + id + '@example.com', nom: 'Test', prenom: role, role,
      actif: true, password: 'Test1!' + id }));
  }
  room = await Room.create({ nom: 'File ' + id, capacite: 5, responsable_id: users[1].id });
  booking = await Reservation.create({ room_id: room.id, user_id: users[0].id, motif: 'Test <exemple>',
    statut: 'validee', date_debut: new Date(future), date_fin: new Date(future + 3600000) });
  // Les opérations de recette ne sélectionnent jamais les lignes d'un autre envoi.
  model = EmailOutbox.scope({ where: { reservation_id: booking.id } });
  EmailOutbox.addHook('beforeBulkCreate', 'future', rows => {
    for (const row of rows) row.due_at = new Date(future);
  });
  process.env.EMAIL_ENABLED = 'true';
});
afterEach(async () => {
  if (booking) await EmailOutbox.destroy({ where: { reservation_id: booking.id } });
});
afterAll(async () => {
  process.env.EMAIL_ENABLED = 'false';
  EmailOutbox.removeHook('beforeBulkCreate', 'future');
  try {
    if (booking) await booking.destroy({ hooks: false });
    if (room) await room.destroy({ hooks: false });
    for (const user of users) await user.destroy({ hooks: false });
    expect(transport.sendEmail).not.toHaveBeenCalled();
  } finally { await sequelize.close(); }
});
const add = () => sequelize.transaction(t => enqueue(t, booking, 'validated', [users[0], users[0]]));

test('la file suit la transaction, déduplique les destinataires et vérifie le rôle avant envoi', async () => {
  await expect(sequelize.transaction(async t => {
    await queueDecision(t, booking, 'validated');
    expect(await model.count({ transaction: t })).toBeGreaterThan(0);
    throw new Error('rollback');
  })).rejects.toThrow('rollback');
  expect(await model.count()).toBe(0);
  await add();
  expect(await model.count()).toBe(1);
  const row = await job();
  const message = await prepareMessage(row);
  expect(message.to).toBe(users[0].email);
  expect(message.html).toContain('Test &lt;exemple&gt;');
  expect(message.html).not.toContain('process.env');
  expect(await prepareMessage({ ...row, event: 'created', recipient_id: users[1].id })).toBeNull();
  expect(await prepareMessage({ ...row, event: 'accepted' })).toBeNull();
  const report = await queueHealth();
  expect(report.waiting).toBeGreaterThan(0);
  expect(JSON.stringify(report)).not.toContain(users[0].email);
});

test('panne SMTP puis deux agents en concurrence à échéance, un seul nouvel envoi', async () => {
  await add();
  let at = future;
  const deliver = jest.fn().mockResolvedValueOnce(null).mockResolvedValue(true);
  const next = () => processNext({ model, deliver, now: () => at });
  await next();
  expect(await job()).toMatchObject({ state: 'pending', attempts: 1, due_at: new Date(future + 60000) });
  expect(await next()).toBe(false);
  at += 60000;
  await Promise.all([next(), next()]);
  expect(await job()).toMatchObject({ state: 'sent', attempts: 2 });
  expect(await next()).toBe(false);
  expect(deliver).toHaveBeenCalledTimes(2);
});

test('bail interrompu, tentatives limitées, suspension après restauration', async () => {
  await add();
  const row = await job();
  await model.update({ state: 'sending', attempts: 1 }, { where: { id: row.id } });
  let at = future - 1;
  const deliver = jest.fn().mockRejectedValue(new Error('Relais indisponible'));
  const next = () => processNext({ model, deliver, now: () => at });
  expect(await next()).toBe(false);
  for (const delay of [5, 15, 60, 0]) {
    at = +(await job()).due_at;
    expect(await next()).toBe(true);
    expect(+(await job()).due_at).toEqual(at + delay * 60000);
  }
  expect(await job()).toMatchObject({ state: 'failed', attempts: 5 });
  expect(await next()).toBe(false);
  await model.update({ state: 'held', attempts: 0 }, { where: { id: row.id } });
  expect(await next()).toBe(false);
  expect(deliver).toHaveBeenCalledTimes(4);
  EmailOutbox.addHook('beforeBulkUpdate', 'future', options => {
    if (options.attributes.state === 'pending') options.attributes.due_at = new Date(future);
  });
  try { await command(model, ['retry', String(row.id), 'RELANCER-' + row.id]); }
  finally { EmailOutbox.removeHook('beforeBulkUpdate', 'future'); }
  expect(await job()).toMatchObject({ state: 'pending', attempts: 0 });
  await expect(command(model, ['retry', String(row.id), 'RELANCER-' + row.id])).rejects.toThrow('Aucun envoi');
  await model.update({ state: 'failed' }, { where: { id: row.id } });
  await command(model, ['skip', String(row.id), 'CLASSER-' + row.id]);
  expect(await job()).toMatchObject({ state: 'skipped' });
});

test('vérifie le rendu par destinataire, les demandes groupées et le changement de statut', async () => {
  const role = users[1].id;
  const message = (event, recipient_id) => prepareMessage({ event, recipient_id, reservation_id: booking.id });
  try {
    const accepted = await message('accepted', role);
    expect(accepted.to).toBe(users[1].email);
    expect(accepted.html).not.toContain('undefined');
    await booking.update({ statut: 'rejetee', rejection_reason: 'Motif & suite' });
    expect((await message('rejected', users[0].id)).html).toContain('Motif &amp; suite');
    expect((await message('rejected', role)).to).toEqual(users[1].email);
    expect(await message('validated', role)).toBeNull();
    await booking.update({ statut: 'en_attente', group_id: id });
    expect((await message('created', role)).html).toContain('Test &lt;exemple&gt;');
    expect((await message('receipt', users[0].id)).html).toContain('Créneaux en attente : 1');
    await users[1].update({ actif: false });
    expect(await message('created', role)).toBeNull();
  } finally {
    await booking.update({ statut: 'validee', rejection_reason: null, group_id: null });
    await users[1].update({ actif: true });
  }
});
