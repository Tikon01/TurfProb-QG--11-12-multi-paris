import type {
  BetFormat,
  CustomDutchingResult,
  DailyProPlan,
  DailyReportChain,
  EngineConfig,
  MultiBetRiskProfile,
  MultiBetScenario,
  RaceDetail,
  RaceMultiScenarioBundle,
  RaceProfileLabel,
  RaceReadabilityLabel,
  RunnerPrediction,
  ScenarioLeg,
  TacticalRole,
} from '../../src/types/turf.ts';
import {
  computePmuCombinations,
  estimateSelectionMetrics,
  getDisplayFormatLabel,
  getMaxSelectionCount,
  getMinAllowedStake,
  isPmuFormatEligible,
  PMU_RULES,
  settlePmuBet,
  validatePmuBet,
} from '../../src/lib/pmuRules.ts';

// Deterministic PRNG (Mulberry32) seeded by raceId for zero-jitter Monte-Carlo Plackett-Luce evaluation
function createSeededRng(seed: number): () => number {
  let a = (seed >>> 0) || 1337;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function classifyTacticalRole(
  r: RunnerPrediction,
  rankByWin: number,
  rankByPlace: number,
): TacticalRole {
  const consensus = r.signals.signalConsensus ?? 50;
  const isTrotRisky = r.signals.daiRisk >= 0.34;
  const isOverbetToxic = r.placeEv < -0.20 && r.winEv < -0.18;

  if (
    !isTrotRisky &&
    !isOverbetToxic &&
    ((rankByPlace === 0 && r.placeProb >= 0.42 && r.placeEv >= -0.12) ||
      (rankByWin === 0 && r.winProb >= 0.22 && consensus >= 54 && r.winEv >= -0.12))
  ) {
    return 'BASE_BETON';
  }

  if (
    !isOverbetToxic &&
    (rankByWin <= 2 ||
      rankByPlace <= 2 ||
      (r.placeProb >= 0.34 && !isTrotRisky))
  ) {
    return 'PRIORITE_IA';
  }

  const hasValue =
    r.winEv >= 0.08 ||
    r.placeEv >= 0.08 ||
    r.signals.marketTag === 'STEAMER_TARDIF' ||
    Boolean(r.signals.grossePrise);

  if (hasValue && r.currentOdds >= 4.5 && r.currentOdds <= 18 && !isTrotRisky) {
    return 'VALUE_TROUBLE_FETE';
  }

  if (
    (r.winEv >= 0.10 || r.placeEv >= 0.10 || r.signals.marketTag === 'STEAMER_TARDIF') &&
    r.currentOdds > 12
  ) {
    return 'OUTSIDER_SPEC';
  }

  if (
    isTrotRisky ||
    (isOverbetToxic && r.placeProb < 0.50) ||
    (r.winEv < -0.18 && r.placeEv < -0.14 && r.winProb < 0.05)
  ) {
    return 'A_ECARTER';
  }

  return rankByPlace <= 5 && !isOverbetToxic ? 'PRIORITE_IA' : 'OUTSIDER_SPEC';
}

export function computeRaceReadability(race: {
  discipline: string;
  runnersCount: number;
  runners: RunnerPrediction[];
}): {
  readabilityScore: number;
  readabilityLabel: RaceReadabilityLabel;
  raceProfile: RaceProfileLabel;
} {
  const n = Math.max(2, race.runners.length);
  const probs = race.runners.map((r) => Math.max(1e-5, r.winProb));
  const sumP = probs.reduce((s, p) => s + p, 0) || 1;
  const norm = probs.map((p) => p / sumP);

  let entropy = 0;
  for (const p of norm) entropy -= p * Math.log(p);
  const maxEntropy = Math.log(n);
  const sharpness = Math.max(0, Math.min(1, 1 - entropy / Math.max(0.1, maxEntropy)));

  const sortedWin = [...norm].sort((a, b) => b - a);
  const top3Mass = (sortedWin[0] || 0) + (sortedWin[1] || 0) + (sortedWin[2] || 0);
  const discBonus =
    race.discipline === 'ATTELE'
      ? 6
      : race.discipline === 'MONTE'
        ? 4
        : race.discipline === 'OBSTACLE'
          ? 2
          : -4; // Plat handicaps have higher variance (Turfmining empirical finding)
  const fieldPenalty = n >= 15 ? -7 : n <= 9 ? 5 : 0;

  const rawScore = 30 + sharpness * 46 + (top3Mass - 0.45) * 35 + discBonus + fieldPenalty;
  const readabilityScore = Math.round(Math.max(12, Math.min(96, rawScore)));

  const readabilityLabel: RaceReadabilityLabel =
    readabilityScore >= 64 ? 'TRES_LISIBLE' : readabilityScore >= 44 ? 'OUVERTE' : 'LOTERIE';

  const top1 = sortedWin[0] || 0;
  const raceProfile: RaceProfileLabel =
    top1 >= 0.27 && top3Mass >= 0.58
      ? 'FAVORI_SOLIDE'
      : top3Mass >= 0.46
        ? 'CHALLENGE_OUVERT'
        : 'TERRAIN_OUTSIDERS';

  return { readabilityScore, readabilityLabel, raceProfile };
}

/**
 * Generates deterministic Harville-Stern Plackett-Luce finishing orders (top 5 numPmus)
 * using distinct positional exponents (gamma2=0.84, gamma3+=0.76) blended with calibrated placeProb.
 */
function simulatePlackettLuceOrders(
  raceId: number,
  runners: RunnerPrediction[],
  simCount = 1000,
): number[][] {
  const n = runners.length;
  if (n === 0) return [];
  const kMax = Math.min(5, n);
  const rng = createSeededRng(raceId * 2654435761 + n * 97);

  const sumPlace = runners.reduce((s, r) => s + Math.max(1e-4, r.placeProb), 0) || 1;
  const w1 = runners.map((r) => Math.max(1e-4, r.winProb));
  const w2 = runners.map((r) => {
    const stern = Math.pow(Math.max(1e-4, r.winProb), 0.84);
    const calP = Math.max(1e-4, r.placeProb) / sumPlace;
    return 0.55 * stern + 0.45 * calP;
  });
  const w3 = runners.map((r) => {
    const stern = Math.pow(Math.max(1e-4, r.winProb), 0.76);
    const calP = Math.max(1e-4, r.placeProb) / sumPlace;
    return 0.45 * stern + 0.55 * calP;
  });

  const orders: number[][] = new Array(simCount);
  const used = new Uint8Array(n);

  for (let s = 0; s < simCount; s++) {
    used.fill(0);
    const order: number[] = [];

    for (let pos = 0; pos < kMax; pos++) {
      const weights = pos === 0 ? w1 : pos === 1 ? w2 : w3;
      let totalW = 0;
      for (let i = 0; i < n; i++) {
        if (!used[i]) totalW += weights[i];
      }
      if (totalW <= 0) break;

      let target = rng() * totalW;
      let picked = -1;
      for (let i = 0; i < n; i++) {
        if (used[i]) continue;
        target -= weights[i];
        if (target <= 0) {
          picked = i;
          break;
        }
      }
      if (picked === -1) {
        for (let i = 0; i < n; i++) {
          if (!used[i]) {
            picked = i;
            break;
          }
        }
      }
      used[picked] = 1;
      order.push(runners[picked].numPmu);
    }

    orders[s] = order;
  }

  return orders;
}

function evaluateScenarioPortfolio(
  legs: ScenarioLeg[],
  orders: number[][],
  runnersCount: number,
  isEventRace: boolean,
): {
  totalStake: number;
  hitAnyProb: number;
  breakEvenProb: number;
  expectedReturn: number;
  expectedProfit: number;
  expectedRoiPct: number;
  maxPayout: number;
  payoutQuantiles: number[];
} {
  const totalStake = Number(legs.reduce((s, l) => s + l.stake, 0).toFixed(2));
  if (totalStake <= 0 || orders.length === 0 || legs.length === 0) {
    return {
      totalStake,
      hitAnyProb: 0,
      breakEvenProb: 0,
      expectedReturn: 0,
      expectedProfit: -totalStake,
      expectedRoiPct: -100,
      maxPayout: 0,
      payoutQuantiles: [],
    };
  }

  let hitAnyCount = 0;
  let breakEvenCount = 0;
  let sumReturn = 0;
  let maxPayout = 0;
  const simReturns: number[] = new Array(orders.length);

  for (let idx = 0; idx < orders.length; idx++) {
    const order = orders[idx];
    let simReturn = 0;
    let simHitAny = false;
    for (const leg of legs) {
      const res = settlePmuBet(
        leg.format,
        leg.selection,
        leg.stake,
        leg.estOdds,
        order,
        runnersCount,
        isEventRace,
      );
      if (res.won) simHitAny = true;
      simReturn += res.payoutReturn;
    }
    simReturns[idx] = simReturn;
    if (simHitAny) hitAnyCount++;
    if (simReturn >= totalStake - 0.01) breakEvenCount++;
    sumReturn += simReturn;
    if (simReturn > maxPayout) maxPayout = simReturn;
  }

  simReturns.sort((a, b) => a - b);
  const quantileBins = 25;
  const payoutQuantiles: number[] = [];
  for (let b = 0; b < quantileBins; b++) {
    const pos = Math.min(
      simReturns.length - 1,
      Math.floor(((b + 0.5) / quantileBins) * simReturns.length),
    );
    payoutQuantiles.push(Number(simReturns[pos].toFixed(2)));
  }

  const m = orders.length;
  const expectedReturn = Number((sumReturn / m).toFixed(2));
  const expectedProfit = Number((expectedReturn - totalStake).toFixed(2));
  const expectedRoiPct = Number(((expectedProfit / totalStake) * 100).toFixed(1));

  return {
    totalStake,
    hitAnyProb: Number((hitAnyCount / m).toFixed(4)),
    breakEvenProb: Number((breakEvenCount / m).toFixed(4)),
    expectedReturn,
    expectedProfit,
    expectedRoiPct,
    maxPayout: Number(maxPayout.toFixed(2)),
    payoutQuantiles,
  };
}

function roundStake(val: number, step = 0.5, minStake = 2): number {
  const rounded = Math.round(val / step) * step;
  return Number(Math.max(minStake, rounded).toFixed(2));
}

function makeLeg(
  race: RaceDetail,
  format: BetFormat,
  selection: number[],
  stake: number,
  roleTag: string,
  preferFlexi: boolean,
): ScenarioLeg | null {
  const effRunners = Math.min(race.runnersCount || race.runners.length, race.runners.length);
  const isEventRace = Boolean(race.isEventRace);
  if (!isPmuFormatEligible(format, effRunners, isEventRace)) return null;

  const minAllowed = getMinAllowedStake(format, selection.length);
  const combis = computePmuCombinations(format, selection.length);
  const rule = PMU_RULES[format];
  const fullTariff = Number((combis * rule.baseStakeEuro).toFixed(2));
  const adjStake = roundStake(
    Math.max(minAllowed, stake),
    rule.stakeStepEur || 0.5,
    minAllowed,
  );

  const check = validatePmuBet({
    format,
    runnersCount: effRunners,
    isEventRace,
    runnerNumbers: race.runners.map((r) => r.numPmu),
    selection,
    stake: adjStake,
  });
  if (!check.valid) return null;

  const runnerMap = new Map(race.runners.map((r) => [r.numPmu, r]));
  const selectionNames = selection.map((n) => runnerMap.get(n)?.horseName || `#${n}`);

  const matchedTicket = race.tickets.find(
    (t) =>
      t.format === format &&
      t.selection.length === selection.length &&
      (rule.ordered
        ? t.selection.every((n, idx) => n === selection[idx])
        : t.selection.every((n) => selection.includes(n))),
  );
  const est = matchedTicket
    ? { modelProb: matchedTicket.modelProb, estOdds: matchedTicket.estOdds, ev: matchedTicket.ev }
    : estimateSelectionMetrics(race.runners, format, selection);

  if (!est) return null;

  const unitStake = combis > 0 ? adjStake / combis : adjStake;
  const isFlexi = Boolean(preferFlexi && rule.flexiAllowed && combis > 1 && adjStake < fullTariff - 0.01);

  return {
    format,
    label: getDisplayFormatLabel(format, effRunners),
    selection,
    selectionNames,
    roleTag,
    stake: adjStake,
    estOdds: est.estOdds,
    modelProb: est.modelProb,
    ev: est.ev,
    combinationsCount: combis,
    isFlexi,
    potentialPayout: Number((unitStake * est.estOdds).toFixed(2)),
  };
}

/**
 * Computes Multi-Outcome Kelly fractions via projected gradient ascent on E[log(wealth)].
 * - For GAGNANT (mutually exclusive): exact closed-form gradient over single-winner states.
 * - For PLACE (non-mutually exclusive): uses Plackett-Luce joint podium co-occurrences so
 *   simultaneous 2-horse or 3-horse place hits are modeled accurately.
 */
function solveMultiOutcomeKelly(
  probs: number[],
  odds: number[],
  kellyFraction: number,
  maxTotalFrac: number,
  jointPlaceContext?: {
    selectedNumPmus: number[];
    orders: number[][];
    kPlaces: number;
  },
): number[] {
  const k = probs.length;
  if (k === 0) return [];
  const f = new Array<number>(k).fill(0);

  // Initialize with clipped single-Kelly
  for (let i = 0; i < k; i++) {
    const ev = probs[i] * odds[i] - 1;
    if (ev > 0.01 && odds[i] > 1.05) {
      f[i] = Math.min(0.15, ev / (odds[i] - 1));
    }
  }

  if (jointPlaceContext && jointPlaceContext.orders.length > 0) {
    // Joint non-mutually-exclusive Place Kelly over Plackett-Luce podium draws (compact bitmask states)
    const { selectedNumPmus, orders, kPlaces } = jointPlaceContext;
    const stateCounts = new Map<number, number>();
    const totalOrders = orders.length;
    for (let s = 0; s < totalOrders; s++) {
      const ord = orders[s];
      let mask = 0;
      const limit = Math.min(kPlaces, ord.length);
      for (let j = 0; j < k; j++) {
        const target = selectedNumPmus[j];
        for (let p = 0; p < limit; p++) {
          if (ord[p] === target) {
            mask |= 1 << j;
            break;
          }
        }
      }
      stateCounts.set(mask, (stateCounts.get(mask) ?? 0) + 1);
    }
    const states: Array<{ mask: number; prob: number }> = [];
    for (const [mask, cnt] of stateCounts.entries()) {
      states.push({ mask, prob: cnt / totalOrders });
    }

    const step = 0.04;
    for (let iter = 0; iter < 40; iter++) {
      const sumF = f.reduce((s, v) => s + v, 0);
      const grad = new Array<number>(k).fill(0);
      for (const st of states) {
        let payoff = 0;
        for (let i = 0; i < k; i++) {
          if ((st.mask & (1 << i)) !== 0) payoff += f[i] * odds[i];
        }
        const wealth = Math.max(0.05, 1 - sumF + payoff);
        const wFactor = st.prob / wealth;
        for (let j = 0; j < k; j++) {
          const hit = (st.mask & (1 << j)) !== 0;
          grad[j] += wFactor * (hit ? odds[j] - 1 : -1);
        }
      }
      for (let j = 0; j < k; j++) {
        f[j] = Math.max(0, f[j] + step * grad[j]);
      }
      const newSum = f.reduce((s, v) => s + v, 0);
      if (newSum > 0.45) {
        const scale = 0.45 / newSum;
        for (let j = 0; j < k; j++) f[j] *= scale;
      }
    }
  } else {
    const p0 = Math.max(0, 1 - probs.reduce((s, p) => s + p, 0));
    const step = 0.04;
    for (let iter = 0; iter < 40; iter++) {
      const sumF = f.reduce((s, v) => s + v, 0);
      const grad = new Array<number>(k).fill(0);

      for (let j = 0; j < k; j++) {
        let g = 0;
        for (let i = 0; i < k; i++) {
          const wealth = Math.max(0.05, 1 - sumF + f[i] * odds[i]);
          if (i === j) {
            g += probs[i] * ((odds[i] - 1) / wealth);
          } else {
            g -= probs[i] / wealth;
          }
        }
        const wealth0 = Math.max(0.05, 1 - sumF);
        g -= p0 / wealth0;
        grad[j] = g;
      }

      for (let j = 0; j < k; j++) {
        f[j] = Math.max(0, f[j] + step * grad[j]);
      }
      const newSum = f.reduce((s, v) => s + v, 0);
      if (newSum > 0.45) {
        const scale = 0.45 / newSum;
        for (let j = 0; j < k; j++) f[j] *= scale;
      }
    }
  }

  // Apply fractional Kelly multiplier & total cap
  const scaled = f.map((v) => v * kellyFraction);
  const sumScaled = scaled.reduce((s, v) => s + v, 0);
  if (sumScaled > maxTotalFrac && sumScaled > 0) {
    const ratio = maxTotalFrac / sumScaled;
    return scaled.map((v) => v * ratio);
  }
  return scaled;
}

export function computeCustomDutchingPlan(
  race: RaceDetail,
  runnerNums: number[],
  market: 'GAGNANT' | 'PLACE',
  mode: 'EQUAL_RETURN' | 'MULTI_KELLY',
  totalBudget: number,
  config: EngineConfig,
): CustomDutchingResult {
  const uniqueNums = Array.from(new Set(runnerNums)).slice(0, 6);
  const selected = uniqueNums
    .map((num) => race.runners.find((r) => r.numPmu === num))
    .filter((r): r is RunnerPrediction => Boolean(r));

  if (selected.length === 0 || totalBudget <= 0) {
    return {
      raceId: race.raceId,
      market,
      mode,
      totalBudget,
      actualTotalStake: 0,
      combinedHitProb: 0,
      expectedReturn: 0,
      expectedProfit: 0,
      expectedRoiPct: 0,
      equalizedReturn: 0,
      allocations: [],
    };
  }

  const odds = selected.map((r) => (market === 'GAGNANT' ? r.currentOdds : r.estPlaceOdds));
  const probs = selected.map((r) => (market === 'GAGNANT' ? r.winProb : r.placeProb));
  const orders = simulatePlackettLuceOrders(race.raceId, race.runners, 800);
  const effRunners = Math.min(race.runnersCount || race.runners.length, race.runners.length);
  const kPlaces = effRunners <= 7 ? 2 : 3;

  let rawStakes: number[] = [];
  if (mode === 'EQUAL_RETURN') {
    const invSum = odds.reduce((s, o) => s + 1 / Math.max(1.05, o), 0) || 1;
    rawStakes = odds.map((o) => (totalBudget * (1 / Math.max(1.05, o))) / invSum);
  } else {
    const kellyWeights = solveMultiOutcomeKelly(
      probs,
      odds,
      config.kellyFraction || 0.25,
      0.35,
      market === 'PLACE'
        ? { selectedNumPmus: selected.map((r) => r.numPmu), orders, kPlaces }
        : undefined,
    );
    const kSum = kellyWeights.reduce((s, v) => s + v, 0);
    if (kSum > 1e-4) {
      rawStakes = kellyWeights.map((w) => (totalBudget * w) / kSum);
    } else {
      // Fallback to probability-weighted dutching if all individual EVs are negative
      const invSum = odds.reduce((s, o) => s + 1 / Math.max(1.05, o), 0) || 1;
      rawStakes = odds.map((o) => (totalBudget * (1 / Math.max(1.05, o))) / invSum);
    }
  }

  const allocations = selected.map((r, i) => {
    const o = odds[i];
    const p = probs[i];
    const stake = Number(Math.max(2, Math.round(rawStakes[i] * 2) / 2).toFixed(2));
    const potentialReturn = Number((stake * o).toFixed(2));
    return {
      numPmu: r.numPmu,
      horseName: r.horseName,
      odds: Number(o.toFixed(2)),
      modelProb: Number(p.toFixed(4)),
      fairOdds: Number((1 / Math.max(0.01, p)).toFixed(2)),
      ev: Number((p * o - 1).toFixed(4)),
      stake,
      potentialReturn,
      potentialProfit: Number((potentialReturn - stake).toFixed(2)),
    };
  });

  const actualTotalStake = Number(allocations.reduce((s, a) => s + a.stake, 0).toFixed(2));
  const format: BetFormat = market === 'GAGNANT' ? 'SIMPLE_GAGNANT' : 'SIMPLE_PLACE';

  let hitAny = 0;
  let sumRet = 0;
  for (const order of orders) {
    let rSim = 0;
    let wonSim = false;
    for (const a of allocations) {
      const res = settlePmuBet(
        format,
        [a.numPmu],
        a.stake,
        a.odds,
        order,
        effRunners,
        Boolean(race.isEventRace),
      );
      if (res.won) wonSim = true;
      rSim += res.payoutReturn;
    }
    if (wonSim) hitAny++;
    sumRet += rSim;
  }

  const expectedReturn = orders.length > 0 ? Number((sumRet / orders.length).toFixed(2)) : 0;
  const expectedProfit = Number((expectedReturn - actualTotalStake).toFixed(2));
  const expectedRoiPct =
    actualTotalStake > 0 ? Number(((expectedProfit / actualTotalStake) * 100).toFixed(1)) : 0;
  const equalizedReturn =
    allocations.length > 0
      ? Number((allocations.reduce((s, a) => s + a.potentialReturn, 0) / allocations.length).toFixed(2))
      : 0;

  return {
    raceId: race.raceId,
    market,
    mode,
    totalBudget,
    actualTotalStake,
    combinedHitProb: orders.length > 0 ? Number((hitAny / orders.length).toFixed(4)) : 0,
    expectedReturn,
    expectedProfit,
    expectedRoiPct,
    equalizedReturn,
    allocations: allocations.map((a) => ({
      ...a,
      potentialProfit: Number((a.potentialReturn - actualTotalStake).toFixed(2)),
    })),
  };
}

export function buildRaceScenarioBundle(
  race: RaceDetail,
  config: EngineConfig,
  simOrders?: number[][],
): RaceMultiScenarioBundle {
  const effRunners = Math.min(race.runnersCount || race.runners.length, race.runners.length);
  const isEventRace = Boolean(race.isEventRace);
  const orders = simOrders ?? simulatePlackettLuceOrders(race.raceId, race.runners, 650);

  const { readabilityScore, readabilityLabel, raceProfile } = computeRaceReadability(race);

  const placeValueScore = (r: RunnerPrediction) =>
    r.placeProb *
    (1 - Math.min(0.42, r.signals.daiRisk * 0.5)) *
    (1 + Math.max(-0.55, Math.min(0.85, r.placeEv * 0.95)));

  const byWin = [...race.runners].sort((a, b) => b.winProb - a.winProb);
  const byPlace = [...race.runners].sort(
    (a, b) =>
      b.placeProb * (1 - Math.min(0.4, b.signals.daiRisk * 0.5)) -
      a.placeProb * (1 - Math.min(0.4, a.signals.daiRisk * 0.5)),
  );
  const nonToxicCandidates = race.runners.filter((r) => !(r.placeEv < -0.18 && r.winEv < -0.18));
  const healthyRunners = nonToxicCandidates.length >= 3 ? nonToxicCandidates : race.runners;
  const byPlaceValue = [...healthyRunners].sort((a, b) => placeValueScore(b) - placeValueScore(a));

  const winRankMap = new Map(byWin.map((r, i) => [r.numPmu, i]));
  const placeRankMap = new Map(byPlace.map((r, i) => [r.numPmu, i]));

  const roleOf = (r: RunnerPrediction): TacticalRole =>
    classifyTacticalRole(r, winRankMap.get(r.numPmu) ?? 99, placeRankMap.get(r.numPmu) ?? 99);

  // Pick a genuine Simple Placé anchor: positive-EV reliable contender first, never a -20%/-40% overbet favorite
  const pickSimplePlaceAnchor = (pool: RunnerPrediction[] = race.runners): RunnerPrediction | null => {
    const reliable = pool.filter((r) => r.placeProb >= 0.25 && r.signals.daiRisk <= 0.35);
    const evPositive = reliable
      .filter((r) => r.placeEv >= 0)
      .sort(
        (a, b) =>
          b.placeProb * 1.1 + Math.min(0.5, b.placeEv) * 0.7 -
          (a.placeProb * 1.1 + Math.min(0.5, a.placeEv) * 0.7),
      );
    if (evPositive.length > 0) return evPositive[0];

    const nearEv = reliable
      .filter((r) => r.placeProb >= 0.32 && r.placeEv >= -0.12)
      .sort((a, b) => b.placeEv - a.placeEv || b.placeProb - a.placeProb);
    return nearEv[0] ?? null;
  };

  const basesRaw = byPlaceValue
    .filter((r) => {
      const role = roleOf(r);
      return role === 'BASE_BETON' || role === 'PRIORITE_IA' || (role === 'VALUE_TROUBLE_FETE' && r.placeProb >= 0.24);
    })
    .slice(0, 3);
  const basesList = basesRaw.length >= 2 ? basesRaw : byPlaceValue.slice(0, 3);

  const outsidersList = [...race.runners]
    .filter(
      (r) =>
        !basesList.slice(0, 2).some((b) => b.numPmu === r.numPmu) &&
        r.currentOdds <= 28 &&
        r.placeProb >= 0.14 &&
        r.signals.daiRisk <= 0.32 &&
        !(r.placeEv < -0.20 && r.winEv < -0.20),
    )
    .sort((a, b) => {
      const scoreA =
        Math.min(0.45, Math.max(a.winEv, a.placeEv)) +
        a.placeProb * 0.65 +
        (a.signals.marketTag === 'STEAMER_TARDIF' ? 0.14 : 0) +
        (a.signals.signalConsensus ?? 50) * 0.002;
      const scoreB =
        Math.min(0.45, Math.max(b.winEv, b.placeEv)) +
        b.placeProb * 0.65 +
        (b.signals.marketTag === 'STEAMER_TARDIF' ? 0.14 : 0) +
        (b.signals.signalConsensus ?? 50) * 0.002;
      return scoreB - scoreA;
    })
    .slice(0, 4);

  const riskProfile: MultiBetRiskProfile = config.multiBetMode ?? 'BALANCED';
  const maxDutch = config.dutchingMaxRunners ?? 3;
  const maxAssoc = config.champReduitMaxAssoc ?? 3;
  const preferFlexi = config.preferFlexi ?? true;
  const userStakeScale =
    Math.max(0, Math.min(300, typeof config.stakeScalePct === 'number' && Number.isFinite(config.stakeScalePct) ? config.stakeScalePct : 100)) / 100;

  if (userStakeScale <= 0) {
    return {
      race,
      readabilityScore,
      readabilityLabel,
      raceProfile,
      bases: basesList.map((r) => ({
        numPmu: r.numPmu,
        horseName: r.horseName,
        role: roleOf(r),
        winProb: r.winProb,
        placeProb: r.placeProb,
        currentOdds: r.currentOdds,
        estPlaceOdds: r.estPlaceOdds,
        daiRisk: r.signals.daiRisk,
        fairWinOdds: Number((1 / Math.max(0.008, r.winProb)).toFixed(2)),
      })),
      outsiders: outsidersList.map((r) => ({
        numPmu: r.numPmu,
        horseName: r.horseName,
        role: roleOf(r),
        winProb: r.winProb,
        placeProb: r.placeProb,
        currentOdds: r.currentOdds,
        fairWinOdds: Number((1 / Math.max(0.008, r.winProb)).toFixed(2)),
        winEv: r.winEv,
      })),
      scenarios: [],
    };
  }

  const refBankroll = config.bankroll || 200;
  const smallBkBoost = refBankroll <= 350 ? 1.5 : 1;
  const nominalUnitBudget = Math.max(
    6,
    Math.min(
      refBankroll * (config.maxStakePct || 0.03) * 1.4 * smallBkBoost,
      riskProfile === 'CONSERVATIVE' ? 14 : riskProfile === 'AGGRESSIVE' ? 28 : 20,
    ),
  );
  const baseUnitBudget = Number(Math.max(2, nominalUnitBudget * userStakeScale).toFixed(2));

  const scenarios: MultiBetScenario[] = [];

  // -------------------------------------------------------------------------
  // SCENARIO 1: DUTCHING MULTI-CHEVAUX (Couverture Gagnant ou Placé égalisée)
  // -------------------------------------------------------------------------
  {
    // Choose runners with best combination of winProb & edge (avoid ultra-low odds < 1.9 where dutching can't clear vigorish)
    const dutchPoolWin = byWin
      .filter((r) => r.currentOdds >= 2.6 && r.signals.daiRisk <= 0.34 && r.winEv >= -0.14)
      .sort((a, b) => b.winEv + b.winProb * 0.65 - (a.winEv + a.winProb * 0.65))
      .slice(0, maxDutch);

    const sumInvWin = dutchPoolWin.reduce((s, r) => s + 1 / r.currentOdds, 0);
    const usePlaceDutch = dutchPoolWin.length < 2 || sumInvWin >= 0.88;

    const placeDutchHealthy = byPlaceValue.filter(
      (r) => r.estPlaceOdds >= 1.55 && r.signals.daiRisk <= 0.32 && r.placeEv >= -0.18,
    );
    const placeDutchFallback = byPlace.filter((r) => r.estPlaceOdds >= 1.6 && r.signals.daiRisk <= 0.3);
    const dutchRunners = usePlaceDutch
      ? (placeDutchHealthy.length >= 2 ? placeDutchHealthy : placeDutchFallback).slice(
          0,
          Math.min(maxDutch, effRunners <= 7 ? 2 : 3),
        )
      : dutchPoolWin;

    if (dutchRunners.length >= 2) {
      const format: BetFormat = usePlaceDutch ? 'SIMPLE_PLACE' : 'SIMPLE_GAGNANT';
      const oddsArr = dutchRunners.map((r) => (usePlaceDutch ? r.estPlaceOdds : r.currentOdds));
      const probsArr = dutchRunners.map((r) => (usePlaceDutch ? r.placeProb : r.winProb));
      const invSum = oddsArr.reduce((s, o) => s + 1 / Math.max(1.05, o), 0) || 1;
      const kellyW = solveMultiOutcomeKelly(
        probsArr,
        oddsArr,
        config.kellyFraction,
        0.3,
        usePlaceDutch
          ? { selectedNumPmus: dutchRunners.map((r) => r.numPmu), orders, kPlaces: effRunners <= 7 ? 2 : 3 }
          : undefined,
      );
      const kSum = kellyW.reduce((s, v) => s + v, 0);

      const legs: ScenarioLeg[] = [];
      for (let i = 0; i < dutchRunners.length; i++) {
        const r = dutchRunners[i];
        const eqShare = (1 / Math.max(1.05, oddsArr[i])) / invSum;
        const kellyShare = kSum > 0.01 ? kellyW[i] / kSum : eqShare;
        // Blend equal-return dutching (70%) + multi-outcome Kelly (30%) for steady daily returns
        const share = 0.7 * eqShare + 0.3 * kellyShare;
        const leg = makeLeg(
          race,
          format,
          [r.numPmu],
          Math.max(2, baseUnitBudget * share),
          i === 0 ? 'Base Dutch' : 'Couverture',
          preferFlexi,
        );
        if (leg) legs.push(leg);
      }

      if (legs.length >= 2) {
        const metrics = evaluateScenarioPortfolio(legs, orders, effRunners, isEventRace);
        const impliedRetRatio = 1 / invSum;
        scenarios.push({
          id: `${race.raceId}-DUTCHING_MULTI`,
          raceId: race.raceId,
          raceKey: race.raceKey,
          strategyType: 'DUTCHING_MULTI',
          title: usePlaceDutch
            ? `Dutching Placé (${legs.length} chevaux)`
            : `Dutching Gagnant (${legs.length} chevaux)`,
          subtitle: `Multi-Kelly & gain égalisé · Multiplicateur moyen ×${impliedRetRatio.toFixed(2)}`,
          bases: dutchRunners.slice(0, 1).map((r) => ({
            numPmu: r.numPmu,
            horseName: r.horseName,
            winProb: r.winProb,
            placeProb: r.placeProb,
            odds: r.currentOdds,
          })),
          associates: dutchRunners.slice(1).map((r) => ({
            numPmu: r.numPmu,
            horseName: r.horseName,
            winProb: r.winProb,
            placeProb: r.placeProb,
            odds: r.currentOdds,
          })),
          legs,
          ...metrics,
          riskGrade: usePlaceDutch ? 'PRUDENT' : 'EQUILIBRE',
          qualityScore: Math.round(
            Math.max(
              5,
              Math.min(
                98,
                metrics.breakEvenProb * 56 +
                  metrics.hitAnyProb * 24 +
                  Math.max(-15, Math.min(25, metrics.expectedRoiPct)) * 0.9,
              ),
            ),
          ),
          rationale: usePlaceDutch
            ? `Couverture placée sur ${dutchRunners.map((r) => `#${r.numPmu}`).join(', ')} : dès que l’un intègre le podium, la mise est protégée voire démultipliée si plusieurs entrent.`
            : `Répartition inversement proportionnelle aux cotes (${dutchRunners.map((r) => `#${r.numPmu} @${r.currentOdds.toFixed(1)}`).join(' · ')}) : n’importe lequel de vos ${dutchRunners.length} chevaux vainqueur génère un gain net positif.`,
        });
      }
    }
  }

  // -------------------------------------------------------------------------
  // SCENARIO 2: BOUCLIER RÉGULARITÉ QUOTIDIENNE (Simple Placé + 2sur4 / Couplé Placé)
  // -------------------------------------------------------------------------
  {
    const simpleAnchor = pickSimplePlaceAnchor(race.runners);
    const base1 = simpleAnchor || basesList[0];
    const base2 = basesList.find((b) => b.numPmu !== base1?.numPmu) || outsidersList[0];
    const partner3 =
      basesList.find((b) => b.numPmu !== base1?.numPmu && b.numPmu !== base2?.numPmu) ||
      outsidersList.find((b) => b.numPmu !== base1?.numPmu && b.numPmu !== base2?.numPmu) ||
      byPlaceValue.find((b) => b.numPmu !== base1?.numPmu && b.numPmu !== base2?.numPmu);
    const shieldLegs: ScenarioLeg[] = [];

    if (simpleAnchor) {
      const l1 = makeLeg(
        race,
        'SIMPLE_PLACE',
        [simpleAnchor.numPmu],
        Math.max(2, baseUnitBudget * 0.42),
        'Pilier Placé',
        preferFlexi,
      );
      if (l1) shieldLegs.push(l1);
    }

    const pickBestExoticCombo = (format: 'COUPLE_PLACE' | 'DEUX_SUR_QUATRE'): number[] | null => {
      if (!base1 || !base2 || base1.numPmu === base2.numPmu) return null;
      const pair = [base1.numPmu, base2.numPmu];
      const mPair = estimateSelectionMetrics(race.runners, format, pair);
      if (partner3 && partner3.numPmu !== base1.numPmu && partner3.numPmu !== base2.numPmu) {
        const tri = [base1.numPmu, base2.numPmu, partner3.numPmu];
        const mTri = estimateSelectionMetrics(race.runners, format, tri);
        if (mTri && (!mPair || mTri.ev >= mPair.ev - 0.02)) {
          return tri;
        }
      }
      return pair;
    };

    if (base1 && base2 && base1.numPmu !== base2.numPmu) {
      if (isPmuFormatEligible('COUPLE_PLACE', effRunners, isEventRace)) {
        const cpSel = pickBestExoticCombo('COUPLE_PLACE') || [base1.numPmu, base2.numPmu];
        const l2 = makeLeg(
          race,
          'COUPLE_PLACE',
          cpSel,
          Math.max(getMinAllowedStake('COUPLE_PLACE', cpSel.length), baseUnitBudget * 0.28),
          'Couverture Podium',
          preferFlexi,
        );
        if (l2) shieldLegs.push(l2);
      } else if (isPmuFormatEligible('COUPLE_ORDRE', effRunners, isEventRace)) {
        const l2 = makeLeg(
          race,
          'COUPLE_ORDRE',
          [base1.numPmu, base2.numPmu],
          Math.max(2, Math.round(4 * userStakeScale)),
          'Couplé Ordre',
          preferFlexi,
        );
        if (l2) shieldLegs.push(l2);
      }
    }

    if (isPmuFormatEligible('DEUX_SUR_QUATRE', effRunners, isEventRace) && base1 && base2 && base1.numPmu !== base2.numPmu) {
      const sel24 = pickBestExoticCombo('DEUX_SUR_QUATRE') || [base1.numPmu, base2.numPmu];
      const l3 = makeLeg(
        race,
        'DEUX_SUR_QUATRE',
        sel24,
        Math.max(getMinAllowedStake('DEUX_SUR_QUATRE', sel24.length), baseUnitBudget * 0.30),
        'Filet Top 4',
        preferFlexi,
      );
      if (l3) shieldLegs.push(l3);
    }

    if (shieldLegs.length >= 2) {
      const metrics = evaluateScenarioPortfolio(shieldLegs, orders, effRunners, isEventRace);
      const usedBases = [base1, base2].filter(Boolean);
      const assoc = partner3 && !usedBases.some((b) => b.numPmu === partner3.numPmu) ? [partner3] : [];
      scenarios.push({
        id: `${race.raceId}-BOUCLIER_REGULARITE`,
        raceId: race.raceId,
        raceKey: race.raceKey,
        strategyType: 'BOUCLIER_REGULARITE',
        title: 'Bouclier Régularité (Placé + Podium/Top 4)',
        subtitle: `${shieldLegs.length} tickets corrélés pour encaisser sur les arrivées logiques & semi-logiques`,
        bases: usedBases.map((r) => ({
          numPmu: r.numPmu,
          horseName: r.horseName,
          winProb: r.winProb,
          placeProb: r.placeProb,
          odds: r.currentOdds,
        })),
        associates: assoc.map((r) => ({
          numPmu: r.numPmu,
          horseName: r.horseName,
          winProb: r.winProb,
          placeProb: r.placeProb,
          odds: r.currentOdds,
        })),
        legs: shieldLegs,
        ...metrics,
        riskGrade: 'PRUDENT',
        qualityScore: Math.round(
          Math.max(
            5,
            Math.min(
              99,
              metrics.breakEvenProb * 58 +
                metrics.hitAnyProb * 24 +
                Math.max(-15, Math.min(25, metrics.expectedRoiPct)) * 0.8,
            ),
          ),
        ),
        rationale: `Stratégie d’encaissement régulier : le Simple Placé sur #${base1.numPmu} amortit le ticket, tandis que le Couplé Placé et le 2 sur 4 déclenchent un effet multiplicateur dès que 2 de vos priorités terminent dans le Top 3/4.`,
      });
    }
  }

  // -------------------------------------------------------------------------
  // SCENARIO 3: CHAMP RÉDUIT IA (Base(s) + Associés en Combiné / Flexi 50%)
  // -------------------------------------------------------------------------
  {
    const anchorCount = effRunners >= 12 ? 2 : 1;
    const anchors = basesList.slice(0, anchorCount);
    const poolAssoc = [...basesList.slice(anchorCount), ...outsidersList]
      .filter((r, idx, arr) => !anchors.some((a) => a.numPmu === r.numPmu) && arr.findIndex((x) => x.numPmu === r.numPmu) === idx)
      .slice(0, maxAssoc);

    const champRunners = [...anchors, ...poolAssoc];
    const champLegs: ScenarioLeg[] = [];

    if (isEventRace && isPmuFormatEligible('QUINTE', effRunners, true) && champRunners.length >= 5) {
      const qSel = champRunners.slice(0, Math.min(6, getMaxSelectionCount('QUINTE', effRunners))).map((r) => r.numPmu);
      const minQ = getMinAllowedStake('QUINTE', qSel.length);
      const legQ = makeLeg(race, 'QUINTE', qSel, minQ, 'Quinté+ Champ Combiné', preferFlexi);
      if (legQ) champLegs.push(legQ);
    } else if (isPmuFormatEligible('MULTI', effRunners, isEventRace) && champRunners.length >= 5) {
      const maxM = getMaxSelectionCount('MULTI', effRunners);
      const mSel = champRunners.slice(0, Math.min(maxM, Math.max(5, 2 + maxAssoc))).map((r) => r.numPmu);
      const legM = makeLeg(
        race,
        'MULTI',
        mSel,
        getMinAllowedStake('MULTI', mSel.length),
        `Multi en ${mSel.length}`,
        preferFlexi,
      );
      if (legM) champLegs.push(legM);
    }

    if (isPmuFormatEligible('TRIO', effRunners, isEventRace) && champRunners.length >= 4) {
      const tSel = champRunners.slice(0, Math.min(4, getMaxSelectionCount('TRIO', effRunners))).map((r) => r.numPmu);
      const legT = makeLeg(
        race,
        'TRIO',
        tSel,
        getMinAllowedStake('TRIO', tSel.length),
        'Trio Champ Combiné',
        preferFlexi,
      );
      if (legT) champLegs.push(legT);
    } else if (isPmuFormatEligible('DEUX_SUR_QUATRE', effRunners, isEventRace) && champRunners.length >= 3) {
      const dSel = champRunners.slice(0, Math.min(4, getMaxSelectionCount('DEUX_SUR_QUATRE', effRunners))).map((r) => r.numPmu);
      const legD = makeLeg(
        race,
        'DEUX_SUR_QUATRE',
        dSel,
        getMinAllowedStake('DEUX_SUR_QUATRE', dSel.length),
        '2 sur 4 Champ',
        preferFlexi,
      );
      if (legD) champLegs.push(legD);
    }

    // Add a safety Simple Placé only if a positive or near-EV reliable anchor exists
    const safetyAnchor = pickSimplePlaceAnchor([anchors[0], ...basesList].filter(Boolean));
    if (safetyAnchor && champLegs.length >= 1) {
      const safetyLeg = makeLeg(
        race,
        'SIMPLE_PLACE',
        [safetyAnchor.numPmu],
        Math.max(2, Math.min(10, champLegs[0].stake * 0.5)),
        'Amortisseur Base',
        preferFlexi,
      );
      if (safetyLeg) champLegs.unshift(safetyLeg);
    }

    if (champLegs.length >= 1) {
      const metrics = evaluateScenarioPortfolio(champLegs, orders, effRunners, isEventRace);
      scenarios.push({
        id: `${race.raceId}-CHAMP_REDUIT`,
        raceId: race.raceId,
        raceKey: race.raceKey,
        strategyType: 'CHAMP_REDUIT',
        title: `Champ Réduit IA (${anchors.length} Base${anchors.length > 1 ? 's' : ''} + ${poolAssoc.length} Associés)`,
        subtitle: champLegs.map((l) => `${l.label}${l.isFlexi ? ' Flexi' : ''}`).join(' + '),
        bases: anchors.map((r) => ({
          numPmu: r.numPmu,
          horseName: r.horseName,
          winProb: r.winProb,
          placeProb: r.placeProb,
          odds: r.currentOdds,
        })),
        associates: poolAssoc.map((r) => ({
          numPmu: r.numPmu,
          horseName: r.horseName,
          winProb: r.winProb,
          placeProb: r.placeProb,
          odds: r.currentOdds,
        })),
        legs: champLegs,
        ...metrics,
        riskGrade: riskProfile === 'CONSERVATIVE' ? 'EQUILIBRE' : 'DYNAMIQUE',
        qualityScore: Math.round(
          Math.max(
            5,
            Math.min(
              96,
              metrics.hitAnyProb * 44 +
                metrics.breakEvenProb * 24 +
                Math.max(-20, Math.min(35, metrics.expectedRoiPct)) * 0.8 +
                (metrics.maxPayout > 60 ? 6 : 0),
            ),
          ),
        ),
        rationale: `Architecture Champ Réduit inspirée des méthodes pro : ${anchors.map((a) => `#${a.numPmu} ${a.horseName}`).join(' & ')} en points d’ancrage associés aux profils value ${poolAssoc.map((a) => `#${a.numPmu}`).join(', ')} pour capter les gros rapports désordre/multi sans payer le champ total.`,
      });
    }
  }

  // -------------------------------------------------------------------------
  // SCENARIO 4: COUVERTURE ASYMÉTRIQUE BASE × OUTSIDER VALUE (Gros rapports)
  // -------------------------------------------------------------------------
  {
    const base = pickSimplePlaceAnchor(basesList) || basesList[0];
    const valueOut = outsidersList.find((o) => o.numPmu !== base?.numPmu) || outsidersList[0];
    if (base && valueOut && base.numPmu !== valueOut.numPmu) {
      const asymLegs: ScenarioLeg[] = [];
      if (base.placeEv >= -0.15) {
        const lBase = makeLeg(
          race,
          'SIMPLE_PLACE',
          [base.numPmu],
          Math.max(2, baseUnitBudget * 0.45),
          'Ancre Base',
          preferFlexi,
        );
        if (lBase) asymLegs.push(lBase);
      }

      const lOutWin = makeLeg(
        race,
        valueOut.winEv >= 0.06 && valueOut.currentOdds <= 18 ? 'SIMPLE_GAGNANT' : 'SIMPLE_PLACE',
        [valueOut.numPmu],
        Math.max(2, Math.min(4, baseUnitBudget * 0.16)),
        'Trouble-fête Value',
        preferFlexi,
      );
      if (lOutWin) asymLegs.push(lOutWin);

      if (isPmuFormatEligible('COUPLE_GAGNANT', effRunners, isEventRace)) {
        const lCg = makeLeg(
          race,
          'COUPLE_GAGNANT',
          [base.numPmu, valueOut.numPmu],
          Math.max(2, baseUnitBudget * 0.2),
          'Jumelé Base×Outsider',
          preferFlexi,
        );
        if (lCg) asymLegs.push(lCg);
      } else if (isPmuFormatEligible('COUPLE_ORDRE', effRunners, isEventRace)) {
        const lCo = makeLeg(
          race,
          'COUPLE_ORDRE',
          [valueOut.numPmu, base.numPmu],
          2,
          'Couplé Ordre Outsider',
          preferFlexi,
        );
        if (lCo) asymLegs.push(lCo);
      }

      if (isPmuFormatEligible('DEUX_SUR_QUATRE', effRunners, isEventRace)) {
        const l24 = makeLeg(
          race,
          'DEUX_SUR_QUATRE',
          [base.numPmu, valueOut.numPmu],
          3,
          '2sur4 Base×Value',
          preferFlexi,
        );
        if (l24) asymLegs.push(l24);
      }

      if (asymLegs.length >= 2) {
        const metrics = evaluateScenarioPortfolio(asymLegs, orders, effRunners, isEventRace);
        scenarios.push({
          id: `${race.raceId}-COUVERTURE_OUTSIDER`,
          raceId: race.raceId,
          raceKey: race.raceKey,
          strategyType: 'COUVERTURE_OUTSIDER',
          title: `Couverture Asymétrique #${base.numPmu} × #${valueOut.numPmu}`,
          subtitle: `Base fiable (${base.currentOdds.toFixed(1)}) couplée à un trouble-fête value (${valueOut.currentOdds.toFixed(1)})`,
          bases: [
            {
              numPmu: base.numPmu,
              horseName: base.horseName,
              winProb: base.winProb,
              placeProb: base.placeProb,
              odds: base.currentOdds,
            },
          ],
          associates: [
            {
              numPmu: valueOut.numPmu,
              horseName: valueOut.horseName,
              winProb: valueOut.winProb,
              placeProb: valueOut.placeProb,
              odds: valueOut.currentOdds,
            },
          ],
          legs: asymLegs,
          ...metrics,
          riskGrade: 'DYNAMIQUE',
          qualityScore: Math.round(
            Math.max(
              5,
              Math.min(
                95,
                metrics.breakEvenProb * 50 +
                  metrics.hitAnyProb * 20 +
                  Math.max(-15, Math.min(25, metrics.expectedRoiPct)) * 0.8,
              ),
            ),
          ),
          rationale: `Profil asymétrique : l’ancre #${base.numPmu} sécurise le plancher en Simple Placé, pendant que l’outsider #${valueOut.numPmu} (cote ${valueOut.currentOdds.toFixed(1)} vs cote juste ${(1 / Math.max(0.01, valueOut.winProb)).toFixed(1)}) démultiplie les gains en Couplé/2sur4.`,
        });
      }
    }
  }

  // Certainty-weighted stake scaling: amplify stakes on high hit-probability positive-EV scenarios
  for (let i = 0; i < scenarios.length; i++) {
    const s = scenarios[i];
    if (s.hitAnyProb >= 0.50 && s.expectedRoiPct >= 4 && s.legs.length > 0) {
      const pNorm = Math.min(1, (s.hitAnyProb - 0.50) / 0.35);
      const evNorm = Math.min(1, (s.expectedRoiPct - 4) / 22);
      const readFactor = readabilityScore >= 58 ? 1.08 : readabilityScore < 42 ? 0.90 : 1.0;
      const boost = Math.min(1.85, 1 + pNorm * (0.25 + 0.55 * evNorm) * readFactor);
      if (boost > 1.05) {
        const boostedLegs = s.legs.map((leg) => {
          const rule = PMU_RULES[leg.format];
          const step = leg.isFlexi || (rule && rule.stakeStepEur === 0.5) ? 0.5 : 1;
          const nextStake = Number((Math.round((leg.stake * boost) / step) * step).toFixed(2));
          return {
            ...leg,
            stake: Math.max(leg.stake, nextStake),
            potentialPayout: Number((Math.max(leg.stake, nextStake) * leg.estOdds).toFixed(2)),
          };
        });
        const metrics = evaluateScenarioPortfolio(boostedLegs, orders, effRunners, isEventRace);
        scenarios[i] = {
          ...s,
          legs: boostedLegs,
          ...metrics,
        };
      }
    }
  }

  // Sort scenarios according to user's Multi-Bet risk profile
  scenarios.sort((a, b) => {
    const scoreOf = (s: MultiBetScenario) => {
      if (riskProfile === 'CONSERVATIVE') {
        return s.breakEvenProb * 62 + s.hitAnyProb * 24 + Math.max(-15, Math.min(20, s.expectedRoiPct)) * 0.6;
      }
      if (riskProfile === 'AGGRESSIVE') {
        return Math.min(35, s.expectedRoiPct) * 1.1 + Math.min(180, s.maxPayout) * 0.12 + s.breakEvenProb * 32;
      }
      return s.qualityScore;
    };
    return scoreOf(b) - scoreOf(a);
  });

  return {
    race,
    readabilityScore,
    readabilityLabel,
    raceProfile,
    bases: basesList.map((r) => ({
      numPmu: r.numPmu,
      horseName: r.horseName,
      role: roleOf(r),
      winProb: r.winProb,
      placeProb: r.placeProb,
      currentOdds: r.currentOdds,
      estPlaceOdds: r.estPlaceOdds,
      daiRisk: r.signals.daiRisk,
      fairWinOdds: Number((1 / Math.max(0.008, r.winProb)).toFixed(2)),
    })),
    outsiders: outsidersList.map((r) => ({
      numPmu: r.numPmu,
      horseName: r.horseName,
      role: roleOf(r),
      winProb: r.winProb,
      placeProb: r.placeProb,
      currentOdds: r.currentOdds,
      fairWinOdds: Number((1 / Math.max(0.008, r.winProb)).toFixed(2)),
      winEv: r.winEv,
    })),
    scenarios,
  };
}

export function buildDailyProPlan(
  date: string,
  bundles: RaceMultiScenarioBundle[],
  config: EngineConfig,
): DailyProPlan {
  const bankroll = config.bankroll || 200;
  const userStakeScale =
    Math.max(0, Math.min(300, typeof config.stakeScalePct === 'number' && Number.isFinite(config.stakeScalePct) ? config.stakeScalePct : 100)) / 100;
  const dailyBudgetPct = config.dailyBudgetPct ?? 0.15;
  const dailyStopLossPct = config.dailyStopLossPct ?? 0.08;
  const minHitProb = config.minScenarioHitProb ?? 0.40;
  const riskProfile: MultiBetRiskProfile = config.multiBetMode ?? 'BALANCED';

  const dailyBudgetLimit = Number((bankroll * dailyBudgetPct * userStakeScale).toFixed(2));
  const dailyStopLossEur = Number((bankroll * dailyStopLossPct).toFixed(2));

  // Prefer open races first when available, otherwise evaluate all races of the active date
  const hasOpen = bundles.some((b) => !b.race.isFinished);
  const candidateBundles = hasOpen ? bundles.filter((b) => !b.race.isFinished) : bundles;

  const rankedCandidates: Array<{
    bundle: RaceMultiScenarioBundle;
    scenario: MultiBetScenario;
    rankScore: number;
  }> = [];

  for (const b of candidateBundles) {
    if (b.scenarios.length === 0) continue;
    const minBreakEven = riskProfile === 'CONSERVATIVE' ? 0.34 : riskProfile === 'BALANCED' ? 0.24 : 0.12;
    const eligible = b.scenarios.filter(
      (s) => s.hitAnyProb >= minHitProb && s.breakEvenProb >= minBreakEven,
    );
    const chosen =
      eligible[0] ||
      b.scenarios.find((s) => s.hitAnyProb >= minHitProb) ||
      (b.readabilityScore >= 52 ? b.scenarios[0] : null);
    if (!chosen) continue;

    // Require positive or near-positive expected value for conservative/balanced daily income
    if (riskProfile === 'CONSERVATIVE' && chosen.expectedRoiPct < -8) continue;
    if (riskProfile === 'BALANCED' && chosen.expectedRoiPct < -12) continue;

    const rankScore =
      b.readabilityScore * 0.42 +
      chosen.qualityScore * 0.58 +
      (chosen.expectedProfit > 0 ? 10 : 0) +
      chosen.breakEvenProb * 14;

    rankedCandidates.push({ bundle: b, scenario: chosen, rankScore });
  }

  rankedCandidates.sort((a, b) => b.rankScore - a.rankScore);

  const selectedScenarios: Array<{ race: RaceMultiScenarioBundle['race']; scenario: MultiBetScenario }> = [];
  let plannedTotalStake = 0;
  const maxRacesPerDay = riskProfile === 'CONSERVATIVE' ? 5 : riskProfile === 'AGGRESSIVE' ? 9 : 7;

  for (const item of rankedCandidates) {
    if (selectedScenarios.length >= maxRacesPerDay) break;
    if (plannedTotalStake + item.scenario.totalStake > dailyBudgetLimit + 0.01) continue;
    selectedScenarios.push({ race: item.bundle.race, scenario: item.scenario });
    plannedTotalStake += item.scenario.totalStake;
  }

  plannedTotalStake = Number(plannedTotalStake.toFixed(2));
  const expectedNetProfit = Number(
    selectedScenarios.reduce((s, x) => s + x.scenario.expectedProfit, 0).toFixed(2),
  );
  const expectedRoiPct =
    plannedTotalStake > 0 ? Number(((expectedNetProfit / plannedTotalStake) * 100).toFixed(1)) : 0;

  // Monte-Carlo convolution sampling directly from each scenario's empirical Plackett-Luce payoff quantiles
  let profitableDayProb = 0;
  let p95DrawdownEur = 0;

  if (selectedScenarios.length > 0) {
    const rng = createSeededRng(date.split('').reduce((acc, c) => acc * 31 + c.charCodeAt(0), 7));
    const trials = 1600;
    const dailyNets: number[] = new Array(trials);
    let profitable = 0;

    for (let t = 0; t < trials; t++) {
      let net = 0;
      for (const { scenario } of selectedScenarios) {
        if (scenario.payoutQuantiles && scenario.payoutQuantiles.length > 0) {
          const idx = Math.floor(rng() * scenario.payoutQuantiles.length);
          const payout = scenario.payoutQuantiles[idx] ?? 0;
          net += payout - scenario.totalStake;
        } else {
          const u = rng();
          if (u < scenario.breakEvenProb) {
            net += scenario.expectedReturn - scenario.totalStake;
          } else {
            net -= scenario.totalStake;
          }
        }
      }
      dailyNets[t] = net;
      if (net > 0) profitable++;
    }

    dailyNets.sort((a, b) => a - b);
    profitableDayProb = Number((profitable / trials).toFixed(4));
    const q5 = dailyNets[Math.floor(trials * 0.05)] ?? 0;
    p95DrawdownEur = Number(Math.max(0, -q5).toFixed(2));
  }

  // Build Daily Report Chain (Enchaînement sécurisé sur les 2 ou 3 Bases les plus fiables du jour)
  let reportChain: DailyReportChain | null = null;
  const topAnchorRaces = candidateBundles
    .filter((b) => b.bases.length > 0 && b.readabilityScore >= 50)
    .map((b) => ({
      race: b.race,
      base: b.bases[0],
    }))
    .filter((x) => x.base.placeProb >= 0.44 && x.base.daiRisk <= 0.24)
    .sort((a, b) => b.base.placeProb - a.base.placeProb)
    .slice(0, 3);

  if (topAnchorRaces.length >= 2 && userStakeScale > 0) {
    const legs = topAnchorRaces.map((x) => ({
      raceId: x.race.raceId,
      raceKey: x.race.raceKey,
      hippodrome: x.race.hippodrome,
      startTime: x.race.startTime,
      numPmu: x.base.numPmu,
      horseName: x.base.horseName,
      placeProb: x.base.placeProb,
      estPlaceOdds: x.base.estPlaceOdds,
    }));
    const combinedHitProb = Number(
      legs.reduce((p, l) => p * l.placeProb, 1).toFixed(4),
    );
    const combinedMultiplier = Number(
      legs.reduce((m, l) => m * l.estPlaceOdds, 1).toFixed(2),
    );
    const suggestedStake = Number(
      Math.max(2, Math.min(15, Math.round(bankroll * 0.015 * userStakeScale * 2) / 2)).toFixed(2),
    );
    reportChain = {
      label: `Report Placé Sécurisé (${legs.length} Bases du Jour)`,
      legs,
      combinedHitProb,
      combinedMultiplier,
      suggestedStake,
      expectedPayout: Number((suggestedStake * combinedMultiplier).toFixed(2)),
    };
  }

  return {
    date,
    totalBankroll: bankroll,
    dailyBudgetLimit,
    dailyStopLossEur,
    plannedTotalStake,
    plannedRacesCount: selectedScenarios.length,
    expectedNetProfit,
    expectedRoiPct,
    profitableDayProb,
    p95DrawdownEur,
    selectedScenarios,
    reportChain,
  };
}
