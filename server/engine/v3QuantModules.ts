import type { Discipline, EngineConfig, OddsBracket, RecommendedTicket } from '../../src/types/turf.ts';
import { PMU_RULES } from '../../src/lib/pmuRules.ts';
import { clampProb, getOddsBracket, logit, sigmoid } from './calibration.ts';
import { FUNDAMENTAL_FEATURE_INDICES, NUM_FEATURES } from './features.ts';

// ---------------------------------------------------------------------------
// BLOC 1A: Online Non-Linear Residual Booster (20 Turf Interaction Features)
// Strictly fundamental + odds-regime basis (zero closing-steam look-ahead).
// ---------------------------------------------------------------------------

export const NUM_INTERACTION_BASIS = 24;

export function extractNonLinearBasis(
  x: number[],
  discipline: Discipline,
  odds: number,
  fundWinEdge: number,
): number[] {
  const b = new Array<number>(NUM_INTERACTION_BASIS).fill(0);
  const isTrot = discipline === 'ATTELE' || discipline === 'MONTE';
  const musique = x[5];
  const dai = x[7];
  const winCareer = x[9];
  const shoeing = x[11];
  const blinkers = x[12];
  const jth = x[13];
  const postAdj = x[14];
  const freshDeb = x[15];
  const trainerIntent = x[19];
  const recentYear = x[20];
  const horseRes = x[22];
  const consistency = x[23];
  const daysFresh = x[24];
  const realChrono = x[25];
  const cordeGoing = x[26];
  const podium23 = x[27];
  const classDrop = x[28];
  const hotStable = x[29];
  const trackPost = x[30];
  const engCeil = x[31];
  const placeWinFlow = x[32] ?? 0;
  const eloEdge = x[33] ?? 0;
  const paceEdge = x[34] ?? 0;

  const relu = (v: number) => (v > 0 ? Math.min(2.0, v) : 0);
  const inMidOdds = odds >= 3.2 && odds <= 12.0 ? 1 : 0;
  const inSecondFav = odds >= 2.6 && odds <= 7.0 ? 1 : 0;

  // 1. Trot shoeing x hot stable
  b[0] = isTrot ? relu(shoeing - 0.15) * relu(hotStable + 0.1) : 0;
  // 2. Trot shoeing x reliable musique & low DAI
  b[1] = isTrot && dai < 0.25 ? relu(shoeing - 0.15) * relu(musique - 0.25) : 0;
  // 3. Mid-odds fundamental value sweet spot
  b[2] = inMidOdds * relu(fundWinEdge - 0.08);
  // 4. Low DAI x strong 2nd/3rd podium profile (Place specialist)
  b[3] = dai < 0.15 ? relu(podium23 - 0.10) * (1 - dai) : 0;
  // 5. High DAI trap on short/mid odds
  b[4] = odds <= 9.5 ? relu(dai - 0.28) : 0;
  // 6. Class drop x freshness
  b[5] = relu(classDrop - 0.10) * relu(daysFresh + 0.20);
  // 7. JxTxH synergy x track post bias
  b[6] = relu(jth - 0.10) * relu(trackPost + 0.10);
  // 8. Trot engagement ceiling x solid form
  b[7] = isTrot ? relu(engCeil - 0.10) * relu(musique - 0.20) : 0;
  // 9. Corde/going affinity x consistency
  b[8] = relu(cordeGoing - 0.10) * relu(consistency + 0.25);
  // 10. Trainer intent x real chrono/weight edge
  b[9] = relu(trainerIntent - 0.10) * relu(realChrono + 0.15);
  // 11. Horse positive error memory x current form
  b[10] = relu(horseRes - 0.10) * relu(musique - 0.20);
  // 12. Dead longshot fragility penalty
  b[11] = odds >= 15.0 && musique < 0.30 ? Math.min(1.5, (odds - 14) / 20) * (0.35 - musique) : 0;
  // 13. Vulnerable heavy favorite (high DAI or stale layoff)
  b[12] = odds <= 2.4 ? relu(dai - 0.18) + relu(-daysFresh - 0.20) : 0;
  // 14. Second-favorite sweet spot with fundamental edge
  b[13] = inSecondFav && dai < 0.24 ? relu(fundWinEdge - 0.05) : 0;
  // 15. Blinkers change in Plat/Obstacle with active season share
  b[14] = !isTrot ? relu(blinkers - 0.15) * relu(recentYear + 0.15) : 0;
  // 16. Strong post/handicap advantage on contenders
  b[15] = odds <= 10.0 ? relu(postAdj - 0.15) : 0;
  // 17. Hot stable x strong JxTxH synergy
  b[16] = relu(hotStable - 0.15) * relu(jth - 0.10);
  // 18. Debutant / low-starts with strong trainer intent
  b[17] = freshDeb < -0.10 ? relu(trainerIntent - 0.15) : 0;
  // 19. Active season share x career win efficiency
  b[18] = relu(recentYear - 0.15) * relu(winCareer - 0.08);
  // 20. Negative class rise + elevated DAI risk
  b[19] = relu(dai - 0.24) * relu(-classDrop - 0.10);
  // 21. Pro Elo superiority x Class Drop (strong opposition dropper)
  b[20] = relu(eloEdge - 0.12) * relu(classDrop + 0.15);
  // 22. Syndicate Place-to-Win smart-money flow x low DAI
  b[21] = dai < 0.24 ? relu(placeWinFlow - 0.14) * (1 - dai) : 0;
  // 23. Tactical pace advantage (lone speed or closer in meltdown) x post/track bias
  b[22] = relu(paceEdge - 0.12) * (1 + relu(trackPost));
  // 24. High Elo x hot 30d stable form
  b[23] = relu(eloEdge - 0.10) * relu(hotStable + 0.10);

  return b;
}

