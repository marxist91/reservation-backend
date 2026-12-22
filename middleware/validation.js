// middleware/validation.js
const Joi = require('joi');

const dateOnly = Joi.string()
  .pattern(/^\d{4}-\d{2}-\d{2}$/)
  .custom((value, helpers) => {
    const [year, month, day] = value.split('-').map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() !== month - 1 ||
      parsed.getUTCDate() !== day
    ) {
      return helpers.error('date.format');
    }
    return value;
  })
  .messages({ 'date.format': 'La date doit être une date réelle au format YYYY-MM-DD' });

const auditActionFilter = Joi.string()
  .trim()
  .max(1000)
  .pattern(/^[A-Za-z0-9_]+(?:\s*,\s*[A-Za-z0-9_]+)*$/)
  .custom(value => value.split(',').map(action => action.trim()).join(','));

const validateDateRange = (startKey, endKey) => (value, helpers) => {
  if (value[startKey] && value[endKey] && value[startKey] > value[endKey]) {
    return helpers.error('dateRange.invalid');
  }
  return value;
};

/**
 * Middleware de validation générique utilisant Joi
 * @param {Object} schema - Schéma Joi pour la validation
 * @param {string} property - Propriété à valider ('body', 'params', 'query')
 */
const validate = (schema, property = 'body') => {
  return (req, res, next) => {
    const { error, value } = schema.validate(req[property], {
      abortEarly: false,
      allowUnknown: false,
      stripUnknown: false,
      convert: true
    });

    if (error) {
      const errors = error.details.map(detail => ({
        field: detail.path.join('.'),
        message: detail.message
      }));

      return res.status(400).json({
        success: false,
        message: 'Erreur de validation',
        errors: errors
      });
    }

    // Remplace les données par les valeurs validées et nettoyées
    req[property] = value;
    next();
  };
};

