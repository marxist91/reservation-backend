'use strict';

const { EmailOutbox, User, Room, Reservation, Department, Setting } = require('../models');
const mail = require('./emailService');
const { timeKey } = require('../utils/bookingRange');

const management = ['admin', 'responsable'];
const decision = { validated: 'validee', rejected: 'rejetee', accepted: 'validee' };

// Aucun appel réseau ici. Un retour arrière de la réservation annule aussi ses envois.
async function enqueue(transaction, booking, event, recipients) {
  if (process.env.EMAIL_ENABLED === 'false') return;
  if (!transaction) throw new Error('Transaction de réservation requise');
  const ids = new Set(recipients.map(user => user.id));
  if (ids.size) await EmailOutbox.bulkCreate([...ids].map(recipient_id => ({
    reservation_id: booking.id, recipient_id, event, due_at: new Date()
  })), { transaction });
}

async function queueDecision(transaction, booking, event) {
  if (process.env.EMAIL_ENABLED === 'false') return;
  const settings = await Setting.findOne({ attributes: ['suppress_admin_if_responsable_notified'], transaction });
  const room = settings?.suppress_admin_if_responsable_notified &&
    await Room.findByPk(booking.room_id, { attributes: ['responsable_id'], transaction });
  const managers = await User.findAll({
    attributes: ['id'], where: { role: management, actif: true, ...(room?.responsable_id && { id: room.responsable_id }) },
    transaction
  });
  // Le demandeur reçoit seulement sa décision personnelle, même s'il est administrateur.
  await enqueue(transaction, booking, event, [{ id: booking.user_id }, ...managers]);
}

const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[c]);

async function prepareMessage(job) {
  const recipient = await User.findByPk(job.recipient_id, { attributes: ['id', 'email', 'actif', 'role', 'nom', 'prenom'] });
  if (!recipient?.actif || !recipient.email) return null;
  const booking = await Reservation.findByPk(job.reservation_id, {
    include: [
      { model: User, as: 'utilisateur', attributes: ['nom', 'prenom', 'email'] },
      { model: Room, as: 'salle', attributes: ['nom'] },
      { model: Department, as: 'department', attributes: ['name'] }
    ]
  });
  if (!booking?.utilisateur || !booking.salle) return null;
  const { event } = job;
  const personal = recipient.id === booking.user_id && ['validated', 'rejected', 'receipt'].includes(event);
  if (!personal && !management.includes(recipient.role)) return null;
  if (event === 'receipt' && !personal) return null;
  if (decision[event] && booking.statut !== decision[event]) return null;

  let slot = booking;
  let count = 1;
  if (event === 'created' || event === 'receipt') {
    // Une demande groupée peut déjà être partiellement traitée lors de la reprise.
    if (booking.group_id) {
      const remaining = await Reservation.findAll({
        where: { group_id: booking.group_id, user_id: booking.user_id, room_id: booking.room_id, statut: 'en_attente' },
        attributes: ['date_debut', 'date_fin'], order: [['date_debut', 'ASC']]
      });
      count = remaining.length;
      slot = remaining[0];
    }
    if (!slot || (!booking.group_id && booking.statut !== 'en_attente')) return null;
  }
  const person = booking.utilisateur;
  const data = {
    userName: escape(person.prenom + ' ' + person.nom), userEmail: escape(person.email),
    roomName: escape(booking.salle.nom), department: escape(booking.department?.name),
    date: slot.date_debut.toLocaleDateString('fr-FR', { dateStyle: 'full', timeZone: 'Africa/Lome' }),
    startTime: timeKey(slot.date_debut), endTime: timeKey(slot.date_fin),
    motif: escape(booking.motif), reason: escape(booking.rejection_reason)
  };
  const message = (subject, html) => ({ to: recipient.email, subject, html });
  switch (event) {
    case 'created':
      return message('Nouvelle demande de réservation - Port Autonome de Lomé',
        mail.getNewReservationTemplate({ ...data, count }));
    case 'receipt':
      return message('Confirmation de demande de réservation multiple', mail.getBaseTemplate({
        title: 'Demande enregistrée',
        content: `<p>Bonjour ${data.userName},</p><p>Votre demande pour ${data.roomName} est enregistrée.</p>
          <p>Créneaux en attente : ${count}</p><p>Motif : ${data.motif}</p>`,
        actionUrl: (process.env.APP_URL || 'http://localhost:5173') + '/reservations', actionText: 'Mes réservations'
      }));
    case 'validated':
      return message('Réservation validée - Port Autonome de Lomé',
        personal ? mail.getReservationValidatedTemplate(data) : mail.getReservationValidatedFYITemplate(data));
    case 'rejected':
      return message('Réservation refusée - Port Autonome de Lomé',
        personal ? mail.getReservationRejectedTemplate(data) : mail.getReservationRejectedFYITemplate(data));
    case 'accepted':
      return message('Proposition alternative acceptée - Port Autonome de Lomé',
        mail.getAlternativeAcceptedTemplate({ ...data, time: data.startTime + ' – ' + data.endTime }));
    default: throw new Error('Type de notification inconnu');
  }
}

module.exports = { enqueue, queueDecision, prepareMessage };