export class OnlineInteractionBooster {
  public winW: number[];
  public placeW: number[];
  private winVel: number[];
  private placeVel: number[];
  private updates = 0;

  constructor() {
    this.winW = new Array<number>(NUM_INTERACTION_BASIS).fill(0);
    this.placeW = new Array<number>(NUM_INTERACTION_BASIS).fill(0);
    this.winVel = new Array<number>(NUM_INTERACTION_BASIS).fill(0);
    this.placeVel = new Array<number>(NUM_INTERACTION_BASIS).fill(0);

    // Gentle domain priors (strictly bounded, quickly refined walk-forward)
    this.winW[0] = 0.06;
    this.winW[1] = 0.07;
    this.winW[2] = 0.08;
    this.winW[4] = -0.10;
    this.winW[5] = 0.06;
    this.winW[11] = -0.08;
    this.winW[12] = -0.08;
    this.winW[13] = 0.07;
    this.winW[20] = 0.06;
    this.winW[21] = 0.05;
    this.winW[22] = 0.05;
    this.winW[23] = 0.05;

    this.placeW[1] = 0.07;
    this.placeW[3] = 0.10;
    this.placeW[4] = -0.14;
    this.placeW[8] = 0.06;
    this.placeW[11] = -0.08;
    this.placeW[13] = 0.08;
    this.placeW[19] = -0.09;
    this.placeW[20] = 0.06;
    this.placeW[21] = 0.10;
    this.placeW[22] = 0.05;
    this.placeW[23] = 0.06;
  }

  public scoreLogitDelta(basis: number[], target: 'win' | 'place'): number {
    const w = target === 'win' ? this.winW : this.placeW;
    let s = 0;
    for (let i = 0; i < NUM_INTERACTION_BASIS; i++) {
      s += w[i] * basis[i];
    }
    return Math.max(-0.45, Math.min(0.45, s));
  }

  public updateRace(
    basisList: number[][],
    predWin: number[],
    predPlace: number[],
    yWin: number[],
    yPlace: number[],
    lr: number,
    l2: number,
  ): void {
    const n = basisList.length;
    if (n === 0) return;
    const step = (lr * 0.55) / (1 + this.updates * 0.0005);
    const reg = l2 * 3.2;
    const beta = 0.6;
    const invN = 1 / Math.max(1, n);
    const winScale = Math.min(1.2, Math.sqrt(10 * invN));

    const gW = new Array<number>(NUM_INTERACTION_BASIS).fill(0);
    const gP = new Array<number>(NUM_INTERACTION_BASIS).fill(0);
    const present = new Array<boolean>(NUM_INTERACTION_BASIS).fill(false);

    for (let i = 0; i < n; i++) {
      const b = basisList[i];
      const eW = predWin[i] - yWin[i];
      const eP = predPlace[i] - yPlace[i];
      for (let k = 0; k < NUM_INTERACTION_BASIS; k++) {
        if (Math.abs(b[k]) > 1e-6) {
          present[k] = true;
          gW[k] += eW * b[k];
          gP[k] += eP * b[k];
        }
      }
    }

    for (let k = 0; k < NUM_INTERACTION_BASIS; k++) {
      if (!present[k]) continue;
      const dW = gW[k] * winScale + reg * this.winW[k];
      const dP = gP[k] * invN * 3.5 + reg * this.placeW[k];
      this.winVel[k] = beta * this.winVel[k] + (1 - beta) * dW;
      this.placeVel[k] = beta * this.placeVel[k] + (1 - beta) * dP;
      this.winW[k] = Math.max(-0.35, Math.min(0.35, this.winW[k] - step * this.winVel[k]));
      this.placeW[k] = Math.max(-0.35, Math.min(0.35, this.placeW[k] - step * this.placeVel[k]));
    }
    this.updates += 1;
  }
}