// Schémas de validation pour l'authentification
const authSchemas = {
  register: Joi.object({
    nom: Joi.string()
      .min(2)
      .max(50)
      .pattern(/^[a-zA-ZÀ-ÿ\s-']+$/)
      .required()
      .messages({
        'string.pattern.base': 'Le nom ne doit contenir que des lettres, espaces, tirets et apostrophes'
      }),
    
    prenom: Joi.string()
      .min(2)
      .max(50)
      .pattern(/^[a-zA-ZÀ-ÿ\s-']+$/)
      .required()
      .messages({
        'string.pattern.base': 'Le prénom ne doit contenir que des lettres, espaces, tirets et apostrophes'
      }),
    
    email: Joi.string()
      .email()
      .lowercase()
      .required()
      .messages({
        'string.email': 'Format d\'email invalide'
      }),
    
    password: Joi.string()
      .min(8)
      .max(128)
      .pattern(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]/)
      .required()
      .messages({
        'string.pattern.base': 'Le mot de passe doit contenir au moins: 1 minuscule, 1 majuscule, 1 chiffre, 1 caractère spécial'
      }),
    
    role: Joi.string()
      .valid('user', 'admin', 'responsable')
      .default('user'),
    
    poste: Joi.string()
      .max(100)
      .optional(),
    
    telephone: Joi.string()
      .pattern(/^\+?[0-9][0-9\s.-]{7,19}$/)
      .optional()
      .messages({
        'string.pattern.base': 'Numéro de téléphone invalide'
      })
  }),

  login: Joi.object({
    email: Joi.string()
      .email()
      .required(),
    
    password: Joi.string()
      .required()
  }),

  passwordChange: Joi.object({
    oldPassword: Joi.string()
      .min(1)
      .max(128)
      .required(),
    newPassword: Joi.string()
      .min(8)
      .max(128)
      .pattern(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]/)
      .required()
      .messages({
        'string.pattern.base': 'Le nouveau mot de passe doit contenir au moins une minuscule, une majuscule, un chiffre et un caractère spécial'
      })
  })
};

// La création et l'attribution du rôle sont réservées à l'administration.
const userSchemas = {
  adminCreate: authSchemas.register.keys({
    role: Joi.string()
      .valid('user', 'admin', 'responsable')
      .required()
  }),
  update: Joi.object({
    nom: Joi.string().trim().min(2).max(50).pattern(/^[a-zA-ZÀ-ÿ\s-']+$/).optional(),
    prenom: Joi.string().trim().min(2).max(50).pattern(/^[a-zA-ZÀ-ÿ\s-']+$/).optional(),
    email: Joi.string().email().lowercase().optional(),
    telephone: Joi.string().pattern(/^\+?[0-9][0-9\s.-]{7,19}$/).allow('', null).optional(),
    role: Joi.string().valid('user', 'admin', 'responsable').optional(),
    actif: Joi.boolean().optional()
  }).min(1)
};

// Schémas de validation pour les salles
const roomSchemas = {
  create: Joi.object({
    nom: Joi.string().trim().min(2).max(100).required(),
    description: Joi.string().trim().max(2000).allow('', null).optional(),
    capacite: Joi.number().integer().min(1).max(1000).required(),
    equipements: Joi.array().items(Joi.string().trim().max(100)).max(100).allow(null).optional(),
    batiment: Joi.string().trim().max(50).allow('', null).optional(),
    etage: Joi.string().trim().max(10).allow('', null).optional(),
    superficie: Joi.number().precision(2).min(0).allow(null).optional(),
    responsable_id: Joi.number().integer().positive().allow(null).optional(),
    statut: Joi.string().valid('disponible', 'maintenance', 'indisponible').optional(),
    image_url: Joi.string().uri({ allowRelative: true }).max(255).allow('', null).optional(),
    disponible: Joi.boolean().optional()
  }),

  update: Joi.object({
    nom: Joi.string().trim().min(2).max(100).optional(),
    description: Joi.string().trim().max(2000).allow('', null).optional(),
    capacite: Joi.number().integer().min(1).max(1000).optional(),
    equipements: Joi.array().items(Joi.string().trim().max(100)).max(100).allow(null).optional(),
    batiment: Joi.string().trim().max(50).allow('', null).optional(),
    etage: Joi.string().trim().max(10).allow('', null).optional(),
    superficie: Joi.number().precision(2).min(0).allow(null).optional(),
    responsable_id: Joi.number().integer().positive().allow(null).optional(),
    statut: Joi.string().valid('disponible', 'maintenance', 'indisponible').optional(),
    image_url: Joi.string().uri({ allowRelative: true }).max(255).allow('', null).optional(),
    disponible: Joi.boolean().optional()
  }).min(1)
};

// Schémas de validation pour les réservations
const reservationSchemas = {
  create: Joi.object({
    room_id: Joi.number().integer().positive().required(),
    date: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).required(),
    heure_debut: Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/).required(),
    heure_fin: Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/).required(),
    motif: Joi.string().trim().min(2).max(500).required(),
    description: Joi.string().trim().max(2000).allow('', null).optional(),
    nombre_participants: Joi.number().integer().min(1).max(1000).optional(),
    equipements_attribues: Joi.array().items(Joi.string().trim().max(100)).max(100).allow(null).optional(),
    equipements_supplementaires: Joi.alternatives().try(
      Joi.array().items(Joi.string().trim().max(100)).max(100),
      Joi.string().max(2000),
      Joi.valid(null)
    ).optional(),
    department_id: Joi.number().integer().positive().allow(null).optional(),
    departement: Joi.alternatives().try(Joi.string().trim().max(100), Joi.number().integer().positive(), Joi.valid(null)).optional(),
    // Compatibilité défensive : le client ne peut jamais imposer le statut initial.
    statut: Joi.any().strip()
  }),

  update: Joi.object({
    motif: Joi.string().trim().min(2).max(500).optional(),
    nombre_participants: Joi.number().integer().min(1).max(1000).optional(),
    equipements_supplementaires: Joi.alternatives().try(
      Joi.array().items(Joi.string().trim().max(100)).max(100),
      Joi.string().max(2000),
      Joi.valid(null)
    ).optional(),
    department_id: Joi.number().integer().positive().allow(null).optional(),
    commentaire_admin: Joi.string().trim().max(1000).allow('', null).optional()
  }).min(1),

  decision: Joi.object({
    action: Joi.string().valid('valider', 'refuser').required(),
    rejection_reason: Joi.when('action', {
      is: 'refuser',
      then: Joi.string().trim().min(2).max(1000).required(),
      otherwise: Joi.string().trim().max(1000).allow('', null).optional()
    }),
    proposed_alternative: Joi.object({
      proposed_room_id: Joi.number().integer().positive().required(),
      proposed_date_debut: Joi.date().iso().required(),
      proposed_date_fin: Joi.date().iso().greater(Joi.ref('proposed_date_debut')).required(),
      motif: Joi.string().trim().max(1000).optional()
    }).allow(null).optional()
  }),

  createMultiple: Joi.object({
    room_id: Joi.number().integer().positive().required(),
    motif: Joi.string().trim().min(2).max(500).required(),
    description: Joi.string().trim().max(2000).allow('', null).optional(),
    isMultiDay: Joi.boolean().optional(),
    date_debut: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).required(),
    date_fin: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).allow('', null).when('isMultiDay', {
      is: true,
      then: Joi.required(),
      otherwise: Joi.optional()
    }),
    days: Joi.number().integer().min(1).max(31).optional(),
    timeSlots: Joi.array().items(Joi.object({
      heure_debut: Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/).required(),
      heure_fin: Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/).required()
    })).min(1).max(50).required(),
    department_id: Joi.number().integer().positive().allow(null).optional(),
    departement: Joi.alternatives().try(Joi.string().trim().max(100), Joi.number().integer().positive(), Joi.valid(null)).optional(),
    nombre_participants: Joi.number().integer().min(1).max(1000).optional()
  }),

  query: Joi.object({
    room_id: Joi.number()
      .integer()
      .positive()
      .optional(),
    
    date_debut: Joi.date()
      .iso()
      .optional(),
    
    date_fin: Joi.date()
      .iso()
      .when('date_debut', {
        is: Joi.exist(),
        then: Joi.date().greater(Joi.ref('date_debut')),
        otherwise: Joi.date()
      })
      .optional(),
    
    statut: Joi.string()
      .valid('en_attente', 'validee', 'rejetee', 'annulee', 'terminee')
      .optional(),
    
    page: Joi.number()
      .integer()
      .min(1)
      .default(1),
    
    limit: Joi.number()
      .integer()
      .min(1)
      .max(100)
      .default(10)
  })
};

