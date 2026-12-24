# Cadrage — Application de pronostics PMU avec alertes Telegram

Document de référence pour les étapes de développement. Mis à jour à chaque phase.

## Objectif

Application web personnelle d'aide à la décision pour les courses PMU (trot attelé, trot monté, galop plat, obstacle), avec :

- probabilités estimées par cheval (victoire, place, top 3) et classement expliqué ;
- notifications **Telegram** quand un pari correspond aux critères de filtre du moteur ;
- objectif de performance : ROI et taux de succès les plus élevés possible, avec fiabilité et volume suffisants ;
- **paramètres du moteur réglables par l'utilisateur**.

L'application est un outil d'aide à la décision : **aucun gain n'est garanti**, aucun pari n'est passé automatiquement.

## Principes non négociables (issus du cahier des charges)

- Aucune fuite de données temporelles : aucune caractéristique postérieure à l'instant de prédiction.
- Les probabilités sont des estimations, jamais des certitudes ; les métriques négatives sont publiées.
- Validation walk-forward chronologique, comparaison systématique aux probabilités implicites du marché.
- Aucun secret dans Git, le navigateur ou les logs ; `.env.example` sans valeurs secrètes.
- Construction par phases courtes, tests exécutés à chaque étape.

## Décisions validées

| Décision | Choix |
|---|---|
| Base technique | Réutilisation du moteur existant de ce dépôt (connecteur PMU, walk-forward, backtest) |
| Livraison | Branche `vibe/` + pull request sur ce dépôt, `main` intact |
| Alertes Telegram | Formats **Simple Gagnant, Simple Placé, Couplés** (Gagnant + Placé + Couplé Gagnant/Placé) |
| Périmètre | Usage personnel, courses françaises en priorité |

## Données disponibles

- **API PMU publique** déjà utilisée par `server/engine/pmuSync.ts` (programmes, partants, cotes, résultats) — droits et conditions d'utilisation à revérifier en phase données.
- **Historique local** : `public/assets/aistudio/turfprob-courses-complet_442ec229.csv` (2013 → 2026, dont ~1 000 courses en 2026).
- **Historique 2026 complet** : disponible dans le dépôt `Tikon01/Proba-QG---V3` (`server/datasets/turfprob-courses-complet.json.gz`, 12 999 courses), réutilisable pour le backtest de référence.
- **Statistiques de biais hippodromes** (fichier Excel fourni par l'utilisateur) : variables candidates pour le moteur (corde, numéro, hippodrome).

## Architecture cible (réutilisation)

- Moteur existant conservé et adapté : probabilités, calibration, Kelly, backtest walk-forward.
- Nouveaux modules à ajouter :
  - notifications **Telegram** (remplace ou complète l'envoi `ntfy` existant) ;
  - écran/réglages des **paramètres** du moteur (seuils EV, formats activés, openness, bankroll) ;
  - validation recentrée sur 2026 avec métriques (Brier, log loss, ROI simulé, drawdown, hit rate).

## Secrets et notifications

- Bot Telegram créé par l'utilisateur via @BotFather.
- Variables d'environnement serveur : `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` — **jamais** dans le chat, Git ou le navigateur.
- Envoi d'alertes en **mode test** avant activation.

## Phases

1. **Socle (en cours)** — branche de travail, baseline typecheck, présent document.
2. **Données** — vérification des sources et licences, import/reproductibilité de l'historique 2026, journal de synchronisation.
3. **Moteur & validation** — backtest 2026 rejoué, métriques et baselines marché, non-régression.
4. **Paramètres & interface** — réglages du moteur accessibles et documentés.
5. **Telegram** — module d'alertes SG + Placé + Couplés, mode test puis activation.
6. **Exploitation** — tâches planifiées, monitoring, rapports par discipline, documentation à jour.

## Validation de chaque étape

À la fin de chaque phase : fichiers créés/modifiés, tests exécutés et résultats, limites connues, prochaine étape.