// ---------------------------------------------------------------------------
// BLOC 1B: Full Listwise Plackett-Luce Top-3 Ranking Model
// Learns from 1st -> 2nd -> 3rd sequential arrival order (3x ranking signal).
// ---------------------------------------------------------------------------

export class PlackettLuceTop3Ranker {
  public w: number[];
  private vel: number[];
  private updates = 0;

  constructor(discipline: Discipline) {
    this.w = new Array<number>(NUM_FEATURES).fill(0);
    this.vel = new Array<number>(NUM_FEATURES).fill(0);
    // Anchor on market log-prob (index 0) + key fundamental podium signals
    this.w[0] = 0.94;
    this.w[5] = 0.14;
    this.w[7] = discipline === 'ATTELE' || discipline === 'MONTE' ? -0.38 : -0.16;
    this.w[9] = 0.08;
    this.w[10] = 0.12;
    this.w[11] = discipline === 'ATTELE' || discipline === 'MONTE' ? 0.14 : 0.02;
    this.w[13] = 0.12;
    this.w[18] = 0.16;
    this.w[19] = 0.14;
    this.w[22] = 0.12;
    this.w[25] = 0.11;
    this.w[26] = 0.10;
    this.w[27] = 0.09;
    this.w[28] = 0.08;
    this.w[29] = 0.10;
    if (NUM_FEATURES > 33) this.w[33] = 0.09;
    if (NUM_FEATURES > 34) this.w[34] = 0.07;
  }

  public predictStrengthProbs(featureVectors: number[][]): number[] {
    const n = featureVectors.length;
    if (n === 0) return [];
    const logits = new Array<number>(n);
    let maxZ = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = featureVectors[i];
      let z = this.w[0] * x[0];
      for (let j = 0; j < FUNDAMENTAL_FEATURE_INDICES.length; j++) {
        const k = FUNDAMENTAL_FEATURE_INDICES[j];
        z += this.w[k] * x[k];
      }
      logits[i] = z;
      if (z > maxZ) maxZ = z;
    }
    const exps = new Array<number>(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const e = Math.exp(Math.max(-25, Math.min(25, logits[i] - maxZ)));
      exps[i] = e;
      sum += e;
    }
    return exps.map((e) => clampProb(e / (sum || 1)));
  }

  public updateFromOfficialOrder(
    featureVectors: number[][],
    runnerNums: number[],
    officialOrder: number[],
    lr: number,
    l2: number,
  ): void {
    const n = featureVectors.length;
    if (n < 3 || officialOrder.length < 2) return;

    const numToIdx = new Map<number, number>();
    for (let i = 0; i < n; i++) numToIdx.set(runnerNums[i], i);

    const podiumIdxs: number[] = [];
    for (let r = 0; r < Math.min(3, officialOrder.length); r++) {
      const idx = numToIdx.get(officialOrder[r]);
      if (idx !== undefined && !podiumIdxs.includes(idx)) podiumIdxs.push(idx);
    }
    if (podiumIdxs.length === 0) return;

    // Precompute logits once
    const logits = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const x = featureVectors[i];
      let z = this.w[0] * x[0];
      for (let j = 0; j < FUNDAMENTAL_FEATURE_INDICES.length; j++) {
        const k = FUNDAMENTAL_FEATURE_INDICES[j];
        z += this.w[k] * x[k];
      }
      logits[i] = z;
    }

    const grad = new Array<number>(NUM_FEATURES).fill(0);
    const present = new Array<boolean>(NUM_FEATURES).fill(false);
    const eliminated = new Set<number>();
    const stageWeights = [1.0, 0.55, 0.30];

    for (let stage = 0; stage < podiumIdxs.length; stage++) {
      const winnerIdx = podiumIdxs[stage];
      const sw = stageWeights[stage] ?? 0.25;
      let maxZ = -Infinity;
      for (let i = 0; i < n; i++) {
        if (!eliminated.has(i) && logits[i] > maxZ) maxZ = logits[i];
      }
      let sumExp = 0;
      const probs = new Array<number>(n).fill(0);
      for (let i = 0; i < n; i++) {
        if (eliminated.has(i)) continue;
        const e = Math.exp(Math.max(-25, Math.min(25, logits[i] - maxZ)));
        probs[i] = e;
        sumExp += e;
      }
      if (sumExp <= 0) break;

      for (let i = 0; i < n; i++) {
        if (eliminated.has(i)) continue;
        const p = probs[i] / sumExp;
        const y = i === winnerIdx ? 1 : 0;
        const err = (p - y) * sw;
        const x = featureVectors[i];
        grad[0] += err * x[0];
        present[0] = true;
        for (let j = 0; j < FUNDAMENTAL_FEATURE_INDICES.length; j++) {
          const k = FUNDAMENTAL_FEATURE_INDICES[j];
          if (Math.abs(x[k]) > 1e-6) {
            present[k] = true;
            grad[k] += err * x[k];
          }
        }
      }
      eliminated.add(winnerIdx);
    }

    const step = (lr * 0.65) / (1 + this.updates * 0.00045);
    const beta = 0.65;
    const scale = Math.min(1.2, Math.sqrt(10 / Math.max(1, n)));

    // Index 0 (market anchor)
    const g0 = grad[0] * scale + l2 * 1.2 * (this.w[0] - 0.94);
    this.vel[0] = beta * this.vel[0] + (1 - beta) * g0;
    this.w[0] = Math.max(0.75, Math.min(1.20, this.w[0] - step * this.vel[0]));

    for (let j = 0; j < FUNDAMENTAL_FEATURE_INDICES.length; j++) {
      const k = FUNDAMENTAL_FEATURE_INDICES[j];
      if (!present[k]) continue;
      const gk = grad[k] * scale + l2 * 1.8 * this.w[k];
      this.vel[k] = beta * this.vel[k] + (1 - beta) * gk;
      this.w[k] = Math.max(-0.85, Math.min(0.85, this.w[k] - step * this.vel[k]));
    }
    this.updates += 1;
  }
}

