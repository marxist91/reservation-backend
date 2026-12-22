'use strict';
jest.mock('../models', () => ({ EmailOutbox: { destroy: jest.fn() } }));
jest.mock('../services/emailService', () => ({ isReady: jest.fn(() => true) }));
const { EmailOutbox } = require('../models');
const { startEmailQueue, processNext } = require('../services/emailQueue');
const { command } = require('../tools/mail-queue.cjs');

afterEach(() => { process.env.EMAIL_ENABLED = 'false'; jest.useRealTimers(); });

test('arrêt contrôlé, aucune nouvelle distribution en panne ou durant un traitement', async () => {
  jest.useFakeTimers();
  process.env.EMAIL_ENABLED = 'true';
  let available = false, finish;
  const next = jest.fn(() => new Promise(resolve => { finish = resolve; }));
  const worker = startEmailQueue(() => available, next);
  expect(next).not.toHaveBeenCalled();
  available = true;
  const first = worker.run();
  await jest.advanceTimersByTimeAsync(12000);
  expect(worker.run()).toBe(first);
  expect(EmailOutbox.destroy).toHaveBeenCalledTimes(1);
  expect(next).toHaveBeenCalledTimes(1);
  const drained = worker.stop();
  expect(drained).toBe(first);
  finish(true);
  await drained;
  await jest.advanceTimersByTimeAsync(6000);
  expect(next).toHaveBeenCalledTimes(1);
});

test('une file désactivée ne distribue ni ne purge les anciens envois', async () => {
  const next = jest.fn();
  const worker = startEmailQueue(() => true, next);
  await worker.stop();
  expect(EmailOutbox.destroy).not.toHaveBeenCalled();
  expect(next).not.toHaveBeenCalled();
});

test('aucune distribution si le bail est perdu ou si le dernier essai a été interrompu', async () => {
  const model = { findOne: jest.fn().mockResolvedValueOnce({ id: 1, attempts: 0 })
    .mockResolvedValueOnce({ id: 2, attempts: 5 }), update: jest.fn().mockResolvedValue([0]) };
  const prepare = jest.fn();
  await processNext({ model, prepare });
  await processNext({ model, prepare });
  expect(prepare).not.toHaveBeenCalled();
  expect(model.update).toHaveBeenLastCalledWith({ state: 'failed' }, expect.anything());
});

test('relance nominative ou classement, sans agir sur les autres états', async () => {
  const model = { update: jest.fn().mockResolvedValue([1]), findAll: jest.fn() };
  await command(model, []);
  expect(model.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { state: ['held', 'failed'] } }));
  for (const args of [['retry'], ['retry', '2', 'RELANCER-3'], ['skip', '2', 'RELANCER-2'], ['retry', '0', 'RELANCER-0']]) {
    await expect(command(model, args)).rejects.toThrow('Commande invalide');
  }
  expect(model.update).not.toHaveBeenCalled();
  await command(model, ['retry', '2', 'RELANCER-2']);
  expect(model.update).toHaveBeenCalledWith({ state: 'pending', attempts: 0, due_at: expect.any(Date) },
    { where: { id: 2, state: ['held', 'failed'] } });
  await command(model, ['skip', '3', 'CLASSER-3']);
  expect(model.update).toHaveBeenLastCalledWith({ state: 'skipped' }, { where: { id: 3, state: ['held', 'failed'] } });
  model.update.mockResolvedValueOnce([0]);
  await expect(command(model, ['retry', '2', 'RELANCER-2'])).rejects.toThrow('Aucun envoi');
});
