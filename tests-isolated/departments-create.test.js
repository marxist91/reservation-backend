jest.mock('../models', () => ({ Department: { findOrCreate: jest.fn(), findByPk: jest.fn() }, Reservation: {}, User: {} }));
jest.mock('../middlewares/authMiddleware', () => (_req, _res, next) => next());
jest.mock('../middlewares/verifyRole', () => () => (_req, _res, next) => next());
const { Department } = require('../models');
const router = require('../routes/departments');
const route = router.stack.find(layer => layer.route?.path === '/' && layer.route.methods.post).route;
const handler = route.stack[route.stack.length - 1].handle;
const response = () => {
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
};

test('un nom existant retourne 409 sans modifier le département', async () => {
  const existing = { id: 1, name: 'Direction', description: 'À conserver', responsable_id: 5, update: jest.fn() };
  Department.findOrCreate.mockResolvedValue([existing, false]);
  const res = response();
  await handler({ body: { name: 'Direction', description: 'Remplacement', responsable_id: 7 } }, res);
  expect(res.status).toHaveBeenCalledWith(409);
  expect(existing.update).not.toHaveBeenCalled();
  expect(existing.description).toBe('À conserver');
  expect(existing.responsable_id).toBe(5);
  expect(Department.findByPk).not.toHaveBeenCalled();
});

test('un nouveau département conserve le parcours de création 201', async () => {
  Department.findOrCreate.mockResolvedValue([{ id: 2 }, true]);
  Department.findByPk.mockResolvedValue({ id: 2, name: 'Nouveau' });
  const res = response();
  await handler({ body: { name: 'Nouveau' } }, res);
  expect(res.status).toHaveBeenCalledWith(201);
  expect(res.json).toHaveBeenCalledWith({ data: { id: 2, name: 'Nouveau' }, created: true });
});

test('un conflit d’unicité renvoie un refus explicite sans détail SQL', async () => {
  Department.findOrCreate.mockRejectedValue({ name: 'SequelizeUniqueConstraintError', message: 'SECRET_SQL' });
  const res = response();
  await handler({ body: { name: 'Nouveau', slug: 'deja-utilise' } }, res);
  expect(res.status).toHaveBeenCalledWith(409);
  expect(JSON.stringify(res.json.mock.calls)).not.toContain('SECRET_SQL');
});
