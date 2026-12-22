const {
  repairLegacyText,
} = require('../migrations/20260904130000-repair-legacy-text-encoding');

describe('réparation des anciens textes', () => {
  test('répare le mojibake récupérable', () => {
    expect(repairLegacyText('R├®servation annul├®e ├á Lom├®')).toBe(
      'Réservation annulée à Lomé'
    );
    expect(repairLegacyText('Salle Port de P├¬che, 2├¿me ├®tage')).toBe(
      'Salle Port de Pêche, 2ème étage'
    );
  });

  test('répare les formulations françaises non ambiguës', () => {
    expect(
      repairLegacyText('La r??servation a ??t?? valid??e. Cr??neau cr???? le 04/12/2025 ?? 10:12')
    ).toBe('La réservation a été validée. Créneau créé le 04/12/2025 à 10:12');
    expect(repairLegacyText('Réservation approuv??e, report pr??vu')).toBe(
      'Réservation approuvée, report prévu'
    );
    expect(repairLegacyText('Demande enregistr??e, motif non renseign??')).toBe(
      'Demande enregistrée, motif non renseigné'
    );
  });

  test('laisse intact un texte UTF-8 déjà correct', () => {
    const text = 'Réunion à Lomé — réservation validée';
    expect(repairLegacyText(text)).toBe(text);
  });
});
