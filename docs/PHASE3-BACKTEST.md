# Phase 3 — Backtest walk-forward 2026 avec gains officiels

## Méthode

- Dataset de référence : `Tikon01/Proba-QG---V3` → `server/datasets/turfprob-courses-complet.json.gz`
  (**12 999 courses 2026**, gains officiels `realPayouts` présents sur 12 999/12 999).
- Métriques walk-forward chronologiques, gains payés aux **dividendes finaux réels**.
- Contrôle de validité : les deux moteurs sont exécutés **sur le même dataset, dans le même script**.
  Le moteur V3 reproduit bien ses résultats de référence, ce qui valide la comparaison.

## Résultats (dataset 2026 complet, gains officiels)

| Moteur / config | ROI | Net | Paris | Hit rate | Sharpe | Drawdown max |
|---|---|---|---|---|---|---|
| **V3 (référence)** | **+33,01 %** | +431,6 € | 511 | 29,16 % | 3,61 | 13,66 % |
| TurfProb défaut (minEvWin 0.08) | **−13,81 %** | −23,8 € | 71 | 19,72 % | −0,73 | 27,64 % |
| TurfProb config alignée V3 | −15,36 % | −27,8 € | 75 | 21,33 % | −0,88 | 27,44 % |

Santé du modèle (log loss vs marché) : V3 **+0,01 %** (au niveau du marché), TurfProb **−0,28 %** (légèrement moins bon que le marché).

Détail TurfProb défaut par format : Simple Gagnant n=31, hit 12,9 %, ROI −37,3 % ; Simple Placé n=22, hit 31,8 %, ROI −30,7 % ; Couplé Gagnant n=2 ; Couplé Placé n=11, ROI +70,9 % (échantillon trop petit) ; Trio n=5, ROI −42 %.

## Cause de l'écart

1. **Configuration** : seule différence = `minEvWin` (0.08 vs 0.065) et `minEvPlace` (0.06 vs 0.045). Non déterminante : l'alignement sur la config V3 ne change pas le résultat.
2. **Code** : `server/engine/exoticsKelly.ts` de TurfProb ajoute de nombreuses restrictions par rapport à V3, notamment :
   - `shrinkEdgeProb` beaucoup plus agressif (lissage vers le marché : PLAT +0.095, étranger +0.14, faible allocation +0.11, etc.) → probabilités et EV comprimés ;
   - gardes supplémentaires à la sélection des paris : max 2 tickets par cheval, conseils entraîneur négatif bloqués sauf openness ≥ 0.85, seuils DAI plus stricts (0.24–0.40 au lieu de 0.45–0.54), planchers de consensus, filtres de « dead zone » et portes strictes `focusTopModelHighHit`.

Conséquence mesurée : **71 paris au lieu de 511** sur les mêmes courses évaluées (11 833), avec un ROI négatif en 2026.

## Conclusion et décision

- **Base de référence prouvée : `Proba-QG---V3`** (moteur + dataset 2026 complet avec gains officiels).
- **Le moteur TurfProb ne doit pas être utilisé tel quel pour les alertes** : sur les données 2026 avec gains officiels, il perd de l'argent et génère peu de volume.
- Décision à valider : changer la base technique de l'application vers `Proba-QG---V3`, ou conserver TurfProb après audit/retrait des filtres restrictifs.

## Limites

- Backtest historique walk-forward : ne garantit pas les résultats futurs ; 2026 a été un régime difficile sur d'autres échantillons.
- Les ROI élevés du backtest V3 restent au-dessus du plafond professionnel réaliste (3–8 %) : à interpréter avec prudence.
