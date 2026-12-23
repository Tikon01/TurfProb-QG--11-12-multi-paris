import type {
  BetFormat,
  Discipline,
  EngineConfig,
  OddsBracket,
  PmuPool,
  RecommendedTicket,
  RunnerPrediction,
} from '../../src/types/turf.ts';
import {
  checkPmuTicketHit,
  ENGINE_PMU_FORMATS,
  estimatePmuCouplePlaceOdds,
  estimatePmuDeuxSurQuatreOdds,
  PMU_RULES,
  unorderedTopKProb,
  validatePmuBet,
  type PmuRuleSpec,
} from '../../src/lib/pmuRules.ts';
import type { LivePoolCombis, RawRaceRealPayouts } from './csvLoader.ts';
import { getOddsBracket } from './calibration.ts';
import {
  applyCorrelatedPortfolioKelly,
  applyProWinDutching,
  computeExoticPoolArbitrage,
  computePoolSlippageFactor,
  evaluateUnpredictableRace,
} from './v3QuantModules.ts';

export class DailyRiskGuard {
  private readonly meetingTrainerCount = new Map<string, number>();
  private readonly meetingJockeyCount = new Map<string, number>();
  private consecutiveLosses = 0;

  private normKey(reunionNum: number, name: string): string | null {
    const clean = (name || '').trim().toUpperCase();
    if (!clean || clean === 'N/A' || clean === 'INCONNU' || clean.length < 3) return null;
    return `${reunionNum}|${clean}`;
  }

  public getStakeMultiplier(reunionNum: number | undefined, trainers: string[], jockeys: string[]): number {
    let mult = 1.0;
    if (typeof reunionNum === 'number' && reunionNum > 0) {
      let maxPrior = 0;
      for (const t of trainers) {
        const k = this.normKey(reunionNum, t);
        if (k) maxPrior = Math.max(maxPrior, this.meetingTrainerCount.get(k) ?? 0);
      }
      for (const j of jockeys) {
        const k = this.normKey(reunionNum, j);
        if (k) maxPrior = Math.max(maxPrior, this.meetingJockeyCount.get(k) ?? 0);
      }
      if (maxPrior === 1) mult *= 0.80;
      else if (maxPrior === 2) mult *= 0.58;
      else if (maxPrior >= 3) mult *= 0.40;
    }
    if (this.consecutiveLosses >= 4) mult *= 0.62;
    else if (this.consecutiveLosses === 3) mult *= 0.78;
    return Math.max(0.35, mult);
  }

  public recordTicket(
    reunionNum: number | undefined,
    trainers: string[],
    jockeys: string[],
    isHit: boolean | null,
  ): void {
    if (typeof reunionNum === 'number' && reunionNum > 0) {
      const seenT = new Set<string>();
      for (const t of trainers) {
        const k = this.normKey(reunionNum, t);
        if (k && !seenT.has(k)) {
          seenT.add(k);
          this.meetingTrainerCount.set(k, (this.meetingTrainerCount.get(k) ?? 0) + 1);
        }
      }
      const seenJ = new Set<string>();
      for (const j of jockeys) {
        const k = this.normKey(reunionNum, j);
        if (k && !seenJ.has(k)) {
          seenJ.add(k);
          this.meetingJockeyCount.set(k, (this.meetingJockeyCount.get(k) ?? 0) + 1);
        }
      }
    }
    if (isHit === true) {
      this.consecutiveLosses = 0;
    } else if (isHit === false) {
      this.consecutiveLosses++;
    }
  }
}

export interface TicketPoolContext {
  livePoolCombis?: LivePoolCombis;
  realPayouts?: RawRaceRealPayouts;
  country?: string;
  allocation?: number;
  reunionNum?: number;
  dailyRiskGuard?: DailyRiskGuard;
  currentDrawdownPct?: number;
  effectiveBankroll?: number;
  trackVariance?: {
    races: number;
    surpriseBrierSum: number;
    favTop3Hits: number;
    longshotWins: number;
  } | null;
  onPortfolioKellyCapped?: () => void;
  onUnpredictableFiltered?: () => void;
}

export type FormatSpec = PmuRuleSpec;

export const FORMAT_SPECS: Record<BetFormat, FormatSpec> = PMU_RULES;

export const ALL_FORMATS: BetFormat[] = ENGINE_PMU_FORMATS;

interface RoiPocketStat {
  stake: number;
  ret: number;
  count: number;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * Math.max(0, Math.min(1, t));
}

function getOpennessRatio(config: EngineConfig): number {
  const raw = typeof config.recommendationOpenness === 'number' && Number.isFinite(config.recommendationOpenness)
    ? config.recommendationOpenness
    : 50;
  return Math.max(0, Math.min(100, raw)) / 100;
}

export function getStakeScaleMultiplier(config: EngineConfig): number {
  const raw =
    typeof config.stakeScalePct === 'number' && Number.isFinite(config.stakeScalePct)
      ? config.stakeScalePct
      : 100;
  return Math.max(0, Math.min(300, raw)) / 100;
}

export class AdaptiveBettingPolicy {
  private readonly discFormat = new Map<string, RoiPocketStat>();
  private readonly discBracketFormat = new Map<string, RoiPocketStat>();
  private readonly bracketFormat = new Map<string, RoiPocketStat>();

  private addStat(map: Map<string, RoiPocketStat>, key: string, stake: number, ret: number): void {
    let cur = map.get(key);
    if (!cur) {
      cur = { stake: 0, ret: 0, count: 0 };
      map.set(key, cur);
    }
    cur.stake += stake;
    cur.ret += ret;
    cur.count += 1;
  }

  public clone(): AdaptiveBettingPolicy {
    const copy = new AdaptiveBettingPolicy();
    for (const [k, v] of this.discFormat.entries()) copy.discFormat.set(k, { ...v });
    for (const [k, v] of this.discBracketFormat.entries()) copy.discBracketFormat.set(k, { ...v });
    for (const [k, v] of this.bracketFormat.entries()) copy.bracketFormat.set(k, { ...v });
    return copy;
  }

  public decayDay(factor = 0.996): void {
    for (const map of [this.discFormat, this.discBracketFormat, this.bracketFormat]) {
      for (const v of map.values()) {
        v.stake *= factor;
        v.ret *= factor;
      }
    }
  }

  public observeTicket(
    discipline: Discipline,
    format: BetFormat,
    odds: number | null,
    stake: number,
    payoutReturn: number,
  ): void {
    if (stake <= 0) return;
    this.addStat(this.discFormat, `${discipline}|${format}`, stake, payoutReturn);
    if (odds !== null && Number.isFinite(odds) && (format === 'SIMPLE_GAGNANT' || format === 'SIMPLE_PLACE')) {
      const br = getOddsBracket(odds);
      this.addStat(this.discBracketFormat, `${discipline}|${br}|${format}`, stake, payoutReturn);
      this.addStat(this.bracketFormat, `${br}|${format}`, stake, payoutReturn);
    }
  }

  private posteriorRoi(stat: RoiPocketStat | undefined, priorStake: number): number {
    if (!stat || stat.stake < 40) return 0;
    return (stat.ret - stat.stake) / (stat.stake + priorStake);
  }

  public getAdjustment(
    discipline: Discipline,
    format: BetFormat,
    odds: number | null,
    openness = 0.5,
  ): { evPenalty: number; stakeScale: number; posteriorRoi: number } {
    const dfRoi = this.posteriorRoi(this.discFormat.get(`${discipline}|${format}`), 420);
    let dbfRoi = 0;
    let bfRoi = 0;
    if (odds !== null && Number.isFinite(odds) && (format === 'SIMPLE_GAGNANT' || format === 'SIMPLE_PLACE')) {
      const br: OddsBracket = getOddsBracket(odds);
      dbfRoi = this.posteriorRoi(this.discBracketFormat.get(`${discipline}|${br}|${format}`), 280);
      bfRoi = this.posteriorRoi(this.bracketFormat.get(`${br}|${format}`), 500);
    }

    const worstRoi = Math.min(dfRoi, dbfRoi, bfRoi * 0.85);
    if (worstRoi >= -0.005) {
      return { evPenalty: 0, stakeScale: 1, posteriorRoi: worstRoi };
    }
    const evPenalty = Math.min(0.22, -worstRoi * 1.55) * (1 - 0.82 * openness);
    const freezeCutoff = -0.048 - 0.11 * openness;
    const minScaleFloor = openness >= 0.25 ? openness * 0.50 : 0;
    const rawScale = 1 + worstRoi * (7.5 - 3.6 * openness);
    const stakeScale =
      worstRoi <= freezeCutoff
        ? minScaleFloor
        : Math.max(minScaleFloor, Math.min(1, rawScale));
    return { evPenalty, stakeScale, posteriorRoi: worstRoi };
  }
}

export function computeMarketPlaceProbs(marketWinProbs: number[], runnersCount: number): number[] {
  const n = marketWinProbs.length;
  const kPlaces = runnersCount <= 7 ? 2 : 3;
  // Calibrated Stern exponents on 4,979 PMU races: trims <3.0 Place bias without under-estimating 6-12 Place probs
  const gamma2 = 0.81;
  const gamma3 = 0.72;

  const q2Weights = marketWinProbs.map((p) => Math.pow(Math.max(1e-5, p), gamma2));
  const sumQ2 = q2Weights.reduce((s, v) => s + v, 0) || 1;
  const q2 = q2Weights.map((v) => v / sumQ2);

  const q3Weights = marketWinProbs.map((p) => Math.pow(Math.max(1e-5, p), gamma3));
  const sumQ3 = q3Weights.reduce((s, v) => s + v, 0) || 1;
  const q3 = q3Weights.map((v) => v / sumQ3);

  const placeProbs = new Array<number>(n).fill(0);

  for (let i = 0; i < n; i++) {
    const p1 = marketWinProbs[i];
    let p2 = 0;
    for (let a = 0; a < n; a++) {
      if (a === i) continue;
      const denomA = Math.max(1e-5, 1 - q2[a]);
      p2 += marketWinProbs[a] * (q2[i] / denomA);
    }

    let p3 = 0;
    if (kPlaces >= 3 && n >= 3) {
      for (let a = 0; a < n; a++) {
        if (a === i) continue;
        const pA = marketWinProbs[a];
        if (pA < 0.008) continue;
        const denomA = Math.max(1e-5, 1 - q2[a]);
        for (let b = 0; b < n; b++) {
          if (b === i || b === a) continue;
          const pBGivenA = q2[b] / denomA;
          if (pA * pBGivenA < 0.0005) continue;
          const denomAB = Math.max(1e-5, 1 - q3[a] - q3[b]);
          p3 += pA * pBGivenA * (q3[i] / denomAB);
        }
      }
    }

    placeProbs[i] = Math.min(0.95, Math.max(p1, p1 + p2 + p3));
  }

  const sumPlace = placeProbs.reduce((s, v) => s + v, 0) || 1;
  const scale = kPlaces / sumPlace;
  return placeProbs.map((p) => Math.min(0.96, Math.max(0.015, p * scale)));
}

export function estimatePmuPlaceOdds(
  marketPlaceProb: number,
  currentWinOdds: number,
  runnersCount: number,
  topFavPlaceProb = 0,
): number {
  const takeout = FORMAT_SPECS.SIMPLE_PLACE.takeoutRate;
  const rawPlaceOdds = (1 - takeout) / Math.max(0.02, marketPlaceProb);
  const divisor = runnersCount <= 7 ? 2.15 : 2.95;
  const empiricalAnchor = 1 + (Math.max(1.1, currentWinOdds) - 1) / divisor;
  // Realistic PMU Place pari-mutuel compression:
  // preserves true co-favorite Place dividends (3-12) while enforcing steep longshot pool-sharing cap (12+)
  const rawBlended = 0.70 * rawPlaceOdds + 0.30 * empiricalAnchor;
  const rawProfit = Math.max(0.10, rawBlended - 1);
  // Conditional favorite-induced pool dilution: ONLY when a crushing favorite (< 2.2, placeProb >= 76%) eats
  // half the Place pool do non-favorite Place dividends shrink sharply when that favorite hits the podium.
  const isNonFavUnderHeavyFav = topFavPlaceProb >= 0.76 && marketPlaceProb < topFavPlaceProb - 0.12;
  const favCompression = isNonFavUnderHeavyFav
    ? 1 - Math.min(0.18, (topFavPlaceProb - 0.74) * 0.90)
    : 1.0;
  const pariMutuelOdds = 1 + 0.94 * Math.pow(rawProfit, 0.80) * favCompression;
  const maxCap = Math.max(1.3, 1 + (currentWinOdds - 1) * 0.38);
  return Number(Math.min(Math.max(1.10, pariMutuelOdds), maxCap).toFixed(2));
}

