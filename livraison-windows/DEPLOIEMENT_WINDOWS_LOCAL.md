# Référence de déploiement local sur serveur Windows

## Livraison de la version du 22 décembre 2026

Pour installer le lot, suivre la [recette et la décision de mise en service](RECETTE_MISE_EN_PRODUCTION.md). Chaque ZIP porte le début de son empreinte et est accompagné d’un rapport JSON et d’une empreinte SHA-256. Le ZIP contient les fichiers du serveur, les migrations, l’interface compilée et les archives npm de production. Vérifier le lot avant de l’extraire. Laisser le cache, le serveur et les documents hors du répertoire publié par IIS.

Les étapes de compilation, de tests automatisés et de comparaison des plans de lecture se font depuis les sources sur le poste de préparation. Le lot extrait suffit pour l’installation hors ligne du serveur. Préserver la configuration locale et les fichiers d’exploitation. Le modèle fourni suspend les envois SMTP jusqu’à validation du relais.

## Architecture retenue

L'application reste sur le réseau interne du Port autonome de Lomé. Railway, Vercel et les autres hébergeurs publics ne font pas partie de l'architecture retenue.

- Interface React compilée et servie par le serveur web interne.
- API Node.js exécutée comme service Windows avec redémarrage automatique.
- MySQL ou MariaDB local au serveur, ou sur un serveur de base interne dédié.
- Une seule adresse interne en HTTPS, par exemple `https://reservation.pal.local`.
- Accès réseau limité aux postes et sous-réseaux autorisés du PAL.

## Checklist serveur

- [ ] Réserver un nom DNS interne stable pour l'application.
- [ ] Installer un certificat HTTPS approuvé par les postes du PAL.
- [ ] Créer un compte Windows de service dédié, sans droit administrateur interactif.
- [ ] Installer une version LTS de Node.js prise en charge par le projet.
- [ ] Exécuter l'API comme service Windows avec démarrage automatique et journalisation contrôlée.
- [ ] Servir le frontend compilé avec IIS ou le serveur web interne retenu.
- [ ] Faire suivre `/api` vers le port local de l'API sans exposer directement ce port aux postes clients.
- [ ] Autoriser dans le pare-feu uniquement HTTPS depuis les réseaux internes nécessaires.

## Recette de charge sur Windows

- [ ] Livrer `services/loginPassword.js` avec le backend. Vérifier que le service Node.js peut lancer les threads de calcul. Le nombre de vérifications simultanées est compris entre un et quatre selon les processeurs disponibles. Au-delà de 64 vérifications supplémentaires en attente, l’API renvoie 503. Le plafond de connexion par IP reste en vigueur.
- [ ] Utiliser uniquement une base de **test locale** pour la recette automatisée de charge décrite dans les sources sous `reservation-backend/tests-mysql/README.md`. Vérifier la date du rapport et la confirmation du nettoyage. La correction des transactions est dans le code de l’API et ne demande aucun changement du niveau d’isolation global de MySQL.
- [ ] Depuis plusieurs postes de recette du réseau interne, vérifier la connexion, la réactivité du calendrier et les réservations simultanées en passant par le serveur web et HTTPS. Contrôler que le proxy permet à la limitation par adresse IP de distinguer les postes selon la configuration du PAL.
- [ ] Mesurer les temps sur une période représentative avec les journaux et tâches planifiées du serveur de recette. Contrôler les délais supérieurs à 10 s, les erreurs 5xx, les attentes MySQL et la mémoire du service.

## Chargement de l’interface

- [ ] Dans `reservation-frontend`, exécuter `npm run build` puis `npm run perf:check`. Le second contrôle vérifie le poids des scripts référencés dans le HTML et des trois images WebP. Les seuils internes laissent une marge pour les évolutions de la plateforme.
- [ ] Publier le contenu de `dist`. Conserver les PNG originaux de `resources/images` avec les sources. Vérifier les éventuels chemins personnalisés des salles qui pointaient vers `/images/Hub.png` ou `/images/togo.png` et les adapter en `.webp` si nécessaire.
- [ ] Ouvrir `/images/togo.webp`, `/images/togo-840.webp` et `/images/Hub.webp` sur le serveur interne. Vérifier un statut 200 avec le type `image/webp` et l’image attendue. Sur IIS, ajouter ce type MIME si la configuration existante ne le fournit pas.
- [ ] Vérifier la compression HTTP des scripts et des styles et la réutilisation des fichiers versionnés de `/assets/` à la deuxième visite. Garder la revalidation de `index.html` et des images sans empreinte. Exclure `/api/` du cache statique.
- [ ] Publier les nouveaux fichiers avant le HTML. Laisser les anciens modules accessibles le temps du basculement pour les onglets déjà ouverts. Tester le guide, la création de réservation, le graphique et un export Excel.
- [ ] Sur un poste du PAL, relever les temps à froid et à chaud pour les trois profils et vérifier le retour dans un onglet après une période d’inactivité.

