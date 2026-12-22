const crypto = require('crypto');
const { sequelize, User, Room, Reservation } = require('../models');
const { BOOKING_TRANSACTION, lockBookableRoom, findReservationConflict } = require('../utils/reservationIntegrity');
let user;
let room;

beforeAll(async () => {
  user = await User.create({ nom: 'Recette', prenom: 'Concurrence', role: 'user',
    email: `concurrence.${crypto.randomUUID()}@example.com`, password: crypto.randomBytes(24).toString('hex') });
  room = await Room.create({ nom: 'Recette concurrence', capacite: 10, responsable_id: user.id });
});

afterAll(async () => {
  try {
    if (room) {
      await Reservation.destroy({ where: { room_id: room.id }, hooks: false });
      await Room.destroy({ where: { id: room.id }, hooks: false });
    }
    if (user) await User.destroy({ where: { id: user.id }, hooks: false });
  } finally { await sequelize.close(); }
});

test.each(['en_attente', 'validee'])('relit un conflit %s après libération du verrou malgré une lecture antérieure', async statut => {
  const first = await sequelize.transaction();
  const second = await sequelize.transaction();
  let pendingLock;
  const startDateTime = new Date(Date.now() + (statut === 'validee' ? 8 : 7) * 86400000);
  const endDateTime = new Date(startDateTime.getTime() + 3600000);
  try {
    const [a] = await sequelize.query('SELECT CONNECTION_ID() AS id', { transaction: first });
    const [b] = await sequelize.query('SELECT CONNECTION_ID() AS id', { transaction: second });
    expect(a[0].id).not.toBe(b[0].id);
    // Les routes lisent les paramètres avant de verrouiller la salle. En
    // REPEATABLE READ, cette lecture peut fixer une vue antérieure au conflit.
    await Reservation.count({ where: { room_id: room.id }, transaction: second });
    await lockBookableRoom({ Room, roomId: room.id, transaction: first, participants: 2 });
    const reservation = await Reservation.create({ user_id: user.id, room_id: room.id, statut,
      date_debut: startDateTime, date_fin: endDateTime }, { transaction: first });
    pendingLock = lockBookableRoom({ Room, roomId: room.id, transaction: second, participants: 2 });
    await first.commit();
    await pendingLock;
    const conflict = await findReservationConflict({ Reservation, roomId: room.id, startDateTime, endDateTime, transaction: second });
    expect(conflict?.id).toBe(reservation.id);
    const adjacent = await findReservationConflict({ Reservation, roomId: room.id,
      startDateTime: endDateTime, endDateTime: new Date(endDateTime.getTime() + 3600000), transaction: second });
    expect(adjacent).toBeNull();
  } finally {
    if (!first.finished) await first.rollback();
    if (pendingLock) await pendingLock.catch(() => undefined);
    if (!second.finished) await second.rollback();
  }
});


test('deux salles distinctes encore vides acceptent le même horaire sans interblocage', async () => {
  const rooms = [];
  const transactions = [];
  const startDateTime = new Date(Date.now() + 9 * 86400000);
  const endDateTime = new Date(+startDateTime + 3600000);
  try {
    // Les deux lectures doivent se terminer avant la première insertion.
    // Cela reproduit le verrouillage du même intervalle vide dans l’index room_id.
    for (let i = 0; i < 2; i++) {
      const target = await Room.create({ nom: 'Recette ' + crypto.randomUUID(), capacite: 5, responsable_id: user.id });
      rooms.push(target);
      const transaction = await sequelize.transaction(BOOKING_TRANSACTION);
      transactions.push(transaction);
      await lockBookableRoom({ Room, roomId: target.id, transaction });
      const conflict = await findReservationConflict({
        Reservation, roomId: target.id, startDateTime, endDateTime, transaction
      });
      expect(conflict).toBeNull();
    }
    const results = await Promise.allSettled(transactions.map(async (transaction, i) => {
      await Reservation.create({ user_id: user.id, room_id: rooms[i].id, statut: 'en_attente',
        date_debut: startDateTime, date_fin: endDateTime }, { transaction });
      await transaction.commit();
    }));
    for (const result of results) if (result.status === 'rejected') throw result.reason;
    for (const target of rooms) {
      expect(await Reservation.count({ where: { room_id: target.id } })).toBe(1);
    }
  } finally {
    for (const transaction of transactions) if (!transaction.finished) await transaction.rollback();
    for (const target of rooms) {
      await Reservation.destroy({ where: { room_id: target.id }, hooks: false });
      await target.destroy({ hooks: false });
    }
  }
});
