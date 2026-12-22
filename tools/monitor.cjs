'use strict';
// Processus indépendant de l’API et de MySQL pour le Planificateur Windows.
require('dotenv').config({ path: require('node:path').resolve(__dirname, '../.env') });
const { inspect } = require('../services/watchdog');
const watch = process.argv.includes('--watch');
async function check() {
  try {
    const { state, changed } = await inspect(Number(process.env.PORT || 3000));
    if (!watch || changed) {
      if (state === 'ok') console.log(new Date().toISOString(), 'Service disponible');
      else console.error(new Date().toISOString(), state === 'unavailable'
        ? 'Service indisponible. Vérifier MySQL.' : 'API sans réponse valide.');
    }
    process.exitCode = state === 'ok' ? 0 : 1;
  } catch {
    console.error('Échec de la sonde. Vérifier le port et les droits sur le dossier data.');
    process.exitCode = 2;
  }
  if (watch) setTimeout(check, 60000);
}
void check();