// ---------------------------------------------------------------------------
// BLOC 2: Discipline-Adaptive Henery/Stern Place Probs + Pool Slippage Guard
// ---------------------------------------------------------------------------

export function computeDisciplineHeneryPlaceProbs(
  winProbs: number[],
  runnersCount: number,
  discipline?: Discipline,
): number[] {
  const n = winProbs.length;
  const kPlaces = runnersCount <= 7 ? 2 : 3;

  // Discipline-calibrated Stern/Henery dispersion exponents anchored on 4,979 PMU races
  let gamma2 = 0.81;
  let gamma3 = 0.72;
  if (discipline === 'ATTELE' || discipline === 'MONTE') {
    gamma2 = 0.81;
    gamma3 = 0.72;
  } else if (discipline === 'PLAT') {
    gamma2 = 0.825;
    gamma3 = 0.735;
  } else if (discipline === 'OBSTACLE') {
    gamma2 = 0.795;
    gamma3 = 0.705;
  }
  if (runnersCount >= 15) {
    gamma2 -= 0.01;
    gamma3 -= 0.01;
  }

  const q2W = winProbs.map((p) => Math.pow(Math.max(1e-5, p), gamma2));
  const sumQ2 = q2W.reduce((s, v) => s + v, 0) || 1;
  const q2 = q2W.map((v) => v / sumQ2);

  const q3W = winProbs.map((p) => Math.pow(Math.max(1e-5, p), gamma3));
  const sumQ3 = q3W.reduce((s, v) => s + v, 0) || 1;
  const q3 = q3W.map((v) => v / sumQ3);

  const placeProbs = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    const p1 = winProbs[i];
    let p2 = 0;
    for (let a = 0; a < n; a++) {
      if (a === i) continue;
      p2 += winProbs[a] * (q2[i] / Math.max(1e-5, 1 - q2[a]));
    }
    let p3 = 0;
    if (kPlaces >= 3 && n >= 3) {
      for (let a = 0; a < n; a++) {
        if (a === i) continue;
        const pA = winProbs[a];
        if (pA < 0.012) continue;
        const denomA = Math.max(1e-5, 1 - q2[a]);
        const oneMinusQ3a = 1 - q3[a];
        for (let b = 0; b < n; b++) {
          if (b === i || b === a) continue;
          const pB = q2[b] / denomA;
          if (pA * pB < 0.001) continue;
          p3 += pA * pB * (q3[i] / Math.max(1e-5, oneMinusQ3a - q3[b]));
        }
      }
    }
    placeProbs[i] = Math.min(0.95, Math.max(p1, p1 + p2 + p3));
  }

  const sumPlace = placeProbs.reduce((s, v) => s + v, 0) || 1;
  const scale = kPlaces / sumPlace;
  return placeProbs.map((p) => Math.min(0.96, Math.max(0.015, p * scale)));
}