## Checklist base de données

- [ ] Créer un utilisateur MySQL `reservation_app` dédié ; ne pas utiliser `root` pour l'application.
- [ ] Limiter ce compte à la base `reservation_salles` et aux permissions réellement nécessaires.
- [ ] Conserver MySQL sur `127.0.0.1` si la base tourne sur la même machine.
- [ ] Interdire l'accès MySQL depuis les postes utilisateurs.
- [ ] Définir une sauvegarde chiffrée hors du dossier de l'application.
- [ ] Tester périodiquement la restauration sur une base isolée.

## Checklist configuration et secrets

- [ ] Créer `reservation-backend/.env` directement sur le serveur à partir de `.env.production.example`.
- [ ] À la première installation, générer un `JWT_SECRET` aléatoire d'au moins 32 caractères. Le conserver au redémarrage pour préserver les sessions encore valides.
- [ ] Utiliser le compte SMTP de production déjà validé, sans inscrire son mot de passe dans Git.
- [ ] Configurer `APP_URL`, `FRONTEND_URL` et `CORS_ORIGINS` avec l'adresse HTTPS interne exacte.
- [ ] Conserver `JWT_EXPIRES_IN=8h` et `SESSION_COOKIE_MAX_AGE_MS=28800000` afin d'aligner le jeton et le cookie de session.
- [ ] Restreindre la lecture du fichier `.env` au compte de service et aux administrateurs autorisés.
- [ ] Exécuter `npm run security:secrets` avant chaque livraison.

## Continuité de service et sauvegardes

### Redémarrage et indisponibilité de MySQL

- [ ] Configurer le service Windows pour démarrer au lancement du serveur et redémarrer automatiquement après un échec. Vérifier que son gestionnaire transmet un signal d’arrêt pris en charge par Node (`SIGINT`, `SIGBREAK` sous Windows ou message IPC `shutdown`). Accorder plus de 25 secondes avant une interruption forcée.
- [ ] Surveiller séparément `GET /api/healthcheck` (processus accessible) et `GET /api/ready` (200 si disponible, 503 sinon). En cas de 503 persistant, vérifier le service MySQL, le réseau, le compte, les journaux et les migrations. L’API vérifie la base toutes les trois secondes et reprend automatiquement. Une migration manquante peut maintenir le 503. Le démarrage ne modifie plus le schéma.
- [ ] Conserver l’en-tête `Idempotency-Key` sur le proxy. Désactiver les renvois automatiques des écritures. Après une interruption de l’envoi, conserver le formulaire ouvert et réessayer à contenu identique. Après fermeture ou rechargement, consulter **Mes réservations** avant de saisir une nouvelle demande.
- [ ] Sur le serveur de recette, vérifier un démarrage avant MySQL, un redémarrage de Windows et un arrêt contrôlé avec une demande en cours. Vérifier la reprise de la tâche d’expiration, le calendrier, l’historique et les notifications internes. Vérifier la reprise des e-mails après redémarrage selon la procédure ci-dessous.

### Sauvegarde de la base

Depuis `reservation-backend`, adapter ces chemins au serveur. Utiliser le client compatible avec la version de MySQL et vérifier la cible de production. Le compte doit pouvoir exporter les tables, déclencheurs, événements et routines. Si nécessaire, utiliser un compte de sauvegarde dédié via les variables d’environnement de la tâche. Une `DATABASE_URL` de production est prioritaire et le script refuse les URL avec paramètres.

```powershell
$env:NODE_ENV = 'production'
$env:PAL_MYSQLDUMP = 'C:\Program Files\MySQL\MySQL Server 8.0\bin\mysqldump.exe'
$env:PAL_BACKUP_DIR = 'D:\Sauvegardes\ReservationPAL'
npm.cmd run backup
if ($LASTEXITCODE -ne 0) { throw "Sauvegarde en échec" }
```

L’outil exporte en transaction cohérente pour les tables InnoDB. Éviter les changements de structure pendant l’export. Il compare l’empreinte SHA-256 du flux SQL avec celle de sa relecture, vérifie les tables principales et la fin du dump avant de publier le fichier `.sql.gz`. Ignorer les fichiers `.part`. **La compression ne chiffre pas les données.**

- [ ] Utiliser un volume chiffré hors du projet, avec droits Windows réservés au compte de sauvegarde et aux administrateurs autorisés. Conserver une seconde copie chiffrée hors du serveur et l’empreinte du SQL séparément. Sauvegarder aussi les fichiers applicatifs persistants et la configuration protégée.

