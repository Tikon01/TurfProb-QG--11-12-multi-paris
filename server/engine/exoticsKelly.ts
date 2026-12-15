import type {
  BetFormat,
  Discipline,
  EngineConfig,
  OddsBracket,
  RecommendedTicket,
  RunnerPrediction,
} from '../../src/types/turf.ts';
import {
  checkPmuTicketHit,
  ENGINE_PMU_FORMATS,
  PMU_RULES,
  unorderedTopKProb,
  validatePmuBet,
  type PmuRuleSpec,
} from '../../src/lib/pmuRules.ts';
import { getOddsBracket } from './calibration.ts';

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
    const evPenalty = Math.min(0.28, -worstRoi * 1.85) * (1 - 0.65 * openness);
    const freezeCutoff = -0.048 - 0.095 * openness;
    const minScaleFloor = openness >= 0.25 ? openness * 0.42 : 0;
    const rawScale = 1 + worstRoi * (7.5 - 3.2 * openness);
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
  const gamma2 = 0.84;
  const gamma3 = 0.76;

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

export function estimatePmuPlaceOdds(marketPlaceProb: number, currentWinOdds: number, runnersCount: number): number {
  const takeout = FORMAT_SPECS.SIMPLE_PLACE.takeoutRate;
  const rawPlaceOdds = (1 - takeout) / Math.max(0.02, marketPlaceProb);
  const divisor = runnersCount <= 7 ? 2.15 : 2.95;
  const empiricalAnchor = 1 + (Math.max(1.1, currentWinOdds) - 1) / divisor;
  const blended = 0.65 * rawPlaceOdds + 0.35 * empiricalAnchor;
  return Number(Math.min(Math.max(1.1, blended), Math.max(1.3, currentWinOdds * 0.52 + 0.65)).toFixed(2));
}