const supportSchemas = {
  create: Joi.object({
    subject: Joi.string().trim().min(3).max(200).required(),
    category: Joi.string().valid('general', 'bug', 'feature', 'reservation', 'account', 'other').default('general'),
    message: Joi.string().trim().min(5).max(5000).required(),
    priority: Joi.string().valid('low', 'normal', 'high', 'urgent').default('normal')
  }),
  respond: Joi.object({
    response: Joi.string().trim().min(1).max(5000).required(),
    close_ticket: Joi.boolean().default(false),
    resolve_ticket: Joi.boolean().default(false)
  })
};

const alternativeSchemas = {
  emptyAction: Joi.object({}).max(0),
  availabilityQuery: Joi.object({
    date: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).required(),
    startTime: Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/).required(),
    endTime: Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/).required(),
    excludeReservationId: Joi.number().integer().positive().optional()
  })
};

const recurringMeetingSchemas = {
  create: Joi.object({
    name: Joi.string().trim().min(2).max(255).required(),
    day_of_week: Joi.number().integer().min(0).max(6).required(),
    start_time: Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/).required(),
    end_time: Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/).required(),
    room_id: Joi.number().integer().positive().required(),
    description: Joi.string().trim().max(2000).allow('', null).optional(),
    start_date: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).optional(),
    end_date: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).allow('', null).optional(),
    auto_validate: Joi.boolean().optional(),
    color: Joi.string().pattern(/^#[0-9A-F]{6}$/i).optional(),
    department_id: Joi.number().integer().positive().allow(null).optional()
  }),
  update: Joi.object({
    name: Joi.string().trim().min(2).max(255).optional(),
    description: Joi.string().trim().max(2000).allow('', null).optional(),
    end_date: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).allow('', null).optional(),
    is_active: Joi.boolean().optional(),
    auto_validate: Joi.boolean().optional(),
    color: Joi.string().pattern(/^#[0-9A-F]{6}$/i).optional()
  }).min(1),
  generate: Joi.object({
    months: Joi.number().integer().min(1).max(24).default(12)
  }),
  deleteQuery: Joi.object({
    delete_future_reservations: Joi.boolean().default(false)
  })
};