### Automatisation et conservation

Le cycle s’exécute indépendamment du site. Toutes les commandes ci-dessous partent du dossier `reservation-backend`. Le Planificateur Windows relance un contrôle toutes les 15 minutes. Une échéance dépassée produit un seul export de rattrapage. La prochaine échéance est calculée à partir de la réussite de l’essai. Une heure manquée ne peut pas être reconstituée.

| Variable du fichier `.env` | Valeur proposée | Effet |
|---|---:|---|
| `PAL_BACKUP_INTERVAL_HOURS` | 6 | Intervalle entre deux cycles, de 1 à 168 heures |
| `PAL_BACKUP_RETENTION_DAYS` | 30 | Conservation des archives récentes, de 1 à 3 650 jours |
| `PAL_BACKUP_MIN_COPIES` | 7 | Nombre minimal de copies automatiques à conserver une fois ce seuil atteint, de 2 à 1 000 |
| `PAL_BACKUP_MAX_HOURS` | 24 | Alerte générale d’ancienneté. Une alerte distincte se déclenche 30 minutes après l’échéance automatique |

- [ ] Faire valider la fréquence, la durée et le stockage par le PAL. Avec quatre exports quotidiens, prévoir environ 120 archives sur 30 jours, les copies manuelles, les fichiers de travail et l’espace de restauration dans MySQL.
- [ ] Renseigner `PAL_MYSQLDUMP` et `PAL_BACKUP_DIR` dans le fichier de configuration du serveur. Vérifier les chemins absolus sous le compte de tâche. Donner à ce compte les droits d’export, de création de tables temporaires dans la base et d’écriture dans le dossier des archives. Choisir un volume local chiffré. Le mode Windows S4U du script est prévu pour les ressources locales.
- [ ] Exécuter le contrôle initial puis lire le bilan de conservation. `backup:plan` liste les retraits possibles sans supprimer de fichier. `backup` reste la commande manuelle, sans rotation ni modification de l’échéance automatique.

```powershell
npm.cmd run backup:plan
if ($LASTEXITCODE -ne 0) { throw "Plan de conservation invalide" }
npm.cmd run backup:due
if ($LASTEXITCODE -ne 0) { throw "Cycle de sauvegarde incomplet" }
```

- [ ] Vérifier **Administration → Santé technique → Sauvegardes automatiques**. Contrôler la dernière réussite, le nombre de tables et de relations, le nombre de copies au dernier cycle et la prochaine échéance. Un export manuel ne masque pas un échec de restauration automatique.
- [ ] Remplacer le compte d’exemple par celui du serveur. Prévisualiser la tâche puis l’enregistrer dans une console Windows disposant des droits requis. Le [script d’installation](reservation-backend/scripts/install-backup-task.ps1) refuse de remplacer une tâche existante.

```powershell
$compte = "$env:COMPUTERNAME\svc_reservation_backup"
.\scripts\install-backup-task.ps1 -Account $compte -WhatIf
.\scripts\install-backup-task.ps1 -Account $compte
Get-ScheduledTaskInfo -TaskName 'PAL-Reservation-Sauvegarde'
```

- [ ] Confirmer l’exécution sans session ouverte et après redémarrage. Le contrôle doit retourner 0, y compris lorsqu’il est trop tôt pour exporter. Surveiller tout autre code et l’espace disque. En développement, `npm run backup:watch` lance la même boucle tant que le processus reste ouvert. Utiliser un seul mode par machine.
- [ ] En cas de verrou `<base>.backup.lock` après une interruption brutale, suspendre la tâche et vérifier le processus, son PID et l’absence d’import ou d’export actif. Mettre le verrou orphelin de côté uniquement après ces contrôles. Relancer `backup:due`. Examiner les fichiers incomplets ou sans reçu avant toute décision de nettoyage.

Après chaque export automatique, l’outil relit l’archive, importe ses données dans des tables MySQL temporaires à noms aléatoires, compare les effectifs importés et relus, vérifie les références et la présence de l’historique des migrations. Les tables disparaissent à la fermeture de la connexion. Le compte rendu `.sql.gz.json` contient notamment l’empreinte SHA-256 du SQL décompressé. Conserver une copie indépendante de l’empreinte avec les éléments de reprise.

La rotation ne vise que les fichiers automatiques de la base concernée avec un reçu d’essai réussi. Les archives manuelles, historiques, incomplètes ou sans reçu sont exclues. Avant retrait, l’outil revérifie les empreintes du minimum protégé et des copies expirées. Un échec de l’export ou du réimport empêche la rotation. Une erreur de suppression nécessite un contrôle des fichiers restants.

