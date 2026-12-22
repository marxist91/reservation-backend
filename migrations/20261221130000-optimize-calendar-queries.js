'use strict';

// Les deux bornes d’un chevauchement restent nécessaires, même pour un ancien
// créneau à cheval sur deux jours. La borne de fin élimine les réunions passées.
const definitions = [
  ['reservations', 'idx_pal_period', ['date_debut', 'statut', 'room_id', 'department_id']],
  ['reservations', 'idx_pal_calendar', ['statut', 'date_debut']],
  ['reservations', 'idx_pal_availability', ['date_fin', 'date_debut', 'statut', 'room_id']],
  ['reservations', 'idx_pal_room_conflict', ['room_id', 'date_fin', 'date_debut', 'statut']],
  ['reservations', 'idx_pal_personal_bookings', ['user_id', 'date_debut', 'id']],
  ['notifications', 'idx_pal_inbox', ['user_id', 'created_at', 'id']],
  ['historique', 'idx_pal_personal_history', ['user_id', 'created_at', 'id']]
];

function covers(index, fields) {
  return index.type === 'BTREE' && fields.every((field, i) =>
    index.fields[i]?.attribute === field && !index.fields[i].length && index.fields[i].order !== 'DESC'
  );
}

module.exports = {
  async up(qi) {
    for (const [table, name, fields] of definitions) {
      const indexes = await qi.showIndex(table);
      const existing = indexes.find(index => index.name === name);
      if (existing && !covers(existing, fields)) throw new Error('Index incompatible : ' + name);
      if (!indexes.some(index => covers(index, fields))) {
        await qi.addIndex(table, fields, { name });
      }
    }
  },

  async down(qi) {
    for (const [table, name, fields] of [...definitions].reverse()) {
      const indexes = await qi.showIndex(table);
      const own = indexes.find(index => index.name === name);
      if (!own || own.unique || own.fields.length !== fields.length || !covers(own, fields)) continue;
      // InnoDB peut retirer son index implicite de clé étrangère lors de la création.
      const first = fields[0];
      if (['user_id', 'room_id'].includes(first) && !indexes.some(i => i !== own && covers(i, [first]))) {
        await qi.addIndex(table, [first], { name: 'idx_pal_fk_' + first });
      }
      await qi.removeIndex(table, name);
    }
  }
};