export function computeFractionalKellyStake(
  modelProb: number,
  estOdds: number,
  format: BetFormat,
  config: EngineConfig,
  stakeScale = 1,
): { ev: number; kellyRaw: number; stake: number; varianceCap: number } {
  const spec = FORMAT_SPECS[format];
  const ev = modelProb * estOdds - 1;
  const kellyRaw = estOdds > 1.02 ? ev / (estOdds - 1) : 0;
  const varianceCap = Math.min(spec.maxBankrollPct, config.maxStakePct);

  if (ev <= 0 || kellyRaw <= 0 || stakeScale <= 0) {
    return { ev, kellyRaw: 0, stake: 0, varianceCap };
  }

  const appliedFraction = Math.min(varianceCap, config.kellyFraction * spec.varianceFactor * kellyRaw * stakeScale);
  const rawStake = config.bankroll * appliedFraction;
  if (rawStake < spec.minStakeEur) {
    const openness = getOpennessRatio(config);
    // Strict baseline: 2 sur 4 near-threshold rounding
    if (format === 'DEUX_SUR_QUATRE' && stakeScale >= 0.7 && rawStake >= 1.45 && kellyRaw >= 0.015) {
      return { ev, kellyRaw, stake: spec.minStakeEur, varianceCap };
    }
    // PMU base-stake rounding when openness >= 25%: account for inverse odds scaling on exotic Kelly fractions
    if (openness >= 0.25) {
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
        const minRatio = lerp(0.75, 0.40, openness);
        const minKelly = lerp(0.015, 0.007, openness);
        if (stakeScale >= 0.25 && rawStake >= spec.minStakeEur * minRatio && kellyRaw >= minKelly) {
          return { ev, kellyRaw, stake: spec.minStakeEur, varianceCap };
        }
      } else if (isExotic) {
        // Exotic odds (10-45+) yield smaller raw Kelly ratios ev/(odds-1) even at +15..25% EV
        const minRatio = lerp(0.55, 0.08, openness);
        const minKelly = lerp(0.0075, 0.0018, openness);
        const minExoticEv = lerp(0.10, 0.04, openness);
        if (
          ev >= minExoticEv &&
          stakeScale >= 0.25 &&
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
): RecommendedTicket[] {
  const n = runners.length;
  const effectiveRunnersCount = runnersCount > 0 ? Math.min(runnersCount, n) : n;
  if (effectiveRunnersCount < 2) return [];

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

  const runnerNumbers = runners.map((r) => r.numPmu);
  const winProbs = runners.map((r) => (useCalibrated ? r.winProb : r.rawWinProb));
  const rawPlace = runners.map((r) => (useCalibrated ? r.placeProb : r.rawPlaceProb));
  const sumPlace = rawPlace.reduce((s, v) => s + v, 0) || 1;
  const placeStrengths = rawPlace.map((p) => p / sumPlace);

  const mktWin = runners.map((r) => r.marketWinProb);
  const mktPlaceSum = runners.reduce((s, r) => s + r.marketPlaceProb, 0) || 1;
  const mktPlaceStrengths = runners.map((r) => r.marketPlaceProb / mktPlaceSum);

  const enabled = new Set(config.enabledFormats);
  const tickets: RecommendedTicket[] = [];

  const consensusOf = (r: RunnerPrediction): number => r.signals.signalConsensus ?? 50;
  const avgConsensusOf = (idxs: number[]): number =>
    idxs.length === 0
      ? 50
      : idxs.reduce((s, idx) => s + consensusOf(runners[idx]), 0) / idxs.length;

  const addTicket = (
    format: BetFormat,
    idxs: number[],
    modelProb: number,
    estOdds: number,
    minEv: number,
    refWinOdds: number | null = null,
    consensusScore = avgConsensusOf(idxs),
  ): boolean => {
    const spec = FORMAT_SPECS[format];
    if (effectiveRunnersCount < spec.minRunners) return false;
    if (spec.requiresEventRace && !isEventRace) return false;
    if (modelProb < userMinBetProb) return false;

    let effectiveMinEv = minEv;
    let stakeScale = 1;
    if (adaptivePolicy && discipline) {
      const adj = adaptivePolicy.getAdjustment(discipline, format, refWinOdds, openness);
      effectiveMinEv += adj.evPenalty;
      if (adj.stakeScale <= 0) {
        // Only re-enter a frozen pocket if model edge + multi-signal consensus are strong
        const evNow = modelProb * estOdds - 1;
        if (evNow >= minEv + lerp(0.22, 0.10, openness) && consensusScore >= 58) {
          stakeScale = lerp(0.35, 0.55, openness);
        } else {
          return false;
        }
      } else {
        stakeScale = adj.stakeScale;
      }
    }

    const { ev, kellyRaw, stake, varianceCap } = computeFractionalKellyStake(
      modelProb,
      estOdds,
      format,
      config,
      stakeScale,
    );
    if (ev < effectiveMinEv || stake < spec.minStakeEur) return false;

    const selection = idxs.map((i) => runners[i].numPmu);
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
    const payoutReturn = isHit ? Number((stake * estOdds).toFixed(2)) : 0;
    const netProfit = isHit !== null ? Number((payoutReturn - stake).toFixed(2)) : 0;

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
    });
    return true;
  };

  // 1. SIMPLE GAGNANT — unlock solid zone (2.3–3.2) & smooth EV floor via openness
  if (enabled.has('SIMPLE_GAGNANT') && effectiveRunnersCount >= FORMAT_SPECS.SIMPLE_GAGNANT.minRunners) {
    const minOddsWin = lerp(3.0, 2.3, openness);
    const maxOddsWin = lerp(20.0, 26.0, openness);
    const strictGateOdds = lerp(3.2, 2.6, openness);
    const minProbWin = Math.max(lerp(0.055, 0.042, openness), userMinBetProb);
    const maxWinPerRace = openness >= 0.72 ? 2 : 1;

    const candidates: Array<{ idx: number; score: number; baseReqEv: number }> = [];
    for (let i = 0; i < n; i++) {
      const r = runners[i];
      if (r.currentOdds < minOddsWin || r.currentOdds > maxOddsWin) continue;
      if (r.signals.trainerAdvice === 'NEGATIF' && openness < 0.85) continue;
      if (r.signals.daiRisk > lerp(0.36, 0.42, openness)) continue;
      if (r.signals.driftTotal <= -0.32 && r.signals.lateSteam <= 0 && openness < 0.75) continue;

      const ev = winProbs[i] * r.currentOdds - 1;
      const consensus = consensusOf(r);
      const steamSignal = r.signals.lateSteam + r.signals.finalSteam >= 0.16 || Boolean(r.signals.grossePrise);
      if (r.currentOdds < strictGateOdds) {
        const subEvFloor = Math.max(config.minEvWin + lerp(0.18, 0.02, openness), lerp(0.28, 0.08, openness));
        const solidSubAllowed = openness >= 0.35 && ev >= subEvFloor && consensus >= 55 && r.signals.daiRisk <= 0.25;
        if (!(ev >= subEvFloor && steamSignal) && !solidSubAllowed) {
          continue;
        }
      }

      const adj = adaptivePolicy && discipline
        ? adaptivePolicy.getAdjustment(discipline, 'SIMPLE_GAGNANT', r.currentOdds, openness)
        : { evPenalty: 0, stakeScale: 1, posteriorRoi: 0 };

      const strictReqEv =
        r.currentOdds < 6.0
          ? Math.max(config.minEvWin + 0.05, 0.14)
          : Math.max(config.minEvWin + 0.03, 0.11);
      const baseReqEv = lerp(strictReqEv, config.minEvWin, openness);
      const requiredEv = baseReqEv + adj.evPenalty;
      if (ev >= requiredEv && winProbs[i] >= minProbWin) {
        const consensusBoost = 0.72 + 0.006 * consensus;
        const score = (ev * consensusBoost) / Math.sqrt(Math.max(2, r.currentOdds));
        candidates.push({ idx: i, score, baseReqEv });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    let added = 0;
    for (let c = 0; c < candidates.length && added < maxWinPerRace; c++) {
      const cand = candidates[c];
      const req = c === 0 ? cand.baseReqEv : cand.baseReqEv + 0.03;
      if (
        addTicket(
          'SIMPLE_GAGNANT',
          [cand.idx],
          winProbs[cand.idx],
          runners[cand.idx].currentOdds,
          req,
          runners[cand.idx].currentOdds,
          consensusOf(runners[cand.idx]),
        )
      ) {
        added++;
      }
    }
  }

  // 2. SIMPLE PLACE — unlock 2.1–3.0 solid bases & allow 2 complementary placed horses when openness >= 35%
  if (enabled.has('SIMPLE_PLACE') && effectiveRunnersCount >= FORMAT_SPECS.SIMPLE_PLACE.minRunners) {
    const minOddsPlace = lerp(3.0, 2.1, openness);
    const maxOddsPlace = lerp(16.5, 22.0, openness);
    const minEstPlaceOdds = lerp(1.50, 1.35, openness);
    const maxDaiPlace = lerp(0.29, 0.35, openness);
    const minProbPlace = Math.max(lerp(0.25, 0.20, openness), userMinBetProb);
    const maxPlacePerRace = openness >= 0.35 ? 2 : 1;

    const candidates: Array<{ idx: number; score: number; baseReqEv: number }> = [];
    for (let i = 0; i < n; i++) {
      const r = runners[i];
      if (r.currentOdds < minOddsPlace || r.currentOdds > maxOddsPlace || r.estPlaceOdds < minEstPlaceOdds) continue;
      if (r.signals.daiRisk > maxDaiPlace) continue;
      if (r.signals.trainerAdvice === 'NEGATIF' && openness < 0.85) continue;

      const consensus = consensusOf(r);
      const ev = rawPlace[i] * r.estPlaceOdds - 1;
      if (r.signals.marketTag === 'DRIFTER' && !(openness >= 0.75 && ev >= config.minEvPlace + 0.08)) {
        continue;
      }
      // Guardrail on sub-3.0 solid odds zone
      if (r.currentOdds < 3.0 && !(rawPlace[i] >= 0.44 && r.signals.daiRisk <= 0.25 && consensus >= 50)) {
        continue;
      }

      const adj = adaptivePolicy && discipline
        ? adaptivePolicy.getAdjustment(discipline, 'SIMPLE_PLACE', r.currentOdds, openness)
        : { evPenalty: 0, stakeScale: 1, posteriorRoi: 0 };

      const strictReqEv =
        r.currentOdds < 6.0
          ? Math.max(config.minEvPlace + 0.055, 0.115)
          : r.currentOdds < 12.0
            ? Math.max(config.minEvPlace + 0.04, 0.105)
            : Math.max(config.minEvPlace + 0.03, 0.095);
      const baseReqEv = lerp(strictReqEv, config.minEvPlace, openness);
      const requiredEv = baseReqEv + adj.evPenalty;
      if (ev >= requiredEv && rawPlace[i] >= minProbPlace) {
        const consensusBoost = 0.70 + 0.006 * consensus;
        const score = (ev * consensusBoost) / Math.sqrt(Math.max(1.4, r.estPlaceOdds));
        candidates.push({ idx: i, score, baseReqEv });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    let added = 0;
    for (let c = 0; c < candidates.length && added < maxPlacePerRace; c++) {
      const cand = candidates[c];
      const req = c === 0 ? cand.baseReqEv : cand.baseReqEv + lerp(0.02, 0.0, openness);
      if (
        addTicket(
          'SIMPLE_PLACE',
          [cand.idx],
          rawPlace[cand.idx],
          runners[cand.idx].estPlaceOdds,
          req,
          runners[cand.idx].currentOdds,
          consensusOf(runners[cand.idx]),
        )
      ) {
        added++;
      }
    }
  }

  // Rank contenders using calibrated win+place strength modulated by multi-signal consensus
  const topByPlace = runners
    .map((r, i) => ({
      i,
      score:
        (0.45 * winProbs[i] + 0.55 * placeStrengths[i]) *
        (0.92 + 0.0016 * consensusOf(r)) *
        (r.signals.daiRisk > 0.40 ? 0.85 : 1.0),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(8, n))
    .map((x) => x.i);

  const valueRunners = runners
    .map((r, i) => ({
      i,
      placeEv: rawPlace[i] * r.estPlaceOdds - 1,
      p: rawPlace[i],
      dai: r.signals.daiRisk,
    }))
    .filter((x) => x.p >= 0.16 && x.placeEv > 0.05 && x.dai <= 0.32)
    .sort((a, b) => b.placeEv - a.placeEv)
    .slice(0, 2)
    .map((x) => x.i);

  // 3. COUPLE GAGNANT
  if (enabled.has('COUPLE_GAGNANT') && effectiveRunnersCount >= FORMAT_SPECS.COUPLE_GAGNANT.minRunners && topByPlace.length >= 2) {
    const spec = FORMAT_SPECS.COUPLE_GAGNANT;
    const minEvCg = lerp(Math.max(config.minEvExotic, 0.18), Math.max(config.minEvExotic, 0.06), openness);
    const minProbCg = Math.max(lerp(0.045, 0.018, openness), userMinBetProb);
    const poolCg =
      openness >= 0.45
        ? Array.from(new Set([...topByPlace.slice(0, 7), ...valueRunners]))
        : topByPlace.slice(0, 5);
    const maxCgTickets = openness >= 0.70 ? 2 : 1;

    const cgCandidates: Array<{ pair: [number, number]; prob: number; odds: number; score: number }> = [];
    for (let a = 0; a < poolCg.length; a++) {
      for (let b = a + 1; b < poolCg.length; b++) {
        const pair: [number, number] = [poolCg[a], poolCg[b]];
        const mProb = unorderedTopKProb(pair, winProbs, placeStrengths, 2);
        const mktP = unorderedTopKProb(pair, mktWin, mktPlaceStrengths, 2);
        const estOdds = Math.min(120, Math.max(2.2, (1 - spec.takeoutRate) / Math.max(0.005, mktP)));
        const ev = mProb * estOdds - 1;
        const score = ev / Math.sqrt(Math.max(2.0, estOdds));
        if (ev > minEvCg && mProb >= minProbCg) {
          cgCandidates.push({ pair, prob: mProb, odds: estOdds, score });
        }
      }
    }
    cgCandidates.sort((a, b) => b.score - a.score);
    let added = 0;
    for (const c of cgCandidates) {
      if (added >= maxCgTickets) break;
      if (addTicket('COUPLE_GAGNANT', c.pair, c.prob, c.odds, minEvCg)) added++;
    }
  }

  // 4. COUPLE PLACE — highest historical ROI (+73%): unlock up to 3 pairs when openness opens
  if (enabled.has('COUPLE_PLACE') && effectiveRunnersCount >= FORMAT_SPECS.COUPLE_PLACE.minRunners && topByPlace.length >= 2) {
    const spec = FORMAT_SPECS.COUPLE_PLACE;
    const minEvCp = lerp(Math.max(config.minEvExotic, 0.16), Math.max(config.minEvExotic, 0.05), openness);
    const minProbCp = Math.max(lerp(0.095, 0.032, openness), userMinBetProb);
    const poolCp =
      openness >= 0.35
        ? Array.from(new Set([...topByPlace.slice(0, 8), ...valueRunners]))
        : topByPlace.slice(0, 6);
    const maxCpTickets = openness >= 0.75 ? 3 : openness >= 0.35 ? 2 : 1;

    const cpCandidates: Array<{ pair: [number, number]; prob: number; odds: number; score: number }> = [];
    for (let a = 0; a < poolCp.length; a++) {
      for (let b = a + 1; b < poolCp.length; b++) {
        const pair: [number, number] = [poolCp[a], poolCp[b]];
        const mProb = unorderedTopKProb(pair, winProbs, placeStrengths, 3);
        const mktP = unorderedTopKProb(pair, mktWin, mktPlaceStrengths, 3);
        const estOdds = Math.min(45, Math.max(1.8, (1 - spec.takeoutRate) / Math.max(0.012, mktP)));
        const ev = mProb * estOdds - 1;
        const score = ev / Math.sqrt(Math.max(1.8, estOdds));
        if (ev > minEvCp && mProb >= minProbCp) {
          cpCandidates.push({ pair, prob: mProb, odds: estOdds, score });
        }
      }
    }
    cpCandidates.sort((a, b) => b.score - a.score);
    let added = 0;
    for (const c of cpCandidates) {
      if (added >= maxCpTickets) break;
      if (addTicket('COUPLE_PLACE', c.pair, c.prob, c.odds, minEvCp)) added++;
    }
  }

  // 5. 2sur4 — strong historical ROI (+52%): scan top 8 + value contenders, allow up to 3 pairs when openness opens
  if (enabled.has('DEUX_SUR_QUATRE') && effectiveRunnersCount >= FORMAT_SPECS.DEUX_SUR_QUATRE.minRunners && topByPlace.length >= 2) {
    const pool2s4 = Array.from(
      new Set([...topByPlace.slice(0, openness >= 0.45 ? 8 : 7), ...valueRunners]),
    );
    const minEv2s4 = lerp(
      Math.max(0.10, config.minEvExotic * 0.72),
      Math.max(0.03, config.minEvExotic * 0.45),
      openness,
    );
    const minProb2s4 = Math.max(lerp(0.14, 0.042, openness), userMinBetProb);
    const max2s4Tickets = openness >= 0.75 ? 3 : openness >= 0.35 ? 2 : 1;

    const spec = FORMAT_SPECS.DEUX_SUR_QUATRE;
    const candidates2s4: Array<{ pair: [number, number]; prob: number; odds: number; score: number }> = [];
    for (let a = 0; a < pool2s4.length; a++) {
      for (let b = a + 1; b < pool2s4.length; b++) {
        const pair: [number, number] = [pool2s4[a], pool2s4[b]];
        const mProb = unorderedTopKProb(pair, winProbs, placeStrengths, 4);
        const mktP = unorderedTopKProb(pair, mktWin, mktPlaceStrengths, 4);
        const estOdds = Math.min(32, Math.max(1.6, (1 - spec.takeoutRate) / Math.max(0.018, mktP)));
        const ev = mProb * estOdds - 1;
        const score = ev / Math.sqrt(Math.max(1.8, estOdds));
        if (ev > minEv2s4 && mProb >= minProb2s4) {
          candidates2s4.push({ pair, prob: mProb, odds: estOdds, score });
        }
      }
    }
    candidates2s4.sort((a, b) => b.score - a.score);
    let added = 0;
    for (const c of candidates2s4) {
      if (added >= max2s4Tickets) break;
      if (addTicket('DEUX_SUR_QUATRE', c.pair, c.prob, c.odds, minEv2s4)) added++;
    }
  }

  // 6. TRIO — optimize combination search across Top 6 (+ value runners) to clear 28% takeout with higher EV
  if (enabled.has('TRIO') && effectiveRunnersCount >= FORMAT_SPECS.TRIO.minRunners && topByPlace.length >= 3) {
    const spec = FORMAT_SPECS.TRIO;
    const minEvTrio = lerp(
      Math.max(config.minEvExotic + 0.08, 0.24),
      Math.max(config.minEvExotic, 0.08),
      openness,
    );
    const minProbTrio = Math.max(lerp(0.030, 0.012, openness), userMinBetProb);
    const poolTrio =
      openness >= 0.25
        ? Array.from(new Set([...topByPlace.slice(0, 6), ...valueRunners]))
        : topByPlace.slice(0, 3);
    const maxTrioTickets = openness >= 0.75 ? 2 : 1;

    const trioCandidates: Array<{ tri: number[]; prob: number; odds: number; score: number }> = [];
    for (let a = 0; a < poolTrio.length; a++) {
      for (let b = a + 1; b < poolTrio.length; b++) {
        for (let c = b + 1; c < poolTrio.length; c++) {
          const tri = [poolTrio[a], poolTrio[b], poolTrio[c]];
          const mProb = unorderedTopKProb(tri, winProbs, placeStrengths, 3);
          const mktP = unorderedTopKProb(tri, mktWin, mktPlaceStrengths, 3);
          const estOdds = Math.min(280, Math.max(4.5, (1 - spec.takeoutRate) / Math.max(0.0025, mktP)));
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
      if (addTicket('TRIO', c.tri, c.prob, c.odds, minEvTrio)) added++;
    }
  }

  // 7. MULTI (en 5 — Top 4 contained in 5-horse selection: scan all C(7,5) combinations from top contenders + value)
  if (enabled.has('MULTI') && effectiveRunnersCount >= FORMAT_SPECS.MULTI.minRunners && topByPlace.length >= 5) {
    const spec = FORMAT_SPECS.MULTI;
    const minEvMulti = lerp(
      Math.max(config.minEvExotic + 0.06, 0.22),
      Math.max(config.minEvExotic, 0.06),
      openness,
    );
    const minProbMulti = Math.max(lerp(0.042, 0.018, openness), userMinBetProb);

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
      const mProb = unorderedTopKProb(five, winProbs, placeStrengths, 4);
      const mktP = unorderedTopKProb(five, mktWin, mktPlaceStrengths, 4);
      const estOdds = Math.min(200, Math.max(5.5, (1 - spec.takeoutRate) / Math.max(0.0035, mktP)));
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

  // 8. PICK5 — high-takeout 30% bet: smooth thresholds controlled by openness
  if (enabled.has('PICK5') && effectiveRunnersCount >= FORMAT_SPECS.PICK5.minRunners && topByPlace.length >= 5) {
    const spec = FORMAT_SPECS.PICK5;
    const minEvPick5 = lerp(
      Math.max(config.minEvExotic + 0.75, 0.95),
      Math.max(config.minEvExotic + 0.12, 0.25),
      openness,
    );
    const minProbPick5 = Math.max(lerp(0.085, 0.025, openness), userMinBetProb);
    const candidateFives: number[][] = [topByPlace.slice(0, 5)];
    if (openness >= 0.35 && topByPlace.length >= 6) {
      candidateFives.push([...topByPlace.slice(0, 4), topByPlace[5]]);
    }

    let bestFive: number[] | null = null;
    let bestProb = 0;
    let bestOdds = 0;
    let bestScore = 0;
    for (const five of candidateFives) {
      const mProb = unorderedTopKProb(five, winProbs, placeStrengths, 5);
      const mktP = unorderedTopKProb(five, mktWin, mktPlaceStrengths, 5);
      const estOdds = Math.min(500, Math.max(15.0, (1 - spec.takeoutRate) / Math.max(0.0014, mktP)));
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
    const mProb = unorderedTopKProb(five, winProbs, placeStrengths, 5);
    const mktP = unorderedTopKProb(five, mktWin, mktPlaceStrengths, 5);
    const estOdds = Math.min(1200, Math.max(18.0, (1 - spec.takeoutRate) / Math.max(0.0005, mktP)));
    const minEvQuinte = lerp(
      Math.max(config.minEvExotic + 0.12, 0.28),
      Math.max(config.minEvExotic + 0.04, 0.16),
      openness,
    );
    const minProbQuinte = Math.max(lerp(0.010, 0.006, openness), userMinBetProb);
    if (mProb >= minProbQuinte) {
      addTicket('QUINTE', five, mProb, estOdds, minEvQuinte);
    }
  }

  return tickets;
}