const settingsSchemas = {
  update: Joi.object({
    app_name: Joi.string().trim().min(2).max(255).optional(),
    app_description: Joi.string().trim().max(2000).allow('', null).optional(),
    max_reservations_per_user: Joi.number().integer().min(1).max(100).optional(),
    max_days_in_advance: Joi.number().integer().min(1).max(365).optional(),
    max_booking_duration_hours: Joi.number().integer().min(1).max(24).optional(),
    enable_email_notifications: Joi.boolean().optional(),
    enable_sms_notifications: Joi.boolean().optional(),
    notify_on_booking: Joi.boolean().optional(),
    notify_on_approval: Joi.boolean().optional(),
    notify_on_rejection: Joi.boolean().optional(),
    notify_on_cancellation: Joi.boolean().optional(),
    notify_on_modification: Joi.boolean().optional(),
    suppress_admin_if_responsable_notified: Joi.boolean().optional(),
    reminder_before_hours: Joi.number().integer().min(0).max(720).optional(),
    require_approval: Joi.boolean().optional(),
    session_timeout_minutes: Joi.number().integer().min(5).max(1440).optional(),
    min_password_length: Joi.number().integer().min(8).max(128).optional(),
    require_special_char: Joi.boolean().optional(),
    require_number: Joi.boolean().optional(),
    require_uppercase: Joi.boolean().optional(),
    working_days: Joi.array().items(Joi.number().integer().min(0).max(6)).min(1).max(7).unique().optional(),
    opening_time: Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
    closing_time: Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
    break_start_time: Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d$/).allow('', null).optional(),
    break_end_time: Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d$/).allow('', null).optional(),
    primary_color: Joi.string().pattern(/^#[0-9A-F]{6}$/i).optional(),
    secondary_color: Joi.string().pattern(/^#[0-9A-F]{6}$/i).optional(),
    dark_mode: Joi.boolean().optional(),
    compact_mode: Joi.boolean().optional(),
    smtp_host: Joi.string().trim().hostname().max(255).allow('', null).optional(),
    smtp_port: Joi.number().integer().min(1).max(65535).optional(),
    smtp_secure: Joi.boolean().optional(),
    smtp_user: Joi.string().trim().max(255).allow('', null).optional(),
    smtp_password: Joi.string().max(255).allow('').optional(),
    email_from_name: Joi.string().trim().min(1).max(255).optional(),
    email_from_address: Joi.string().email().max(255).allow('', null).optional()
  }).min(1).custom((value, helpers) => {
    if (value.opening_time && value.closing_time && value.opening_time >= value.closing_time) {
      return helpers.error('settings.openingAfterClosing');
    }
    const hasBreakStart = value.break_start_time !== undefined && value.break_start_time !== null && value.break_start_time !== '';
    const hasBreakEnd = value.break_end_time !== undefined && value.break_end_time !== null && value.break_end_time !== '';
    if (hasBreakStart !== hasBreakEnd) return helpers.error('settings.incompleteBreak');
    if (hasBreakStart && value.break_start_time >= value.break_end_time) {
      return helpers.error('settings.invalidBreak');
    }
    return value;
  }).messages({
    'settings.openingAfterClosing': "L'heure d'ouverture doit précéder l'heure de fermeture",
    'settings.incompleteBreak': 'Les deux horaires de pause doivent être renseignés ensemble',
    'settings.invalidBreak': "L'heure de début de pause doit précéder l'heure de fin"
  }),
  suppressAdmin: Joi.object({
    suppress_admin_if_responsable_notified: Joi.boolean().required()
  })
};

