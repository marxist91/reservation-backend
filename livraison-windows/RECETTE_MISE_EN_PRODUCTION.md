# Recette et décision de mise en service · Réservation de salles PAL

La livraison concerne le réseau interne du Port Autonome de Lomé. Le rapport JSON qui accompagne le ZIP identifie le fichier testé par son SHA-256. La validation locale et le visa métier sur Windows sont deux étapes distinctes.

## 1. Contrôles du poste de préparation

Le script produit le ZIP uniquement si les contrôles suivants aboutissent. Les résultats des scénarios, les largeurs et les dates figurent dans le rapport associé. Les cases de la section 3 sont réservées aux agents du PAL.

- Lint, tests isolés de l’API et de l’interface, compilation avec `VITE_API_URL=/api`, budget de poids et suite MySQL.
- Installation hors ligne des dépendances serveur dans un répertoire temporaire, depuis les archives vérifiées du ZIP. Chargement de cette API et de cette interface compilée, en mode test avec la base MySQL locale.
- Connexion dans trois contextes Chromium distincts, accueil anonyme, contrôle des migrations, des droits serveur, de la disponibilité, des réservations et du support. Vérification des traces, de la révocation et de la déconnexion.
- 8 pages communes pour chaque profil, 5 pages supplémentaires pour le responsable et l’admin, 8 pages réservées à l’admin. Contrôle du chargement, de l’URL et du débordement horizontal à 1 440 et 375 px. Ces essais de largeur ne simulent pas le clavier tactile d’un téléphone.
- E-mails et tâches planifiées désactivés dans ce processus. Diffusions internes limitées aux comptes temporaires. Nettoyage transactionnel des données de la recette. Les compteurs automatiques de MySQL peuvent avancer.

## 2. Préparer Windows avant la bascule

- [ ] Renseigner la date, le responsable technique, les représentants des trois profils, la durée de maintenance et l’heure limite de décision.
- [ ] Comparer `Get-FileHash -Algorithm SHA256 -LiteralPath .\NOM-DU-LOT.zip` à l’empreinte remise par le poste de préparation. Suspendre si elle diffère. Décompresser dans un répertoire court et neuf, hors de la racine web. Conserver l’ancienne version et sa configuration protégée.
- [ ] Depuis le dossier extrait, vérifier le manifeste puis installer hors ligne avec Node et npm conformes au poste de recette. Vérifier la compatibilité de la version LTS retenue sur Windows.

```powershell
$ErrorActionPreference = 'Stop'
$manifest = Get-Content -Raw -LiteralPath .\MANIFESTE.json | ConvertFrom-Json
foreach ($item in $manifest.PSObject.Properties) {
    if ((Get-FileHash -LiteralPath $item.Name -Algorithm SHA256).Hash -ne $item.Value) {
        throw "Fichier incorrect : $($item.Name)"
    }
}
Set-Location .\reservation-backend
npm.cmd ci --offline --omit=dev --no-audit --no-fund --cache ..\cache-npm
if ($LASTEXITCODE -ne 0) { throw 'Installation incomplète' }
```

- [ ] Préparer le `.env` du service sur place et préserver les secrets en usage. Contrôler la cible MySQL et les origines internes. Le modèle désactive les e-mails. Conserver les répertoires de données, les photos personnalisées, les journaux et les configurations des tâches existantes.
- [ ] Suivre le [guide Windows](DEPLOIEMENT_WINDOWS_LOCAL.md) pour la sauvegarde, le contrôle de restauration et les migrations. Couper les écritures avant la sauvegarde finale. Contrôler les effectifs, les 32 migrations et les contraintes. Toute anomalie suspend la bascule.
- [ ] Servir uniquement `reservation-frontend/dist` avec IIS. Transférer `/api` vers Node avant la règle de repli de l’application React. Vérifier en HTTPS les liens directs, les cookies, les images et les fichiers versionnés. Contrôler `/api/healthcheck` et `/api/ready` depuis le réseau interne. Les deux doivent répondre 200.
- [ ] Remettre en route une seule instance de chaque tâche. Tester la sonde, le redémarrage, les sauvegardes et le SMTP interne avec des destinataires autorisés. Vérifier la file avant de réactiver les e-mails. Exécuter les essais de charge et de panne uniquement sur la plateforme de recette.