### Restauration contrôlée

Le format pris en charge est celui des exports tabulaires MySQL InnoDB de cette version. Les essais ont été effectués avec MySQL 8.0.44. Pour un ancien schéma, MariaDB, des vues, événements, déclencheurs ou routines, valider d’abord la compatibilité en recette. Une instruction non prise en charge peut interrompre le cycle. Utiliser uniquement les archives de confiance de la plateforme.

- [ ] Choisir une archive et récupérer l’empreinte du SQL conservée séparément à l’export. Dans une console protégée, exécuter la vérification et l’essai temporaire. L’essai utilise la connexion configurée, sans modification des tables permanentes.

```powershell
$archive = Read-Host "Chemin absolu du fichier .sql.gz"
$empreinte = Read-Host "SHA-256 du SQL conserve a l'export"
if ($empreinte -cnotmatch '^[0-9a-f]{64}$') { throw "Empreinte invalide" }
npm.cmd run backup:verify -- $archive $empreinte
if ($LASTEXITCODE -ne 0) { throw "Archive invalide" }
npm.cmd run backup:restore -- $archive $empreinte
if ($LASTEXITCODE -ne 0) { throw "Essai en echec" }
```

- [ ] Pour une reprise permanente, suspendre les écritures et les tâches de sauvegarde, conserver la base actuelle et réaliser un dernier export manuel si elle reste lisible. Évaluer les écritures postérieures à l’archive. Préparer sur le serveur MySQL visé une base **vide et distincte**, et un compte dédié limité à cette base avec les droits de création des tables, de création temporaire, d’insertion, de référence et de lecture. Le nom de base source dans la configuration doit correspondre à celui de l’archive.
- [ ] Lier les identifiants uniquement à la session de reprise. La commande exige une confirmation reprenant le nom de la cible. Elle réalise un essai temporaire dans la cible, puis refuse l’écriture durable si des tables ou vues sont déjà présentes. Elle ne bascule pas l’API et n’exécute aucune suppression de table.

```powershell
$cible = Read-Host "Nom de la nouvelle base vide"
$confirmation = Read-Host "Pour confirmer, saisir RESTAURER-$cible"
$identifiants = Get-Credential -Message "Compte MySQL dedie a la reprise"
try {
    $env:PAL_RESTORE_USER = $identifiants.UserName
    $env:PAL_RESTORE_PASSWORD = $identifiants.GetNetworkCredential().Password
    npm.cmd run backup:restore -- $archive $empreinte $cible $confirmation
    if ($LASTEXITCODE -ne 0) { throw "Import incomplet. Ne pas basculer." }
} finally {
    Remove-Item Env:PAL_RESTORE_USER, Env:PAL_RESTORE_PASSWORD -ErrorAction SilentlyContinue
}
```

- [ ] En cas d’interruption, conserver la cible partiellement remplie pour diagnostic. Les opérations DDL peuvent être validées séparément. Repartir d’une cible vide après correction.
- [ ] Comparer les effectifs, les migrations, les dernières réservations et l’historique. Tester les trois profils en recette avec les envois externes désactivés. Consigner le temps de reprise et les données récupérées. Pour une reprise autorisée, configurer explicitement la nouvelle cible de l’API et de la tâche, en tenant compte de la priorité de `DATABASE_URL`. Vérifier `/api/ready`, les sessions et le premier export. Conserver la configuration d’origine pour le retour arrière.

## Traçabilité et sessions

- [ ] Sauvegarder la base et vérifier l’archive. Prévenir les agents qu’une reconnexion sera nécessaire. Les jetons antérieurs à cette livraison n’ont pas de session enregistrée.
- [ ] Arrêter le service applicatif, appliquer les migrations selon la procédure MySQL, dont `20261222090000-session-tracking.js`, puis déployer l’API et l’interface ensemble. Vérifier la disponibilité de la table `access_sessions` avant redémarrage.
- [ ] Depuis **Administration → Traçabilité et sessions**, vérifier les profils. L’admin consulte les trois onglets. Un demandeur et un responsable ne doivent pas pouvoir accéder au menu ni à l’API `/api/admin/access`.
- [ ] Utiliser deux navigateurs avec un même compte de recette. Comparer les numéros des deux sessions, puis révoquer une seule session. Vérifier que sa prochaine requête nécessite une connexion et que l’autre navigateur reste utilisable. Pour fermer sa propre session, utiliser « Déconnexion ».
- [ ] Contrôler une validation par un responsable. Dans **Actions**, vérifier le numéro de réservation, la date, le compte et le numéro de session. Les anciennes traces sont signalées car leur attribution peut être incomplète.
- [ ] Après mise à jour, vérifier une sauvegarde et son essai de restauration. Lors d’une restauration permanente par l’outil du projet, les sessions encore ouvertes de la copie sont clôturées. En cas de retour arrière, conserver le registre et invalider les anciennes sessions avant la reprise.

