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

## Journal des phases

### Phase 1 — Socle (PR #1)
- Branche `vibe/pronostics-telegram-eb84df`, baseline `npm run lint` OK.
- CI ajoutée (`.github/workflows/ci.yml`) : typecheck sur push et pull request.

### Phase 2 — Données (vérifications)
- CSV local : 4 979 courses (2013 → 2026), dont **1 023 en 2026** ; 1 019 avec ordre officiel, cotes présentes sur 1 023.
- Limite : ce CSV ne contient **pas** les gains officiels (`realPayouts` absent). Ses colonnes `legacy*` sont des simulations pré-calculées : **à ne jamais utiliser comme variables du moteur**.
- Dataset de référence pour le backtest (phase 3) : `Tikon01/Proba-QG---V3`, `server/datasets/turfprob-courses-complet.json.gz` — **12 999 courses 2026 avec gains officiels** (`realPayouts` présent sur 12 999/12 999).
- API PMU live : l'URL de base répond HTTP 420 (erreur sans route complète) ; la validation des routes de synchronisation live reste à effectuer.
- Droits/licences des données : à confirmer par l'utilisateur (action hors sandbox).

### Phase 3 — Backtest 2026 avec gains officiels (voir docs/PHASE3-BACKTEST.md)
- Référence V3 sur 12 999 courses 2026 avec dividendes réels : **ROI +33,01 %, hit 29,16 %, Sharpe 3,61, 511 paris**.
- Moteur TurfProb sur le **même dataset** : **ROI −13,81 %, 71 paris, hit 19,72 %** → perd de l'argent et peu de volume.
- Cause : config quasi identique (2 seuils EV) mais code TurfProb avec lissage marché plus fort et nombreux filtres restrictifs ajoutés dans `exoticsKelly.ts`.
- **Décision validée** : base technique = `Proba-QG---V3` (moteur + dataset 2026 complet avec gains officiels). Le développement de l'application continue sur `Tikon01/Proba-QG---V3` (PR #1) ; les alertes Telegram ne seront pas activées sur le moteur TurfProb.
