# Recette MySQL reproductible

## Charge HTTP et réservations simultanées

Depuis `reservation-backend`, utiliser une base de **test locale migrée** avec une ligne de paramètres et au moins une heure réservable dans les 30 prochains jours. Le nom doit être confirmé explicitement. Ne jamais pointer ces tests vers le service de production.

```sh
DB_TEST_NAME=reservation_salles MYSQL_TEST_DATABASE_CONFIRMED=reservation_salles npm run test:load
```

Sur Windows, dans une console PowerShell dédiée à la recette, remplacer le nom par celui de la base de test.

```powershell
$env:DB_TEST_NAME = 'reservation_salles_test'
$env:MYSQL_TEST_DATABASE_CONFIRMED = $env:DB_TEST_NAME
npm run test:load
```

- Le script ouvre Express uniquement sur `127.0.0.1` et un port éphémère. Il réutilise les modèles, le pool de cinq connexions, les contrôles de session et les règles de réservation. Il n’envoie aucun e-mail. L’audit automatique et les tâches planifiées restent désactivés. Les notifications en base ciblent uniquement les comptes temporaires.
- Prévoir environ 80 secondes sans autre recette sur la même base. Le script crée un département, 68 salles et 20 comptes sous un nom unique commençant par « Charge ». Les données sont visibles pendant le test. Un arrêt brutal peut laisser des lignes sous cet identifiant.
- Les 20 comptes se connectent ensemble. Une consultation du calendrier est lancée pendant les connexions. Viennent ensuite les lectures par vagues de 1, 5, 10 et 20 requêtes, les créations simples, les groupes de deux créneaux et trois validations concurrentes. La phase mixte comporte 150 vagues de 20 requêtes, espacées de 400 ms après chaque vague. Les 100 dernières lectures vérifient la reprise.
- Le script vérifie les codes HTTP, relit les créneaux, les auteurs, les départements, les groupes, les historiques et les destinataires. Un conflit attendu doit renvoyer 409. Chaque appel est limité à 10 secondes. En cas d’échec, consulter la ligne `PAL ÉCHEC` et son indicateur de nettoyage.
- La réussite remplace [charge.json](../../artifacts/performance-pal/charge.json). Vérifier la date du fichier et la ligne `PAL OK`. Les percentiles et durées sont en millisecondes. `width` désigne la taille des vagues et `peak` le maximum de requêtes actives mesuré par Express, sonde du calendrier comprise. `rps` inclut les pauses. Les deux lectures de contrôle du calendrier sont hors des totaux par phase.
- Le client et le serveur partagent le processus Node.js. Cette recette courte ne détermine pas la capacité maximale du serveur sur le réseau interne.

## Interruptions et reprise

Appliquer les 31 migrations jusqu’à `20261221170000-email-outbox.js` sur la base locale de test. Comme pour la charge, confirmer son nom avec `DB_TEST_NAME` et `MYSQL_TEST_DATABASE_CONFIRMED`. Exécuter les recettes séparément.

```sh
DB_TEST_NAME=reservation_salles MYSQL_TEST_DATABASE_CONFIRMED=reservation_salles npm run test:integration -- continuity.test.js
```