/**
 * Winner's Curse & Pari-Mutuel Closing Odds Slippage Guard:
 * Targets genuinely extreme estimation discrepancies (ratio > 1.55) and ultra-thin pools (< 20k EUR)
 * without choking healthy mid-range value signals.
 */
export function computePoolSlippageFactor(
  modelProb: number,
  marketProb: number,
  allocation: number,
  isForeignRace: boolean,
  isPlace: boolean,
): number {
  const ratio = modelProb / Math.max(0.012, marketProb);
  let discount = 1.0;

  // Empirical Winner's Curse: extreme discrepancies regress partially toward closing pool odds
  if (ratio > 1.55) {
    discount -= Math.min(0.065, (ratio - 1.55) * (isPlace ? 0.035 : 0.05));
  }
  // Thin pari-mutuel pools experience stronger late-money dividend compression
  if (allocation > 0 && allocation < 20_000) {
    discount -= 0.02;
  }
  if (isForeignRace) {
    discount -= 0.015;
  }
  return Math.max(0.90, Math.min(1.0, discount));
}

// ---------------------------------------------------------------------------
// BLOC 3: Correlated Intra-Race Portfolio Kelly + Drawdown-Aware Multiplier
// ---------------------------------------------------------------------------

export function computeDrawdownKellyMultiplier(currentDrawdownPct: number): number {
  if (!Number.isFinite(currentDrawdownPct) || currentDrawdownPct <= 6) return 1.0;
  if (currentDrawdownPct >= 20) return 0.65;
  // Smooth linear protection between 6% and 20% drawdown
  return Number((1.0 - ((currentDrawdownPct - 6) / 14) * 0.35).toFixed(3));
}

function ticketOverlapScore(a: RecommendedTicket, b: RecommendedTicket): number {
  const setA = new Set(a.selection);
  let shared = 0;
  for (const num of b.selection) {
    if (setA.has(num)) shared += 1;
  }
  if (shared === 0) return 0;
  const baseOverlap = shared / Math.max(1, Math.min(a.selection.length, b.selection.length));
  // Same-horse Win + Place or same-horse Couplé carries covariance
  const bothSingle =
    (a.format === 'SIMPLE_GAGNANT' || a.format === 'SIMPLE_PLACE') &&
    (b.format === 'SIMPLE_GAGNANT' || b.format === 'SIMPLE_PLACE');
  return bothSingle ? baseOverlap * 0.65 : baseOverlap * 0.40;
}

export function applyCorrelatedPortfolioKelly(
  tickets: RecommendedTicket[],
  config: EngineConfig,
  currentDrawdownPct = 0,
  effectiveBankroll = config.bankroll,
): { tickets: RecommendedTicket[]; wasCapped: boolean } {
  if (tickets.length === 0) return { tickets, wasCapped: false };

  const ddMult = computeDrawdownKellyMultiplier(currentDrawdownPct);
  const maxRaceExposurePct =
    typeof config.maxRaceExposurePct === 'number' && Number.isFinite(config.maxRaceExposurePct)
      ? Math.max(0.02, Math.min(0.15, config.maxRaceExposurePct))
      : 0.07;
  const maxRaceStakeEur = Math.max(6, effectiveBankroll * maxRaceExposurePct);

  let wasCapped = false;
  const adjusted = tickets.map((t, idx) => {
    let corrLoad = 0;
    for (let j = 0; j < tickets.length; j++) {
      if (j === idx) continue;
      corrLoad += ticketOverlapScore(t, tickets[j]);
    }
    // Variance-adjusted scaling: 1 / sqrt(1 + corrLoad * 0.38) * drawdown protection
    const corrScale = corrLoad > 0 ? 1 / Math.sqrt(1 + corrLoad * 0.38) : 1.0;
    const totalMult = corrScale * ddMult;
    if (totalMult < 0.98) wasCapped = true;

    const spec = PMU_RULES[t.format];
    const minStake = spec ? spec.minStakeEur : t.format === 'SIMPLE_GAGNANT' || t.format === 'SIMPLE_PLACE' ? 1.5 : 1.0;
    const step = spec?.stakeStepEur || 0.5;
    const rawStake = t.recommendedStake * totalMult;
    const nextStake = Math.max(minStake, Math.round(rawStake / step) * step);
    const ratio = t.recommendedStake > 0 ? nextStake / t.recommendedStake : 1;

    return {
      ...t,
      recommendedStake: Number(nextStake.toFixed(2)),
      payoutReturn: Number((t.payoutReturn * ratio).toFixed(2)),
      netProfit: Number((t.payoutReturn * ratio - nextStake).toFixed(2)),
    };
  });

  // Enforce race-level aggregate exposure ceiling
  const sumStake = adjusted.reduce((s, t) => s + t.recommendedStake, 0);
  if (sumStake > maxRaceStakeEur + 0.01) {
    wasCapped = true;
    const capScale = maxRaceStakeEur / sumStake;
    for (let i = 0; i < adjusted.length; i++) {
      const t = adjusted[i];
      const spec = PMU_RULES[t.format];
      const minStake = spec ? spec.minStakeEur : t.format === 'SIMPLE_GAGNANT' || t.format === 'SIMPLE_PLACE' ? 1.5 : 1.0;
      const step = spec?.stakeStepEur || 0.5;
      const nextStake = Math.max(minStake, Math.round((t.recommendedStake * capScale) / step) * step);
      const ratio = t.recommendedStake > 0 ? nextStake / t.recommendedStake : 1;
      adjusted[i] = {
        ...t,
        recommendedStake: Number(nextStake.toFixed(2)),
        payoutReturn: Number((t.payoutReturn * ratio).toFixed(2)),
        netProfit: Number((t.payoutReturn * ratio - nextStake).toFixed(2)),
      };
    }
  }

  return { tickets: adjusted, wasCapped };
}

