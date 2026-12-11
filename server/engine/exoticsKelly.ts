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
    const evPenalty = Math.min(0.28, -worstRoi * 1.85);
    const stakeScale = worstRoi <= -0.048 ? 0 : Math.max(0, Math.min(1, 1 + worstRoi * 7.5));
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
    // Allow 2 sur 4 (low-variance Top-4 bet with 3€ PMU base stake) when fractional Kelly is at least half the base stake and edge is solid
    if (format === 'DEUX_SUR_QUATRE' && stakeScale >= 0.7 && rawStake >= 1.45 && kellyRaw >= 0.015) {
      return { ev, kellyRaw, stake: spec.minStakeEur, varianceCap };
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

  const addTicket = (
    format: BetFormat,
    idxs: number[],
    modelProb: number,
    estOdds: number,
    minEv: number,
    refWinOdds: number | null = null,
    consensusScore = 50,
  ) => {
    const spec = FORMAT_SPECS[format];
    if (effectiveRunnersCount < spec.minRunners) return;
    if (spec.requiresEventRace && !isEventRace) return;

    let effectiveMinEv = minEv;
    let stakeScale = 1;
    if (adaptivePolicy && discipline) {
      const adj = adaptivePolicy.getAdjustment(discipline, format, refWinOdds);
      effectiveMinEv += adj.evPenalty;
      if (adj.stakeScale <= 0) {
        // Only re-enter a historically negative pocket if model edge + multi-signal consensus are exceptional
        const evNow = modelProb * estOdds - 1;
        if (evNow >= minEv + 0.22 && consensusScore >= 60) {
          stakeScale = 0.35;
        } else {
          return;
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
    if (ev < effectiveMinEv || stake < spec.minStakeEur) return;

    const selection = idxs.map((i) => runners[i].numPmu);
    const pmuCheck = validatePmuBet({
      format,
      runnersCount: effectiveRunnersCount,
      isEventRace,
      runnerNumbers,
      selection,
      stake,
    });
    if (!pmuCheck.valid) return;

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
  };

  const consensusOf = (r: RunnerPrediction): number => r.signals.signalConsensus ?? 50;

  // 1. SIMPLE GAGNANT — strictly eliminate favorites (< 2.0) and low-EV bets
  if (enabled.has('SIMPLE_GAGNANT') && effectiveRunnersCount >= FORMAT_SPECS.SIMPLE_GAGNANT.minRunners) {
    let bestIdx = -1;
    let bestScore = -1;
    let bestReqEv = config.minEvWin;
    for (let i = 0; i < n; i++) {
      const r = runners[i];
      if (r.currentOdds < 3.0 || r.currentOdds > 20) continue;
      if (r.signals.trainerAdvice === 'NEGATIF') continue;
      if (r.signals.daiRisk > 0.36) continue;
      if (r.signals.driftTotal <= -0.32 && r.signals.lateSteam <= 0) continue;

      const ev = winProbs[i] * r.currentOdds - 1;
      const consensus = consensusOf(r);
      const steamSignal = r.signals.lateSteam + r.signals.finalSteam >= 0.16 || Boolean(r.signals.grossePrise);
      if (r.currentOdds < 3.2 && !(ev >= Math.max(config.minEvWin + 0.18, 0.28) && steamSignal)) {
        continue;
      }

      const adj = adaptivePolicy && discipline
        ? adaptivePolicy.getAdjustment(discipline, 'SIMPLE_GAGNANT', r.currentOdds)
        : { evPenalty: 0, stakeScale: 1, posteriorRoi: 0 };

      const baseReqEv =
        r.currentOdds < 6.0
          ? Math.max(config.minEvWin + 0.05, 0.14)
          : Math.max(config.minEvWin + 0.03, 0.11);
      const requiredEv = baseReqEv + adj.evPenalty;
      if (ev >= requiredEv && winProbs[i] >= 0.055) {
        const consensusBoost = 0.72 + 0.006 * consensus;
        const score = (ev * consensusBoost) / Math.sqrt(Math.max(2, r.currentOdds));
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
          bestReqEv = baseReqEv;
        }
      }
    }
    if (bestIdx >= 0) {
      addTicket(
        'SIMPLE_GAGNANT',
        [bestIdx],
        winProbs[bestIdx],
        runners[bestIdx].currentOdds,
        bestReqEv,
        runners[bestIdx].currentOdds,
        consensusOf(runners[bestIdx]),
      );
    }
  }

  // 2. SIMPLE PLACE — strictly exclude favorites < 2.0 (and < 3.0 without steep edge) & low-EV bets
  if (enabled.has('SIMPLE_PLACE') && effectiveRunnersCount >= FORMAT_SPECS.SIMPLE_PLACE.minRunners) {
    let bestIdx = -1;
    let bestScore = -1;
    let bestReqEv = config.minEvPlace;
    for (let i = 0; i < n; i++) {
      const r = runners[i];
      if (r.currentOdds < 2.0 || r.currentOdds > 16.5 || r.estPlaceOdds < 1.50) continue;
      if (r.currentOdds < 3.0) continue;
      if (r.signals.daiRisk > 0.29) continue;
      if (r.signals.marketTag === 'DRIFTER') continue;
      if (r.signals.trainerAdvice === 'NEGATIF') continue;
      const consensus = consensusOf(r);

      const adj = adaptivePolicy && discipline
        ? adaptivePolicy.getAdjustment(discipline, 'SIMPLE_PLACE', r.currentOdds)
        : { evPenalty: 0, stakeScale: 1, posteriorRoi: 0 };

      const ev = rawPlace[i] * r.estPlaceOdds - 1;
      const baseReqEv =
        r.currentOdds < 6.0
          ? Math.max(config.minEvPlace + 0.055, 0.115)
          : r.currentOdds < 12.0
            ? Math.max(config.minEvPlace + 0.04, 0.105)
            : Math.max(config.minEvPlace + 0.03, 0.095);
      const requiredEv = baseReqEv + adj.evPenalty;
      if (ev >= requiredEv && rawPlace[i] >= 0.25) {
        const consensusBoost = 0.70 + 0.006 * consensus;
        const score = (ev * consensusBoost) / Math.sqrt(Math.max(1.5, r.estPlaceOdds));
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
          bestReqEv = baseReqEv;
        }
      }
    }
    if (bestIdx >= 0) {
      addTicket(
        'SIMPLE_PLACE',
        [bestIdx],
        rawPlace[bestIdx],
        runners[bestIdx].estPlaceOdds,
        bestReqEv,
        runners[bestIdx].currentOdds,
        consensusOf(runners[bestIdx]),
      );
    }
  }

  // Rank contenders using calibrated win+place strength modulated slightly by multi-signal consensus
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

  // 3. COUPLE GAGNANT
  if (enabled.has('COUPLE_GAGNANT') && effectiveRunnersCount >= FORMAT_SPECS.COUPLE_GAGNANT.minRunners && topByPlace.length >= 2) {
    let bestPair: [number, number] | null = null;
    let bestProb = 0;
    let bestOdds = 0;
    let bestScore = 0;
    const spec = FORMAT_SPECS.COUPLE_GAGNANT;
    const minEvCg = Math.max(config.minEvExotic, 0.18);
    for (let a = 0; a < Math.min(5, topByPlace.length); a++) {
      for (let b = a + 1; b < Math.min(5, topByPlace.length); b++) {
        const pair: [number, number] = [topByPlace[a], topByPlace[b]];
        const mProb = unorderedTopKProb(pair, winProbs, placeStrengths, 2);
        const mktP = unorderedTopKProb(pair, mktWin, mktPlaceStrengths, 2);
        const estOdds = Math.min(120, Math.max(2.2, (1 - spec.takeoutRate) / Math.max(0.005, mktP)));
        const ev = mProb * estOdds - 1;
        const score = ev / Math.sqrt(Math.max(2.0, estOdds));
        if (ev > minEvCg && mProb >= 0.045 && score > bestScore) {
          bestScore = score;
          bestPair = pair;
          bestProb = mProb;
          bestOdds = estOdds;
        }
      }
    }
    if (bestPair) addTicket('COUPLE_GAGNANT', bestPair, bestProb, bestOdds, minEvCg);
  }

  // 4. COUPLE PLACE
  if (enabled.has('COUPLE_PLACE') && effectiveRunnersCount >= FORMAT_SPECS.COUPLE_PLACE.minRunners && topByPlace.length >= 2) {
    let bestPair: [number, number] | null = null;
    let bestProb = 0;
    let bestOdds = 0;
    let bestScore = 0;
    const spec = FORMAT_SPECS.COUPLE_PLACE;
    const minEvCp = Math.max(config.minEvExotic, 0.16);
    for (let a = 0; a < Math.min(6, topByPlace.length); a++) {
      for (let b = a + 1; b < Math.min(6, topByPlace.length); b++) {
        const pair: [number, number] = [topByPlace[a], topByPlace[b]];
        const mProb = unorderedTopKProb(pair, winProbs, placeStrengths, 3);
        const mktP = unorderedTopKProb(pair, mktWin, mktPlaceStrengths, 3);
        const estOdds = Math.min(45, Math.max(1.8, (1 - spec.takeoutRate) / Math.max(0.012, mktP)));
        const ev = mProb * estOdds - 1;
        const score = ev / Math.sqrt(Math.max(1.8, estOdds));
        if (ev > minEvCp && mProb >= 0.095 && score > bestScore) {
          bestScore = score;
          bestPair = pair;
          bestProb = mProb;
          bestOdds = estOdds;
        }
      }
    }
    if (bestPair) addTicket('COUPLE_PLACE', bestPair, bestProb, bestOdds, minEvCp);
  }

  // 5. 2sur4 (lowest variance among exotics -> scan top 7 + high-consensus value contenders)
  if (enabled.has('DEUX_SUR_QUATRE') && effectiveRunnersCount >= FORMAT_SPECS.DEUX_SUR_QUATRE.minRunners && topByPlace.length >= 2) {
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
    const pool2s4 = Array.from(new Set([...topByPlace.slice(0, 7), ...valueRunners]));
    const minEv2s4 = Math.max(0.10, config.minEvExotic * 0.72);

    let bestPair: [number, number] | null = null;
    let bestProb = 0;
    let bestOdds = 0;
    let bestScore = 0;
    const spec = FORMAT_SPECS.DEUX_SUR_QUATRE;
    for (let a = 0; a < pool2s4.length; a++) {
      for (let b = a + 1; b < pool2s4.length; b++) {
        const pair: [number, number] = [pool2s4[a], pool2s4[b]];
        const mProb = unorderedTopKProb(pair, winProbs, placeStrengths, 4);
        const mktP = unorderedTopKProb(pair, mktWin, mktPlaceStrengths, 4);
        const estOdds = Math.min(32, Math.max(1.6, (1 - spec.takeoutRate) / Math.max(0.018, mktP)));
        const ev = mProb * estOdds - 1;
        const score = ev / Math.sqrt(Math.max(1.8, estOdds));
        if (ev > minEv2s4 && mProb >= 0.14 && score > bestScore) {
          bestScore = score;
          bestPair = pair;
          bestProb = mProb;
          bestOdds = estOdds;
        }
      }
    }
    if (bestPair) addTicket('DEUX_SUR_QUATRE', bestPair, bestProb, bestOdds, minEv2s4);
  }

  // 6. TRIO — tighten probability & EV floor to clear 28% takeout
  if (enabled.has('TRIO') && effectiveRunnersCount >= FORMAT_SPECS.TRIO.minRunners && topByPlace.length >= 3) {
    const spec = FORMAT_SPECS.TRIO;
    const tri = topByPlace.slice(0, 3);
    const mProb = unorderedTopKProb(tri, winProbs, placeStrengths, 3);
    const mktP = unorderedTopKProb(tri, mktWin, mktPlaceStrengths, 3);
    const estOdds = Math.min(280, Math.max(4.5, (1 - spec.takeoutRate) / Math.max(0.0025, mktP)));
    const minEvTrio = Math.max(config.minEvExotic + 0.08, 0.24);
    if (mProb >= 0.030) {
      addTicket('TRIO', tri, mProb, estOdds, minEvTrio);
    }
  }

  // 7. MULTI (en 5 — Top 4 contained in 5-horse selection: higher probability floor for better hit rate)
  if (enabled.has('MULTI') && effectiveRunnersCount >= FORMAT_SPECS.MULTI.minRunners && topByPlace.length >= 5) {
    const spec = FORMAT_SPECS.MULTI;
    const five = topByPlace.slice(0, 5);
    const mProb = unorderedTopKProb(five, winProbs, placeStrengths, 4);
    const mktP = unorderedTopKProb(five, mktWin, mktPlaceStrengths, 4);
    const estOdds = Math.min(200, Math.max(5.5, (1 - spec.takeoutRate) / Math.max(0.0035, mktP)));
    const minEvMulti = Math.max(config.minEvExotic + 0.06, 0.22);
    if (mProb >= 0.042) {
      addTicket('MULTI', five, mProb, estOdds, minEvMulti);
    }
  }

  // 8. PICK5 — high-takeout 30% bet: only enter when edge & top-5 concentration are exceptional
  if (enabled.has('PICK5') && effectiveRunnersCount >= FORMAT_SPECS.PICK5.minRunners && topByPlace.length >= 5) {
    const spec = FORMAT_SPECS.PICK5;
    const five = topByPlace.slice(0, 5);
    const mProb = unorderedTopKProb(five, winProbs, placeStrengths, 5);
    const mktP = unorderedTopKProb(five, mktWin, mktPlaceStrengths, 5);
    const estOdds = Math.min(500, Math.max(15.0, (1 - spec.takeoutRate) / Math.max(0.0014, mktP)));
    const minEvPick5 = Math.max(config.minEvExotic + 0.75, 0.95);
    if (mProb >= 0.085) {
      addTicket('PICK5', five, mProb, estOdds, minEvPick5);
    }
  }

  // 9. QUINTE+ (désordre — strictement sur course Événement PMU >= 14 partants)
  if (enabled.has('QUINTE') && isEventRace && effectiveRunnersCount >= FORMAT_SPECS.QUINTE.minRunners && topByPlace.length >= 5) {
    const spec = FORMAT_SPECS.QUINTE;
    const five = topByPlace.slice(0, 5);
    const mProb = unorderedTopKProb(five, winProbs, placeStrengths, 5);
    const mktP = unorderedTopKProb(five, mktWin, mktPlaceStrengths, 5);
    const estOdds = Math.min(1200, Math.max(18.0, (1 - spec.takeoutRate) / Math.max(0.0005, mktP)));
    const minEvQuinte = Math.max(config.minEvExotic + 0.12, 0.28);
    if (mProb >= 0.010) {
      addTicket('QUINTE', five, mProb, estOdds, minEvQuinte);
    }
  }

  return tickets;
}