- [x] L’API enfant utilise un relais réseau local. Le test coupe la liaison au démarrage et en cours de service, puis bloque les réponses sur une connexion ouverte. La sonde passe à 503 puis revient à 200. La session fonctionne à nouveau. MySQL reste en marche.
- [x] Le processus enfant est interrompu après les insertions et avant la validation de transaction. Le test redémarre une API et vérifie que la demande incomplète a disparu.
- [x] Le navigateur simulé abandonne ensuite sa requête et l’API reçoit un ordre d’arrêt contrôlé. Après redémarrage, un renvoi avec le même identifiant retrouve la demande enregistrée. Une seule réservation, un historique et une notification sont présents.
- [x] La suite `concurrent-creation.test.js` contrôle aussi les renvois concurrents et la réutilisation d’un identifiant avec un contenu différent. La recette de charge compte les reçus de création.
- [ ] Compléter sur Windows avec le gestionnaire de service, le proxy HTTPS et une restauration isolée selon le [guide de déploiement](../../DEPLOIEMENT_WINDOWS_LOCAL.md#continuité-de-service-et-sauvegardes).

## Historique des contrôles


État au 7 septembre 2026 : **30 tests sur 6 suites réussis**, y compris créations et validations HTTP concurrentes, conservation des données, demandes sur deux jours, annulation transactionnelle après panne simulée et disponibilité des salles fermées. Les suites ajoutées créent leurs propres comptes, salles et réservations puis retirent seulement ces données. Les indications de volumes dans la description initiale ci-dessous sont historiques.

- [x] Disponibilité opérationnelle : salle de recette passée successivement disponible, maintenance, indisponible puis disponible. Chaque réponse HTTP authentifiée reflète le statut MySQL et exclut les salles fermées du compte disponible. Mise à jour de la salle dédiée via le modèle, pas via le formulaire administrateur ; aucun changement de salle existante.

- [x] Description des réservations simples : perte reproduite via HTTP/MySQL puis corrigée dans `/create`. La description non vide est conservée à la suite du motif comme dans `/create-multiple`. Trois cas vérifiés (texte, chaîne vide, null), département, auteur, état en attente et historique unique conservés. Aucun changement de schéma ni récupération des anciennes descriptions déjà perdues. Suite complète MySQL 29 tests réussis, backend isolé 164 tests réussis, lint réussi ; données dédiées nettoyées et e-mails simulés.

- [x] Panne injectée après la véritable écriture des historiques MySQL, avant commit : deux réservations, deux historiques et deux notifications constatés dans la transaction. Après HTTP 500, aucune de ces lignes ne subsiste, les volumes des comptes dédiés sont inchangés et aucun appel d'e-mail supplémentaire n'a lieu. La même demande retentée sans panne donne 201 et deux réservations avec historique unique. Aucun correctif métier nécessaire ; données dédiées nettoyées. Ne simule pas un arrêt physique du serveur ni une panne réseau pendant le commit.

- [x] Recette HTTP multi-jours : deux journées consécutives et deux créneaux par jour donnent quatre réservations aux dates/heures exactes, même groupe, département, description dans le motif, auteur et historique unique par réservation. Deux journées compatibles recherchées sans modifier les paramètres. Un conflit sur le dernier créneau donne 409, conserve la réservation préexistante et ne crée aucune autre réservation, notification ou historique. Les deux tests passent sans correctif métier. E-mails simulés et données dédiées nettoyées. Cette recette vérifie le rejet avant insertion en cas de conflit, pas toutes les pannes possibles pendant une transaction.

- [x] Recette HTTP authentifiée de création multiple : deux créneaux adjacents, département dédié, description conservée dans le motif, auteur, groupe commun, heures exactes, état en attente et historique unique par créneau vérifiés dans MySQL. Une erreur 500 réelle a été reproduite puis corrigée : la déclaration locale de `Setting` et `Room` masquait les imports et provoquait une ReferenceError avant leur initialisation. E-mails simulés ; notifications limitées aux comptes de recette ; département et autres données dédiées nettoyés. Cette recette API ne constitue pas un test navigateur du parcours complet et ne couvre pas encore plusieurs jours.

Cette suite utilise Express et les modèles réels sur la base de test existante. Elle crée trois membres, une salle et cinq réservations, puis supprime uniquement leurs identifiants en fin de suite, même si une assertion échoue. Aucun clonage, aucune remise à zéro, aucun envoi d'e-mail. Une interruption brutale peut laisser des données « Recette » identifiables par leur UUID.

Les tests HTTP nécessitent le schéma actuel, y compris `20261220150000-align-booking-integrity.js`. Le test `full-migration-chain` rejoue les migrations sur des tables vides préfixées, vérifie les colonnes des modèles, puis simule quatre clés étrangères manquantes sur ces seules tables et contrôle deux passages successifs de la migration corrective. La connexion utilise `config/sequelize-cli.cjs` et `.env`, notamment le socket MAMP local.

## Exécution sur la base de test autorisée

```sh
DB_TEST_NAME=reservation_salles MYSQL_TEST_DATABASE_CONFIRMED=reservation_salles npm run test:integration
```

Sur Windows PowerShell, adapter le nom à la base de test :

```powershell
$env:DB_TEST_NAME = 'reservation_salles'
$env:MYSQL_TEST_DATABASE_CONFIRMED = 'reservation_salles'
npm run test:integration
```

Les deux valeurs doivent correspondre. Ne pas exécuter sur la production.

- `npm test` ou `npm run test:unit` : suite isolée sans MySQL, y compris contrôles HTTP avec modèles simulés.
- `npm run test:integration` : 16 contrôles sur MySQL réel, configuration explicite obligatoire. Les contrôles créent des tables temporaires préfixées, rejouent toute la chaîne de migrations, comparent les colonnes aux modèles puis suppriment ces tables. Ils ne copient aucune donnée métier. Deux contrôles utilisent des connexions distinctes et une lecture antérieure à la validation concurrente : le conflit doit rester visible après attente du verrou pour `en_attente` et `validee`, et un créneau adjacent doit rester libre. Une requête mêlant cookie valide et faux Bearer doit être refusée sans preuve CSRF, sans changer le mot de passe ni révoquer la session.
- `npm run test:legacy` : ancienne suite conservée pour remise à niveau ; son nettoyage porte sur des tables entières. Ne pas exécuter sur une base à conserver.

## Suivi

- [x] Suppression des départements (9 septembre 2026) : refus pour chacun des cinq statuts de réservation avec conservation des données ; suppression admin d’un département inutilisé et second DELETE en 404. Six scénarios supplémentaires, suite ciblée `departments-create.test.js` : 28/28 tests HTTP/MySQL réussis, lint réussi. Salle/réservations/comptes/départements dédiés nettoyés ; aucune donnée préexistante modifiée. Concurrence entre création d’une réservation et suppression du département non testée ici.

- [x] Validations et droits de modification/suppression des départements (9 septembre 2026) : six entrées invalides refusées sur POST et PUT ; PUT/DELETE interdits aux rôles responsable/utilisateur et à une session admin sans preuve CSRF. Données relues et inchangées après chaque refus. Douze tests ajoutés, 22/22 tests ciblés `departments-create.test.js` réussis ; nettoyage des données dédiées et lint réussis. Pas de réexécution de la suite MySQL complète ; suppression admin autorisée et département lié à des réservations restent à couvrir réellement.

- [x] Conflits lors de la modification de départements : nom et slug déjà pris refusés en 409, aucune modification partielle des deux départements, comparaison avant/après des données persistées. Deux tests ajoutés à `departments-create.test.js` le 9 septembre 2026 ; fixtures dédiées nettoyées.
- [x] Modification de départements : omission des champs facultatifs les conserve, null explicite efface description/slug/responsable et est relu en base. Défaut de conservation indue reproduit puis corrigé le 9 septembre 2026 ; suite ciblée `departments-create.test.js` désormais 8/8 réussie, données dédiées nettoyées. Pas de réexécution de toute la suite MySQL à cette étape.
- [x] Création de départements : six tests HTTP/MySQL ciblés dans `departments-create.test.js` réussis le 9 septembre 2026. Création 201, doublon de nom 409 sans écrasement d’aucun champ ni horodatage, conflit de slug sans insertion, droits admin et preuve CSRF. Trois comptes dédiés et départements nommés par identifiant de recette nettoyés ; aucun e-mail envoyé. Cette exécution ciblée ne constitue pas une nouvelle exécution de la suite complète.
- [x] Créations HTTP simultanées par deux sessions utilisateur réelles : chevauchement total/partiel → 201 et 409, créneaux adjacents → deux 201. Vérification du nombre de lignes, statut en attente, auteur et historique unique. Créneaux choisis selon les paramètres existants, sans les modifier ; distribution des notifications neutralisée et e-mails simulés. Comptes/salles/réservations dédiés nettoyés. Aucun correctif métier nécessaire pour ces trois scénarios (7 septembre 2026).
- [x] Trois profils avec connexion réelle par cookie.
- [x] Modification de son profil via `PUT /api/profile` pour les trois rôles : compte ciblé par la session, normalisation des noms, téléphone facultatif, relecture persistée, rôle/version de session inchangés, réponse sans mot de passe. Refus des champs administratifs et identifiants, contrôle CSRF/authentification, rollback du profil si la création d’historique échoue. Nettoyage des seuls historiques des comptes dédiés. Suite complète : 45 tests / 6 suites réussis le 8 septembre 2026 ; aucun compte réel modifié.
- [x] Calendrier public validé et consultation globale admin/responsable.
- [x] Registre réservé à l'admin, refus CSRF et révocation persistante.
- [x] Relecture courante des conflits entre deux transactions MySQL, y compris après création d'un snapshot antérieur.
- [x] Nettoyage ciblé des données de recette et fermeture de la connexion.
- [x] Reconstruction du schéma depuis un espace de tables vide uniquement par migrations.
- [x] Neutraliser l'ancienne migration hors périmètre et retirer ses tests ; conserver son nom pour la compatibilité avec l'historique appliqué.
- [x] Créer les notifications si leur table manque, avant la migration de leur index ; préserver les tables existantes.
- [x] Ajouter les créations manquantes : `historique`, `support_tickets`, `proposed_alternatives`, `recurring_meetings`.
- [x] Compléter les champs de réservation manquants dans les migrations : `rejection_reason`, `group_id`, `recurring_meeting_id`.
- [x] Vérifier la casse des noms de tables et l'alignement complet avec les modèles actifs.
- [x] Validation concurrente via deux sessions responsables réelles : une réussite et un conflit 409 pour chevauchement total/partiel, deux réussites pour créneaux adjacents ; une seule notification et deux historiques (décideur/demandeur) pour la réservation gagnante. Données dédiées nettoyées, envoi d'e-mail simulé. Suite complète : 19 tests sur 5 suites réussis le 7 septembre 2026.
- [ ] Compléter les décisions de refus et les scénarios de panne avec rollback des notifications/historiques.
- [ ] Parcours navigateur complet des cookies en HTTPS Windows.

La migration `20260903090000-complete-business-tables.js` est placée avant les réparations de texte qui utilisent ces tables. Elle est appliquée sur la base de test MAMP le 5 septembre 2026. Elle crée uniquement les objets absents ; elle ne corrige pas les éventuels écarts de types sur une table déjà existante. Son retour arrière automatique est bloqué, car ces objets pouvaient préexister. Le test dédié à la chaîne complète rejoue maintenant toutes les migrations sur des tables vides préfixées et vérifie la présence des colonnes attendues ; il ne constitue pas une comparaison exhaustive des types, index et contraintes avec une installation existante.

## Livraison et recette des trois profils

Utiliser une copie de travail des **sources** avec Node 24, npm, les dépendances de développement installées dans les deux projets, Playwright et Chromium disponibles localement. Depuis le dossier racine, préparer un cache npm dédié contenant les archives de production du verrou du backend. Le répertoire de préparation du cache doit être neuf et distinct des sources. Sur un poste de préparation autorisé à récupérer les dépendances, exécuter par exemple les commandes suivantes.

```powershell
$stage = Join-Path $env:TEMP ("pal-cache-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $stage | Out-Null
Copy-Item .\reservation-backend\package.json, .\reservation-backend\package-lock.json -Destination $stage
Push-Location $stage
try {
    npm.cmd ci --omit=dev --no-audit --no-fund --cache .\cache
    if ($LASTEXITCODE -ne 0) { throw 'Cache npm incomplet' }
} finally { Pop-Location }
```

Sur le poste de test, vérifier le fichier local `reservation-backend/.env`, le serveur MySQL sur la boucle locale et les identifiants de test. Confirmer le nom réel de la base **de test**. Le port local 41876 doit être libre. Cette recette crée puis retire des comptes et écrit dans la base. La lancer sans autre recette sur la même base. Les noms d’exemple sont à adapter. Ne jamais lancer cette procédure sur la production.

```powershell
$env:DB_TEST_NAME = 'reservation_salles_test'
$env:MYSQL_TEST_DATABASE_CONFIRMED = $env:DB_TEST_NAME
# Définir PAL_PLAYWRIGHT si le module n’est pas installé dans le projet.
# Définir PAL_CHROMIUM si le navigateur est installé hors du cache de Playwright.
.\prepare-production.ps1 -CacheNpm (Join-Path $stage 'cache')
```

La commande équivalente depuis les sources sur macOS ou Linux est `node scripts/prepare-production.cjs /chemin/du/cache` avec les mêmes variables d’environnement. Le script filtre les archives selon les empreintes du verrou, puis teste leur installation hors ligne dans un dossier temporaire avec les seuls fichiers de livraison. Le rapport et le ZIP sont produits dans `artifacts/livraison-pal` après succès. Vérifier le code de sortie et le nom indiqué à la fin de la commande, car les lots antérieurs restent disponibles.

Pour rejouer uniquement les parcours après compilation du frontend avec `VITE_API_URL=/api`, lancer `npm run test:recette` depuis `reservation-backend`. Les parcours utilisent des contextes Chromium distincts avec les droits réels, un département, une salle et trois comptes temporaires. Une erreur interrompt la recette. Le bloc de nettoyage s’exécute également en cas d’échec ordinaire. Si le processus a été tué, contrôler les éventuelles données de recette restantes avant de recommencer.
