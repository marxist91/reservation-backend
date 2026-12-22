const express = require('express');
const request = require('supertest');

jest.mock('../models', () => ({ Room: { findByPk: jest.fn() } }));
jest.mock('../middlewares/authMiddleware', () => (req, res, next) => {
  req.user = { role: req.get('x-test-role') };
  next();
});
jest.mock('../middlewares/autoAudit', () => () => (_req, _res, next) => next());
const { Room } = require('../models');
const app = express();
app.use(express.json());
app.use('/rooms', require('../routes/rooms'));
const edit = (role, data) => request(app).put('/rooms/update/9').set('x-test-role', role).send(data);

test('une modification de salle conserve les équipements et met à jour la photo', async () => {
  const room = { save: jest.fn(), equipements: ['Audio'] };
  Room.findByPk.mockResolvedValue(room);
  await edit('admin', { image_url: '/images/dt.jpg', statut: 'maintenance' }).expect(200);
  expect(room).toMatchObject({ image_url: '/images/dt.jpg', statut: 'maintenance', equipements: ['Audio'] });
  await edit('admin', { image_url: '', equipements: ['Écran'] }).expect(200);
  expect(room).toMatchObject({ image_url: null, equipements: ['Écran'] });
});

test.each(['user', 'responsable'])('la gestion des fiches reste interdite au profil %s', async role => {
  await edit(role, { statut: 'indisponible' }).expect(403);
  expect(Room.findByPk).not.toHaveBeenCalled();
});