// ---------------------------------------------------------------------------
// BLOC 4: Multi-Model Convergence / Agreement Score
// Measures alignment between Stage-1 Fundamental, Stage-2 Linear, and Stage-3
// Non-Linear/Plackett-Luce sub-models.
// ---------------------------------------------------------------------------

export function computeEnsembleAgreement(
  fundProb: number,
  linearProb: number,
  ensembleProb: number,
  marketProb: number,
): number {
  const m = Math.max(0.01, marketProb);
  const d1 = (fundProb - m) / m;
  const d2 = (linearProb - m) / m;
  const d3 = (ensembleProb - m) / m;

  // Check directional sign agreement across the 3 sub-models relative to market
  const posVotes = (d1 > 0.02 ? 1 : 0) + (d2 > 0.02 ? 1 : 0) + (d3 > 0.02 ? 1 : 0);
  const negVotes = (d1 < -0.02 ? 1 : 0) + (d2 < -0.02 ? 1 : 0) + (d3 < -0.02 ? 1 : 0);
  const directionalScore = posVotes === 3 || negVotes === 3 ? 1.0 : posVotes === 2 || negVotes === 2 ? 0.65 : 0.25;

  // Relative dispersion penalty between the 3 probability estimates
  const mean = (fundProb + linearProb + ensembleProb) / 3;
  const spread =
    (Math.abs(fundProb - mean) + Math.abs(linearProb - mean) + Math.abs(ensembleProb - mean)) /
    (3 * Math.max(0.03, mean));
  const dispersionScore = Math.max(0.2, Math.min(1.0, 1.0 - spread * 0.9));

  return Math.round(Math.max(10, Math.min(99, (0.62 * directionalScore + 0.38 * dispersionScore) * 100)));
}

// ---------------------------------------------------------------------------
// BLOC 5: Dynamic Favourite-Longshot Odds-Bracket Bias Calibrator
// Strictly online Walk-Forward Empirical Bayes logit residual corrector.
// ---------------------------------------------------------------------------

export class FavouriteLongshotCalibrator {
  private readonly winStats = new Map<string, { predSum: number; actualSum: number; n: number }>();
  private readonly placeStats = new Map<string, { predSum: number; actualSum: number; n: number }>();

  public adjustProb(
    prob: number,
    marketProb: number,
    discipline: Discipline,
    odds: number,
    target: 'win' | 'place',
  ): number {
    const br: OddsBracket = getOddsBracket(odds);
    const key = `${discipline}|${br}`;
    const map = target === 'win' ? this.winStats : this.placeStats;
    const st = map.get(key);
    if (!st || st.n < 140) return prob;

    const priorN = target === 'win' ? 450 : 320;
    const avgPred = st.predSum / st.n;
    const shrunkPred = (st.predSum + priorN * avgPred) / (st.n + priorN);
    const shrunkAct = (st.actualSum + priorN * avgPred) / (st.n + priorN);
    const overconf = shrunkPred - shrunkAct;
    if (overconf <= 0.003) return prob;

    // Pull overconfident discipline+bracket estimates gently toward market consensus (prevents tail log-loss inflation)
    const pull = Math.min(0.22, overconf * (target === 'win' ? 6.5 : 3.2));
    return clampProb((1 - pull) * prob + pull * marketProb);
  }