function sortedNumKey(nums: number[]): string {
  return [...nums].sort((a, b) => a - b).join('-');
}

export function resolveRealPayoutReturn(
  format: BetFormat,
  selection: number[],
  stake: number,
  officialOrder: number[],
  runnersCount: number,
  realPayouts?: RawRaceRealPayouts,
): number | null {
  if (!realPayouts || officialOrder.length === 0 || stake <= 0) return null;
  const spec = FORMAT_SPECS[format];
  if (!spec) return null;

  if (format === 'SIMPLE_GAGNANT') {
    const mult = realPayouts.simpleGagnant?.[String(selection[0])];
    return mult && mult >= 1 ? Number((stake * mult).toFixed(2)) : null;
  }
  if (format === 'SIMPLE_PLACE') {
    const mult = realPayouts.simplePlace?.[String(selection[0])];
    return mult && mult >= 1 ? Number((stake * mult).toFixed(2)) : null;
  }

  const combis =
    format === 'MULTI'
      ? 1
      : format === 'COUPLE_ORDRE' || format === 'TRIO_ORDRE'
        ? 1
        : selection.length <= spec.selectionSize
          ? 1
          : (() => {
              let r = 1;
              for (let i = 1; i <= spec.selectionSize; i++) {
                r = (r * (selection.length - spec.selectionSize + i)) / i;
              }
              return Math.max(1, Math.round(r));
            })();
  const unitStake = stake / Math.max(1, combis);

  if (format === 'COUPLE_GAGNANT') {
    const mult = realPayouts.coupleGagnant?.[sortedNumKey(officialOrder.slice(0, 2))];
    return mult && mult >= 1 ? Number((unitStake * mult).toFixed(2)) : null;
  }
  if (format === 'COUPLE_ORDRE') {
    const mult = realPayouts.coupleOrdre?.[officialOrder.slice(0, 2).join('-')];
    return mult && mult >= 1 ? Number((unitStake * mult).toFixed(2)) : null;
  }
  if (format === 'COUPLE_PLACE' && realPayouts.couplePlace) {
    const top3 = officialOrder.slice(0, 3);
    const hitInSel = top3.filter((n) => selection.includes(n));
    if (hitInSel.length < 2) return null;
    let total = 0;
    let foundAll = true;
    for (let a = 0; a < hitInSel.length; a++) {
      for (let b = a + 1; b < hitInSel.length; b++) {
        const mult = realPayouts.couplePlace[sortedNumKey([hitInSel[a], hitInSel[b]])];
        if (!mult || mult < 1) foundAll = false;
        else total += unitStake * mult;
      }
    }
    return foundAll && total > 0 ? Number(total.toFixed(2)) : null;
  }
  if (format === 'DEUX_SUR_QUATRE' && realPayouts.deuxSurQuatre && realPayouts.deuxSurQuatre >= 1) {
    const top4 = officialOrder.slice(0, 4);
    const k = top4.filter((n) => selection.includes(n)).length;
    if (k < 2) return null;
    const winningPairs = (k * (k - 1)) / 2;
    return Number((winningPairs * unitStake * realPayouts.deuxSurQuatre).toFixed(2));
  }
  if (format === 'TRIO') {
    const mult = realPayouts.trio?.[sortedNumKey(officialOrder.slice(0, 3))];
    return mult && mult >= 1 ? Number((unitStake * mult).toFixed(2)) : null;
  }
  if (format === 'TRIO_ORDRE') {
    const mult = realPayouts.trioOrdre?.[officialOrder.slice(0, 3).join('-')];
    return mult && mult >= 1 ? Number((unitStake * mult).toFixed(2)) : null;
  }
  if (format === 'MULTI') {
    const mult = realPayouts.multi?.[String(selection.length)];
    return mult && mult >= 1 ? Number((stake * mult).toFixed(2)) : null;
  }
  if (format === 'PICK5' && realPayouts.pick5 && realPayouts.pick5 >= 1) {
    const top5 = officialOrder.slice(0, 5);
    const exactAll = top5.length === 5 && top5.every((n, idx) => selection[idx] === n);
    if (!exactAll) return Number((unitStake * realPayouts.pick5).toFixed(2));
  }
  if (format === 'QUINTE' && realPayouts.quinteDesordre && realPayouts.quinteDesordre >= 1) {
    const top5 = officialOrder.slice(0, 5);
    const all5 = top5.length === 5 && top5.every((n) => selection.includes(n));
    const exactAll = all5 && top5.every((n, idx) => selection[idx] === n);
    if (all5 && !exactAll) {
      return Number((unitStake * realPayouts.quinteDesordre).toFixed(2));
    }
  }
  void runnersCount;
  return null;
}

/**
 * Computes a mathematically grounded high-probability certainty multiplier
 * using each bet's single-ticket Sharpe ratio z = EV / (Odds * sqrt(p*(1-p))).
 * Low-probability bets (p <= 32%) stay at 1.00x to control tail drawdown;
 * high-probability EV+ bets scale smoothly up to ~2.8x base fractional Kelly
 * while remaining strictly below 65% of Full Kelly (sub-Kelly ruin protection).
 */
export function computeHighProbCertaintyBoost(
  modelProb: number,
  estOdds: number,
  ev: number,
  readabilityScore = 55,
  consensusScore = 55,
): { kellyMult: number; capMult: number; betSharpe: number } {
  const p = Math.max(0.001, Math.min(0.98, modelProb));
  if (ev <= 0.02 || p <= 0.32 || estOdds <= 1.05) {
    return { kellyMult: 1, capMult: 1, betSharpe: 0 };
  }

  // Return std-dev per 1€ staked for a Bernoulli outcome paying estOdds with prob p
  const sigma = Math.max(0.25, estOdds * Math.sqrt(p * (1 - p)));
  const betSharpe = ev / sigma;

  // Smooth ramp above 32% hit probability (0 at 32%, 0.50 at 53.5%, 1.0 at >=75%)
  const pNorm = Math.max(0, Math.min(1, (p - 0.32) / 0.43));
  // Guard short-priced favorite Place zone (estOdds < 1.85): require stronger risk-adjusted edge before heavy boost
  const minSharpeBase = estOdds < 1.85 ? 0.075 : 0.035;
  const edgeQuality = Math.max(0, Math.min(1, (betSharpe - minSharpeBase) / 0.20));

  // Race readability & multi-signal consensus adjustment (bounded [0.84, 1.16])
  const readMod = readabilityScore >= 60 ? 1.10 : readabilityScore >= 48 ? 1.0 : 0.86;
  const consMod = consensusScore >= 60 ? 1.06 : consensusScore >= 48 ? 1.0 : 0.94;
  const ctxFactor = Math.max(0.84, Math.min(1.16, readMod * consMod));

  // Progressive convex curve: rewards very high probability + strong risk-adjusted edge
  const probCurve = pNorm * (0.65 + 0.35 * pNorm);
  const favDamp = estOdds < 1.85 && edgeQuality < 0.35 ? 0.55 : 1.0;
  const kellyMult = Number((1 + probCurve * (0.55 + 1.25 * edgeQuality) * ctxFactor * favDamp).toFixed(3));
  const capMult = Number((1 + probCurve * (0.45 + 1.10 * edgeQuality) * ctxFactor * favDamp).toFixed(3));
  return { kellyMult, capMult, betSharpe: Number(betSharpe.toFixed(4)) };
}

export function computeFractionalKellyStake(
  modelProb: number,
  estOdds: number,
  format: BetFormat,
  config: EngineConfig,
  stakeScale = 1,
  readabilityScore = 55,
  consensusScore = 55,
  effectiveBankroll = config.bankroll,
): { ev: number; kellyRaw: number; stake: number; varianceCap: number } {
  const spec = FORMAT_SPECS[format];
  const ev = modelProb * estOdds - 1;
  const kellyRaw = estOdds > 1.02 ? ev / (estOdds - 1) : 0;
  const userScale = getStakeScaleMultiplier(config);
  const activeBk = Math.max(50, Number.isFinite(effectiveBankroll) ? effectiveBankroll : config.bankroll);
  // Smooth continuous bankroll curve (2.5x at 200€ -> 1.0x at 700€+, eliminating abrupt cliffs at 350€/600€)
  const bkProgress = Math.max(0, Math.min(1, (activeBk - 200) / 500));
  const smallBankrollMult = 1 + 1.5 * Math.pow(1 - bkProgress, 1.35);
  const maxPctBoost = 1 + 0.8 * Math.pow(1 - bkProgress, 1.5);
  const maxPctForBk = Math.min(0.065, Math.max(config.maxStakePct, config.maxStakePct * maxPctBoost));
  const baseVarianceCap = Math.min(0.08, Math.min(spec.maxBankrollPct * smallBankrollMult, maxPctForBk));

  if (ev <= 0 || kellyRaw <= 0 || stakeScale <= 0 || userScale <= 0) {
    return { ev, kellyRaw: 0, stake: 0, varianceCap: Number(baseVarianceCap.toFixed(4)) };
  }

  const { kellyMult, capMult } = computeHighProbCertaintyBoost(
    modelProb,
    estOdds,
    ev,
    readabilityScore,
    consensusScore,
  );
  // Adaptive cap expands smoothly for high-probability low-variance bets (hard ceiling 15% pre-userScale)
  const varianceCap = Number(Math.min(0.15, baseVarianceCap * capMult).toFixed(4));
  // Strictly sub-Kelly guard (<= 0.65 * kellyRaw) guarantees optimal logarithmic growth without over-betting
  const rawKellyAlloc = Math.min(
    kellyRaw * 0.65,
    config.kellyFraction * spec.varianceFactor * kellyRaw * stakeScale * kellyMult,
  );
  const appliedFraction = Math.min(0.25, Math.min(varianceCap, rawKellyAlloc) * userScale);
  const rawStake = activeBk * appliedFraction;
  if (rawStake < spec.minStakeEur) {
    const openness = getOpennessRatio(config);
    const effectiveScale = stakeScale * userScale;
    // Strict baseline: 2 sur 4 near-threshold rounding
    if (format === 'DEUX_SUR_QUATRE' && effectiveScale >= 0.55 && rawStake >= 1.35 && kellyRaw >= 0.015) {
      return { ev, kellyRaw, stake: spec.minStakeEur, varianceCap };
    }
    // PMU base-stake rounding when openness >= 25%: account for inverse odds scaling on small bankrolls & exotic Kelly fractions
    if (openness >= 0.25 && effectiveScale >= 0.20) {
      const isSimple = format === 'SIMPLE_GAGNANT' || format === 'SIMPLE_PLACE';
      const isExotic =
        format === 'COUPLE_GAGNANT' ||
        format === 'COUPLE_PLACE' ||
        format === 'DEUX_SUR_QUATRE' ||
        format === 'TRIO' ||
        format === 'MULTI' ||
        format === 'PICK5' ||
        format === 'QUINTE';
      if (isSimple) {
        const isHighHitPlace =
          format === 'SIMPLE_PLACE' && modelProb >= 0.36 && consensusScore >= 56 && ev >= 0.045;
        const minRatio = isHighHitPlace ? 0.38 : lerp(0.65, 0.28, openness);
        const minKelly = isHighHitPlace ? 0.010 : lerp(0.013, 0.006, openness);
        if (rawStake >= spec.minStakeEur * minRatio && kellyRaw >= minKelly) {
          return { ev, kellyRaw, stake: spec.minStakeEur, varianceCap };
        }
      } else if (isExotic) {
        // Exotic odds (10-45+) yield smaller raw Kelly ratios ev/(odds-1) even at +15..25% EV
        const minRatio = lerp(0.45, 0.06, openness);
        const minKelly = lerp(0.007, 0.0018, openness);
        const minExoticEv = lerp(0.10, 0.04, openness);
        if (
          ev >= minExoticEv &&
          rawStake >= spec.minStakeEur * minRatio &&
          kellyRaw >= minKelly
        ) {
          return { ev, kellyRaw, stake: spec.minStakeEur, varianceCap };
        }
      }
    }
    return { ev, kellyRaw, stake: 0, varianceCap };
  }
  const step = spec.stakeStepEur || 0.5;
  const stake = Number((Math.round(rawStake / step) * step).toFixed(2));
  return { ev, kellyRaw, stake: stake >= spec.minStakeEur ? stake : 0, varianceCap };
}

