# Mise à jour du serveur Windows existant

**Version pal-2026.12.22** · [Télécharger le ZIP testé](./PAL-Salles-868b266da684.zip) · [Empreinte](./PAL-Salles-868b266da684.sha256) · [Résultats de recette locale](./PAL-Salles-868b266da684.json)

Ce lot réunit l’API, l’interface compilée, les 32 migrations et le cache npm de production. Il conserve le déploiement sur l’intranet du PAL. Les tests locaux ont utilisé Node 24.24.0 et npm 11.16.0. La validation sur le serveur Windows reste à faire.

## 1. Récupérer le lot sans toucher à la version en service

Depuis un poste autorisé, ouvrir le ZIP sur GitHub et choisir **Download raw file**. Si le serveur est hors ligne, transférer le ZIP par le canal interne autorisé. Ne pas confondre le lot avec le ZIP des sources proposé par le bouton **Code**.

Dans PowerShell, depuis le dossier contenant le fichier téléchargé, vérifier le SHA-256 puis extraire dans un **nouveau dossier**. Adapter le lecteur et le chemin à l’installation. Conserver le dossier en dehors du site IIS.

```powershell
$ErrorActionPreference = 'Stop'
$zip = (Resolve-Path -LiteralPath '.\PAL-Salles-868b266da684.zip').Path
$attendu = '868b266da6848dd2a938acf01deb55abc3f8eec593f1c280960f52da514c57a1'
if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $attendu) {
    throw 'Empreinte incorrecte. Arreter la mise a jour.'
}
$lot = 'D:\PAL\versions\pal-2026.12.22'
if (Test-Path -LiteralPath $lot) { throw 'Choisir un dossier neuf.' }
Expand-Archive -LiteralPath $zip -DestinationPath $lot
Set-Location -LiteralPath $lot
```

- [ ] Suivre la [section 2 de la procédure de recette](./RECETTE_MISE_EN_PRODUCTION.md) depuis le dossier extrait pour vérifier le manifeste et installer les dépendances hors ligne pendant que l’ancienne version fonctionne.
- [ ] Relever le chemin du service Node, sa commande de démarrage, ses variables, son compte, les tâches planifiées, la racine IIS, les règles de réécriture et les répertoires persistants. En conserver une copie protégée.
- [ ] Préparer le nouveau fichier `reservation-backend/.env` hors Git en repartant des valeurs du serveur. Comparer avec `.env.production.example`. Vérifier notamment `DB_USERNAME`, la base cible, le port, le secret JWT, l’URL HTTPS, les origines autorisées, les sauvegardes et le SMTP. Un secret anciennement publié doit être renouvelé. Prévoir une reconnexion des agents.
- [ ] Ne pas lancer de tests automatiques, d’initialisation ou de réinitialisation sur la base de production. Ne pas exécuter de mise à jour Git directement dans le répertoire actif.

## 2. Basculer pendant la maintenance

- [ ] Couper les écritures, arrêter l’ancien service et suspendre les tâches. Faire une sauvegarde finale de la base Windows et vérifier la restauration. Comparer les effectifs et conserver le lot précédent.
- [ ] Suivre la section **Mise à niveau MySQL** du [guide Windows](./DEPLOIEMENT_WINDOWS_LOCAL.md). Si les tables existent déjà et que leur création apparaît en attente, arrêter et rapprocher le schéma de `SequelizeMeta` avant toute migration. Ne pas réimporter les anciens fichiers SQL.
- [ ] Après contrôle des 32 migrations, faire pointer le service sur le nouveau `reservation-backend/server.js` avec son bon dossier de travail. Servir uniquement `reservation-frontend/dist` dans IIS. Préserver les règles IIS existantes, notamment le proxy `/api`, la navigation React et les fichiers personnalisés.
- [ ] Redémarrer une seule instance du service. Vérifier `/api/healthcheck`, `/api/ready`, les tâches, les journaux et le [procès-verbal des trois profils](./RECETTE_MISE_EN_PRODUCTION.md). Rouvrir après validation.
- [ ] En cas d’échec, garder la maintenance active et suivre la section **Décision et retour arrière** du procès-verbal. Si de nouvelles données ont été écrites, faire le rapprochement avant toute restauration.

## Sources pour reconstruire le lot

Utiliser la même étiquette `pal-2026.12.22` dans [reservation-backend](https://github.com/marxist91/reservation-backend/tree/pal-2026.12.22) et [reservation-frontend](https://github.com/marxist91/reservation-frontend/tree/pal-2026.12.22). Sur le poste de préparation, placer les deux dossiers côte à côte et copier le **contenu** de `livraison-windows/sources` ainsi que les deux guides Markdown de ce dossier à leur niveau parent. Suivre les [instructions de construction](../tests-mysql/README.md). La reconstruction peut produire une empreinte différente du fait des horodatages de l’archive.
