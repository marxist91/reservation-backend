'use strict';

// Certaines installations ont créé ces colonnes avant les migrations de référence.
// Reprendre les règles de 20250717162326 et 20260903090000 sans recréer les tables.
const links = [
  ['reservations', 'user_id', 'users', 'CASCADE'],
  ['reservations', 'room_id', 'rooms', 'CASCADE'],
  ['reservations', 'recurring_meeting_id', 'recurring_meetings', 'SET NULL'],
  ['recurring_meetings', 'department_id', 'departments', 'SET NULL']
];

const required = [
  ['users', 'prenom'],
  ['rooms', 'nom'],
  ['rooms', 'capacite'],
  ['reservations', 'nombre_participants']
];

async function assertEmpty(qi, sql, reason) {
  const [rows] = await qi.sequelize.query(sql);
  if (rows.length) throw new Error(`Migration interrompue — ${reason}. Corriger les données avant de relancer.`);
}

module.exports = {
  async up(qi) {
    // MySQL valide les DDL séparément. Contrôler les données avant le premier ALTER
    // et déterminer à chaque exécution les seules opérations encore nécessaires.
    const changes = [];
    const indexes = await qi.showIndex('departments');
    if (!indexes.some(i => i.unique && i.fields.length === 1 && i.fields[0].attribute === 'slug' && !i.fields[0].length)) {
      await assertEmpty(qi, `SELECT 1 FROM departments WHERE slug IS NOT NULL
        GROUP BY slug HAVING COUNT(*) > 1 LIMIT 1`, 'identifiants de département (slug) en double');
      changes.push(() => qi.addIndex('departments', ['slug'], { unique: true, name: 'uq_departments_slug' }));
    }

    const descriptions = {};
    for (const [table, field] of required) {
      descriptions[table] ??= await qi.describeTable(table);
      const column = descriptions[table][field];
      const needsDefault = field === 'nombre_participants' && Number(column.defaultValue) !== 1;
      if (!column.allowNull && !needsDefault) continue;
      await assertEmpty(qi, `SELECT 1 FROM ${table} WHERE ${field} IS NULL LIMIT 1`, `${table}.${field} contient des valeurs NULL`);
      // Conserver notamment les longueurs VARCHAR des installations antérieures.
      const definition = { type: column.type, allowNull: false };
      if (field === 'nombre_participants') definition.defaultValue = 1;
      else if (column.defaultValue != null) definition.defaultValue = column.defaultValue;
      changes.push(() => qi.changeColumn(table, field, definition));
    }

    const references = {};
    for (const [table, field, parent, onDelete] of links) {
      references[table] ??= await qi.getForeignKeyReferencesForTable(table);
      const keys = references[table].filter(key => key.columnName === field);
      if (keys.length) {
        const [key] = keys;
        if (keys.length !== 1 || key.referencedTableName.toLowerCase() !== parent ||
            key.referencedColumnName !== 'id' || key.referencedTableSchema !== key.tableSchema ||
            references[table].some(other => other !== key && other.constraintName === key.constraintName)) {
          throw new Error(`Clé étrangère inattendue pour ${table}.${field}. Vérifier la contrainte existante.`);
        }
        continue;
      }
      await assertEmpty(qi, `SELECT 1 FROM ${table} child LEFT JOIN ${parent} p ON p.id = child.${field}
        WHERE child.${field} IS NOT NULL AND p.id IS NULL LIMIT 1`, `référence orpheline dans ${table}.${field}`);
      changes.push(() => qi.addConstraint(table, {
        type: 'foreign key', name: `fk_pal_${table}_${field}`, fields: [field],
        references: { table: parent, field: 'id' }, onDelete, onUpdate: 'CASCADE'
      }));
    }
    for (const change of changes) await change();
  },

  async down() {
    throw new Error('Retour arrière manuel requis pour préserver les contraintes préexistantes. Utiliser la sauvegarde avant migration.');
  }
};
