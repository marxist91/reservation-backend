'use strict';

const TEXT_COLUMNS = {
  reservations: ['motif', 'commentaire_admin', 'rejection_reason'],
  notifications: ['titre', 'message'],
  historique: ['action', 'description'],
  proposed_alternatives: ['motif'],
};

const repairLegacyText = (value) => {
  if (typeof value !== 'string' || value.length === 0) return value;

  let repaired = value;

  const mojibakeReplacements = [
    ['├®', 'é'],
    ['├¬', 'ê'],
    ['├¿', 'è'],
    ['├á', 'à'],
    ['├┤', 'ô'],
    ['├º', 'ç'],
    ['├╗', 'û'],
    ['├»', 'ï'],
    ['┬°', '°'],
  ];
  for (const [broken, correct] of mojibakeReplacements) {
    repaired = repaired.split(broken).join(correct);
  }

  const wordReplacements = [
    [/R\?+union/g, 'Réunion'],
    [/r\?+union/g, 'réunion'],
    [/R\?+servation/g, 'Réservation'],
    [/r\?+servation/g, 'réservation'],
    [/G\?+n\?+rale/g, 'Générale'],
    [/g\?+n\?+r\?+e/g, 'générée'],
    [/Cr\?+neau/g, 'Créneau'],
    [/cr\?+neau/g, 'créneau'],
    [/cr\?{4}e/g, 'créée'],
    [/cr\?{4}(?=\s)/g, 'créé'],
    [/\?{2}t\?{2}/g, 'été'],
    [/valid\?+e/g, 'validée'],
    [/refus\?+e/g, 'refusée'],
    [/Annul\?+e/g, 'Annulée'],
    [/annul\?+e/g, 'annulée'],
    [/approuv\?+e/gi, 'approuvée'],
    [/enregistr\?+e/gi, 'enregistrée'],
    [/pr\?+vu/gi, 'prévu'],
    [/renseign\?+/gi, 'renseigné'],
    [/s\?+curit\?+/gi, 'sécurité'],
    [/m\?+t\?+o/gi, 'météo'],
    [/S\?+ret\?+/g, 'Sûreté'],
    [/cri\?+es/gi, 'criées'],
    [/p\?+che/gi, 'pêche'],
    [/2\?+me/g, '2ème'],
    [/\?+tage/g, 'étage'],
    [/d\?+lai/gi, 'délai'],
    [/d\?+pass\?+/gi, 'dépassé'],
    [/occup\?+/gi, 'occupé'],
    [/disponibilit\?+/gi, 'disponibilité'],
    [/ \?{2} /g, ' à '],
  ];
  for (const [pattern, correct] of wordReplacements) {
    repaired = repaired.replace(pattern, correct);
  }

  return repaired;
};

module.exports = {
  async up(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();

    try {
      for (const [table, columns] of Object.entries(TEXT_COLUMNS)) {
        const [rows] = await queryInterface.sequelize.query(
          `SELECT id, ${columns.map((column) => `\`${column}\``).join(', ')} FROM \`${table}\``,
          { transaction }
        );

        for (const row of rows) {
          const changes = {};
          for (const column of columns) {
            const repaired = repairLegacyText(row[column]);
            if (repaired !== row[column]) changes[column] = repaired;
          }

          if (Object.keys(changes).length > 0) {
            await queryInterface.bulkUpdate(table, changes, { id: row.id }, { transaction });
          }
        }
      }

      const legacyAutoRejectedMotifs = {
        2: 'Formation sécurité portuaire',
        10: 'Réunion',
        11: 'Réunion',
        12: 'Réunion',
        13: 'Réunion',
        14: 'Réunion',
        15: 'Réunion',
        34: 'Formation PU',
        45: 'Conseil',
        47: 'Rencontre avec les fournisseurs',
        61: 'Formation',
        68: 'Formation audit',
        97: 'Rencontre avec les dockers',
      };

      const legacyIds = Object.keys(legacyAutoRejectedMotifs).map(Number);
      const [legacyRows] = await queryInterface.sequelize.query(
        `SELECT id, motif FROM reservations WHERE id IN (${legacyIds.join(',')})`,
        { transaction }
      );
      const currentMotifs = new Map(legacyRows.map((row) => [Number(row.id), row.motif]));

      for (const [id, motif] of Object.entries(legacyAutoRejectedMotifs)) {
        const numericId = Number(id);
        const currentMotif = currentMotifs.get(numericId);
        if (typeof currentMotif !== 'string' || !currentMotif.includes('Annulée automatiquement')) {
          continue;
        }
        await queryInterface.bulkUpdate('reservations', { motif }, { id: numericId }, { transaction });
      }

      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },

  async down() {
    // Les octets d'origine ont déjà été perdus. La sauvegarde préalable reste
    // le seul retour fidèle possible pour ces anciennes données de test.
  },
};

module.exports.repairLegacyText = repairLegacyText;