const secondarySchemas = {
  departmentCreate: Joi.object({
    name: Joi.string().trim().min(2).max(255).required(),
    description: Joi.string().trim().max(2000).allow('', null).optional(),
    slug: Joi.string().trim().lowercase().pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(255).allow('', null).optional(),
    responsable_id: Joi.number().integer().positive().allow(null).optional()
  }),
  departmentUpdate: Joi.object({
    name: Joi.string().trim().min(2).max(255).optional(),
    description: Joi.string().trim().max(2000).allow('', null).optional(),
    slug: Joi.string().trim().lowercase().pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(255).allow('', null).optional(),
    responsable_id: Joi.number().integer().positive().allow(null).optional()
  }).min(1),
  notificationCreate: Joi.object({
    user_id: Joi.number().integer().positive().required(),
    type: Joi.string().trim().pattern(/^[a-z0-9_]+$/).max(50).required(),
    titre: Joi.string().trim().min(1).max(255).required(),
    message: Joi.string().trim().min(1).max(5000).required(),
    reservation_id: Joi.number().integer().positive().allow(null).optional()
  }),
  activeUser: Joi.object({ actif: Joi.boolean().required() }),
  assignResponsible: Joi.object({ responsable_id: Joi.number().integer().positive().required() }),
  userRegistryQuery: Joi.object({
    actif: Joi.boolean().optional(),
    role: Joi.string().valid('user', 'admin', 'responsable').optional(),
    email: Joi.string().trim().max(255).optional(),
    nom: Joi.string().trim().max(100).optional(),
    limit: Joi.number().integer().min(1).max(100).default(10),
    offset: Joi.number().integer().min(0).default(0)
  }),
  dateQuery: Joi.object({
    date: dateOnly.optional()
  }),
  dateStatusQuery: Joi.object({
    date: dateOnly.optional(),
    statut: Joi.string().valid('en_attente', 'validee', 'rejetee', 'annulee', 'terminee').optional()
  }),
  reservationListQuery: Joi.object({
    date: dateOnly.optional(),
    room_id: Joi.number().integer().positive().optional(),
    statut: Joi.string().valid('en_attente', 'validee', 'rejetee', 'annulee', 'terminee').optional()
  }),
  roomAvailabilityQuery: Joi.object({
    date: dateOnly.required(),
    time: Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
    duration: Joi.number().integer().min(1).max(1440).default(60)
  }),
  availableRoomsQuery: Joi.object({
    date: dateOnly.optional(),
    après: Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d$/).optional()
  }),
  traceQuery: Joi.object({
    view: Joi.string().valid('open', 'access', 'audit').required(),
    search: Joi.string().trim().max(90).allow('').default(''),
    state: Joi.string().valid('active', 'idle', 'expired', 'logout', 'revoked', 'failed', 'restore', 'account'),
    startDate: dateOnly.optional(),
    endDate: dateOnly.optional(),
    page: Joi.number().integer().min(1).max(100000).default(1)
  }).custom(validateDateRange('startDate', 'endDate')).messages({
    'dateRange.invalid': 'La fin de période doit être postérieure ou égale au début'
  }),
  processingQuery: Joi.object({
    startDate: dateOnly.required(),
    endDate: dateOnly.required()
  }).custom(validateDateRange('startDate', 'endDate')).messages({
    'dateRange.invalid': 'La fin de période doit être postérieure ou égale au début'
  }),
  statisticsQuery: Joi.object({
    startDate: dateOnly.optional(),
    endDate: dateOnly.optional(),
    statut: Joi.string().valid('en_attente', 'validee', 'rejetee', 'annulee', 'terminee', 'pending', 'validated', 'rejected').optional(),
    page: Joi.number().integer().min(1).optional(),
    pageSize: Joi.number().integer().min(1).max(1000).optional(),
    limit: Joi.number().integer().min(1).max(1000).optional(),
    offset: Joi.number().integer().min(0).optional()
  }).custom(validateDateRange('startDate', 'endDate')).messages({
    'dateRange.invalid': 'La fin de période doit être postérieure ou égale au début'
  }),
  weeklyReportQuery: Joi.object({
    startDate: dateOnly.optional(),
    endDate: dateOnly.optional(),
    type: Joi.string().valid('week', 'month').default('week')
  }).and('startDate', 'endDate').custom(validateDateRange('startDate', 'endDate')).messages({
    'dateRange.invalid': 'La fin de période doit être postérieure ou égale au début'
  })
};

