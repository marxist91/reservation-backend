const { schemas, validators } = require('../middleware/validation');

describe('Schémas de validation alignés avec l’API', () => {
  test('accepte le format français réellement envoyé pour une réservation', () => {
    const { error, value } = schemas.reservation.create.validate({
      room_id: 3,
      date: '2026-09-10',
      heure_debut: '09:00:00',
      heure_fin: '10:00:00',
      motif: 'Réunion de service',
      nombre_participants: 12,
      department_id: 2
    });

    expect(error).toBeUndefined();
    expect(value.room_id).toBe(3);
  });

  test('retire un statut initial imposé par le client', () => {
    const { error, value } = schemas.reservation.create.validate({
      room_id: 3,
      date: '2026-09-10',
      heure_debut: '09:00',
      heure_fin: '10:00',
      motif: 'Réunion de service',
      statut: 'validee'
    });

    expect(error).toBeUndefined();
    expect(value).not.toHaveProperty('statut');
  });

  test('refuse les anciens noms anglais et les champs inconnus', () => {
    const { error } = schemas.reservation.create.validate({
      roomId: 3,
      startTime: '2026-09-10T09:00:00Z',
      endTime: '2026-09-10T10:00:00Z',
      purpose: 'Réunion'
    }, { abortEarly: false, allowUnknown: false });

    expect(error).toBeDefined();
    expect(error.details.some(detail => detail.type === 'object.unknown')).toBe(true);
  });

  test('ne renvoie jamais la valeur invalide dans la réponse', () => {
    const middleware = validators.validateLogin;
    const req = { body: { email: 'invalide', password: 'secret-a-ne-pas-afficher' } };
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };

    middleware(req, response, jest.fn());

    const serialized = JSON.stringify(response.json.mock.calls[0][0]);
    expect(response.status).toHaveBeenCalledWith(400);
    expect(serialized).not.toContain('secret-a-ne-pas-afficher');
  });

  test('refuse une priorité de support non reconnue', () => {
    const { error } = schemas.support.create.validate({
      subject: 'Problème de calendrier',
      category: 'bug',
      message: 'Le calendrier ne charge pas.',
      priority: 'administrateur'
    });

    expect(error).toBeDefined();
  });

  test('limite correctement le jour et la durée de génération récurrente', () => {
    expect(schemas.recurringMeeting.create.validate({
      name: 'Comité hebdomadaire',
      day_of_week: 8,
      start_time: '08:00',
      end_time: '09:00',
      room_id: 2
    }).error).toBeDefined();
    expect(schemas.recurringMeeting.generate.validate({ months: 25 }).error).toBeDefined();
  });

  test('valide et convertit les filtres de disponibilité des alternatives', () => {
    const { error, value } = schemas.alternative.availabilityQuery.validate({
      date: '2026-09-10',
      startTime: '09:00',
      endTime: '10:30',
      excludeReservationId: '12'
    });

    expect(error).toBeUndefined();
    expect(value.excludeReservationId).toBe(12);
  });

  test('refuse un contenu inattendu pour une acceptation d’alternative', () => {
    const { error } = schemas.alternative.emptyAction.validate({ role: 'admin' });
    expect(error).toBeDefined();
  });

  test('valide les paramètres administratifs et refuse un horaire incohérent', () => {
    expect(schemas.settings.update.validate({
      working_days: [1, 2, 3, 4, 5],
      opening_time: '08:00',
      closing_time: '18:00',
      break_start_time: '12:00',
      break_end_time: '13:00'
    }).error).toBeUndefined();

    expect(schemas.settings.update.validate({
      opening_time: '18:00',
      closing_time: '08:00'
    }).error).toBeDefined();
  });

  test('refuse une adresse d’expéditeur et un port SMTP invalides', () => {
    const { error } = schemas.settings.update.validate({
      smtp_port: 70000,
      email_from_address: 'adresse-invalide'
    }, { abortEarly: false });

    expect(error).toBeDefined();
    expect(error.details).toHaveLength(2);
  });

  test('borne la pagination des statistiques', () => {
    expect(schemas.secondary.statisticsQuery.validate({ limit: 1000, offset: 0 }).error).toBeUndefined();
    expect(schemas.secondary.statisticsQuery.validate({ limit: 1001 }).error).toBeDefined();
    expect(schemas.secondary.statisticsQuery.validate({ offset: -1 }).error).toBeDefined();
  });

  test('valide les filtres du registre des utilisateurs', () => {
    const { error, value } = schemas.secondary.userRegistryQuery.validate({
      role: 'responsable',
      nom: 'Mensah',
      limit: '25',
      offset: '0'
    });

    expect(error).toBeUndefined();
    expect(value.limit).toBe(25);
    expect(schemas.secondary.userRegistryQuery.validate({ role: 'super-admin' }).error).toBeDefined();
  });

  test('refuse les identifiants non numériques et négatifs', () => {
    expect(schemas.params.id.validate({ id: '../admin' }).error).toBeDefined();
    expect(schemas.params.notificationId.validate({ notificationId: -2 }).error).toBeDefined();
  });

  test('contrôle les départements et notifications administratives', () => {
    expect(schemas.secondary.departmentCreate.validate({ name: 'Direction générale', slug: 'direction-generale' }).error).toBeUndefined();
    expect(schemas.secondary.departmentCreate.validate({ name: 'D', slug: 'Slug Invalide' }).error).toBeDefined();
    expect(schemas.secondary.notificationCreate.validate({
      user_id: 2,
      type: 'support_response',
      titre: 'Réponse disponible',
      message: 'Une réponse a été ajoutée.'
    }).error).toBeUndefined();
  });

  test('convertit et borne la pagination du journal d’audit', () => {
    const { error, value } = schemas.audit.listQuery.validate({
      limit: '100',
      offset: '20',
      recent: 'true'
    });

    expect(error).toBeUndefined();
    expect(value).toEqual({ limit: 100, offset: 20, recent: true });
    expect(schemas.audit.listQuery.validate({ limit: 1001 }).error).toBeDefined();
    expect(schemas.audit.listQuery.validate({ offset: -1 }).error).toBeDefined();
  });

  test('valide les filtres simples et les dates réelles du journal d’audit', () => {
    const { error, value } = schemas.audit.filterQuery.validate({
      action: 'LOGIN, UPDATE_USER',
      userId: '7',
      startDate: '2026-09-01',
      endDate: '2026-09-30'
    });

    expect(error).toBeUndefined();
    expect(value.action).toBe('LOGIN,UPDATE_USER');
    expect(value.userId).toBe(7);
    expect(schemas.audit.filterQuery.validate({ startDate: '2026-02-30' }).error).toBeDefined();
    expect(schemas.audit.filterQuery.validate({ startDate: '2026-09-10', endDate: '2026-09-01' }).error).toBeDefined();
  });

  test('restreint le tri et les entités de la recherche d’audit', () => {
    const { error, value } = schemas.audit.advancedSearchQuery.validate({
      entity_type: 'reservation',
      user_id: '4',
      sort: 'action',
      order: 'asc'
    });

    expect(error).toBeUndefined();
    expect(value.order).toBe('ASC');
    expect(value.user_id).toBe(4);
    expect(schemas.audit.advancedSearchQuery.validate({ sort: 'details' }).error).toBeDefined();
    expect(schemas.audit.advancedSearchQuery.validate({ entity_type: 'database' }).error).toBeDefined();
  });

  test('valide conjointement le type et l’identifiant d’une entité auditée', () => {
    expect(schemas.params.auditEntity.validate({ type: 'room', id: '12' }).error).toBeUndefined();
    expect(schemas.params.auditEntity.validate({ type: 'settings', id: 12 }).error).toBeDefined();
    expect(schemas.params.auditEntity.validate({ type: 'room', id: 0 }).error).toBeDefined();
  });
});