export function checkTicketHit(
  format: BetFormat,
  selection: number[],
  officialOrder: number[],
  runnersCount: number,
  isEventRace = false,
): boolean {
  return checkPmuTicketHit(format, selection, officialOrder, runnersCount, isEventRace);
}

function elasticMinEv(strictEv: number, balancedEv: number, openEv: number, openness: number): number {
  const t = Math.max(0, Math.min(1, openness));
  if (t <= 0.5) return lerp(strictEv, balancedEv, t * 2);
  return lerp(balancedEv, openEv, (t - 0.5) * 2);
}

function shrinkEdgeProb(
  calProb: number,
  mktProb: number,
  readabilityScore: number,
  discipline?: Discipline,
  consistencyScore = 0,
  isSteamer = false,
  musiqueScore = 0.35,
  openness = 0.5,
  isForeignRace = false,
  lowAllocation = false,
  heavyFavNonFav = false,
  exhaustedSteamer = false,
  quinteOrLarge = false,
): number {
  const ratio = calProb / Math.max(0.008, mktProb);
  // Base shrinkage toward market respects openness: strong protection at Strict/Balanced, genuine edge unlock at Open
  let alpha =
    readabilityScore < 45
      ? lerp(0.22, 0.05, openness)
      : readabilityScore < 58
        ? lerp(0.15, 0.03, openness)
        : lerp(0.09, 0.015, openness);
  if (discipline === 'PLAT') alpha += lerp(0.095, 0.035, openness);
  if (isForeignRace) alpha += lerp(0.14, 0.07, openness);
  if (lowAllocation) alpha += lerp(0.11, 0.05, openness);
  if (heavyFavNonFav) alpha += lerp(0.08, 0.03, openness);
  // Value-already-consumed brake: keep firm shrinkage across openness levels so exhausted steamers don't leak at high volume
  if (exhaustedSteamer) alpha += lerp(0.14, 0.09, openness);
  // Hyper-efficient Quinté+ / 14+ runner pools require constant shrinkage toward market consensus
  if (quinteOrLarge) alpha += lerp(0.11, 0.08, openness);
  if (ratio > 1.75) alpha += Math.min(0.16, (ratio - 1.75) * 0.10) * lerp(1.0, 0.40, openness);
  // Form-less steamer trap guard: public steam without recent form stays damped at all openness levels
  if (isSteamer && musiqueScore < 0.24 && consistencyScore < -0.15) {
    alpha += 0.22;
  }
  alpha = Math.min(0.68, Math.max(0.015, alpha));
  return (1 - alpha) * calProb + alpha * mktProb;
}