const auditSchemas = {
  paginationQuery: Joi.object({
    limit: Joi.number().integer().min(1).max(1000).default(50),
    offset: Joi.number().integer().min(0).default(0)
  }),
  listQuery: Joi.object({
    limit: Joi.number().integer().min(1).max(1000).default(50),
    offset: Joi.number().integer().min(0).default(0),
    recent: Joi.boolean().default(false)
  }),
  filterQuery: Joi.object({
    action: auditActionFilter.optional(),
    userId: Joi.number().integer().positive().optional(),
    startDate: dateOnly.optional(),
    endDate: dateOnly.optional(),
    limit: Joi.number().integer().min(1).max(1000).default(50),
    offset: Joi.number().integer().min(0).default(0)
  }).custom(validateDateRange('startDate', 'endDate')).messages({
    'dateRange.invalid': 'La date de fin doit être postérieure ou égale à la date de début'
  }),
  advancedSearchQuery: Joi.object({
    start_date: dateOnly.optional(),
    end_date: dateOnly.optional(),
    action: auditActionFilter.optional(),
    user_id: Joi.number().integer().positive().optional(),
    entity_type: Joi.string().valid('user', 'room', 'reservation').optional(),
    limit: Joi.number().integer().min(1).max(1000).default(50),
    offset: Joi.number().integer().min(0).default(0),
    sort: Joi.string().valid('created_at', 'action', 'user_id', 'id').default('created_at'),
    order: Joi.string().uppercase().valid('ASC', 'DESC').default('DESC')
  }).custom(validateDateRange('start_date', 'end_date')).messages({
    'dateRange.invalid': 'La date de fin doit être postérieure ou égale à la date de début'
  }),
  emptyQuery: Joi.object({}).max(0)
};

// Schémas de validation pour les paramètres d'URL
const paramSchemas = {
  id: Joi.object({
    id: Joi.number()
      .integer()
      .positive()
      .required()
  }),
  
  userId: Joi.object({
    userId: Joi.number()
      .integer()
      .positive()
      .required()
  }),
  
  roomId: Joi.object({
    roomId: Joi.number()
      .integer()
      .positive()
      .required()
  }),

  notificationId: Joi.object({
    notificationId: Joi.number()
      .integer()
      .positive()
      .required()
  }),

  auditEntity: Joi.object({
    type: Joi.string().valid('user', 'room', 'reservation').required(),
    id: Joi.number().integer().positive().required()
  })
};