### Interprétation du journal

Les heures sont celles de Lomé. Le tableau se rafraîchit toutes les 15 secondes dans l’onglet visible. Le navigateur signale les interactions toutes les 30 secondes au maximum, sans envoyer les touches ni le contenu saisi. Une requête de modification contribue aussi au relevé. Une session est active si une activité a été constatée au cours des cinq dernières minutes. Le nombre de comptes actifs déduplique les appareils.

Une fermeture d’onglet ou une coupure réseau ne fournit pas d’heure de déconnexion certaine. La dernière activité reste visible, puis l’expiration est calculée selon la durée du jeton. Un clic sur Déconnexion n’est enregistré que si le serveur et MySQL sont joignables. Les révocations prises en compte au prochain contrôle d’accès ne stoppent pas une opération déjà engagée.

La page distingue les refus d’identifiants après vérification, les déconnexions, les expirations, les révocations ciblées, les fins liées à un changement de compte et les restaurations. Un échec associé à un compte désigne le compte visé. Il ne prouve pas l’identité de la personne ayant effectué la tentative. Une alerte s’affiche à partir de cinq échecs en quinze minutes sur la plateforme. Les requêtes bloquées avant la vérification des identifiants ne sont pas comptées.

Le journal couvre les principales mutations applicatives et conserve des changements de valeurs sélectionnés. Il ne suit pas les pages lues, les visiteurs anonymes ou les opérations SQL manuelles. Pour une opération sans transaction, une panne de journalisation peut laisser une trace manquante. Vérifier les journaux techniques en cas d’incident. Les noms affichés sont ceux des fiches actuelles. Aucun département personnel n’est déduit du département organisateur. L’IP vue par l’API peut être celle d’un relais interne. Le navigateur est indicatif. Réserver les exports CSV aux administrateurs habilités et les conserver sur le réseau interne. Un export contient la page filtrée, soit au maximum 25 lignes.

## Délais de traitement et conservation

Déployer ensemble le frontend et le backend. Cette évolution utilise les colonnes existantes. Redémarrer le service après modification des variables. Les valeurs par défaut sont des propositions internes à valider avec le PAL.

| Variable | Valeur proposée | Règle |
| --- | ---: | --- |
| `BOOKING_DECISION_TARGET_HOURS` | 24 | Heures écoulées, nuits et week-ends inclus. Entier de 1 à 8 760. |
| `AUDIT_RETENTION_DAYS` | 365 | Depuis la création de la trace. |
| `SESSION_RETENTION_DAYS` | 365 | Depuis la fin de session, son expiration ou la tentative refusée. Simulation uniquement. |
| `HISTORY_RETENTION_DAYS` | 365 | Depuis la création. Garder les validations et refus nécessaires aux indicateurs. |
| `NOTIFICATION_RETENTION_DAYS` | 180 | Depuis la création. Préserver les notifications non lues. |
| `SUPPORT_RETENTION_DAYS` | 730 | Depuis la dernière modification. Examiner uniquement les tickets résolus ou fermés. |
| `DATA_RETENTION_PURGE_ENABLED` | `false` | Laisser cette valeur. L’activation bloque le démarrage. |

### Recette des indicateurs

- [ ] Ouvrir **Vue d’ensemble → Analyser les délais** avec un responsable, puis avec un administrateur. Vérifier que le profil demandeur ne dispose pas de cette vue. Les mesures couvrent toutes les salles.
- [ ] Dans **Statistiques → Délais**, choisir la période de **dépôt** à Lomé, bornes incluses. Les autres vues continuent de filtrer la date du créneau. La file actuelle couvre toutes les périodes et se met à jour toutes les minutes lorsque la vue reste ouverte.
- [ ] Vérifier qu’un groupe compte une seule fois, à la date de son premier dépôt. Une demande reste en attente tant qu’un créneau attend une décision. Ignorer les créneaux annulés et comptabiliser séparément les demandes entièrement annulées.
- [ ] Contrôler la dernière décision du groupe. Par créneau, utiliser la date de validation pour une validation ou une réservation terminée, à défaut la première trace de validation valide. Pour un refus, utiliser la première trace de refus valide. Une date antérieure au dépôt ou future est écartée. Une demande incomplètement datée reste hors des calculs de délai.
- [ ] Comparer la médiane, le 90ᵉ percentile et la proportion de décisions dans le délai sur les seules demandes mesurables. Le seuil est inclus. Changer le seuil recalcule les périodes passées. Vérifier le taux de couverture avant toute interprétation.