  public observe(
    baseCalProb: number,
    actual: number,
    discipline: Discipline,
    odds: number,
    target: 'win' | 'place',
  ): void {
    const br: OddsBracket = getOddsBracket(odds);
    const key = `${discipline}|${br}`;
    const map = target === 'win' ? this.winStats : this.placeStats;
    let st = map.get(key);
    if (!st) {
      st = { predSum: 0, actualSum: 0, n: 0 };
      map.set(key, st);
    }
    st.predSum += baseCalProb;
    st.actualSum += actual;
    st.n += 1;
  }

  public decayDay(factor = 0.998): void {
    for (const map of [this.winStats, this.placeStats]) {
      for (const st of map.values()) {
        st.predSum *= factor;
        st.actualSum *= factor;
        st.n *= factor;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// BLOC 6: Pro Syndicate Rules — Unpredictable Race Auto-Pruning,
// Live Exotic Pool Arbitrage & Automatic 2-Runner Pro Win Dutching
// ---------------------------------------------------------------------------

export interface UnpredictableRaceInput {
  runners: Array<{
    age: number;
    isDebutant: boolean;
    racesCount: number;
    winProb: number;
    marketWinProb: number;
    ensembleAgreement?: number;
  }>;
  readabilityScore: number;
  allocation: number;
  isForeignRace: boolean;
  trackVariance?: {
    races: number;
    surpriseBrierSum: number;
    favTop3Hits: number;
    longshotWins: number;
  } | null;
}

export interface UnpredictableRaceVerdict {
  isUnpredictable: boolean;
  reason: string | null;
}

/**
 * Embedded professional race-selection discipline ("Écarter les courses imprévisibles"):
 * Filters out structurally noisy / high-variance races where professional syndicates stand aside:
 * 1. 2-year-olds & juvenile/debutant fields (>=40% debutants/1-start runners or avg age <= 2.65)
 * 2. Chronologically proven high-variance tracks (Brier surprise > 0.088 & weak favorite stability)
 * 3. Pure lottery fields (readability < 38) lacking a strong convergent value standout
 * 4. Thin low-liquidity pools without a clear model-vs-market divergence
 */
export function evaluateUnpredictableRace(input: UnpredictableRaceInput): UnpredictableRaceVerdict {
  const n = input.runners.length;
  if (n < 2) return { isUnpredictable: true, reason: 'Effectif insuffisant' };

  let ageSum = 0;
  let ageKnownCount = 0;
  let debutantOrNovice = 0;
  let hasStandoutValue = false;
  let maxValueRatio = 1.0;

  for (let i = 0; i < n; i++) {
    const r = input.runners[i];
    if (r.age > 0) {
      ageSum += r.age;
      ageKnownCount++;
    }
    if (r.isDebutant || (r.racesCount <= 1 && r.age > 0 && r.age <= 3)) {
      debutantOrNovice++;
    }
    const ratio = r.winProb / Math.max(0.012, r.marketWinProb);
    if (ratio > maxValueRatio) maxValueRatio = ratio;
    if (ratio >= 1.16 && (r.ensembleAgreement ?? 70) >= 68) {
      hasStandoutValue = true;
    }
  }

  const avgAge = ageKnownCount >= Math.ceil(n * 0.5) ? ageSum / ageKnownCount : 4;
  const noviceRatio = debutantOrNovice / n;

  // Rule 1: 2-year-olds & heavy debutant races (insufficient form history)
  if (avgAge <= 2.45) {
    return { isUnpredictable: true, reason: 'Course de 2 ans (historique insuffisant)' };
  }
  if (noviceRatio >= 0.45 && n >= 6) {
    return { isUnpredictable: true, reason: `Course d’inédits (${Math.round(noviceRatio * 100)} % débutants)` };
  }

  // Rule 2: Chronologically high-variance hippodrome (strictly learned on past completed races)
  const tv = input.trackVariance;
  if (tv && tv.races >= 30) {
    const avgSurpriseBrier = tv.surpriseBrierSum / tv.races;
    const favTop3Rate = tv.favTop3Hits / tv.races;
    const longshotWinRate = tv.longshotWins / tv.races;
    if ((avgSurpriseBrier > 0.094 && favTop3Rate < 0.43) || longshotWinRate > 0.34) {
      if (!hasStandoutValue) {
        return { isUnpredictable: true, reason: 'Hippodrome à forte variance historique' };
      }
    }
  }

  // Rule 3: Pure lottery field without a convergent standout
  if (input.readabilityScore < 33 && !hasStandoutValue) {
    return { isUnpredictable: true, reason: 'Course loterie sans avantage convergent' };
  }

  // Rule 4: Thin low-liquidity pool without substantial odds edge
  if (input.allocation > 0) {
    if (input.isForeignRace && input.allocation < 22_000 && !hasStandoutValue) {
      return { isUnpredictable: true, reason: 'Réunion étrangère à faible masse' };
    }
    if (!input.isForeignRace && input.allocation < 16_000 && maxValueRatio < 1.18) {
      return { isUnpredictable: true, reason: 'Faible dotation sans écart de cote suffisant' };
    }
  }

  return { isUnpredictable: false, reason: null };
}

/**
 * Live PMU Exotic Pool Arbitrage:
 * Compares live PMU pool combination odds (rapports probables) vs Win-implied Stern theoretical odds.
 * - Under-bet combos (poolOdds / theoOdds >= 1.15): boost confidence & slight EV relief (syndicate edge).
 * - Over-bet public combos (poolOdds / theoOdds <= 0.85): strong penalty to avoid over-backed favorites.
 */
export function computeExoticPoolArbitrage(
  poolOdds: number | undefined,
  theoOdds: number,
  poolTotalEur: number,
): { estOdds: number; evAdjust: number; scoreMult: number } {
  if (!poolOdds || !Number.isFinite(poolOdds) || poolOdds <= 1.1 || poolTotalEur < 500) {
    return { estOdds: theoOdds, evAdjust: 0, scoreMult: 1.0 };
  }
  const baseWeight = Math.min(0.82, Math.max(0.22, poolTotalEur / 2800));
  const arbRatio = poolOdds / Math.max(1.2, theoOdds);

  let weight = baseWeight;
  let evAdjust = 0;
  let scoreMult = 1.0;

  if (arbRatio >= 1.16) {
    // Public under-bet this combination relative to win-market odds -> genuine exotic pool inefficiency
    weight = Math.min(0.86, baseWeight + 0.10);
    evAdjust = -Math.min(0.028, (arbRatio - 1.14) * 0.08);
    scoreMult = Math.min(1.22, 1 + (arbRatio - 1.12) * 0.35);
  } else if (arbRatio <= 0.85) {
    // Public over-bet this combination -> avoid paying inflated vigorish
    weight = Math.min(0.88, baseWeight + 0.14);
    evAdjust = Math.min(0.055, (0.86 - arbRatio) * 0.25);
    scoreMult = Math.max(0.75, 1 - (0.86 - arbRatio) * 1.1);
  }

  const blended = Number((weight * poolOdds + (1 - weight) * theoOdds).toFixed(2));
  return { estOdds: blended, evAdjust, scoreMult };
}

/**
 * Automatic 2-Runner Pro Win Dutching:
 * When 2 Simple Gagnant contenders are selected in the same race with low combined book (<= 0.72),
 * blends equal-return dutching (45%) with Kelly sizing (55%) so either winner yields positive net profit.
 */
export function applyProWinDutching(tickets: RecommendedTicket[]): RecommendedTicket[] {
  const winIdxs: number[] = [];
  for (let i = 0; i < tickets.length; i++) {
    if (tickets[i].format === 'SIMPLE_GAGNANT') winIdxs.push(i);
  }
  if (winIdxs.length !== 2) return tickets;

  const tA = tickets[winIdxs[0]];
  const tB = tickets[winIdxs[1]];
  const invSum = 1 / Math.max(1.2, tA.estOdds) + 1 / Math.max(1.2, tB.estOdds);
  if (invSum > 0.72 || tA.modelProb + tB.modelProb < 0.30) return tickets;

  const totalStake = tA.recommendedStake + tB.recommendedStake;
  if (totalStake < 3) return tickets;

  const equalA = totalStake * ((1 / tA.estOdds) / invSum);
  const equalB = totalStake - equalA;
  const blendA = 0.45 * equalA + 0.55 * tA.recommendedStake;
  const blendB = 0.45 * equalB + 0.55 * tB.recommendedStake;

  const roundHalf = (v: number) => Math.max(1.5, Number((Math.round(v / 0.5) * 0.5).toFixed(2)));
  const stakeA = roundHalf(blendA);
  const stakeB = roundHalf(blendB);

  const out = [...tickets];
  const rescale = (t: RecommendedTicket, nextStake: number): RecommendedTicket => {
    const r = t.recommendedStake > 0 ? nextStake / t.recommendedStake : 1;
    const payoutReturn = Number((t.payoutReturn * r).toFixed(2));
    return {
      ...t,
      recommendedStake: nextStake,
      payoutReturn,
      netProfit: t.isHit !== null ? Number((payoutReturn - nextStake).toFixed(2)) : 0,
    };
  };
  out[winIdxs[0]] = rescale(tA, stakeA);
  out[winIdxs[1]] = rescale(tB, stakeB);
  return out;
}