export function buildMultiBetTickets(
  runners: RunnerPrediction[],
  officialOrder: number[],
  isFinished: boolean,
  runnersCount: number,
  config: EngineConfig,
  useCalibrated: boolean,
  isEventRace = false,
  discipline?: Discipline,
  adaptivePolicy?: AdaptiveBettingPolicy,
  readabilityScore = 55,
  poolContext?: TicketPoolContext,
): RecommendedTicket[] {
  const n = runners.length;
  const effectiveRunnersCount = runnersCount > 0 ? Math.min(runnersCount, n) : n;
  if (effectiveRunnersCount < 2) return [];
  const raceCountry = poolContext?.country?.trim().toUpperCase() || '';
  const isForeignRace = Boolean(raceCountry && raceCountry !== 'FRA');
  if (config.excludeForeignRaces === true && isForeignRace) return [];
  const userStakeScale = getStakeScaleMultiplier(config);
  if (userStakeScale <= 0) return [];
  const raceAllocation = typeof poolContext?.allocation === 'number' && poolContext.allocation > 0 ? poolContext.allocation : 0;
  // Hard liquidity floor: French races >= 15k EUR (standard Deauville/Argentan races); foreign races keep 20k EUR floor
  const minAllocFloor = isForeignRace ? 20_000 : 15_000;
  if (raceAllocation > 0 && raceAllocation < minAllocFloor) return [];

  // Pro Auto-Pruning ("Écarter les courses imprévisibles", active by default)
  const excludeUnpredictable = config.excludeUnpredictableRaces !== false;
  if (excludeUnpredictable) {
    const verdict = evaluateUnpredictableRace({
      runners: runners.map((r) => ({
        age: r.age,
        isDebutant: r.isDebutant,
        racesCount: r.racesCount,
        winProb: useCalibrated ? r.winProb : r.rawWinProb,
        marketWinProb: r.marketWinProb,
        ensembleAgreement: r.signals.ensembleAgreement,
      })),
      readabilityScore,
      allocation: raceAllocation,
      isForeignRace,
      trackVariance: poolContext?.trackVariance ?? null,
    });
    if (verdict.isUnpredictable) {
      poolContext?.onUnpredictableFiltered?.();
      return [];
    }
  }

  const activeBankroll =
    config.dynamicBankrollCompounding !== false &&
    typeof poolContext?.effectiveBankroll === 'number' &&
    Number.isFinite(poolContext.effectiveBankroll) &&
    poolContext.effectiveBankroll >= 50
      ? poolContext.effectiveBankroll
      : config.bankroll;

  const isVeryLowAlloc = raceAllocation > 0 && raceAllocation < 25_000;
  const isLowAlloc = raceAllocation > 0 && raceAllocation < 30_000;
  const includeOfflinePmu = config.includeOfflinePmu === true;
  const focusTopModelHighHit = config.focusTopModelHighHit === true;
  const enablePoolModel = config.enablePariMutuelPoolModel !== false;
  const enablePortfolioKelly = config.enablePortfolioKelly !== false;
  const enableRegimeFilter = config.enableRegimeFilter !== false;

  const highHitPriorityOnOpen =
    config.prioritizeHighHitFormats !== false &&
    (readabilityScore < 52 || effectiveRunnersCount >= 13);
  const antiLateDrift = config.antiLateDriftFilter === true;

  // Anti-late-drift guard: avoids false positive EV caused by sharp odds drift near post time (T-30 -> T-5 -> Direct)
  const hasLateDriftTrap = (r: RunnerPrediction): boolean => {
    const lateWin = r.signals.lateSteam + 1.15 * r.signals.finalSteam;
    if (lateWin <= -0.14) return true;
    if (r.signals.finalSteam <= -0.11 && r.signals.driftTotal < 0.12) return true;
    if (r.signals.marketTag === 'DRIFTER' && r.signals.lateSteam + r.signals.finalSteam <= -0.04) return true;
    return false;
  };

  const openness = getOpennessRatio(config);
  const userMinBetProb = Math.max(
    0,
    Math.min(
      0.75,
      typeof config.minBetWinProb === 'number' && Number.isFinite(config.minBetWinProb)
        ? config.minBetWinProb
        : 0,
    ),
  );

  // e-PMU Internet priority: use internetOdds when live, or compare both pools if includeOfflinePmu is enabled
  const resolveWinPricing = (r: RunnerPrediction): { odds: number; pool: PmuPool } => {
    const net = r.signals.internetOdds;
    if (net && net > 1.01) {
      if (includeOfflinePmu) {
        return net >= r.currentOdds ? { odds: net, pool: 'INTERNET' } : { odds: r.currentOdds, pool: 'OFFLINE' };
      }
      return { odds: net, pool: 'INTERNET' };
    }
    return { odds: r.currentOdds, pool: 'INTERNET' };
  };

  const runnerNumbers = runners.map((r) => r.numPmu);
  const mktWin = runners.map((r) => r.marketWinProb);
  const mktPlace = runners.map((r) => r.marketPlaceProb);
  const mktPlaceSum = mktPlace.reduce((s, p) => s + p, 0) || 1;
  const mktPlaceStrengths = mktPlace.map((p) => p / mktPlaceSum);

  let topFavIdx = 0;
  let topFavoriteOdds = Infinity;
  for (let i = 0; i < n; i++) {
    if (runners[i].currentOdds < topFavoriteOdds) {
      topFavoriteOdds = runners[i].currentOdds;
      topFavIdx = i;
    }
  }
  const heavyFavoriteRace = topFavoriteOdds < 2.20;
  const isQuinteOrLargeField = Boolean(isEventRace || effectiveRunnersCount >= 14);
  const isLiquidProRace =
    !isForeignRace &&
    !isEventRace &&
    (raceAllocation === 0 || raceAllocation >= 30_000) &&
    effectiveRunnersCount >= 8 &&
    effectiveRunnersCount <= 13 &&
    !heavyFavoriteRace;

  const isExhaustedLateSteamer = (r: RunnerPrediction): boolean =>
    r.signals.marketTag === 'STEAMER_TARDIF' ||
    (r.signals.driftTotal >= 0.30 && r.signals.lateSteam >= 0.14);

  const winProbs = runners.map((r, i) => {
    const baseP = useCalibrated ? r.winProb : r.rawWinProb;
    if (!useCalibrated) return baseP;
    const isStm = r.signals.marketTag === 'STEAMER' || r.signals.marketTag === 'STEAMER_TARDIF';
    const exhausted = isExhaustedLateSteamer(r);
    return shrinkEdgeProb(
      baseP,
      r.marketWinProb,
      readabilityScore,
      discipline,
      r.signals.consistencyScore ?? 0,
      isStm,
      r.signals.musiqueScore,
      openness,
      isForeignRace,
      isLowAlloc,
      heavyFavoriteRace && i !== topFavIdx,
      exhausted,
      isQuinteOrLargeField,
    );
  });
  const rawPlace = runners.map((r, i) => {
    const baseP = useCalibrated ? r.placeProb : r.rawPlaceProb;
    if (!useCalibrated) return baseP;
    const isStm = r.signals.marketTag === 'STEAMER' || r.signals.marketTag === 'STEAMER_TARDIF';
    const exhausted = isExhaustedLateSteamer(r);
    return shrinkEdgeProb(
      baseP,
      r.marketPlaceProb,
      readabilityScore,
      discipline,
      r.signals.consistencyScore ?? 0,
      isStm,
      r.signals.musiqueScore,
      openness,
      isForeignRace,
      isLowAlloc,
      heavyFavoriteRace && i !== topFavIdx,
      exhausted && r.currentOdds >= 6.0,
      isEventRace,
    );
  });
  const sumPlace = rawPlace.reduce((s, v) => s + v, 0) || 1;
  const placeStrengths = rawPlace.map((p) => p / sumPlace);

  // Explicit 1-based Model Win & Place rankings for Top 1 / Top 2 high-hit discipline
  const winRankIndices = runners.map((_, i) => i).sort((a, b) => winProbs[b] - winProbs[a]);
  const placeRankIndices = runners.map((_, i) => i).sort((a, b) => rawPlace[b] - rawPlace[a]);
  const modelWinRank = new Array<number>(n).fill(n);
  const modelPlaceRank = new Array<number>(n).fill(n);
  for (let rIdx = 0; rIdx < n; rIdx++) {
    modelWinRank[winRankIndices[rIdx]] = rIdx + 1;
    modelPlaceRank[placeRankIndices[rIdx]] = rIdx + 1;
  }

  const enabled = new Set(config.enabledFormats);
  const tickets: RecommendedTicket[] = [];

  const consensusOf = (r: RunnerPrediction): number => r.signals.signalConsensus ?? 50;
  const avgConsensusOf = (idxs: number[]): number =>
    idxs.length === 0
      ? 50
      : idxs.reduce((s, idx) => s + consensusOf(runners[idx]), 0) / idxs.length;

  let simpleRaceStakeUsed = 0;
  let totalRaceStakeUsed = 0;
  const runnerExposureUsed = new Map<number, number>();
  const runnerTicketCount = new Map<number, number>();

  const raceBkProgress = Math.max(0, Math.min(1, (activeBankroll - 200) / 500));
  const raceStakeMult = 1.65 + 0.55 * Math.pow(1 - raceBkProgress, 1.35);
  const maxSimpleRaceStake = Math.max(
    4,
    activeBankroll *
      Math.min(0.075, (config.maxStakePct || 0.03) * raceStakeMult) *
      userStakeScale,
  );
  // Concentration guardrails: prevent stacking huge correlated stakes on a single horse or single race
  const maxSingleHorseExposure = Math.max(
    4,
    activeBankroll *
      Math.min(0.06, (config.maxStakePct || 0.03) * 1.8) *
      userStakeScale *
      (isForeignRace ? 0.65 : 1),
  );
  const maxTotalRaceStake = Math.max(
    6,
    activeBankroll *
      Math.min(0.095, (config.maxStakePct || 0.03) * 2.6) *
      userStakeScale *
      (isForeignRace ? 0.65 : 1),
  );
  const foreignEvSurcharge = isForeignRace ? lerp(0.06, 0.03, openness) : 0;
  const foreignStakeMult = isForeignRace ? 0.60 : 1.0;
  const lowAllocEvSurcharge = isVeryLowAlloc
    ? lerp(0.075, 0.035, openness)
    : isLowAlloc
      ? lerp(0.035, 0.015, openness)
      : 0;
  const lowAllocStakeMult = isVeryLowAlloc ? 0.55 : isLowAlloc ? 0.78 : 1.0;
  const selectedWinRunnerNums = new Set<number>();

  const addTicket = (
    format: BetFormat,
    idxs: number[],
    modelProb: number,
    estOdds: number,
    minEv: number,
    refWinOdds: number | null = null,
    consensusScore = avgConsensusOf(idxs),
    recommendedPool: PmuPool = 'INTERNET',
  ): boolean => {
    const spec = FORMAT_SPECS[format];
    if (effectiveRunnersCount < spec.minRunners) return false;
    if (spec.requiresEventRace && !isEventRace) return false;
    if (modelProb < userMinBetProb) return false;
    if (antiLateDrift && idxs.some((i) => hasLateDriftTrap(runners[i]))) return false;

    const selection = idxs.map((i) => runners[i].numPmu);
    // Avoid over-stacking correlated formats (e.g. SG + SP + Couplé) on the exact same horse in one race
    const isSingleHorseBet = selection.length === 1;
    if (selection.some((num) => (runnerTicketCount.get(num) ?? 0) >= 2)) return false;

    // Favorite-dominated race protection: non-favorite bets in Fav < 2.2 races face compressed pools & -17.6% baseline ROI
    const excludesHeavyFav = heavyFavoriteRace && !idxs.includes(topFavIdx);
    const heavyFavEvSurcharge = excludesHeavyFav ? lerp(0.055, 0.025, openness) : 0;
    const heavyFavStakeMult = excludesHeavyFav ? 0.72 : 1.0;

    // Hyper-efficient Quinté+ protection: skip Quinté+ events below 90% openness
    // (Quinté+ handicaps lost -90.5 EUR on Win/Exotics and -41.6 EUR even on high-prob Simple Placé)
    if (isEventRace && openness < 0.90) return false;
    if (isEventRace && format !== 'SIMPLE_PLACE') return false;
    if (isEventRace && format === 'SIMPLE_PLACE' && (modelProb < 0.42 || consensusScore < 62)) return false;

    const quinteExoticEvSurcharge = 0;

    // Intra-meeting trainer/jockey correlation & intraday anti-tilt streak guard (damps stakes, preserves volume)
    const trainers = idxs.map((i) => runners[i].trainer || '');
    const jockeys = idxs.map((i) => runners[i].jockeyDriver || '');
    const riskGuardMult = poolContext?.dailyRiskGuard
      ? poolContext.dailyRiskGuard.getStakeMultiplier(poolContext.reunionNum, trainers, jockeys)
      : 1.0;

    const combinedRaceMult = foreignStakeMult * lowAllocStakeMult * heavyFavStakeMult * riskGuardMult;
    const combinedRaceEvSurcharge =
      foreignEvSurcharge + lowAllocEvSurcharge + heavyFavEvSurcharge + quinteExoticEvSurcharge;
    let effectiveMinEv = minEv + combinedRaceEvSurcharge;
    let stakeScale = combinedRaceMult;
    if (adaptivePolicy && discipline) {
      const adj = adaptivePolicy.getAdjustment(discipline, format, refWinOdds, openness);
      effectiveMinEv += adj.evPenalty;
      if (adj.stakeScale <= 0) {
        // Only re-enter a frozen pocket if model edge + multi-signal consensus are strong
        const evNow = modelProb * estOdds - 1;
        if (evNow >= minEv + combinedRaceEvSurcharge + lerp(0.22, 0.10, openness) && consensusScore >= 58) {
          stakeScale = lerp(0.35, 0.55, openness) * combinedRaceMult;
        } else {
          return false;
        }
      } else {
        stakeScale = adj.stakeScale * combinedRaceMult;
      }
    }

    // High-takeout margin guard when "Écarter les courses imprévisibles" is active:
    // require high-takeout exotics (>=25% PMU takeout) on lower-readability races to clear a true margin
    if (excludeUnpredictable && spec.takeoutRate >= 0.25 && readabilityScore < 48) {
      effectiveMinEv = Math.max(effectiveMinEv, spec.takeoutRate * 0.65);
    }

    const { ev, kellyRaw, stake: rawCalculatedStake, varianceCap } = computeFractionalKellyStake(
      modelProb,
      estOdds,
      format,
      config,
      stakeScale,
      readabilityScore,
      consensusScore,
      activeBankroll,
    );
    if (ev < effectiveMinEv || rawCalculatedStake < spec.minStakeEur) return false;
    // Pro compounding discipline: growing bankroll scales stakes of qualified bets, never unlocks marginal high-variance exotics
    if (activeBankroll > config.bankroll && spec.varianceFactor >= 2.0) {
      const baseBkEquivStake = rawCalculatedStake * (config.bankroll / activeBankroll);
      if (baseBkEquivStake < spec.minStakeEur) return false;
    }

    // Enforce cumulative per-race & per-horse exposure caps
    const remainingRaceRoom = maxTotalRaceStake - totalRaceStakeUsed;
    const perHorseWeight = isSingleHorseBet ? 1 : 0.65;
    let remainingHorseRoom = Infinity;
    for (const num of selection) {
      const used = runnerExposureUsed.get(num) ?? 0;
      const room = (maxSingleHorseExposure - used) / perHorseWeight;
      if (room < remainingHorseRoom) remainingHorseRoom = room;
    }
    const maxAllowed = Math.min(rawCalculatedStake, remainingRaceRoom, remainingHorseRoom);
    if (maxAllowed < spec.minStakeEur) return false;
    const step = spec.stakeStepEur || 0.5;
    const stake = Number((Math.floor(maxAllowed / step + 1e-9) * step).toFixed(2));
    if (stake < spec.minStakeEur) return false;

    const pmuCheck = validatePmuBet({
      format,
      runnersCount: effectiveRunnersCount,
      isEventRace,
      runnerNumbers,
      selection,
      stake,
    });
    if (!pmuCheck.valid) return false;

    const selectionNames = idxs.map((i) => runners[i].horseName);
    const isHit =
      isFinished && officialOrder.length > 0
        ? checkTicketHit(format, selection, officialOrder, effectiveRunnersCount, isEventRace)
        : null;
    const realReturn =
      isHit && poolContext?.realPayouts
        ? resolveRealPayoutReturn(
            format,
            selection,
            stake,
            officialOrder,
            effectiveRunnersCount,
            poolContext.realPayouts,
          )
        : null;
    const payoutReturn = isHit ? (realReturn ?? Number((stake * estOdds).toFixed(2))) : 0;
    const netProfit = isHit !== null ? Number((payoutReturn - stake).toFixed(2)) : 0;

    totalRaceStakeUsed += stake;
    for (const num of selection) {
      runnerExposureUsed.set(num, (runnerExposureUsed.get(num) ?? 0) + stake * perHorseWeight);
      runnerTicketCount.set(num, (runnerTicketCount.get(num) ?? 0) + 1);
    }
    if (poolContext?.dailyRiskGuard) {
      poolContext.dailyRiskGuard.recordTicket(poolContext.reunionNum, trainers, jockeys, isHit);
    }

    tickets.push({
      format,
      label: spec.label,
      selection,
      selectionNames,
      modelProb: Number(modelProb.toFixed(4)),
      estOdds: Number(estOdds.toFixed(2)),
      takeoutRate: spec.takeoutRate,
      ev: Number(ev.toFixed(4)),
      kellyRaw: Number(kellyRaw.toFixed(4)),
      varianceCap,
      recommendedStake: stake,
      isHit,
      payoutReturn,
      netProfit,
      recommendedPool,
    });
    return true;
  };

  // Track runners smartly routed from fragile Win bets (4.5-7.0 dead zone, Quinté+, Obstacle) to high-hit Simple Placé
  const convertedToPlaceSet = new Set<number>();

  // 1. SIMPLE GAGNANT — standard value strategy by default; Top 1 / Top 2 + Contrarian #1 strategy when focusTopModelHighHit is enabled
  if (enabled.has('SIMPLE_GAGNANT') && effectiveRunnersCount >= FORMAT_SPECS.SIMPLE_GAGNANT.minRunners) {
    const minOddsWin = focusTopModelHighHit
      ? lerp(3.4, 2.7, openness)
      : highHitPriorityOnOpen
        ? Math.max(lerp(3.5, 2.5, openness), 3.1)
        : lerp(3.4, 2.4, openness);
    const maxOddsWin = focusTopModelHighHit ? lerp(8.5, 11.0, openness) : lerp(19.0, 26.0, openness);
    const strictGateOdds = focusTopModelHighHit ? lerp(4.0, 3.2, openness) : lerp(3.8, 2.8, openness);
    const maxModelRankWin = openness >= 0.92 ? 3 : 2;
    const minProbWin = Math.max(
      focusTopModelHighHit
        ? lerp(0.115, 0.088, openness)
        : lerp(0.060, 0.042, openness) + (highHitPriorityOnOpen ? 0.015 : 0),
      userMinBetProb,
    );
    const maxWinPerRace = focusTopModelHighHit || highHitPriorityOnOpen ? 1 : openness >= 0.72 ? 2 : 1;

    const candidates: Array<{ idx: number; score: number; baseReqEv: number; odds: number; pool: PmuPool; prob: number }> = [];
    for (let i = 0; i < n; i++) {
      const r = runners[i];
      const wRank = modelWinRank[i];
      if (focusTopModelHighHit && wRank > maxModelRankWin) continue;
      const pricing = resolveWinPricing(r);
      const effWinOdds = pricing.odds;
      const isContrarianTop1 = focusTopModelHighHit && wRank === 1 && i !== topFavIdx;
      const runnerMinOdds = isContrarianTop1 ? lerp(3.0, 2.5, openness) : minOddsWin;
      const runnerMaxOdds = focusTopModelHighHit
        ? isContrarianTop1
          ? Math.min(maxOddsWin, 9.5)
          : wRank === 1
            ? maxOddsWin
            : Math.min(maxOddsWin, lerp(7.8, 9.2, openness))
        : maxOddsWin;
      if (effWinOdds < runnerMinOdds || effWinOdds > runnerMaxOdds) continue;
      if (r.signals.trainerAdvice === 'NEGATIF' && openness < 0.85) continue;
      if (r.signals.daiRisk > (focusTopModelHighHit ? lerp(0.24, 0.30, openness) : lerp(0.32, 0.40, openness))) continue;
      if (r.signals.driftTotal <= (focusTopModelHighHit ? -0.32 : -0.30) && r.signals.lateSteam <= 0 && openness < 0.75) continue;
      if (antiLateDrift && hasLateDriftTrap(r)) continue;

      const calWinP = useCalibrated ? r.winProb : r.rawWinProb;
      const mktWinP = Math.max(0.01, r.marketWinProb);
      const modelVsMktWinRatio = calWinP / mktWinP;
      const effWinProb =
        isContrarianTop1 && modelVsMktWinRatio >= 1.15
          ? 0.55 * calWinP + 0.45 * winProbs[i]
          : winProbs[i];
      const ev = effWinProb * effWinOdds - 1;
      const consensus = consensusOf(r);
      const consistency = r.signals.consistencyScore ?? 0;
      const exhaustedSteamer = isExhaustedLateSteamer(r);
      const isFormlessSteamer =
        (r.signals.marketTag === 'STEAMER' || r.signals.marketTag === 'STEAMER_TARDIF') &&
        r.signals.musiqueScore < 0.22 &&
        consistency < -0.15;
      if (isFormlessSteamer && consensus < 56) continue;

      const minWinConsensus = isContrarianTop1
        ? lerp(46, 40, openness)
        : focusTopModelHighHit
          ? lerp(56, 49, openness)
          : lerp(55, 48, openness);
      if (consensus < minWinConsensus && ev < (focusTopModelHighHit ? 0.24 : 0.32)) continue;

      const isDeadZoneWin = !isContrarianTop1 && effWinOdds >= 4.4 && effWinOdds <= 7.2;
      const placeEvForRunner = rawPlace[i] * r.estPlaceOdds - 1;
      if (
        enabled.has('SIMPLE_PLACE') &&
        (isDeadZoneWin || isQuinteOrLargeField || discipline === 'OBSTACLE') &&
        rawPlace[i] >= (focusTopModelHighHit ? 0.34 : 0.33) &&
        r.estPlaceOdds >= (focusTopModelHighHit ? 1.42 : 1.48) &&
        placeEvForRunner >= (focusTopModelHighHit ? 0.03 : 0.045)
      ) {
        const placeRiskAdj = placeEvForRunner * Math.sqrt(rawPlace[i]);
        const winRiskAdj = Math.max(0, ev) * Math.sqrt(effWinProb);
        if (isDeadZoneWin || (!isContrarianTop1 && placeRiskAdj >= winRiskAdj * (focusTopModelHighHit ? 0.90 : 0.95))) {
          convertedToPlaceSet.add(i);
          continue;
        }
      }
      if (isDeadZoneWin || isEventRace) continue;

      if (focusTopModelHighHit) {
        if (!isContrarianTop1 && (effWinOdds < strictGateOdds || wRank > 1)) continue;
      } else {
        const steamSignal = r.signals.lateSteam + r.signals.finalSteam >= 0.20 || Boolean(r.signals.grossePrise);
        if (effWinOdds < strictGateOdds) {
          const subEvFloor = elasticMinEv(
            Math.max(config.minEvWin + 0.16, 0.24),
            Math.max(config.minEvWin + 0.06, 0.14),
            Math.min(config.minEvWin, 0.06),
            openness,
          );
          const solidSubAllowed =
            openness >= 0.65 &&
            ev >= subEvFloor &&
            consensus >= lerp(60, 52, openness) &&
            r.signals.daiRisk <= 0.20 &&
            steamSignal;
          if (!(ev >= subEvFloor && steamSignal) && !solidSubAllowed) {
            continue;
          }
        } else if (effWinOdds < 6.0 && consensus < lerp(55, 47, openness)) {
          continue;
        }
      }

      const adj = adaptivePolicy && discipline
        ? adaptivePolicy.getAdjustment(discipline, 'SIMPLE_GAGNANT', effWinOdds, openness)
        : { evPenalty: 0, stakeScale: 1, posteriorRoi: 0 };

      let baseReqEv: number;
      if (focusTopModelHighHit) {
        const strictReqEv =
          isContrarianTop1 && modelVsMktWinRatio >= 1.15
            ? lerp(0.055, 0.025, openness)
            : Math.max(config.minEvWin + 0.11, 0.19);
        const platSurchargeWin = discipline === 'PLAT' && !isContrarianTop1 ? lerp(0.05, 0.025, openness) : 0;
        const obstacleSurchargeWin = discipline === 'OBSTACLE' ? lerp(0.06, 0.035, openness) : 0;
        const quinteSurchargeWin = isEventRace
          ? lerp(0.16, 0.12, openness)
          : effectiveRunnersCount >= 14 && !isContrarianTop1
            ? lerp(0.055, 0.03, openness)
            : 0;
        const exhaustedSteamerSurcharge =
          exhaustedSteamer && !(Boolean(r.signals.grossePrise) && consensus >= 66)
            ? lerp(0.07, 0.04, openness)
            : 0;
        baseReqEv = Math.max(
          0.025,
          (isContrarianTop1 && modelVsMktWinRatio >= 1.15
            ? strictReqEv
            : elasticMinEv(strictReqEv, Math.max(config.minEvWin + 0.06, 0.14), 0.09, openness)) +
            platSurchargeWin +
            obstacleSurchargeWin +
            quinteSurchargeWin +
            exhaustedSteamerSurcharge +
            (highHitPriorityOnOpen && !isContrarianTop1 ? 0.035 : 0),
        );
      } else {
        const strictReqEv =
          effWinOdds < 6.0
            ? Math.max(config.minEvWin + 0.075, 0.165)
            : Math.max(config.minEvWin + 0.03, 0.11);
        const platSurchargeWin = discipline === 'PLAT' ? lerp(0.05, 0.02, openness) : 0;
        const obstacleSurchargeWin = discipline === 'OBSTACLE' ? lerp(0.065, 0.04, openness) : 0;
        const quinteSurchargeWin = isEventRace
          ? lerp(0.16, 0.12, openness)
          : effectiveRunnersCount >= 14
            ? lerp(0.065, 0.04, openness)
            : 0;
        const exhaustedSteamerSurcharge =
          exhaustedSteamer && !(Boolean(r.signals.grossePrise) && consensus >= 66)
            ? lerp(0.075, 0.045, openness)
            : 0;
        baseReqEv =
          elasticMinEv(strictReqEv, config.minEvWin, Math.min(config.minEvWin, 0.035), openness) +
          platSurchargeWin +
          obstacleSurchargeWin +
          quinteSurchargeWin +
          exhaustedSteamerSurcharge +
          (highHitPriorityOnOpen ? 0.045 : 0);
      }

      const slippageFactorWin = enablePoolModel
        ? computePoolSlippageFactor(effWinProb, mktWinP, raceAllocation, isForeignRace, false)
        : 1.0;
      const slippageEvSurchargeWin = slippageFactorWin < 0.999 ? (1 / slippageFactorWin - 1) * 0.45 : 0;
      const ensAgreementWin = r.signals.ensembleAgreement ?? 70;
      const regimeEvSurchargeWin = enableRegimeFilter
        ? ensAgreementWin < 48
          ? 0.035
          : ensAgreementWin < 58
            ? 0.012
            : 0
        : 0;
      const regimeScoreBoostWin = enableRegimeFilter
        ? ensAgreementWin >= 80
          ? 1.10
          : ensAgreementWin < 48
            ? 0.88
            : 1.0
        : 1.0;

      const requiredEv =
        baseReqEv +
        adj.evPenalty +
        slippageEvSurchargeWin +
        regimeEvSurchargeWin +
        (isFormlessSteamer ? (focusTopModelHighHit ? 0.05 : 0.06) : 0);
      if (ev >= requiredEv && effWinProb >= minProbWin) {
        const rankBonus = focusTopModelHighHit ? (isContrarianTop1 ? 1.32 : wRank === 1 ? 1.12 : 0.90) : 1.0;
        const consensusBoost = (focusTopModelHighHit ? 0.75 + 0.005 * consensus : 0.72 + 0.006 * consensus) * rankBonus;
        const score = (ev * consensusBoost * regimeScoreBoostWin) / Math.sqrt(Math.max(2, effWinOdds));
        candidates.push({ idx: i, score, baseReqEv: requiredEv - adj.evPenalty, odds: effWinOdds, pool: pricing.pool, prob: effWinProb });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    let added = 0;
    for (let c = 0; c < candidates.length && added < maxWinPerRace; c++) {
      const cand = candidates[c];
      const req = c === 0 ? cand.baseReqEv : cand.baseReqEv + 0.03;
      const beforeLen = tickets.length;
      if (
        addTicket(
          'SIMPLE_GAGNANT',
          [cand.idx],
          cand.prob,
          cand.odds,
          req,
          cand.odds,
          consensusOf(runners[cand.idx]),
          cand.pool,
        )
      ) {
        added++;
        if (tickets.length > beforeLen) {
          simpleRaceStakeUsed += tickets[tickets.length - 1].recommendedStake;
          selectedWinRunnerNums.add(runners[cand.idx].numPmu);
        }
      }
    }
  }

  // 2. SIMPLE PLACE — standard Place engine by default; High-hit Top 1/2 + Contrarian #1 backbone when focusTopModelHighHit is enabled
  if (enabled.has('SIMPLE_PLACE') && effectiveRunnersCount >= FORMAT_SPECS.SIMPLE_PLACE.minRunners) {
    const minOddsPlace = focusTopModelHighHit ? lerp(2.7, 2.2, openness) : lerp(3.8, 2.4, openness);
    const maxOddsPlace = focusTopModelHighHit ? lerp(9.0, 11.5, openness) : lerp(15.5, 21.0, openness);
    const minEstPlaceOdds = focusTopModelHighHit ? lerp(1.42, 1.30, openness) : lerp(1.55, 1.32, openness);
    const maxDaiPlace = focusTopModelHighHit ? lerp(0.22, 0.28, openness) : lerp(0.24, 0.32, openness);
    const minProbPlace = Math.max(
      focusTopModelHighHit ? lerp(0.38, 0.30, openness) : lerp(0.26, 0.19, openness),
      userMinBetProb,
    );
    const maxPlacePerRace = highHitPriorityOnOpen ? 2 : openness >= (focusTopModelHighHit ? 0.65 : 0.40) ? 2 : 1;

    const candidates: Array<{ idx: number; score: number; baseReqEv: number; prob: number; estOdds: number }> = [];
    for (let i = 0; i < n; i++) {
      const r = runners[i];
      const wRank = modelWinRank[i];
      const pRank = modelPlaceRank[i];
      const isTopModelContender = wRank <= 2 || pRank <= 2;
      const isContrarianTop1 = focusTopModelHighHit && wRank === 1 && i !== topFavIdx;
      if (focusTopModelHighHit && !isTopModelContender && pRank > 3) continue;
      const runnerMaxPlaceOdds = focusTopModelHighHit
        ? isTopModelContender
          ? maxOddsPlace
          : Math.min(maxOddsPlace, 8.8)
        : maxOddsPlace;
      if (r.currentOdds < minOddsPlace || r.currentOdds > runnerMaxPlaceOdds || r.estPlaceOdds < minEstPlaceOdds) continue;
      if (r.signals.daiRisk > maxDaiPlace) continue;
      if (r.signals.trainerAdvice === 'NEGATIF' && openness < 0.85) continue;

      const consensus = consensusOf(r);
      const consistency = r.signals.consistencyScore ?? 0;
      const calWinP = useCalibrated ? r.winProb : r.rawWinProb;
      const calPlaceP = useCalibrated ? r.placeProb : r.rawPlaceProb;
      const mktWinP = Math.max(0.01, r.marketWinProb);
      const modelVsMktWinRatio = calWinP / mktWinP;
      const isStrongContrarianPlace =
        isContrarianTop1 &&
        modelVsMktWinRatio >= 1.13 &&
        calPlaceP >= 0.36 &&
        r.currentOdds >= 3.0 &&
        r.currentOdds <= 9.2 &&
        r.signals.daiRisk <= 0.24;

      const effPlaceProb = isStrongContrarianPlace
        ? Math.min(0.86, Math.max(rawPlace[i], 0.65 * calPlaceP + 0.35 * rawPlace[i]) * Math.min(1.16, Math.sqrt(modelVsMktWinRatio)))
        : rawPlace[i];
      const effPlaceOdds = isStrongContrarianPlace
        ? Math.max(r.estPlaceOdds, Number((1 + (r.currentOdds - 1) * 0.29).toFixed(2)))
        : r.estPlaceOdds;
      const ev = effPlaceProb * effPlaceOdds - 1;
      if (antiLateDrift && hasLateDriftTrap(r)) continue;
      const minPlaceConsensus = isStrongContrarianPlace
        ? lerp(44, 38, openness)
        : focusTopModelHighHit
          ? lerp(53, 46, openness)
          : lerp(54, 46, openness);
      if (consensus < minPlaceConsensus && ev < (focusTopModelHighHit ? 0.18 : 0.22)) continue;
      if (
        r.signals.marketTag === 'DRIFTER' &&
        !isStrongContrarianPlace &&
        !(openness >= 0.75 && ev >= config.minEvPlace + (focusTopModelHighHit ? 0.04 : 0.05))
      ) {
        continue;
      }
      if (
        (r.signals.marketTag === 'STEAMER' || r.signals.marketTag === 'STEAMER_TARDIF') &&
        r.signals.musiqueScore < 0.22 &&
        consistency < -0.15 &&
        consensus < 55
      ) {
        continue;
      }

      if (focusTopModelHighHit) {
        if (r.currentOdds < 3.2 && !isStrongContrarianPlace) {
          if (!(isTopModelContender && rawPlace[i] >= lerp(0.58, 0.50, openness) && r.signals.daiRisk <= 0.18 && consensus >= lerp(55, 49, openness))) {
            continue;
          }
        }
      } else {
        if (
          r.currentOdds >= 10.5 &&
          (r.signals.musiqueScore < lerp(0.25, 0.19, openness) ||
            consistency < lerp(-0.18, -0.30, openness) ||
            consensus < lerp(47, 39, openness))
        ) {
          continue;
        }
        if (r.currentOdds < 3.5) {
          const favMarketSupport = r.signals.lateSteam + r.signals.finalSteam >= -0.02 || Boolean(r.signals.grossePrise);
          if (!(rawPlace[i] >= lerp(0.64, 0.56, openness) && r.signals.daiRisk <= 0.16 && consensus >= lerp(58, 52, openness) && favMarketSupport)) {
            continue;
          }
        } else if (r.currentOdds < 5.5) {
          const favDriftBad = r.signals.lateSteam + r.signals.finalSteam <= -0.08 && !r.signals.grossePrise;
          if (favDriftBad || consensus < lerp(54, 46, openness)) {
            continue;
          }
        }
      }

      const adj = adaptivePolicy && discipline
        ? adaptivePolicy.getAdjustment(discipline, 'SIMPLE_PLACE', r.currentOdds, openness)
        : { evPenalty: 0, stakeScale: 1, posteriorRoi: 0 };

      let baseReqEv: number;
      let isWinToPlaceConverted: boolean;
      if (focusTopModelHighHit) {
        const strictReqEv = isStrongContrarianPlace
          ? lerp(0.032, 0.015, openness)
          : isTopModelContender && r.currentOdds <= 8.5
            ? lerp(0.075, 0.035, openness)
            : Math.max(config.minEvPlace + 0.045, 0.105);
        const platSurchargePlace = discipline === 'PLAT' && !isStrongContrarianPlace ? lerp(0.035, 0.015, openness) : 0;
        const quintePlaceSurcharge = isEventRace ? lerp(0.020, 0.008, openness) : 0;
        const sameRunnerAlreadyBacked = selectedWinRunnerNums.has(r.numPmu);
        const openPriorityBoost = highHitPriorityOnOpen ? -0.012 : 0;
        isWinToPlaceConverted = convertedToPlaceSet.has(i) && consensus >= 52 && rawPlace[i] >= 0.34;
        const convertedPlaceBoost = isWinToPlaceConverted ? -0.030 : 0;
        const liquidHighHitBoost =
          isLiquidProRace && isTopModelContender && rawPlace[i] >= 0.38 && consensus >= 54 && r.estPlaceOdds >= 1.42 ? -0.025 : 0;
        const exhaustedPlaceSurcharge =
          isExhaustedLateSteamer(r) && !isWinToPlaceConverted && r.currentOdds >= 6.0 ? lerp(0.020, 0.008, openness) : 0;
        const minPlaceFloor = isStrongContrarianPlace ? 0.015 : isTopModelContender ? 0.032 : 0.045;
        baseReqEv = Math.max(
          minPlaceFloor,
          (isStrongContrarianPlace
            ? strictReqEv
            : elasticMinEv(strictReqEv, Math.min(config.minEvPlace, strictReqEv), 0.025, openness)) +
            platSurchargePlace +
            quintePlaceSurcharge +
            exhaustedPlaceSurcharge +
            (sameRunnerAlreadyBacked ? lerp(0.028, 0.008, openness) : 0) +
            openPriorityBoost +
            convertedPlaceBoost +
            liquidHighHitBoost,
        );
      } else {
        const strictReqEv =
          r.currentOdds < 6.0
            ? Math.max(config.minEvPlace + 0.095, 0.155)
            : r.currentOdds < 12.0
              ? Math.max(config.minEvPlace + 0.035, 0.095)
              : Math.max(config.minEvPlace + 0.04, 0.10);
        const platSurchargePlace = discipline === 'PLAT' ? lerp(0.055, 0.030, openness) : 0;
        const favSurchargePlace = r.currentOdds < 5.5 ? lerp(0.032, 0.010, openness) : 0;
        const quintePlaceSurcharge = isEventRace ? lerp(0.020, 0.008, openness) : 0;
        const sameRunnerAlreadyBacked = selectedWinRunnerNums.has(r.numPmu);
        const openPriorityBoost = highHitPriorityOnOpen ? -0.015 : 0;
        isWinToPlaceConverted = convertedToPlaceSet.has(i) && consensus >= 55 && rawPlace[i] >= 0.34;
        const convertedPlaceBoost = isWinToPlaceConverted ? -0.038 : 0;
        const liquidHighHitBoost =
          isLiquidProRace && rawPlace[i] >= 0.36 && consensus >= 56 && r.estPlaceOdds >= 1.50 ? -0.032 : 0;
        const exhaustedPlaceSurcharge =
          isExhaustedLateSteamer(r) && !isWinToPlaceConverted && r.currentOdds >= 6.0 ? lerp(0.020, 0.008, openness) : 0;
        const minPlaceFloor = isWinToPlaceConverted || liquidHighHitBoost < 0 ? 0.044 : 0.025;
        baseReqEv = Math.max(
          minPlaceFloor,
          elasticMinEv(strictReqEv, config.minEvPlace, Math.min(config.minEvPlace, 0.025), openness) +
            platSurchargePlace +
            favSurchargePlace +
            quintePlaceSurcharge +
            exhaustedPlaceSurcharge +
            (sameRunnerAlreadyBacked ? lerp(0.035, 0.008, openness) : 0) +
            openPriorityBoost +
            convertedPlaceBoost +
            liquidHighHitBoost,
        );
      }

      const slippageFactorPlace = enablePoolModel
        ? computePoolSlippageFactor(effPlaceProb, Math.max(0.02, r.marketPlaceProb), raceAllocation, isForeignRace, true)
        : 1.0;
      const slippageEvSurchargePlace = slippageFactorPlace < 0.999 ? (1 / slippageFactorPlace - 1) * 0.35 : 0;
      const ensAgreementPlace = r.signals.ensembleAgreement ?? 70;
      const regimeEvSurchargePlace = enableRegimeFilter
        ? ensAgreementPlace < 48
          ? 0.025
          : ensAgreementPlace < 58
            ? 0.008
            : 0
        : 0;
      const regimeScoreBoostPlace = enableRegimeFilter
        ? ensAgreementPlace >= 80
          ? 1.10
          : ensAgreementPlace < 48
            ? 0.88
            : 1.0
        : 1.0;

      // Syndicate smart-money Place-to-Win flow bonus (when sharp money loads Simple Placé vs Win)
      const flowAnomaly = r.signals.placeWinFlowAnomaly ?? 0;
      const flowEvRelief = flowAnomaly >= 0.16 ? -Math.min(0.02, (flowAnomaly - 0.14) * 0.04) : flowAnomaly <= -0.22 ? 0.025 : 0;
      const flowScoreBoost = flowAnomaly >= 0.16 ? 1.12 : flowAnomaly <= -0.22 ? 0.88 : 1.0;

      const requiredEv = Math.max(
        0.015,
        baseReqEv +
          slippageEvSurchargePlace +
          regimeEvSurchargePlace +
          flowEvRelief +
          (isStrongContrarianPlace ? Math.min(0.015, adj.evPenalty) : adj.evPenalty),
      );
      if (ev >= requiredEv && effPlaceProb >= minProbPlace) {
        const rankBonus = focusTopModelHighHit ? (isStrongContrarianPlace ? 1.38 : isTopModelContender ? 1.15 : 0.90) : 1.0;
        const consensusBoost =
          (focusTopModelHighHit ? 0.72 + 0.005 * consensus : 0.70 + 0.006 * consensus) +
          (isWinToPlaceConverted ? 0.08 : 0);
        const score = focusTopModelHighHit
          ? (ev * consensusBoost * rankBonus * regimeScoreBoostPlace * flowScoreBoost * Math.sqrt(effPlaceProb)) / Math.sqrt(Math.max(1.3, effPlaceOdds))
          : (ev * consensusBoost * regimeScoreBoostPlace * flowScoreBoost) / Math.sqrt(Math.max(1.4, effPlaceOdds));
        candidates.push({
          idx: i,
          score,
          baseReqEv: Math.max(0.015, baseReqEv + slippageEvSurchargePlace + regimeEvSurchargePlace + flowEvRelief),
          prob: effPlaceProb,
          estOdds: effPlaceOdds,
        });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    let added = 0;
    for (let c = 0; c < candidates.length && added < maxPlacePerRace; c++) {
      if (simpleRaceStakeUsed >= maxSimpleRaceStake - 0.5) break;
      const cand = candidates[c];
      const req = c === 0 ? cand.baseReqEv : cand.baseReqEv + lerp(0.025, 0.01, openness);
      const beforeLen = tickets.length;
      if (
        addTicket(
          'SIMPLE_PLACE',
          [cand.idx],
          cand.prob,
          cand.estOdds,
          req,
          runners[cand.idx].currentOdds,
          consensusOf(runners[cand.idx]),
        )
      ) {
        added++;
        if (tickets.length > beforeLen) {
          simpleRaceStakeUsed += tickets[tickets.length - 1].recommendedStake;
        }
      }
    }
  }

  // Rank contenders using calibrated win+place strength modulated by multi-signal consensus & consistency
  const rankedByPlaceAll = runners
    .map((r, i) => ({
      i,
      driftTrap: hasLateDriftTrap(r),
      score:
        (0.45 * winProbs[i] + 0.55 * placeStrengths[i]) *
        (0.92 + 0.0016 * consensusOf(r) + 0.03 * (r.signals.consistencyScore ?? 0)) *
        (r.signals.daiRisk > 0.38 ? 0.82 : 1.0),
    }))
    .sort((a, b) => b.score - a.score);
  const filteredTop = antiLateDrift ? rankedByPlaceAll.filter((x) => !x.driftTrap) : rankedByPlaceAll;
  const topByPlace = (filteredTop.length >= 5 ? filteredTop : rankedByPlaceAll)
    .slice(0, Math.min(8, n))
    .map((x) => x.i);

  const valueRunners = runners
    .map((r, i) => ({
      i,
      placeEv: rawPlace[i] * r.estPlaceOdds - 1,
      p: rawPlace[i],
      dai: r.signals.daiRisk,
      cons: r.signals.consistencyScore ?? 0,
      driftTrap: hasLateDriftTrap(r),
    }))
    .filter((x) => (!antiLateDrift || !x.driftTrap) && x.p >= 0.17 && x.placeEv > 0.05 && x.dai <= 0.30 && x.cons >= -0.25)
    .sort((a, b) => b.placeEv - a.placeEv)
    .slice(0, 2)
    .map((x) => x.i);

  // Unified quality & market-efficiency guardrails for all exotic combinations
  const platSurchargeExotic = discipline === 'PLAT' ? lerp(0.045, 0.018, openness) : 0;
  const isCleanExoticCombo = (idxs: number[], maxDai: number, minConsensus: number): boolean => {
    if (avgConsensusOf(idxs) < minConsensus) return false;
    for (const idx of idxs) {
      const r = runners[idx];
      if (r.signals.daiRisk > maxDai) return false;
      if (r.signals.trainerAdvice === 'NEGATIF' && openness < 0.85) return false;
      if (antiLateDrift && hasLateDriftTrap(r)) return false;
      if (r.signals.driftTotal <= -0.35 && r.signals.lateSteam <= 0 && openness < 0.75) return false;
    }
    return true;
  };

  // 3. COUPLE GAGNANT — standard pool by default; Top 3 high-hit capped pool when focusTopModelHighHit is enabled
  if (enabled.has('COUPLE_GAGNANT') && effectiveRunnersCount >= FORMAT_SPECS.COUPLE_GAGNANT.minRunners && topByPlace.length >= 2) {
    const spec = FORMAT_SPECS.COUPLE_GAGNANT;
    const minEvCg =
      elasticMinEv(
        Math.max(config.minEvExotic, focusTopModelHighHit ? 0.22 : 0.20),
        Math.max(config.minEvExotic * (focusTopModelHighHit ? 0.95 : 0.9), focusTopModelHighHit ? 0.14 : 0.11),
        Math.min(config.minEvExotic, focusTopModelHighHit ? 0.08 : 0.055),
        openness,
      ) + platSurchargeExotic;
    const minProbCg = Math.max(
      focusTopModelHighHit ? lerp(0.12, 0.08, openness) : lerp(0.062, 0.022, openness),
      userMinBetProb,
    );
    const maxOddsCg = focusTopModelHighHit ? lerp(12.0, 16.0, openness) : 100;
    const maxDaiCg = focusTopModelHighHit ? lerp(0.24, 0.30, openness) : lerp(0.30, 0.40, openness);
    const minConsCg = focusTopModelHighHit ? lerp(54, 46, openness) : lerp(49, 39, openness);
    const poolCg = focusTopModelHighHit
      ? topByPlace.slice(0, 3)
      : openness >= 0.45
        ? Array.from(new Set([...topByPlace.slice(0, 6), ...valueRunners]))
        : topByPlace.slice(0, 5);
    const maxCgTickets = focusTopModelHighHit ? 1 : openness >= 0.75 ? 2 : 1;
    const liveCgMap = poolContext?.livePoolCombis?.coupleGagnant;
    const liveCgTotalEur = poolContext?.livePoolCombis?.coupleGagnantTotalEur ?? 0;

    const cgCandidates: Array<{ pair: [number, number]; prob: number; odds: number; score: number; evAdj: number }> = [];
    for (let a = 0; a < poolCg.length; a++) {
      for (let b = a + 1; b < poolCg.length; b++) {
        const pair: [number, number] = [poolCg[a], poolCg[b]];
        if (!isCleanExoticCombo(pair, maxDaiCg, minConsCg)) continue;
        const mProb = unorderedTopKProb(pair, winProbs, placeStrengths, 2);
        const mktP = unorderedTopKProb(pair, mktWin, mktPlaceStrengths, 2);
        const theoOdds = Math.min(100, Math.max(2.2, (1 - spec.takeoutRate) / Math.max(0.005, mktP)));
        const poolOdds = liveCgMap?.[sortedNumKey([runners[pair[0]].numPmu, runners[pair[1]].numPmu])];
        const arb = computeExoticPoolArbitrage(poolOdds, theoOdds, liveCgTotalEur);
        const estOdds = arb.estOdds;
        if (estOdds > maxOddsCg) continue;
        const ev = mProb * estOdds - 1;
        const reqCandEv = Math.max(0.03, minEvCg + arb.evAdjust);
        const score = focusTopModelHighHit
          ? (ev * Math.sqrt(mProb) * arb.scoreMult) / Math.sqrt(Math.max(2.0, estOdds))
          : (ev * arb.scoreMult) / Math.sqrt(Math.max(2.0, estOdds));
        if (ev > reqCandEv && mProb >= minProbCg) {
          cgCandidates.push({ pair, prob: mProb, odds: estOdds, score, evAdj: arb.evAdjust });
        }
      }
    }
    cgCandidates.sort((a, b) => b.score - a.score);
    let added = 0;
    for (const c of cgCandidates) {
      if (added >= maxCgTickets) break;
      const req = Math.max(0.03, minEvCg + c.evAdj + added * 0.03);
      if (addTicket('COUPLE_GAGNANT', c.pair, c.prob, c.odds, req)) added++;
    }
  }

  // 4. COUPLE PLACE — standard pool by default; Top 4 high-hit capped pool when focusTopModelHighHit is enabled
  if (enabled.has('COUPLE_PLACE') && effectiveRunnersCount >= FORMAT_SPECS.COUPLE_PLACE.minRunners && topByPlace.length >= 2) {
    const spec = FORMAT_SPECS.COUPLE_PLACE;
    const minEvCp = Math.max(
      focusTopModelHighHit ? 0.04 : 0.02,
      elasticMinEv(
        Math.max(config.minEvExotic, focusTopModelHighHit ? 0.16 : 0.15),
        Math.max(config.minEvExotic * (focusTopModelHighHit ? 0.85 : 0.78), focusTopModelHighHit ? 0.10 : 0.085),
        Math.min(config.minEvExotic, focusTopModelHighHit ? 0.05 : 0.035),
        openness,
      ) +
        platSurchargeExotic -
        (highHitPriorityOnOpen ? (focusTopModelHighHit ? 0.010 : 0.015) : 0),
    );
    const minProbCp = Math.max(
      focusTopModelHighHit ? lerp(0.22, 0.14, openness) : lerp(0.10, 0.035, openness),
      userMinBetProb,
    );
    const maxOddsCp = focusTopModelHighHit ? lerp(8.5, 11.5, openness) : 100;
    const maxDaiCp = focusTopModelHighHit ? lerp(0.25, 0.32, openness) : lerp(0.30, 0.40, openness);
    const minConsCp = focusTopModelHighHit ? lerp(54, 46, openness) : lerp(50, 40, openness);
    const poolCp = focusTopModelHighHit
      ? topByPlace.slice(0, openness >= 0.80 ? 5 : 4)
      : openness >= 0.35 || highHitPriorityOnOpen
        ? Array.from(new Set([...topByPlace.slice(0, 8), ...valueRunners]))
        : topByPlace.slice(0, 6);
    const maxCpTickets = focusTopModelHighHit
      ? openness >= 0.75
        ? 2
        : 1
      : highHitPriorityOnOpen || openness >= 0.75
        ? 3
        : openness >= 0.35
          ? 2
          : 1;
    const liveCpMap = poolContext?.livePoolCombis?.couplePlace;
    const liveCpTotalEur = poolContext?.livePoolCombis?.couplePlaceTotalEur ?? 0;

    const cpCandidates: Array<{ pair: [number, number]; prob: number; odds: number; score: number; evAdj: number }> = [];
    for (let a = 0; a < poolCp.length; a++) {
      for (let b = a + 1; b < poolCp.length; b++) {
        const pair: [number, number] = [poolCp[a], poolCp[b]];
        if (!isCleanExoticCombo(pair, maxDaiCp, minConsCp)) continue;
        const mProb = unorderedTopKProb(pair, winProbs, placeStrengths, 3);
        const mktP = unorderedTopKProb(pair, mktWin, mktPlaceStrengths, 3);
        const theoOdds = estimatePmuCouplePlaceOdds(mktP, spec.takeoutRate);
        const poolOdds = liveCpMap?.[sortedNumKey([runners[pair[0]].numPmu, runners[pair[1]].numPmu])];
        const arb = computeExoticPoolArbitrage(poolOdds, theoOdds, liveCpTotalEur);
        const estOdds = arb.estOdds;
        if (estOdds > maxOddsCp) continue;
        const ev = mProb * estOdds - 1;
        const reqCandEv = Math.max(0.02, minEvCp + arb.evAdjust);
        const score = focusTopModelHighHit
          ? (ev * Math.sqrt(mProb) * arb.scoreMult * (0.75 + 0.005 * avgConsensusOf(pair))) / Math.sqrt(Math.max(1.8, estOdds))
          : (ev * arb.scoreMult * (0.75 + 0.005 * avgConsensusOf(pair))) / Math.sqrt(Math.max(1.8, estOdds));
        if (ev > reqCandEv && mProb >= minProbCp) {
          cpCandidates.push({ pair, prob: mProb, odds: estOdds, score, evAdj: arb.evAdjust });
        }
      }
    }
    cpCandidates.sort((a, b) => b.score - a.score);
    let added = 0;
    for (const c of cpCandidates) {
      if (added >= maxCpTickets) break;
      const req = Math.max(0.02, minEvCp + c.evAdj + added * 0.025);
      if (addTicket('COUPLE_PLACE', c.pair, c.prob, c.odds, req)) added++;
    }
  }

  // 5. 2sur4 — calibrated 73% payback curve: requires dual-leg positive Place edge so both horses clear the 27% takeout
  if (enabled.has('DEUX_SUR_QUATRE') && effectiveRunnersCount >= FORMAT_SPECS.DEUX_SUR_QUATRE.minRunners && topByPlace.length >= 2) {
    const pool2s4 = Array.from(
      new Set([...topByPlace.slice(0, openness >= 0.45 || highHitPriorityOnOpen ? 8 : 6), ...valueRunners]),
    );
    const minEv2s4 = Math.max(
      0.03,
      elasticMinEv(
        Math.max(0.13, config.minEvExotic * 0.90),
        Math.max(0.085, config.minEvExotic * 0.62),
        Math.min(0.035, config.minEvExotic * 0.35),
        openness,
      ) +
        platSurchargeExotic -
        (highHitPriorityOnOpen ? 0.01 : 0),
    );
    const minProb2s4 = Math.max(lerp(0.22, 0.12, openness), userMinBetProb);
    const maxOdds2s4 = lerp(5.5, 8.5, openness);
    const maxDai2s4 = lerp(0.26, 0.36, openness);
    const minCons2s4 = lerp(50, 41, openness);
    const minLegPlaceEv = lerp(0.03, -0.02, openness);
    const max2s4Tickets = highHitPriorityOnOpen || openness >= 0.75 ? 2 : 1;
    const live2s4Map = poolContext?.livePoolCombis?.deuxSurQuatre;
    const live2s4TotalEur = poolContext?.livePoolCombis?.deuxSurQuatreTotalEur ?? 0;

    const spec = FORMAT_SPECS.DEUX_SUR_QUATRE;
    const candidates2s4: Array<{ pair: [number, number]; prob: number; odds: number; score: number; evAdj: number }> = [];
    for (let a = 0; a < pool2s4.length; a++) {
      for (let b = a + 1; b < pool2s4.length; b++) {
        const pair: [number, number] = [pool2s4[a], pool2s4[b]];
        if (!isCleanExoticCombo(pair, maxDai2s4, minCons2s4)) continue;
        // Require both legs to carry non-negative Place value (avoids piggybacking a value pick on an overbet favorite)
        const legEvA = rawPlace[pair[0]] * runners[pair[0]].estPlaceOdds - 1;
        const legEvB = rawPlace[pair[1]] * runners[pair[1]].estPlaceOdds - 1;
        if (legEvA < minLegPlaceEv || legEvB < minLegPlaceEv) continue;
        const mProb = unorderedTopKProb(pair, winProbs, placeStrengths, 4);
        const theoOdds = estimatePmuDeuxSurQuatreOdds(pair, mktWin, mktPlaceStrengths, spec.takeoutRate);
        const poolOdds = live2s4Map?.[sortedNumKey([runners[pair[0]].numPmu, runners[pair[1]].numPmu])];
        const arb = computeExoticPoolArbitrage(poolOdds, theoOdds, live2s4TotalEur);
        const estOdds = arb.estOdds;
        const ev = mProb * estOdds - 1;
        const reqCandEv = Math.max(0.025, minEv2s4 + arb.evAdjust);
        const score = (ev * arb.scoreMult * (0.75 + 0.005 * avgConsensusOf(pair))) / Math.sqrt(Math.max(1.8, estOdds));
        if (ev > reqCandEv && mProb >= minProb2s4 && estOdds <= maxOdds2s4) {
          candidates2s4.push({ pair, prob: mProb, odds: estOdds, score, evAdj: arb.evAdjust });
        }
      }
    }
    candidates2s4.sort((a, b) => b.score - a.score);
    let added = 0;
    for (const c of candidates2s4) {
      if (added >= max2s4Tickets) break;
      const req = Math.max(0.025, minEv2s4 + c.evAdj + added * 0.03);
      if (addTicket('DEUX_SUR_QUATRE', c.pair, c.prob, c.odds, req)) added++;
    }
  }

  // 6. TRIO — stricter high-takeout 28% filter + unified quality guardrails
  if (enabled.has('TRIO') && effectiveRunnersCount >= FORMAT_SPECS.TRIO.minRunners && topByPlace.length >= 3) {
    const spec = FORMAT_SPECS.TRIO;
    const liveTrioMap = poolContext?.livePoolCombis?.trio;
    const liveTrioWeight = Math.min(0.75, ((poolContext?.livePoolCombis?.trioTotalEur ?? 0) / 3000));
    const hasLiveTrioPool = Boolean(liveTrioMap && liveTrioWeight > 0.25);
    const minEvTrio =
      elasticMinEv(
        Math.max(config.minEvExotic + 0.18, 0.34),
        Math.max(config.minEvExotic + 0.10, 0.24),
        Math.max(config.minEvExotic, 0.14),
        openness,
      ) +
      platSurchargeExotic -
      (hasLiveTrioPool ? 0.06 : 0);
    const minProbTrio = Math.max(lerp(0.055, 0.022, openness), userMinBetProb);
    const maxDaiTrio = lerp(0.30, 0.40, openness);
    const minConsTrio = lerp(52, 42, openness);
    const poolTrio =
      openness >= 0.30
        ? Array.from(new Set([...topByPlace.slice(0, 6), ...valueRunners]))
        : topByPlace.slice(0, 4);
    const maxTrioTickets = openness >= 0.85 ? 2 : 1;

    const trioCandidates: Array<{ tri: number[]; prob: number; odds: number; score: number }> = [];
    for (let a = 0; a < poolTrio.length; a++) {
      for (let b = a + 1; b < poolTrio.length; b++) {
        for (let c = b + 1; c < poolTrio.length; c++) {
          const tri = [poolTrio[a], poolTrio[b], poolTrio[c]];
          if (!isCleanExoticCombo(tri, maxDaiTrio, minConsTrio)) continue;
          const mProb = unorderedTopKProb(tri, winProbs, placeStrengths, 3);
          const mktP = unorderedTopKProb(tri, mktWin, mktPlaceStrengths, 3);
          const theoOdds = Math.min(280, Math.max(4.5, (1 - spec.takeoutRate) / Math.max(0.0025, mktP)));
          const poolOdds =
            liveTrioMap?.[sortedNumKey([runners[tri[0]].numPmu, runners[tri[1]].numPmu, runners[tri[2]].numPmu])];
          const estOdds =
            poolOdds && liveTrioWeight > 0.15
              ? Number((liveTrioWeight * poolOdds + (1 - liveTrioWeight) * theoOdds).toFixed(2))
              : theoOdds;
          const ev = mProb * estOdds - 1;
          const score = ev / Math.sqrt(Math.max(4.0, estOdds));
          if (ev >= minEvTrio && mProb >= minProbTrio) {
            trioCandidates.push({ tri, prob: mProb, odds: estOdds, score });
          }
        }
      }
    }
    trioCandidates.sort((a, b) => b.score - a.score);
    let added = 0;
    for (const c of trioCandidates) {
      if (added >= maxTrioTickets) break;
      const req = minEvTrio + added * 0.04;
      if (addTicket('TRIO', c.tri, c.prob, c.odds, req)) added++;
    }
  }

  // 7. MULTI (en 5 — Top 4 contained in 5-horse selection: Stern 4th-place calibration + quality guardrails)
  if (enabled.has('MULTI') && effectiveRunnersCount >= FORMAT_SPECS.MULTI.minRunners && topByPlace.length >= 5) {
    const spec = FORMAT_SPECS.MULTI;
    const minEvMulti =
      elasticMinEv(
        Math.max(config.minEvExotic + 0.18, 0.34),
        Math.max(config.minEvExotic + 0.08, 0.22),
        Math.min(config.minEvExotic, 0.10),
        openness,
      ) + platSurchargeExotic;
    const minProbMulti = Math.max(lerp(0.075, 0.030, openness), userMinBetProb);
    const maxDaiMulti = lerp(0.30, 0.40, openness);
    const minConsMulti = lerp(52, 43, openness);

    const candidateFives: number[][] = [];
    if (openness >= 0.25) {
      const poolMulti = Array.from(new Set([...topByPlace.slice(0, 6), ...valueRunners])).slice(0, 7);
      for (let a = 0; a < poolMulti.length; a++) {
        for (let b = a + 1; b < poolMulti.length; b++) {
          for (let c = b + 1; c < poolMulti.length; c++) {
            for (let d = c + 1; d < poolMulti.length; d++) {
              for (let e = d + 1; e < poolMulti.length; e++) {
                candidateFives.push([poolMulti[a], poolMulti[b], poolMulti[c], poolMulti[d], poolMulti[e]]);
              }
            }
          }
        }
      }
    } else {
      candidateFives.push(topByPlace.slice(0, 5));
    }

    let bestFive: number[] | null = null;
    let bestProb = 0;
    let bestOdds = 0;
    let bestScore = 0;
    for (const five of candidateFives) {
      if (!isCleanExoticCombo(five, maxDaiMulti, minConsMulti)) continue;
      const mProb = unorderedTopKProb(five, winProbs, placeStrengths, 4);
      const mktP = unorderedTopKProb(five, mktWin, mktPlaceStrengths, 4);
      const estOdds = Math.min(200, Math.max(2.2, (1 - spec.takeoutRate) / Math.max(0.0035, mktP)));
      const ev = mProb * estOdds - 1;
      const score = ev / Math.sqrt(Math.max(4.0, estOdds));
      if (ev >= minEvMulti && mProb >= minProbMulti && score > bestScore) {
        bestScore = score;
        bestFive = five;
        bestProb = mProb;
        bestOdds = estOdds;
      }
    }
    if (bestFive) {
      addTicket('MULTI', bestFive, bestProb, bestOdds, minEvMulti);
    }
  }

  // 8. PICK5 — high-takeout 30% lottery guard + unified quality guardrails
  if (enabled.has('PICK5') && effectiveRunnersCount >= FORMAT_SPECS.PICK5.minRunners && topByPlace.length >= 5) {
    const spec = FORMAT_SPECS.PICK5;
    const minEvPick5 =
      elasticMinEv(
        Math.max(config.minEvExotic + 1.15, 1.35),
        Math.max(config.minEvExotic + 0.90, 1.10),
        0.85,
        openness,
      ) + platSurchargeExotic;
    const minProbPick5 = Math.max(lerp(0.11, 0.055, openness), userMinBetProb);
    const maxDaiPick5 = lerp(0.32, 0.42, openness);
    const minConsPick5 = lerp(52, 43, openness);
    const candidateFives: number[][] = [topByPlace.slice(0, 5)];
    if (openness >= 0.70 && topByPlace.length >= 6) {
      candidateFives.push([...topByPlace.slice(0, 4), topByPlace[5]]);
    }

    let bestFive: number[] | null = null;
    let bestProb = 0;
    let bestOdds = 0;
    let bestScore = 0;
    for (const five of candidateFives) {
      if (!isCleanExoticCombo(five, maxDaiPick5, minConsPick5)) continue;
      const mProb = unorderedTopKProb(five, winProbs, placeStrengths, 5);
      const mktP = unorderedTopKProb(five, mktWin, mktPlaceStrengths, 5);
      const estOdds = Math.min(500, Math.max(2.5, (1 - spec.takeoutRate) / Math.max(0.0014, mktP)));
      const ev = mProb * estOdds - 1;
      const score = ev / Math.sqrt(Math.max(10.0, estOdds));
      if (ev >= minEvPick5 && mProb >= minProbPick5 && score > bestScore) {
        bestScore = score;
        bestFive = five;
        bestProb = mProb;
        bestOdds = estOdds;
      }
    }
    if (bestFive) {
      addTicket('PICK5', bestFive, bestProb, bestOdds, minEvPick5);
    }
  }

  // 9. QUINTE+ (désordre — strictement sur course Événement PMU >= 14 partants)
  if (enabled.has('QUINTE') && isEventRace && effectiveRunnersCount >= FORMAT_SPECS.QUINTE.minRunners && topByPlace.length >= 5) {
    const spec = FORMAT_SPECS.QUINTE;
    const five = topByPlace.slice(0, 5);
    const maxDaiQuinte = lerp(0.32, 0.42, openness);
    const minConsQuinte = lerp(50, 42, openness);
    const mProb = unorderedTopKProb(five, winProbs, placeStrengths, 5);
    const mktP = unorderedTopKProb(five, mktWin, mktPlaceStrengths, 5);
    const estOdds = Math.min(1200, Math.max(3.0, (1 - spec.takeoutRate) / Math.max(0.0005, mktP)));
    const minEvQuinte =
      lerp(
        Math.max(config.minEvExotic + 0.16, 0.32),
        Math.max(config.minEvExotic + 0.06, 0.18),
        openness,
      ) + platSurchargeExotic;
    const minProbQuinte = Math.max(lerp(0.012, 0.006, openness), userMinBetProb);
    if (mProb >= minProbQuinte && isCleanExoticCombo(five, maxDaiQuinte, minConsQuinte)) {
      addTicket('QUINTE', five, mProb, estOdds, minEvQuinte);
    }
  }

  const dutchedTickets = applyProWinDutching(tickets);
  if (enablePortfolioKelly && dutchedTickets.length > 0) {
    const pk = applyCorrelatedPortfolioKelly(
      dutchedTickets,
      config,
      poolContext?.currentDrawdownPct ?? 0,
      activeBankroll,
    );
    if (pk.wasCapped) {
      poolContext?.onPortfolioKellyCapped?.();
    }
    return pk.tickets;
  }

  return dutchedTickets;
}