### Revue de conservation

- [ ] Se connecter comme administrateur et ouvrir **Paramètres → Maintenance → Simuler la conservation**. Les durées sont des entiers de 30 à 3 650 jours. Les compteurs « À examiner » et « Hors délai, protégés » couvrent uniquement les éléments strictement plus anciens que le seuil.
- [ ] Faire consigner par le PAL les durées retenues, les exceptions, le responsable de la revue et la date de validation. Définir séparément le sort des réservations, des comptes et des archives. Les sauvegardes et la file des e-mails suivent leurs propres règles.
- [ ] Garder la simulation en lecture seule. Le nettoyage manuel des réservations passées reste indépendant et irréversible. Il peut supprimer les notifications liées, même non lues, et modifier les statistiques. Avant toute suppression, valider le périmètre, les exceptions et une restauration de contrôle.

## File des e-mails de réservation

La migration `20261221170000-email-outbox.js` est obligatoire avant le redémarrage de l’API. Sans la table, `/api/ready` indique que le service est indisponible. La file est traitée dans le service Node dès que MySQL est disponible. Aucune tâche Windows supplémentaire n’est nécessaire.

- [ ] Livrer ensemble le backend et l’interface. Vérifier les droits de lecture, insertion, mise à jour et suppression du compte API sur `email_outbox`. Vérifier le droit de mise à jour du compte de reprise sur la cible vide.
- [ ] Sur une recette sans envoi, définir `EMAIL_ENABLED=false` avant le démarrage. Les nouveaux événements ne sont alors pas mis en file, les traitements existants sont suspendus et le test SMTP est désactivé. Les notifications internes restent actives. Pour tester la distribution, utiliser un relais de recette qui capture les messages localement.
- [ ] En fonctionnement normal, définir `EMAIL_ENABLED=true` et conserver les paramètres SMTP validés. En l’absence de cette variable, la file est activée. Si le transport manque, les envois restent en attente. Redémarrer le service après modification de la configuration.
- [ ] Contrôler **Administration → Santé technique → E-mails de réservation**. Le test SMTP dans les paramètres reste immédiat. Un message accepté par le relais ne vaut pas preuve de réception.
- [ ] Simuler une panne du relais de recette pendant une validation, vérifier la notification interne et le compteur des nouvelles tentatives. Redémarrer le service et rétablir le relais. Vérifier que le compteur des messages acceptés augmente et que la réservation ne change pas.

Le service vérifie la file toutes les cinq secondes et traite au maximum 20 envois par passage, un à la fois. Après une erreur, les délais sont de 1, 5, 15 puis 60 minutes. Un traitement interrompu devient récupérable après deux minutes. Au cinquième échec, la ligne attend une décision. Les lignes acceptées ou classées sont retirées après sept jours lors du nettoyage horaire. Les échecs et suspensions restent à examiner. La suppression d’une réservation ou d’un compte supprime les lignes liées.

### Reprendre un envoi après incident

Une restauration permanente avec `backup:restore` suspend les lignes récupérées en attente ou en cours. Pour une restauration manuelle hors outil, garder le service arrêté et faire isoler ces lignes par l’administrateur MySQL avant toute reprise. La remise d’un message au relais et la mise à jour de MySQL sont deux opérations distinctes. Une coupure entre les deux peut provoquer un doublon.

1. Dans `reservation-backend`, vérifier l’environnement et la base cibles. Lister les 50 premiers envois à examiner depuis une console du serveur habilitée. Aucune adresse et aucun corps de message ne figurent dans la liste.
2. Comparer l’identifiant de réservation, le type d’événement et l’heure aux journaux du relais. En cas de doute, laisser la ligne suspendue. Si la panne persiste, corriger la configuration avant de relancer.
3. Pour un seul envoi dont l’absence est confirmée, remplacer les deux occurrences de `42` par **l’identifiant de la ligne de file**. La relance réinitialise les tentatives. Si le message est déjà parti ou devenu inutile, utiliser uniquement le classement. Ces actions sont réservées aux lignes en échec ou suspendues.

```powershell
npm run mail:queue -- list
# Choisir une seule des deux commandes après contrôle
npm run mail:queue -- retry 42 RELANCER-42
npm run mail:queue -- skip 42 CLASSER-42
```

4. Actualiser Santé technique, vérifier le relais et consigner la décision dans le journal d’exploitation. Pour revenir à l’ancienne version, arrêter le service et conserver la table ainsi que les lignes à examiner.

## Supervision de la plateforme

