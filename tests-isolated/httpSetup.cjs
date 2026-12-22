process.env.EMAIL_ENABLED = 'false';
// Supertest crée puis ferme un serveur local par requête. Ne pas réutiliser
// la connexion d’un serveur éphémère dont le port vient d’être réattribué.
require('node:http').globalAgent.keepAlive = false;