## 3. Procès-verbal sur le réseau du PAL

Prévoir trois comptes distincts, une salle affectée à un autre responsable et un département de recette. Utiliser une date autorisée et des créneaux libres. Relever les numéros de demandes et les heures. Conserver les justificatifs dans l’espace interne habilité.

| Visa | Parcours à réaliser | Résultat attendu |
|---|---|---|
| [ ] Visiteur | Ouvrir le calendrier sans compte avant et après les décisions | Seules les validations apparaissent avec le département, sans identité personnelle |
| [ ] Demandeur | Rechercher une salle, ouvrir la fiche et effectuer trois demandes pour le département | Créneaux et horaires exacts. Demandes visibles dans l’espace personnel |
| [ ] Responsable | Filtrer par salle, statut et période personnalisée. Valider la première demande hors affectation | Décision permise et visible dans les deux espaces. Accès aux statistiques, aucun accès à la gestion des comptes |
| [ ] Admin | Refuser la deuxième demande avec un motif. Vérifier le journal global et le département dans les statistiques | Le demandeur reçoit le motif. Auteur, heure et décision concordent |
| [ ] Demandeur | Annuler la troisième demande. Consulter les trois vues, puis revenir à l’accueil connecté | Une seule validation au calendrier, trois statuts dans les demandes personnelles. Retour sans nouvelle connexion |
| [ ] Responsable et admin | Vérifier les quatre statuts avant et après traitement, tester le conflit simultané sur une même salle | Vue globale, aucun chevauchement accepté. Une opération concurrente refusée est expliquée |
| [ ] Support | Signaler un problème, envoyer l’accusé, puis une réponse marquée résolue. Ouvrir la cloche du demandeur | Réponse reçue sans rechargement manuel, lien vers le bon ticket et état Résolu |
| [ ] Admin | Créer un membre, attribuer son rôle, vérifier les sessions, révoquer une seule session et consulter le journal | Seul l’admin a ces droits. Compte, heures de connexion, dernière activité et fin de session concordent |
| [ ] Trois profils | Vérifier navigation clavier, mobile réel, défilement, historique, profil, guide et notifications | Lecture et actions possibles sans blocage. Menu adapté au profil. Export conforme aux filtres et aux droits |
| [ ] Exploitation | Contrôler la santé, la dernière sauvegarde, les temps de réponse et les files après redémarrage | Disponibilité stable, tâches actives, aucune erreur persistante ni double traitement |

## 4. Décision et retour arrière

- [ ] **Autoriser** uniquement après rapprochement des données, tests réussis et visas. Consigner le SHA-256, la date, le décideur et les réserves. Conserver la supervision renforcée après ouverture.
- [ ] **Suspendre** en cas d’accès indu, perte de données, doublon, indisponibilité, migration incomplète ou sauvegarde non restaurable. Fermer les écritures et arrêter les tâches. Conserver les journaux et un état de la base pour analyse.
- [ ] **Avant reprise des écritures**, remettre l’ancienne version et sa configuration si le schéma reste compatible. Sinon, restaurer la sauvegarde contrôlée dans une base distincte conformément au guide, comparer les effectifs puis basculer la connexion après validation.
- [ ] **Après reprise des écritures**, isoler les nouvelles opérations et faire valider leur rapprochement avant tout retour à une sauvegarde antérieure. Ne jamais écraser la base active. Rejouer les contrôles de disponibilité et les parcours critiques avant réouverture.

| Lot et date | Demandeur | Responsable | Administrateur | Exploitation | Décision et réserves |
|---|---|---|---|---|---|
| À renseigner | | | | | En attente du visa PAL |