Le menu **Administration → Santé technique** ouvre `/admin/health`. Seul un administrateur authentifié peut lire `GET /api/admin/health`. En cas de panne MySQL, la vérification du rôle reste obligatoire. L’onglet déjà ouvert affiche l’alerte et identifie le dernier relevé connu. Une nouvelle connexion doit attendre le retour de la base.

### Sonde indépendante

- [ ] Dans le répertoire `reservation-backend`, vérifier que `PORT` correspond au port réel de Node. Exécuter une fois `node tools/monitor.cjs`. La sonde interroge uniquement `http://127.0.0.1:PORT/api/ready`, avec un délai de 5 secondes et sans identifiant administrateur.
- [ ] Dans le Planificateur de tâches Windows, créer une tâche au démarrage, même sans session interactive, répétée chaque minute indéfiniment. Utiliser le chemin complet de `node.exe`, l’argument `tools/monitor.cjs` et le dossier de travail absolu du backend. Refuser les exécutions simultanées. Le mode continu `npm run monitor -- --watch` est destiné à un processus distinct maintenu ouvert. Ne pas cumuler les deux modes.
- [ ] Autoriser la tâche à écrire dans `reservation-backend/data` et l’API à lire `data/monitor.state`. Conserver ce fichier lors des mises à jour. Il contient la date du dernier contrôle et les 20 derniers changements d’état. Exclure ce dossier des fichiers publics.
- [ ] Activer l’historique de la tâche et transmettre les codes de sortie au dispositif de supervision interne. Le code 0 signifie disponible, 1 signale une indisponibilité ou une réponse invalide, 2 indique une erreur de configuration ou d’écriture. Déclencher aussi une alerte si la tâche cesse de s’exécuter. En recette, arrêter uniquement le service API puis le redémarrer et vérifier les deux événements dans le journal.
- [ ] Contrôler l’adresse HTTPS depuis un autre poste du réseau interne. La sonde locale ne détecte pas à elle seule une panne d’IIS, du DNS, du réseau des agents ou une extinction complète du serveur. Aucun SMS ni e-mail technique automatique n’est configuré.

### Lecture des alertes

