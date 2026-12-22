const transaction = {
  LOCK: { UPDATE: 'UPDATE' },
  commit: jest.fn(),
  rollback: jest.fn(),
  finished: false
};

const save = jest.fn();
const reservation = {
  id: 7,
  user_id: 3,
  statut: 'en_attente',
  motif: 'Réunion de coordination',
  date_debut: new Date('2020-01-01T08:00:00.000Z'),
  salle: { id: 2, nom: 'Salle Océan' },
  utilisateur: { id: 3, nom: 'Test', prenom: 'Awa', email: 'awa@example.test' },
  save
};

const mockModels = {
  Reservation: {
    findAll: jest.fn(),
    findByPk: jest.fn()
  },
  Room: {},
  User: {},
  Notification: { create: jest.fn() },
  History: { create: jest.fn() },
  sequelize: { transaction: jest.fn() }
};

jest.mock('../models', () => mockModels);

const { autoRejectExpiredReservations } = require('../schedulers/autoRejectExpired');

describe('expiration automatique des réservations', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    transaction.finished = false;
    reservation.statut = 'en_attente';
    reservation.motif = 'Réunion de coordination';
    mockModels.sequelize.transaction.mockResolvedValue(transaction);
    mockModels.Reservation.findAll.mockResolvedValue([{ id: 7 }]);
    mockModels.Reservation.findByPk.mockResolvedValue(reservation);
  });

  test('annule atomiquement une demande expirée sans modifier son motif', async () => {
    const count = await autoRejectExpiredReservations();

    expect(count).toBe(1);
    expect(reservation.statut).toBe('annulee');
    expect(reservation.motif).toBe('Réunion de coordination');
    expect(save).toHaveBeenCalledWith({ transaction });
    expect(mockModels.Notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 3,
        reservation_id: 7,
        type: 'reservation_expired'
      }),
      { transaction }
    );
    expect(mockModels.History.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 3,
        reservation_id: 7,
        details: expect.objectContaining({
          ancien_statut: 'en_attente',
          nouveau_statut: 'annulee',
          origine: 'scheduler'
        })
      }),
      { transaction }
    );
    expect(transaction.commit).toHaveBeenCalledTimes(1);
    expect(transaction.rollback).not.toHaveBeenCalled();
  });

  test('ignore une demande validée pendant la course concurrente', async () => {
    reservation.statut = 'validee';

    const count = await autoRejectExpiredReservations();

    expect(count).toBe(0);
    expect(save).not.toHaveBeenCalled();
    expect(mockModels.Notification.create).not.toHaveBeenCalled();
    expect(mockModels.History.create).not.toHaveBeenCalled();
    expect(transaction.rollback).toHaveBeenCalledTimes(1);
    expect(transaction.commit).not.toHaveBeenCalled();
  });
});