// Middleware spécialisés pour chaque route
const validators = {
  // Authentification
  validateRegister: validate(authSchemas.register),
  validateLogin: validate(authSchemas.login),
  validatePasswordChange: validate(authSchemas.passwordChange),

  // Utilisateurs (administration)
  validateAdminCreateUser: validate(userSchemas.adminCreate),
  validateUpdateUser: validate(userSchemas.update),
  validateProfileUpdate: validate(Joi.object({
    nom: userSchemas.update.extract('nom'),
    prenom: userSchemas.update.extract('prenom'),
    telephone: userSchemas.update.extract('telephone').max(20)
  }).min(1)),
  
  // Salles
  validateCreateRoom: validate(roomSchemas.create),
  validateUpdateRoom: validate(roomSchemas.update),
  
  // Réservations
  validateCreateReservation: validate(reservationSchemas.create),
  validateUpdateReservation: validate(reservationSchemas.update),
  validateReservationDecision: validate(reservationSchemas.decision),
  validateCreateMultipleReservations: validate(reservationSchemas.createMultiple),
  validateReservationQuery: validate(reservationSchemas.query, 'query'),

  // Support
  validateCreateSupportTicket: validate(supportSchemas.create),
  validateSupportResponse: validate(supportSchemas.respond),

  // Alternatives
  validateEmptyAction: validate(alternativeSchemas.emptyAction),
  validateAlternativeAvailabilityQuery: validate(alternativeSchemas.availabilityQuery, 'query'),

  // Réunions récurrentes
  validateCreateRecurringMeeting: validate(recurringMeetingSchemas.create),
  validateUpdateRecurringMeeting: validate(recurringMeetingSchemas.update),
  validateRecurringGeneration: validate(recurringMeetingSchemas.generate),
  validateRecurringDeleteQuery: validate(recurringMeetingSchemas.deleteQuery, 'query'),

  // Paramètres administratifs
  validateSettingsUpdate: validate(settingsSchemas.update),
  validateSuppressAdminSetting: validate(settingsSchemas.suppressAdmin),

  // Routes secondaires et filtres
  validateDepartmentCreate: validate(secondarySchemas.departmentCreate),
  validateDepartmentUpdate: validate(secondarySchemas.departmentUpdate),
  validateNotificationCreate: validate(secondarySchemas.notificationCreate),
  validateActiveUser: validate(secondarySchemas.activeUser),
  validateAssignResponsible: validate(secondarySchemas.assignResponsible),
  validateUserRegistryQuery: validate(secondarySchemas.userRegistryQuery, 'query'),
  validateDateQuery: validate(secondarySchemas.dateQuery, 'query'),
  validateDateStatusQuery: validate(secondarySchemas.dateStatusQuery, 'query'),
  validateReservationListQuery: validate(secondarySchemas.reservationListQuery, 'query'),
  validateRoomAvailabilityQuery: validate(secondarySchemas.roomAvailabilityQuery, 'query'),
  validateAvailableRoomsQuery: validate(secondarySchemas.availableRoomsQuery, 'query'),
  validateTraceQuery: validate(secondarySchemas.traceQuery, 'query'),
  validateProcessingQuery: validate(secondarySchemas.processingQuery, 'query'),
  validateStatisticsQuery: validate(secondarySchemas.statisticsQuery, 'query'),
  validateWeeklyReportQuery: validate(secondarySchemas.weeklyReportQuery, 'query'),

  // Journal d'audit
  validateAuditPaginationQuery: validate(auditSchemas.paginationQuery, 'query'),
  validateAuditListQuery: validate(auditSchemas.listQuery, 'query'),
  validateAuditFilterQuery: validate(auditSchemas.filterQuery, 'query'),
  validateAuditAdvancedSearchQuery: validate(auditSchemas.advancedSearchQuery, 'query'),
  validateEmptyQuery: validate(auditSchemas.emptyQuery, 'query'),
  
  // Paramètres
  validateId: validate(paramSchemas.id, 'params'),
  validateUserId: validate(paramSchemas.userId, 'params'),
  validateRoomId: validate(paramSchemas.roomId, 'params'),
  validateNotificationId: validate(paramSchemas.notificationId, 'params'),
  validateAuditEntityParams: validate(paramSchemas.auditEntity, 'params')
};

module.exports = {
  validate,
  validators,
  schemas: {
    auth: authSchemas,
    user: userSchemas,
    room: roomSchemas,
    reservation: reservationSchemas,
    support: supportSchemas,
    alternative: alternativeSchemas,
    recurringMeeting: recurringMeetingSchemas,
    settings: settingsSchemas,
    secondary: secondarySchemas,
    audit: auditSchemas,
    params: paramSchemas
  }
};