| Indicateur | Valeur retenue | Action |
|---|---|---|
| Actualisation de l’onglet visible | 15 s sur le tableau, 30 s sur les autres pages de l’admin | Le bouton Actualiser force un contrôle |
| API | Au moins 3 réponses 5xx en 15 minutes | Vérifier les journaux aux minutes signalées |
| Délai de réponse | Moyenne d’au moins 1 000 ms sur au moins 10 réponses | Contrôler les attentes MySQL, le volume et les ressources |
| E-mails | Configuration manquante, nouvelle tentative, retard supérieur à 5 min, échec, suspension ou file illisible | Vérifier le relais puis appliquer la [procédure de reprise](#reprendre-un-envoi-après-incident) |
| Sonde MySQL | Échec ou dernière mesure de plus de 15 s | Vérifier la base et les migrations |
| Sonde indépendante | Dernier échec, état illisible ou relevé de plus de 3 min | Vérifier la tâche et le service. Sans premier relevé, le tableau indique son absence |
| Sauvegarde | Échéance dépassée de 30 min, dernier succès de plus de 24 h par défaut, échec ou anomalie de fichier | Vérifier l’export, son compte, le stockage et la copie de secours |

Les mesures HTTP regroupent la minute en cours et les 14 précédentes. Le délai est mesuré côté API. Les sondes, les requêtes OPTIONS et les connexions interrompues sont exclues du calcul. Le redémarrage réinitialise ces mesures et les dix derniers incidents MySQL en mémoire.

- [ ] Configurer le même `PAL_BACKUP_DIR` pour l’export et l’API. Fixer `PAL_BACKUP_MAX_HOURS` en heures entières selon la fréquence réelle, avec une marge pour la durée de l’export. Exécuter une nouvelle sauvegarde après mise à jour. Les anciennes archives sans relevé ne sont pas automatiquement déclarées vérifiées.
- [ ] Restreindre les droits du service API à la lecture du relevé `<base>-backup.json` et des attributs de l’archive. Le contrôle compare la présence, la taille et la date de modification avec le dernier export vérifié. Un dossier non accessible en écriture peut empêcher la consignation d’un échec. Surveiller aussi le code de sortie de la sauvegarde. Conserver les contrôles d’empreinte et de restauration indépendants.

## Checklist avant mise à jour

- [ ] Sauvegarder la base et vérifier que le fichier de sauvegarde est lisible.
- [ ] Noter la version actuellement installée et préparer le retour arrière.
- [ ] Exécuter lint, compilation et tests sur la version à livrer.
- [ ] Appliquer les migrations avant de démarrer la nouvelle version.
- [ ] Vérifier connexion, calendrier public, création, validation, refus, notifications et historique.
- [ ] Vérifier dans le navigateur que `pal_session` est `HttpOnly`, `Secure`, `SameSite=Strict` et qu'aucun JWT n'existe dans le stockage local.
- [ ] Vérifier les trois profils : utilisateur, responsable et administrateur.
- [ ] Contrôler les journaux après la mise en service sans y afficher de secrets ni de données personnelles inutiles.

## Mise à niveau MySQL de la version du 22 décembre 2026

- [ ] Prévoir de l’espace disque et un créneau de maintenance pour la construction des index. Arrêter le service API et les tâches planifiées qui écrivent dans la base. Conserver l’ancienne version et une sauvegarde restaurable de la base **du serveur Windows**.
- [ ] Dans `reservation-backend`, vérifier la destination configurée dans `.env`. Si `DATABASE_URL` est définie, elle est prioritaire en production. Ne pas copier le socket MAMP sur Windows.
- [ ] Utiliser un compte de migration avec les droits de modification du schéma. Vérifier que le binaire local de Sequelize CLI est installé avec les dépendances du projet.
- [ ] Dans PowerShell, consulter l’historique avant toute modification.

```powershell
.\node_modules\.bin\sequelize-cli.cmd db:migrate:status --env production
```

- [ ] Sur une base déjà peuplée, arrêter si des migrations de création de tables déjà présentes apparaissent en attente. Comparer le schéma et `SequelizeMeta` avant toute reprise. Ne pas rejouer les scripts SQL historiques ni réinitialiser les données.
- [ ] Exécuter les migrations en attente et contrôler le résultat.

```powershell
.\node_modules\.bin\sequelize-cli.cmd db:migrate --env production
if ($LASTEXITCODE -ne 0) { throw "Migration interrompue. Garder le service arrêté." }
.\node_modules\.bin\sequelize-cli.cmd db:migrate:status --env production
```

- [ ] Pour cette livraison, vérifier les 32 lignes `up`, dont `20261222090000-session-tracking.js`, `20261220150000-align-booking-integrity.js`, `20261220153000-link-support-notifications.js`, `20261221130000-optimize-calendar-queries.js` ainsi que `20261221150000-booking-requests.js` et `20261221170000-email-outbox.js`. Comparer les effectifs des comptes, salles, départements et réservations à ceux de la sauvegarde.
- [ ] La migration réutilise les index équivalents existants. Vérifier les colonnes avec `SHOW INDEX FROM reservations`, `SHOW INDEX FROM historique` et `SHOW INDEX FROM notifications`.
- [ ] Comparer les plans de lecture MySQL fournis dans les sources sous `artifacts/performance-pal/plans-mysql.sql` sur une période active et avec des identifiants présents sur le serveur. Contrôler les colonnes `key`, `rows` et `Extra`. Les estimations locales varient selon le volume.
- [ ] Vérifier que `notifications.support_ticket_id` accepte une valeur nulle et référence `support_tickets.id`. En cas de suppression du signalement, la référence est mise à null. Conserver les anciennes notifications sans déduire le numéro du signalement à partir du sujet.
- [ ] Redémarrer le service avec ses droits habituels, livrer l’interface correspondante et effectuer les contrôles des trois profils.
- [ ] Avec un demandeur et un administrateur, créer un signalement de recette et envoyer un accusé de réception. Ouvrir la nouvelle notification du demandeur et vérifier que la bonne conversation est dépliée. Une ancienne notification sans référence ouvre la liste.
- [ ] Contrôler le journal personnel, le journal des réservations de toutes les salles pour le responsable et les détails techniques réservés à l’administrateur. Vérifier que l’export CSV reprend uniquement les résultats filtrés.
- [ ] Livrer ensemble la nouvelle interface et l’API du calendrier public. Sans connexion, vérifier que seules les réservations validées apparaissent et que le département organisateur est affiché sans l’identité du demandeur. Ouvrir une fiche de salle, se connecter et vérifier le retour à cette fiche. Refaire le parcours depuis l’accueil avec la session ouverte.

La migration d’intégrité des réservations vérifie les identifiants de département en double, les champs obligatoires à compléter et les liens orphelins avant ses modifications. En cas d’erreur, examiner la colonne signalée avec le responsable des données. Les opérations de structure MySQL peuvent être validées séparément. Corriger la cause, puis relancer la commande. Si la mise à niveau doit être abandonnée, restaurer la sauvegarde et la version précédente ensemble.

**Conservation de l’historique** — La suppression physique d’une salle ou d’un compte peut entraîner la suppression de ses réservations en cascade. Utiliser la maintenance ou l’indisponibilité pour une salle et la désactivation pour un compte afin de préserver les réservations.
