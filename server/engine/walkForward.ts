import crypto from 'crypto';
import type {
  BetFormat,
  BracketAuditRow,
  CalibrationLogEntry,
  Discipline,
  DisciplineAuditRow,
  EngineConfig,
  EquityPoint,
  FormatAuditRow,
  FreezeAuditEntry,
  OddsBracket,
  RaceDetail,
  RaceSummary,
  RunnerPrediction,
  SimulationBet,
  TrackRecordSummary,
} from '../../src/types/turf.ts';
import type { LoadedDataset, RawRace } from './csvLoader.ts';
import {
  clampProb,
  getOddsBracket,
  logit,
  normalizeLogitShift,
  ODDS_BRACKETS,
  sigmoid,
  WalkForwardCalibrator,
} from './calibration.ts';
import {
  AdaptiveBettingPolicy,
  ALL_FORMATS,
  buildMultiBetTickets,
  computeFractionalKellyStake,
  computeMarketPlaceProbs,
  estimatePmuPlaceOdds,
  FORMAT_SPECS,
} from './exoticsKelly.ts';
import {
  createFeatureState,
  extractRaceFeatures,
  FEATURE_NAMES,
  NUM_FEATURES,
  updateFeatureStateAfterRace,
  type FeatureState,
} from './features.ts';
import {
  classifyTacticalRole,
  computeRaceReadability,
} from './scenarioOptimizer.ts';

export const DISCIPLINES: Discipline[] = ['ATTELE', 'MONTE', 'PLAT', 'OBSTACLE'];

export const DEFAULT_ENGINE_CONFIG: EngineConfig = {
  l2Lambda: 0.02,
  learningRate: 0.016,
  calibrationMode: 'PLATT_ISOTONIC',
  kellyFraction: 0.25,
  minEvWin: 0.08,
  minEvPlace: 0.06,
  minEvExotic: 0.14,
  maxStakePct: 0.03,
  bankroll: 200,
  stakeScalePct: 100,
  enabledFormats: [
    'SIMPLE_GAGNANT',
    'SIMPLE_PLACE',
    'COUPLE_GAGNANT',
    'COUPLE_PLACE',
    'DEUX_SUR_QUATRE',
    'TRIO',
    'MULTI',
    'PICK5',
    'QUINTE',
  ],
  recommendationOpenness: 50,
  minBetWinProb: 0,
  multiBetMode: 'BALANCED',
  dutchingMaxRunners: 3,
  champReduitMaxAssoc: 3,
  minScenarioHitProb: 0.4,
  dailyBudgetPct: 0.15,
  dailyStopLossPct: 0.08,
  preferFlexi: true,
  autoValidatePreStart: true,
  autoValidateLeadSeconds: 60,
  maxDailyAutoStakeEur: 0,
  autoLossLimitPct: 0,
  notifyNtfyEnabled: false,
  notifyNtfyTopic: '',
  prioritizeHighHitFormats: true,
  antiLateDriftFilter: false,
};

interface DisciplineModel {
  winW: number[];
  placeW: number[];
  placeSmallW: number[];
  winVel: number[];
  placeVel: number[];
  placeSmallVel: number[];
  placeBias: number;
  placeSmallBias: number;
  winCal: WalkForwardCalibrator;
  placeCal: WalkForwardCalibrator;
  placeSmallCal: WalkForwardCalibrator;
  updates: number;
  updatesSmall: number;
}

function createInitialModel(discipline: Discipline): DisciplineModel {
  const winW = new Array<number>(NUM_FEATURES).fill(0);
  const placeW = new Array<number>(NUM_FEATURES).fill(0);

  // Market log-odds anchor (Win uses win log-odds, Place uses Harville/Stern place log-odds)
  winW[0] = 0.90;
  placeW[0] = 0.94;

  // Drift & late smart-money steam
  winW[1] = 0.14;
  winW[2] = 0.20;
  winW[3] = 0.16;
  winW[4] = 0.10;

  placeW[1] = 0.10;
  placeW[2] = 0.14;
  placeW[3] = 0.11;
  placeW[4] = 0.08;

  // Musique & DAI risk (higher penalty on place reliability in trot)
  winW[5] = 0.16;
  winW[6] = 0.08;
  winW[7] = discipline === 'ATTELE' || discipline === 'MONTE' ? -0.36 : -0.16;

  placeW[5] = 0.22;
  placeW[6] = 0.14;
  placeW[7] = discipline === 'ATTELE' || discipline === 'MONTE' ? -0.52 : -0.22;

  // Normalized chrono / reduction kilometrique proxy
  winW[8] = 0.10;
  placeW[8] = 0.12;

  // Career win & place efficiency
  winW[9] = 0.14;
  winW[10] = 0.05;
  placeW[9] = 0.05;
  placeW[10] = 0.18;

  // Shoeing & Blinkers changes
  winW[11] = discipline === 'ATTELE' || discipline === 'MONTE' ? 0.18 : 0.02;
  winW[12] = discipline === 'PLAT' || discipline === 'OBSTACLE' ? 0.14 : 0.05;
  placeW[11] = discipline === 'ATTELE' || discipline === 'MONTE' ? 0.15 : 0.02;
  placeW[12] = discipline === 'PLAT' || discipline === 'OBSTACLE' ? 0.11 : 0.04;

  // Jockey x Trainer x Hippodrome synergy
  winW[13] = 0.15;
  placeW[13] = 0.13;

  // Post / handicap & freshness
  winW[14] = 0.10;
  winW[15] = 0.06;
  placeW[14] = 0.08;
  placeW[15] = 0.07;

  // Interactions: Steam x Equipment & JxTxH x Chrono
  winW[16] = 0.13;
  winW[17] = 0.11;
  placeW[16] = 0.10;
  placeW[17] = 0.09;

  // Fused live intelligence + class-vs-odds separation
  winW[18] = 0.26;   // internetDivergence (e-PMU vs Official arbitrage + grossePrise)
  winW[19] = 0.19;   // trainerIntent (avisEntraineur + supplement + driverChange)
  winW[20] = 0.13;   // recentYearShare
  winW[21] = 0.08;   // fieldFormRankDiff

  placeW[18] = 0.20;
  placeW[19] = 0.16;
  placeW[20] = 0.12;
  placeW[21] = 0.08;

  // Error-learning memory & recent consistency
  winW[22] = 0.16;   // horseResidualEdge
  winW[23] = 0.14;   // consistencyScore
  placeW[22] = 0.18;
  placeW[23] = 0.20;

  // Rich chronological form, PMU chrono/weight, corde x going affinity & 2nd/3rd podium profile
  winW[24] = 0.09;   // daysSinceLastRaceEdge
  winW[25] = 0.14;   // realChronoWeightEdge
  winW[26] = 0.11;   // cordeGoingAffinity
  winW[27] = -0.05;  // podiumSecondThirdRatio

  placeW[24] = 0.08;
  placeW[25] = 0.12;
  placeW[26] = 0.14;
  placeW[27] = 0.18;

  const placeSmallW = [...placeW];
  placeSmallW[0] = 0.95;
  placeSmallW[27] = 0.15;

  return {
    winW,
    placeW,
    placeSmallW,
    winVel: new Array<number>(NUM_FEATURES).fill(0),
    placeVel: new Array<number>(NUM_FEATURES).fill(0),
    placeSmallVel: new Array<number>(NUM_FEATURES).fill(0),
    placeBias: 0.0,
    placeSmallBias: 0.0,
    winCal: new WalkForwardCalibrator(-5.5, 1.4),
    placeCal: new WalkForwardCalibrator(-4.0, 2.6),
    placeSmallCal: new WalkForwardCalibrator(-4.0, 2.6),
    updates: 0,
    updatesSmall: 0,
  };
}

function dot(w: number[], x: number[], startIdx = 0): number {
  let s = 0;
  for (let i = startIdx; i < w.length; i++) s += w[i] * x[i];
  return s;
}

function softmax(logits: number[]): number[] {
  let maxZ = -Infinity;
  for (let i = 0; i < logits.length; i++) if (logits[i] > maxZ) maxZ = logits[i];
  const exps = new Array<number>(logits.length);
  let sum = 0;
  for (let i = 0; i < logits.length; i++) {
    const e = Math.exp(Math.max(-30, Math.min(30, logits[i] - maxZ)));
    exps[i] = e;
    sum += e;
  }
  return exps.map((e) => clampProb(e / (sum || 1)));
}

function normalizeToSum(probs: number[], targetSum: number): number[] {
  const sum = probs.reduce((s, v) => s + v, 0) || 1;
  const scale = targetSum / sum;
  return probs.map((p) => clampProb(p * scale));
}

function computeFreezeInfo(race: RawRace, topWinNum: number, topWinProb: number, topPlaceNum: number): {
  frozenAt: string;
  isFrozenBeforeStart: boolean;
  freezeHash: string;
} {
  const startMs = Date.parse(race.startTime);
  const frozenDate = Number.isFinite(startMs)
    ? new Date(startMs - 5 * 60 * 1000).toISOString()
    : `${race.raceDate}T12:50:00.000Z`;
  const payload = `${race.raceKey}|${frozenDate}|W:${topWinNum}:${topWinProb.toFixed(4)}|P:${topPlaceNum}`;
  const freezeHash = crypto.createHash('sha256').update(payload).digest('hex').slice(0, 16);
  return {
    frozenAt: frozenDate,
    isFrozenBeforeStart: true,
    freezeHash,
  };
}

export interface WalkForwardEngineResult {
  summary: TrackRecordSummary;
  raceSummaries: RaceSummary[];
  raceDetailsById: Map<number, RaceDetail>;
  rawRaceById: Map<number, RawRace>;
  scoreOnDemand: (race: RawRace) => RaceDetail;
  rescoreTodayRace: (race: RawRace, nextConfig?: EngineConfig) => RaceDetail;
  rescoreTodayWithConfig: (nextConfig: EngineConfig, activeTodayDate?: string) => number;
}

const ROLLING_PROB_WINDOW = 10000;

const liveProbHistory = new Map<
  number,
  Map<number, { samples: number[]; prevMa: number; delta: number; pct: number }>
>();

function rollingMean(samples: number[]): number {
  if (samples.length === 0) return 0;
  const recent = samples.slice(-ROLLING_PROB_WINDOW);
  let sum = 0;
  for (let i = 0; i < recent.length; i++) sum += recent[i];
  return sum / recent.length;
}

function applyLiveProbDelta(raceId: number, runners: RunnerPrediction[], isOddsUpdate: boolean): void {
  let raceMap = liveProbHistory.get(raceId);
  if (!raceMap) {
    raceMap = new Map();
    liveProbHistory.set(raceId, raceMap);
  }
  for (const r of runners) {
    const entry = raceMap.get(r.numPmu);
    if (!entry) {
      raceMap.set(r.numPmu, {
        samples: [r.winProb],
        prevMa: r.winProb,
        delta: 0,
        pct: 0,
      });
      r.prevWinProb = r.winProb;
      r.winProbDelta = 0;
      r.winProbChangePct = 0;
      continue;
    }
    const lastSample = entry.samples[entry.samples.length - 1] ?? r.winProb;
    if (isOddsUpdate || Math.abs(r.winProb - lastSample) >= 0.0005) {
      const prevMa = rollingMean(entry.samples);
      const samples = [...entry.samples, r.winProb].slice(-(ROLLING_PROB_WINDOW + 10));
      const rawDelta = Number((r.winProb - prevMa).toFixed(5));
      const pct = prevMa > 0.0001 ? Number((((r.winProb - prevMa) / prevMa) * 100).toFixed(1)) : 0;
      raceMap.set(r.numPmu, { samples, prevMa, delta: rawDelta, pct });
      r.prevWinProb = Number(prevMa.toFixed(4));
      r.winProbDelta = rawDelta;
      r.winProbChangePct = pct;
    } else {
      r.prevWinProb = Number(entry.prevMa.toFixed(4));
      r.winProbDelta = entry.delta;
      r.winProbChangePct = entry.pct;
    }
  }
}

export function runWalkForwardEngine(
  dataset: LoadedDataset,
  config: EngineConfig,
  previousLogs: CalibrationLogEntry[] = [],
  runNote = 'Calibration Walk-Forward complète (L2 + Platt + Isotonique)',
  simulationFeedback: SimulationBet[] = [],
): WalkForwardEngineResult {
  const t0 = performance.now();
  const featureState = createFeatureState();
  const adaptivePolicy = new AdaptiveBettingPolicy();
  let liveAdaptivePolicy: AdaptiveBettingPolicy | null = null;

  const models: Record<Discipline, DisciplineModel> = {
    ATTELE: createInitialModel('ATTELE'),
    MONTE: createInitialModel('MONTE'),
    PLAT: createInitialModel('PLAT'),
    OBSTACLE: createInitialModel('OBSTACLE'),
  };

  const rawRaceById = new Map<number, RawRace>();
  const racesByDay = new Map<string, RawRace[]>();
  for (const r of dataset.races) {
    rawRaceById.set(r.raceId, r);
    let list = racesByDay.get(r.raceDate);
    if (!list) {
      list = [];
      racesByDay.set(r.raceDate, list);
    }
    list.push(r);
  }
  const sortedDays = Array.from(racesByDay.keys()).sort();

  const WARMUP_DAYS = 35;

  const discAgg = new Map<
    Discipline,
    {
      races: number;
      runners: number;
      legacyBrierSum: number;
      legacyBrierCount: number;
      rawBrierWinSum: number;
      calBrierWinSum: number;
      rawBrierPlaceSum: number;
      calBrierPlaceSum: number;
      rawLogLossSum: number;
      calLogLossSum: number;
      rawStake: number;
      rawReturn: number;
      calStake: number;
      calReturn: number;
      betsCount: number;
      top1WinHits: number;
      top1PlaceHits: number;
    }
  >();
  for (const d of DISCIPLINES) {
    discAgg.set(d, {
      races: 0,
      runners: 0,
      legacyBrierSum: 0,
      legacyBrierCount: 0,
      rawBrierWinSum: 0,
      calBrierWinSum: 0,
      rawBrierPlaceSum: 0,
      calBrierPlaceSum: 0,
      rawLogLossSum: 0,
      calLogLossSum: 0,
      rawStake: 0,
      rawReturn: 0,
      calStake: 0,
      calReturn: 0,
      betsCount: 0,
      top1WinHits: 0,
      top1PlaceHits: 0,
    });
  }

  const bracketAgg = new Map<
    OddsBracket,
    {
      runners: number;
      winHits: number;
      rawWinSum: number;
      calWinSum: number;
      rawBrierWinSum: number;
      calBrierWinSum: number;
      placeHits: number;
      rawPlaceSum: number;
      calPlaceSum: number;
      rawBrierPlaceSum: number;
      calBrierPlaceSum: number;
      rawStake: number;
      rawReturn: number;
      calStake: number;
      calReturn: number;
      betsCount: number;
    }
  >();
  for (const b of ODDS_BRACKETS) {
    bracketAgg.set(b, {
      runners: 0,
      winHits: 0,
      rawWinSum: 0,
      calWinSum: 0,
      rawBrierWinSum: 0,
      calBrierWinSum: 0,
      placeHits: 0,
      rawPlaceSum: 0,
      calPlaceSum: 0,
      rawBrierPlaceSum: 0,
      calBrierPlaceSum: 0,
      rawStake: 0,
      rawReturn: 0,
      calStake: 0,
      calReturn: 0,
      betsCount: 0,
    });
  }

  const formatAgg = new Map<
    BetFormat,
    {
      betsCount: number;
      hitsCount: number;
      oddsSum: number;
      evSum: number;
      stake: number;
      ret: number;
    }
  >();
  for (const f of ALL_FORMATS) {
    formatAgg.set(f, { betsCount: 0, hitsCount: 0, oddsSum: 0, evSum: 0, stake: 0, ret: 0 });
  }

  const relWinBins = Array.from({ length: 10 }, () => ({ raw: 0, cal: 0, y: 0, n: 0 }));
  const relPlaceBins = Array.from({ length: 10 }, () => ({ raw: 0, cal: 0, y: 0, n: 0 }));

  const equityByPeriod = new Map<
    string,
    {
      races: number;
      legacyProfit: number;
      rawProfit: number;
      calProfit: number;
      calStake: number;
      brierWinSum: number;
      brierPlaceSum: number;
      brierCount: number;
    }
  >();

  let finishedRaces = 0;
  let evaluatedRaces = 0;
  let legacyBrierSum = 0;
  let legacyBrierCount = 0;
  let legacyStakeTotal = 0;
  let legacyReturnTotal = 0;
  let v2RawStakeTotal = 0;
  let v2RawReturnTotal = 0;
  let v2CalStakeTotal = 0;
  let v2CalReturnTotal = 0;
  let v2BetsCount = 0;

  let totalRawBrierWinSum = 0;
  let totalCalBrierWinSum = 0;
  let totalRawBrierPlaceSum = 0;
  let totalCalBrierPlaceSum = 0;
  let totalEvalRunners = 0;

  const dailyReturns: number[] = [];
  let runningProfit = 0;
  let peakEquity = config.bankroll;
  let maxDrawdownPct = 0;

  const raceSummaries: RaceSummary[] = [];
  const raceDetailsById = new Map<number, RaceDetail>();
  const recentCutoffIdx = Math.max(0, dataset.races.length - 1200);
  let globalRaceIdx = 0;

  let liveConfig: EngineConfig = { ...config };

  // Helper to score a single race against current state & models
  const scoreRaceInternal = (
    race: RawRace,
    fState: FeatureState,
    mMap: Record<Discipline, DisciplineModel>,
    activeCfg: EngineConfig = config,
    policyOverride?: AdaptiveBettingPolicy,
  ) => {
    const model = mMap[race.discipline];
    const { featureVectors, marketWinProbs, signals, speedProxies } = extractRaceFeatures(race, fState);
    const marketPlaceProbs = computeMarketPlaceProbs(marketWinProbs, race.runnersCount);
    const placeMarketLogits = marketPlaceProbs.map((p) => logit(clampProb(p)));
    const isSmallField = race.runnersCount <= 7;
    const kPlaces = isSmallField ? 2 : 3;
    const activePlaceW = isSmallField ? model.placeSmallW : model.placeW;
    const activePlaceBias = isSmallField ? model.placeSmallBias : model.placeBias;
    const activePlaceCal = isSmallField ? model.placeSmallCal : model.placeCal;

    const winLogits = featureVectors.map((x) => dot(model.winW, x));
    const rawWinProbs = softmax(winLogits);

    const rawPlaceProbsUnnorm = featureVectors.map((x, i) =>
      clampProb(sigmoid(activePlaceBias + activePlaceW[0] * placeMarketLogits[i] + dot(activePlaceW, x, 1))),
    );
    const rawPlaceProbs = normalizeLogitShift(rawPlaceProbsUnnorm, kPlaces);

    const calWinUnnorm = rawWinProbs.map((p, i) =>
      model.winCal.calibrate(p, race.runners[i].currentOdds, activeCfg.calibrationMode),
    );
    const calWinProbs = normalizeToSum(calWinUnnorm, 1.0);

    const calPlaceUnnorm = rawPlaceProbs.map((p, i) =>
      activePlaceCal.calibrate(p, race.runners[i].currentOdds, activeCfg.calibrationMode),
    );
    const calPlaceProbs = normalizeLogitShift(calPlaceUnnorm, kPlaces);

    const simplePlacePoolEur = race.livePoolCombis?.simplePlaceTotalEur ?? 800;
    const poolBlendW = Math.min(0.82, Math.max(0.25, simplePlacePoolEur / 2500));

    const runnersPred: RunnerPrediction[] = race.runners.map((r, i) => {
      const theoPlaceOdds = estimatePmuPlaceOdds(marketPlaceProbs[i], r.currentOdds, race.runnersCount);
      const estPlaceOdds =
        r.livePlaceOdds && r.livePlaceOdds > 1.05
          ? Number(
              Math.min(
                Math.max(1.1, poolBlendW * r.livePlaceOdds + (1 - poolBlendW) * theoPlaceOdds),
                Math.max(1.3, r.currentOdds * 0.6 + 0.75),
              ).toFixed(2),
            )
          : theoPlaceOdds;
      const winEv = calWinProbs[i] * r.currentOdds - 1;
      const placeEv = calPlaceProbs[i] * estPlaceOdds - 1;
      const kw = computeFractionalKellyStake(calWinProbs[i], r.currentOdds, 'SIMPLE_GAGNANT', activeCfg);
      const kp = computeFractionalKellyStake(calPlaceProbs[i], estPlaceOdds, 'SIMPLE_PLACE', activeCfg);

      const fairWinOdds = Number((1 / Math.max(0.008, calWinProbs[i])).toFixed(2));
      const fairPlaceOdds = Number((1 / Math.max(0.015, calPlaceProbs[i])).toFixed(2));
      const valueRatio = Number((r.currentOdds / Math.max(1.01, fairWinOdds)).toFixed(2));

      return {
        runnerId: r.runnerId,
        numPmu: r.numPmu,
        horseName: r.horseName,
        age: r.age,
        sex: r.sex,
        musique: r.musique,
        earnings: r.earnings,
        racesCount: r.racesCount,
        winsCount: r.winsCount,
        placesCount: r.placesCount,
        shoeing: r.shoeing,
        blinkers: r.blinkers,
        jockeyDriver: r.jockeyDriver,
        trainer: r.trainer,
        stallOrPost: r.stallOrPost,
        handicapDistance: r.handicapDistance,
        isDebutant: r.isDebutant,
        morningOdds: r.morningOdds,
        t30Odds: r.t30Odds,
        t5Odds: r.t5Odds,
        currentOdds: r.currentOdds,
        estPlaceOdds,
        finishPosition: r.finishPosition,
        rawWinProb: Number(rawWinProbs[i].toFixed(4)),
        winProb: Number(calWinProbs[i].toFixed(4)),
        rawPlaceProb: Number(rawPlaceProbs[i].toFixed(4)),
        placeProb: Number(calPlaceProbs[i].toFixed(4)),
        marketWinProb: Number(marketWinProbs[i].toFixed(4)),
        marketPlaceProb: Number(marketPlaceProbs[i].toFixed(4)),
        winEv: Number(winEv.toFixed(4)),
        placeEv: Number(placeEv.toFixed(4)),
        kellyWinStake: kw.stake,
        kellyPlaceStake: kp.stake,
        fairWinOdds,
        fairPlaceOdds,
        valueRatio,
        signals: signals[i],
      };
    });

    // Assign tactical roles (Base Béton, Priorité IA, Value Trouble-fête, Outsider, À écarter)
    const winSortedNums = [...runnersPred].sort((a, b) => b.winProb - a.winProb).map((r) => r.numPmu);
    const placeSortedNums = [...runnersPred]
      .sort(
        (a, b) =>
          b.placeProb * (1 - Math.min(0.4, b.signals.daiRisk * 0.5)) -
          a.placeProb * (1 - Math.min(0.4, a.signals.daiRisk * 0.5)),
      )
      .map((r) => r.numPmu);
    const wRank = new Map(winSortedNums.map((num, idx) => [num, idx]));
    const pRank = new Map(placeSortedNums.map((num, idx) => [num, idx]));
    for (const rp of runnersPred) {
      rp.tacticalRole = classifyTacticalRole(rp, wRank.get(rp.numPmu) ?? 99, pRank.get(rp.numPmu) ?? 99);
    }

    const readability = computeRaceReadability({
      discipline: race.discipline,
      runnersCount: race.runnersCount,
      runners: runnersPred,
    });

    const activePolicy = policyOverride ?? (!race.isFinished && liveAdaptivePolicy ? liveAdaptivePolicy : adaptivePolicy);
    const calTickets = buildMultiBetTickets(
      runnersPred,
      race.officialOrder,
      race.isFinished,
      race.runnersCount,
      activeCfg,
      true,
      race.isEventRace,
      race.discipline,
      activePolicy,
      readability.readabilityScore,
      { livePoolCombis: race.livePoolCombis, realPayouts: race.realPayouts },
    );

    let topWinIdx = 0;
    let topPlaceIdx = 0;
    for (let i = 1; i < runnersPred.length; i++) {
      if (runnersPred[i].winProb > runnersPred[topWinIdx].winProb) topWinIdx = i;
      if (runnersPred[i].placeProb > runnersPred[topPlaceIdx].placeProb) topPlaceIdx = i;
    }

    let entropy = 0;
    for (const p of calWinProbs) entropy -= p * Math.log(Math.max(1e-6, p));
    const maxEntropy = Math.log(Math.max(2, runnersPred.length));
    const normSharpness = Math.max(0, Math.min(1, 1 - entropy / maxEntropy));
    const hasLateSteamer = runnersPred.some((r) => r.signals.marketTag === 'STEAMER_TARDIF');
    const confidenceIndex = Math.round(35 + 58 * normSharpness + (hasLateSteamer ? 4 : 0));

    const freezeInfo = computeFreezeInfo(
      race,
      runnersPred[topWinIdx].numPmu,
      runnersPred[topWinIdx].winProb,
      runnersPred[topPlaceIdx].numPmu,
    );

    return {
      featureVectors,
      placeMarketLogits,
      speedProxies,
      rawWinProbs,
      rawPlaceProbs,
      calWinProbs,
      calPlaceProbs,
      runnersPred,
      calTickets,
      topWinIdx,
      topPlaceIdx,
      confidenceIndex,
      readabilityScore: readability.readabilityScore,
      readabilityLabel: readability.readabilityLabel,
      raceProfile: readability.raceProfile,
      hasLateSteamer,
      freezeInfo,
      kPlaces,
    };
  };

  for (let dayIdx = 0; dayIdx < sortedDays.length; dayIdx++) {
    const day = sortedDays[dayIdx];
    const dayRaces = racesByDay.get(day)!;
    const isOutOfSampleActive = dayIdx >= WARMUP_DAYS;
    const periodKey = day.slice(0, 7);

    let eq = equityByPeriod.get(periodKey);
    if (!eq) {
      eq = {
        races: 0,
        legacyProfit: 0,
        rawProfit: 0,
        calProfit: 0,
        calStake: 0,
        brierWinSum: 0,
        brierPlaceSum: 0,
        brierCount: 0,
      };
      equityByPeriod.set(periodKey, eq);
    }

    const dayGradUpdates: Array<{
      race: RawRace;
      feats: number[][];
      placeMarketLogits: number[];
      rawWin: number[];
      rawPlace: number[];
      calWin: number[];
      calPlace: number[];
      speedProxies: number[];
      runnersPred: RunnerPrediction[];
      readabilityScore: number;
    }> = [];

    let dayNetProfit = 0;

    for (const race of dayRaces) {
      const scored = scoreRaceInternal(race, featureState, models);
      const {
        featureVectors,
        placeMarketLogits,
        speedProxies,
        rawWinProbs,
        rawPlaceProbs,
        calWinProbs,
        calPlaceProbs,
        runnersPred,
        calTickets,
        topWinIdx,
        topPlaceIdx,
        confidenceIndex,
        readabilityScore,
        readabilityLabel,
        raceProfile,
        hasLateSteamer,
        freezeInfo,
        kPlaces,
      } = scored;

      const rawTickets =
        isOutOfSampleActive && race.isFinished
          ? buildMultiBetTickets(
              runnersPred,
              race.officialOrder,
              race.isFinished,
              race.runnersCount,
              config,
              false,
              race.isEventRace,
              race.discipline,
              undefined,
              readabilityScore,
              { livePoolCombis: race.livePoolCombis, realPayouts: race.realPayouts },
            )
          : [];

      let raceRawBrierWin = 0;
      let raceCalBrierWin = 0;
      let raceRawBrierPlace = 0;
      let raceCalBrierPlace = 0;

      const hasValidOutcome = race.isFinished && race.officialOrder.length > 0;
      if (race.isFinished) finishedRaces++;

      if (hasValidOutcome && isOutOfSampleActive) {
        evaluatedRaces++;
        const dAgg = discAgg.get(race.discipline)!;
        dAgg.races++;
        dAgg.runners += runnersPred.length;

        if (race.legacyBrier > 0) {
          dAgg.legacyBrierSum += race.legacyBrier;
          dAgg.legacyBrierCount++;
          legacyBrierSum += race.legacyBrier;
          legacyBrierCount++;
        }
        if (race.legacyStake > 0) {
          legacyStakeTotal += race.legacyStake;
          legacyReturnTotal += race.legacyReturn;
          eq.legacyProfit += race.legacyReturn - race.legacyStake;
        }

        const winnerNum = race.officialOrder[0];
        const placeSet = new Set(race.officialOrder.slice(0, kPlaces));
        if (runnersPred[topWinIdx].numPmu === winnerNum) dAgg.top1WinHits++;
        if (placeSet.has(runnersPred[topPlaceIdx].numPmu)) dAgg.top1PlaceHits++;

        for (let i = 0; i < runnersPred.length; i++) {
          const r = runnersPred[i];
          const yWin = r.numPmu === winnerNum ? 1 : 0;
          const yPlace = placeSet.has(r.numPmu) ? 1 : 0;

          const rbW = (rawWinProbs[i] - yWin) ** 2;
          const cbW = (calWinProbs[i] - yWin) ** 2;
          const rbP = (rawPlaceProbs[i] - yPlace) ** 2;
          const cbP = (calPlaceProbs[i] - yPlace) ** 2;

          raceRawBrierWin += rbW;
          raceCalBrierWin += cbW;
          raceRawBrierPlace += rbP;
          raceCalBrierPlace += cbP;

          const rawLL = -(
            yWin * Math.log(clampProb(rawWinProbs[i])) +
            (1 - yWin) * Math.log(clampProb(1 - rawWinProbs[i]))
          );
          const calLL = -(
            yWin * Math.log(clampProb(calWinProbs[i])) +
            (1 - yWin) * Math.log(clampProb(1 - calWinProbs[i]))
          );

          dAgg.rawBrierWinSum += rbW;
          dAgg.calBrierWinSum += cbW;
          dAgg.rawBrierPlaceSum += rbP;
          dAgg.calBrierPlaceSum += cbP;
          dAgg.rawLogLossSum += rawLL;
          dAgg.calLogLossSum += calLL;

          totalRawBrierWinSum += rbW;
          totalCalBrierWinSum += cbW;
          totalRawBrierPlaceSum += rbP;
          totalCalBrierPlaceSum += cbP;
          totalEvalRunners++;

          const br = getOddsBracket(r.currentOdds);
          const bAgg = bracketAgg.get(br)!;
          bAgg.runners++;
          bAgg.winHits += yWin;
          bAgg.rawWinSum += rawWinProbs[i];
          bAgg.calWinSum += calWinProbs[i];
          bAgg.rawBrierWinSum += rbW;
          bAgg.calBrierWinSum += cbW;
          bAgg.placeHits += yPlace;
          bAgg.rawPlaceSum += rawPlaceProbs[i];
          bAgg.calPlaceSum += calPlaceProbs[i];
          bAgg.rawBrierPlaceSum += rbP;
          bAgg.calBrierPlaceSum += cbP;

          const wBin = Math.min(9, Math.floor((calWinProbs[i] / 0.55) * 10));
          relWinBins[wBin].raw += rawWinProbs[i];
          relWinBins[wBin].cal += calWinProbs[i];
          relWinBins[wBin].y += yWin;
          relWinBins[wBin].n += 1;

          const pBin = Math.min(9, Math.floor((calPlaceProbs[i] / 0.85) * 10));
          relPlaceBins[pBin].raw += rawPlaceProbs[i];
          relPlaceBins[pBin].cal += calPlaceProbs[i];
          relPlaceBins[pBin].y += yPlace;
          relPlaceBins[pBin].n += 1;
        }

        raceRawBrierWin /= runnersPred.length;
        raceCalBrierWin /= runnersPred.length;
        raceRawBrierPlace /= runnersPred.length;
        raceCalBrierPlace /= runnersPred.length;

        eq.races++;
        eq.brierWinSum += raceCalBrierWin;
        eq.brierPlaceSum += raceCalBrierPlace;
        eq.brierCount++;

        for (const t of rawTickets) {
          v2RawStakeTotal += t.recommendedStake;
          v2RawReturnTotal += t.payoutReturn;
          dAgg.rawStake += t.recommendedStake;
          dAgg.rawReturn += t.payoutReturn;
          eq.rawProfit += t.netProfit;

          if (t.format === 'SIMPLE_GAGNANT' || t.format === 'SIMPLE_PLACE') {
            const ru = runnersPred.find((x) => x.numPmu === t.selection[0]);
            if (ru) {
              const bAgg = bracketAgg.get(getOddsBracket(ru.currentOdds))!;
              bAgg.rawStake += t.recommendedStake;
              bAgg.rawReturn += t.payoutReturn;
            }
          }
        }

        for (const t of calTickets) {
          v2CalStakeTotal += t.recommendedStake;
          v2CalReturnTotal += t.payoutReturn;
          v2BetsCount++;
          dAgg.calStake += t.recommendedStake;
          dAgg.calReturn += t.payoutReturn;
          dAgg.betsCount++;
          eq.calProfit += t.netProfit;
          eq.calStake += t.recommendedStake;
          dayNetProfit += t.netProfit;

          const fAgg = formatAgg.get(t.format)!;
          fAgg.betsCount++;
          if (t.isHit) fAgg.hitsCount++;
          fAgg.oddsSum += t.estOdds;
          fAgg.evSum += t.ev;
          fAgg.stake += t.recommendedStake;
          fAgg.ret += t.payoutReturn;

          if (t.format === 'SIMPLE_GAGNANT' || t.format === 'SIMPLE_PLACE') {
            const ru = runnersPred.find((x) => x.numPmu === t.selection[0]);
            if (ru) {
              const bAgg = bracketAgg.get(getOddsBracket(ru.currentOdds))!;
              bAgg.calStake += t.recommendedStake;
              bAgg.calReturn += t.payoutReturn;
              bAgg.betsCount++;
            }
          }
        }
      }

      const raceStake = calTickets.reduce((s, t) => s + t.recommendedStake, 0);
      const raceReturn = calTickets.reduce((s, t) => s + t.payoutReturn, 0);
      const raceProfit = Number((raceReturn - raceStake).toFixed(2));

      const summary: RaceSummary = {
        raceId: race.raceId,
        raceKey: race.raceKey,
        raceDate: race.raceDate,
        reunionNum: race.reunionNum,
        courseNum: race.courseNum,
        hippodrome: race.hippodrome,
        country: race.country,
        title: race.title,
        discipline: race.discipline,
        distance: race.distance,
        allocation: race.allocation,
        corde: race.corde,
        runnersCount: race.runnersCount,
        going: race.going,
        weather: race.weather,
        startTime: race.startTime,
        isFinished: race.isFinished,
        isEventRace: race.isEventRace,
        officialOrder: race.officialOrder,
        frozenAt: freezeInfo.frozenAt,
        isFrozenBeforeStart: freezeInfo.isFrozenBeforeStart,
        freezeHash: freezeInfo.freezeHash,
        confidenceIndex,
        readabilityScore,
        readabilityLabel,
        raceProfile,
        legacyBrier: Number(race.legacyBrier.toFixed(5)),
        v2RawBrierWin: Number(raceRawBrierWin.toFixed(5)),
        v2CalBrierWin: Number(raceCalBrierWin.toFixed(5)),
        v2RawBrierPlace: Number(raceRawBrierPlace.toFixed(5)),
        v2CalBrierPlace: Number(raceCalBrierPlace.toFixed(5)),
        topWinPick: {
          numPmu: runnersPred[topWinIdx].numPmu,
          horseName: runnersPred[topWinIdx].horseName,
          winProb: runnersPred[topWinIdx].winProb,
          odds: runnersPred[topWinIdx].currentOdds,
        },
        topPlacePick: {
          numPmu: runnersPred[topPlaceIdx].numPmu,
          horseName: runnersPred[topPlaceIdx].horseName,
          placeProb: runnersPred[topPlaceIdx].placeProb,
          estPlaceOdds: runnersPred[topPlaceIdx].estPlaceOdds,
        },
        recommendedTicketsCount: calTickets.length,
        totalStake: Number(raceStake.toFixed(2)),
        totalReturn: Number(raceReturn.toFixed(2)),
        netProfit: raceProfit,
        hasLateSteamer,
      };

      raceSummaries.push(summary);

      if (globalRaceIdx >= recentCutoffIdx || (calTickets.length > 0 && globalRaceIdx >= dataset.races.length - 2500)) {
        if (!race.isFinished || liveProbHistory.has(race.raceId)) {
          applyLiveProbDelta(race.raceId, runnersPred, false);
        }
        raceDetailsById.set(race.raceId, {
          ...summary,
          runners: runnersPred,
          tickets: calTickets,
        });
      }
      globalRaceIdx++;

      dayGradUpdates.push({
        race,
        feats: featureVectors,
        placeMarketLogits,
        rawWin: rawWinProbs,
        rawPlace: rawPlaceProbs,
        calWin: calWinProbs,
        calPlace: calPlaceProbs,
        speedProxies,
        runnersPred,
        readabilityScore,
      });
    }

    if (isOutOfSampleActive && dayNetProfit !== 0) {
      runningProfit += dayNetProfit;
      const equity = config.bankroll + runningProfit;
      if (equity > peakEquity) peakEquity = equity;
      const dd = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
      if (dd > maxDrawdownPct) maxDrawdownPct = dd;
      dailyReturns.push(dayNetProfit / config.bankroll);
    }

    // STRICT WALK-FORWARD UPDATE AFTER DAY J COMPLETES (Momentum + Market-Prior L2 + Adaptive ROI Feedback)
    const touchedDisciplines = new Set<Discipline>();
    const beta = 0.65;
    const WIN_MARKET_PRIOR = 0.96;
    const PLACE_MARKET_PRIOR = 0.96;
    for (const item of dayGradUpdates) {
      const { race, feats, placeMarketLogits, rawWin, rawPlace, calWin, calPlace, speedProxies, runnersPred, readabilityScore } = item;
      updateFeatureStateAfterRace(race, speedProxies, featureState, calWin, calPlace);

      if (!race.isFinished || race.officialOrder.length === 0) continue;

      const model = models[race.discipline];
      touchedDisciplines.add(race.discipline);
      const winnerNum = race.officialOrder[0];
      const isSmallField = race.runnersCount <= 7;
      const kPlaces = isSmallField ? 2 : 3;
      const placeSet = new Set(race.officialOrder.slice(0, kPlaces));

      const stepWin = config.learningRate / (1 + model.updates * 0.00055);
      const activePlaceUpdates = isSmallField ? model.updatesSmall : model.updates;
      const stepPlace = (config.learningRate * 1.05) / (1 + activePlaceUpdates * 0.00050);
      const l2 = config.l2Lambda;

      const targetPlaceW = isSmallField ? model.placeSmallW : model.placeW;
      const targetPlaceVel = isSmallField ? model.placeSmallVel : model.placeVel;
      const targetPlaceCal = isSmallField ? model.placeSmallCal : model.placeCal;

      const gradWin = new Array<number>(NUM_FEATURES).fill(0);
      const gradPlace = new Array<number>(NUM_FEATURES).fill(0);
      const featurePresent = new Array<boolean>(NUM_FEATURES).fill(false);
      let gradPlaceBias = 0;

      for (let i = 0; i < race.runners.length; i++) {
        const r = race.runners[i];
        const yWin = r.numPmu === winnerNum ? 1 : 0;
        const yPlace = placeSet.has(r.numPmu) ? 1 : 0;

        const errWin = rawWin[i] - yWin;
        const errPlace = rawPlace[i] - yPlace;
        const x = feats[i];

        for (let k = 0; k < NUM_FEATURES; k++) {
          if (Math.abs(x[k]) > 1e-6) featurePresent[k] = true;
          gradWin[k] += errWin * x[k];
          const xPlace = k === 0 ? placeMarketLogits[i] : x[k];
          gradPlace[k] += errPlace * xPlace;
        }
        gradPlaceBias += errPlace;

        model.winCal.observe(rawWin[i], yWin, r.currentOdds);
        targetPlaceCal.observe(rawPlace[i], yPlace, r.currentOdds);
      }

      const invN = 1 / Math.max(1, race.runners.length);
      for (let k = 0; k < NUM_FEATURES; k++) {
        // Keep sparse live-only PMU intelligence priors (18..20, 25) intact when absent on CSV races
        if ((k === 18 || k === 19 || k === 20 || k === 25) && !featurePresent[k]) continue;

        const auxL2 = k === 0 ? l2 : l2 * 1.35;
        const gW = gradWin[k] + auxL2 * (k === 0 ? model.winW[k] - WIN_MARKET_PRIOR : model.winW[k]);
        const gP = gradPlace[k] * invN * 4.5 + auxL2 * (k === 0 ? targetPlaceW[k] - PLACE_MARKET_PRIOR : targetPlaceW[k]);
        model.winVel[k] = beta * model.winVel[k] + (1 - beta) * gW;
        targetPlaceVel[k] = beta * targetPlaceVel[k] + (1 - beta) * gP;

        model.winW[k] -= stepWin * model.winVel[k];
        targetPlaceW[k] -= stepPlace * targetPlaceVel[k];

        if (k === 0) {
          model.winW[k] = Math.min(1.35, Math.max(0.86, model.winW[k]));
          targetPlaceW[k] = Math.min(1.28, Math.max(0.84, targetPlaceW[k]));
        } else {
          model.winW[k] = Math.min(1.2, Math.max(-1.2, model.winW[k]));
          targetPlaceW[k] = Math.min(1.2, Math.max(-1.2, targetPlaceW[k]));
        }
      }
      if (isSmallField) {
        model.placeSmallBias = Math.min(0.35, Math.max(-0.45, model.placeSmallBias - stepPlace * gradPlaceBias * invN));
        model.updatesSmall++;
      } else {
        model.placeBias = Math.min(0.35, Math.max(-0.45, model.placeBias - stepPlace * gradPlaceBias * invN));
      }
      model.updates++;

      // Closed-loop walk-forward ROI learning: observe candidate calibrated ticket outcomes strictly after Day J completes
      const shadowCandidates = buildMultiBetTickets(
        runnersPred,
        race.officialOrder,
        true,
        race.runnersCount,
        config,
        true,
        race.isEventRace,
        race.discipline,
        undefined,
        readabilityScore,
        { livePoolCombis: race.livePoolCombis, realPayouts: race.realPayouts },
      );
      for (const st of shadowCandidates) {
        const refOdds =
          st.format === 'SIMPLE_GAGNANT' || st.format === 'SIMPLE_PLACE'
            ? (runnersPred.find((x) => x.numPmu === st.selection[0])?.currentOdds ?? null)
            : null;
        adaptivePolicy.observeTicket(race.discipline, st.format, refOdds, st.recommendedStake, st.payoutReturn);
      }
    }

    // Daily PAVA isotonic recalibration + policy decay after every completed race day
    adaptivePolicy.decayDay(0.996);
    for (const d of touchedDisciplines) {
      models[d].winCal.refitIsotonicPava();
      models[d].placeCal.refitIsotonicPava();
      models[d].placeSmallCal.refitIsotonicPava();
    }
  }

  // Build live adaptive policy by cloning historical adaptivePolicy + ingesting settled real simulator bets
  liveAdaptivePolicy = adaptivePolicy.clone();
  if (simulationFeedback && simulationFeedback.length > 0) {
    for (const sb of simulationFeedback) {
      if (sb.status !== 'WON' && sb.status !== 'LOST') continue;
      const race = rawRaceById.get(sb.raceId);
      if (!race) continue;
      const refOdds =
        sb.betFormat === 'SIMPLE_GAGNANT' || sb.betFormat === 'SIMPLE_PLACE'
          ? (race.runners.find((x) => x.numPmu === sb.selection[0])?.currentOdds ?? sb.oddsAtBet)
          : null;
      const effStake = Math.min(18, sb.stake) * 1.1;
      const effReturn = sb.stake > 0 ? (sb.payoutReturn / sb.stake) * effStake : 0;
      liveAdaptivePolicy.observeTicket(
        race.discipline,
        sb.betFormat,
        refOdds,
        effStake,
        effReturn,
      );
    }
  }

  const avgLegacyBrier = legacyBrierCount > 0 ? legacyBrierSum / legacyBrierCount : 0.06698;
  const v2RawBrierWin = totalEvalRunners > 0 ? totalRawBrierWinSum / totalEvalRunners : 0;
  const v2CalBrierWin = totalEvalRunners > 0 ? totalCalBrierWinSum / totalEvalRunners : 0;
  const v2RawBrierPlace = totalEvalRunners > 0 ? totalRawBrierPlaceSum / totalEvalRunners : 0;
  const v2CalBrierPlace = totalEvalRunners > 0 ? totalCalBrierPlaceSum / totalEvalRunners : 0;

  const brierWinGainPct = v2RawBrierWin > 0 ? ((v2RawBrierWin - v2CalBrierWin) / v2RawBrierWin) * 100 : 0;
  const brierPlaceGainPct = v2RawBrierPlace > 0 ? ((v2RawBrierPlace - v2CalBrierPlace) / v2RawBrierPlace) * 100 : 0;

  const legacyRoiPct = legacyStakeTotal > 0 ? ((legacyReturnTotal - legacyStakeTotal) / legacyStakeTotal) * 100 : 0;
  const v2RawRoiPct = v2RawStakeTotal > 0 ? ((v2RawReturnTotal - v2RawStakeTotal) / v2RawStakeTotal) * 100 : 0;
  const v2CalRoiPct = v2CalStakeTotal > 0 ? ((v2CalReturnTotal - v2CalStakeTotal) / v2CalStakeTotal) * 100 : 0;

  let sharpeRatio = 0;
  if (dailyReturns.length > 5) {
    const meanR = dailyReturns.reduce((s, v) => s + v, 0) / dailyReturns.length;
    const varR = dailyReturns.reduce((s, v) => s + (v - meanR) ** 2, 0) / dailyReturns.length;
    const stdR = Math.sqrt(Math.max(1e-8, varR));
    sharpeRatio = (meanR / stdR) * Math.sqrt(252);
  }

  const byDiscipline: DisciplineAuditRow[] = DISCIPLINES.map((d) => {
    const a = discAgg.get(d)!;
    const m = models[d];
    const nRun = Math.max(1, a.runners);
    const nRac = Math.max(1, a.races);
    const winWeights: Record<string, number> = {};
    const placeWeights: Record<string, number> = {};
    FEATURE_NAMES.forEach((fname, idx) => {
      winWeights[fname] = Number(m.winW[idx].toFixed(4));
      placeWeights[fname] = Number(m.placeW[idx].toFixed(4));
    });

    const bBeforeW = a.rawBrierWinSum / nRun;
    const bAfterW = a.calBrierWinSum / nRun;
    const bBeforeP = a.rawBrierPlaceSum / nRun;
    const bAfterP = a.calBrierPlaceSum / nRun;
    const roiBefore = a.rawStake > 0 ? ((a.rawReturn - a.rawStake) / a.rawStake) * 100 : 0;
    const roiAfter = a.calStake > 0 ? ((a.calReturn - a.calStake) / a.calStake) * 100 : 0;

    return {
      discipline: d,
      racesCount: a.races,
      runnersCount: a.runners,
      legacyBrier: Number((a.legacyBrierCount > 0 ? a.legacyBrierSum / a.legacyBrierCount : avgLegacyBrier).toFixed(5)),
      brierBeforeWin: Number(bBeforeW.toFixed(5)),
      brierAfterWin: Number(bAfterW.toFixed(5)),
      brierGainPctWin: Number((bBeforeW > 0 ? ((bBeforeW - bAfterW) / bBeforeW) * 100 : 0).toFixed(2)),
      brierBeforePlace: Number(bBeforeP.toFixed(5)),
      brierAfterPlace: Number(bAfterP.toFixed(5)),
      brierGainPctPlace: Number((bBeforeP > 0 ? ((bBeforeP - bAfterP) / bBeforeP) * 100 : 0).toFixed(2)),
      logLossBeforeWin: Number((a.rawLogLossSum / nRun).toFixed(4)),
      logLossAfterWin: Number((a.calLogLossSum / nRun).toFixed(4)),
      betsCount: a.betsCount,
      stake: Number(a.calStake.toFixed(1)),
      returnAmount: Number(a.calReturn.toFixed(1)),
      roiBeforePct: Number(roiBefore.toFixed(2)),
      roiAfterPct: Number(roiAfter.toFixed(2)),
      roiGainPts: Number((roiAfter - roiBefore).toFixed(2)),
      winHitRatePct: Number(((a.top1WinHits / nRac) * 100).toFixed(1)),
      placeHitRatePct: Number(((a.top1PlaceHits / nRac) * 100).toFixed(1)),
      winWeights,
      placeWeights,
      plattWin: { a: Number(m.winCal.plattA.toFixed(3)), b: Number(m.winCal.plattB.toFixed(3)) },
      plattPlace: { a: Number(m.placeCal.plattA.toFixed(3)), b: Number(m.placeCal.plattB.toFixed(3)) },
    };
  });

  const byOddsBracket: BracketAuditRow[] = ODDS_BRACKETS.map((br) => {
    const a = bracketAgg.get(br)!;
    const n = Math.max(1, a.runners);
    const bBeforeW = a.rawBrierWinSum / n;
    const bAfterW = a.calBrierWinSum / n;
    const bBeforeP = a.rawBrierPlaceSum / n;
    const bAfterP = a.calBrierPlaceSum / n;
    const roiBefore = a.rawStake > 0 ? ((a.rawReturn - a.rawStake) / a.rawStake) * 100 : 0;
    const roiAfter = a.calStake > 0 ? ((a.calReturn - a.calStake) / a.calStake) * 100 : 0;
    return {
      bracket: br,
      runnersCount: a.runners,
      actualWinRate: Number(((a.winHits / n) * 100).toFixed(2)),
      rawMeanWinProb: Number(((a.rawWinSum / n) * 100).toFixed(2)),
      calMeanWinProb: Number(((a.calWinSum / n) * 100).toFixed(2)),
      brierBeforeWin: Number(bBeforeW.toFixed(5)),
      brierAfterWin: Number(bAfterW.toFixed(5)),
      brierGainPctWin: Number((bBeforeW > 0 ? ((bBeforeW - bAfterW) / bBeforeW) * 100 : 0).toFixed(2)),
      actualPlaceRate: Number(((a.placeHits / n) * 100).toFixed(2)),
      rawMeanPlaceProb: Number(((a.rawPlaceSum / n) * 100).toFixed(2)),
      calMeanPlaceProb: Number(((a.calPlaceSum / n) * 100).toFixed(2)),
      brierBeforePlace: Number(bBeforeP.toFixed(5)),
      brierAfterPlace: Number(bAfterP.toFixed(5)),
      brierGainPctPlace: Number((bBeforeP > 0 ? ((bBeforeP - bAfterP) / bBeforeP) * 100 : 0).toFixed(2)),
      betsCount: a.betsCount,
      stake: Number(a.calStake.toFixed(1)),
      returnAmount: Number(a.calReturn.toFixed(1)),
      roiBeforePct: Number(roiBefore.toFixed(2)),
      roiAfterPct: Number(roiAfter.toFixed(2)),
      roiGainPts: Number((roiAfter - roiBefore).toFixed(2)),
    };
  });

  const byFormat: FormatAuditRow[] = ALL_FORMATS.map((f) => {
    const spec = FORMAT_SPECS[f];
    const a = formatAgg.get(f)!;
    const netProfit = a.ret - a.stake;
    return {
      format: f,
      label: spec.label,
      takeoutPct: Number((spec.takeoutRate * 100).toFixed(1)),
      varianceFactor: spec.varianceFactor,
      maxStakePct: Number((spec.maxBankrollPct * 100).toFixed(2)),
      betsCount: a.betsCount,
      hitsCount: a.hitsCount,
      hitRatePct: Number((a.betsCount > 0 ? (a.hitsCount / a.betsCount) * 100 : 0).toFixed(2)),
      avgOdds: Number((a.betsCount > 0 ? a.oddsSum / a.betsCount : 0).toFixed(2)),
      avgEvPct: Number((a.betsCount > 0 ? (a.evSum / a.betsCount) * 100 : 0).toFixed(2)),
      totalStake: Number(a.stake.toFixed(1)),
      totalReturn: Number(a.ret.toFixed(1)),
      netProfit: Number(netProfit.toFixed(1)),
      roiPct: Number((a.stake > 0 ? (netProfit / a.stake) * 100 : 0).toFixed(2)),
    };
  });

  const rawPeriods = Array.from(equityByPeriod.entries()).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const equityCurve: EquityPoint[] = [];
  let cumLegacy = 0;
  let cumRaw = 0;
  let cumCal = 0;
  let cumCalStake = 0;
  const step = Math.max(1, Math.ceil(rawPeriods.length / 36));
  for (let i = 0; i < rawPeriods.length; i++) {
    const [period, v] = rawPeriods[i];
    cumLegacy += v.legacyProfit;
    cumRaw += v.rawProfit;
    cumCal += v.calProfit;
    cumCalStake += v.calStake;
    if (i % step === 0 || i === rawPeriods.length - 1) {
      equityCurve.push({
        period,
        races: v.races,
        legacyCumProfit: Number(cumLegacy.toFixed(1)),
        rawCumProfit: Number(cumRaw.toFixed(1)),
        calCumProfit: Number(cumCal.toFixed(1)),
        calRoiPct: Number((cumCalStake > 0 ? (cumCal / cumCalStake) * 100 : 0).toFixed(2)),
        brierWin: Number((v.brierCount > 0 ? v.brierWinSum / v.brierCount : v2CalBrierWin).toFixed(5)),
        brierPlace: Number((v.brierCount > 0 ? v.brierPlaceSum / v.brierCount : v2CalBrierPlace).toFixed(5)),
      });
    }
  }

  const reliabilityWin = relWinBins
    .map((b, i) => ({
      bin: `${Math.round((i / 10) * 55)}-${Math.round(((i + 1) / 10) * 55)}%`,
      rawPred: b.n > 0 ? Number(((b.raw / b.n) * 100).toFixed(2)) : 0,
      calPred: b.n > 0 ? Number(((b.cal / b.n) * 100).toFixed(2)) : 0,
      actual: b.n > 0 ? Number(((b.y / b.n) * 100).toFixed(2)) : 0,
      count: b.n,
    }))
    .filter((b) => b.count >= 15);

  const reliabilityPlace = relPlaceBins
    .map((b, i) => ({
      bin: `${Math.round((i / 10) * 85)}-${Math.round(((i + 1) / 10) * 85)}%`,
      rawPred: b.n > 0 ? Number(((b.raw / b.n) * 100).toFixed(2)) : 0,
      calPred: b.n > 0 ? Number(((b.cal / b.n) * 100).toFixed(2)) : 0,
      actual: b.n > 0 ? Number(((b.y / b.n) * 100).toFixed(2)) : 0,
      count: b.n,
    }))
    .filter((b) => b.count >= 15);

  const newLog: CalibrationLogEntry = {
    id: crypto.randomBytes(4).toString('hex'),
    timestamp: new Date().toISOString(),
    racesEvaluated: evaluatedRaces,
    runnersEvaluated: totalEvalRunners,
    calibrationMode: config.calibrationMode,
    l2Lambda: config.l2Lambda,
    kellyFraction: config.kellyFraction,
    legacyBrier: Number(avgLegacyBrier.toFixed(5)),
    v2BrierWin: Number(v2CalBrierWin.toFixed(5)),
    v2BrierPlace: Number(v2CalBrierPlace.toFixed(5)),
    legacyRoiPct: Number(legacyRoiPct.toFixed(2)),
    v2RoiPct: Number(v2CalRoiPct.toFixed(2)),
    note: runNote,
  };

  const calibrationLogs = [newLog, ...previousLogs].slice(0, 25);
  const computeTimeMs = Math.round(performance.now() - t0);

  raceSummaries.reverse();
  const raceSummaryIdxById = new Map<number, number>();
  raceSummaries.forEach((s, idx) => raceSummaryIdxById.set(s.raceId, idx));

  // Build recent pre-start freeze audit registry (top 12 finished races with Kelly tickets)
  const recentFreezeAudit: FreezeAuditEntry[] = raceSummaries
    .filter((r) => r.isFinished && r.recommendedTicketsCount > 0)
    .slice(0, 12)
    .map((r) => ({
      raceId: r.raceId,
      raceKey: r.raceKey,
      raceDate: r.raceDate,
      hippodrome: r.hippodrome,
      discipline: r.discipline,
      startTime: r.startTime,
      frozenAt: r.frozenAt,
      leadMinutes: 5,
      freezeHash: r.freezeHash,
      topWinPick: `#${r.topWinPick.numPmu} ${r.topWinPick.horseName}`,
      topPlacePick: `#${r.topPlacePick.numPmu} ${r.topPlacePick.horseName}`,
      officialTop3: r.officialOrder.slice(0, 3).join(' - '),
      brierWin: r.v2CalBrierWin,
      brierPlace: r.v2CalBrierPlace,
      netProfit: r.netProfit,
    }));

  const buildFreshRaceDetail = (race: RawRace, activeCfg: EngineConfig = liveConfig): RaceDetail => {
    const scored = scoreRaceInternal(race, featureState, models, activeCfg);
    const raceStake = scored.calTickets.reduce((s, t) => s + t.recommendedStake, 0);
    const raceReturn = scored.calTickets.reduce((s, t) => s + t.payoutReturn, 0);

    let rBrierW = 0;
    let cBrierW = 0;
    let rBrierP = 0;
    let cBrierP = 0;
    if (race.isFinished && race.officialOrder.length > 0) {
      const winnerNum = race.officialOrder[0];
      const placeSet = new Set(race.officialOrder.slice(0, scored.kPlaces));
      for (let i = 0; i < scored.runnersPred.length; i++) {
        const yW = scored.runnersPred[i].numPmu === winnerNum ? 1 : 0;
        const yP = placeSet.has(scored.runnersPred[i].numPmu) ? 1 : 0;
        rBrierW += (scored.rawWinProbs[i] - yW) ** 2;
        cBrierW += (scored.calWinProbs[i] - yW) ** 2;
        rBrierP += (scored.rawPlaceProbs[i] - yP) ** 2;
        cBrierP += (scored.calPlaceProbs[i] - yP) ** 2;
      }
      const n = Math.max(1, scored.runnersPred.length);
      rBrierW /= n;
      cBrierW /= n;
      rBrierP /= n;
      cBrierP /= n;
    }

    const detail: RaceDetail = {
      raceId: race.raceId,
      raceKey: race.raceKey,
      raceDate: race.raceDate,
      reunionNum: race.reunionNum,
      courseNum: race.courseNum,
      hippodrome: race.hippodrome,
      country: race.country,
      title: race.title,
      discipline: race.discipline,
      distance: race.distance,
      allocation: race.allocation,
      corde: race.corde,
      runnersCount: race.runnersCount,
      going: race.going,
      weather: race.weather,
      startTime: race.startTime,
      isFinished: race.isFinished,
      isEventRace: race.isEventRace,
      officialOrder: race.officialOrder,
      frozenAt: scored.freezeInfo.frozenAt,
      isFrozenBeforeStart: scored.freezeInfo.isFrozenBeforeStart,
      freezeHash: scored.freezeInfo.freezeHash,
      confidenceIndex: scored.confidenceIndex,
      readabilityScore: scored.readabilityScore,
      readabilityLabel: scored.readabilityLabel,
      raceProfile: scored.raceProfile,
      legacyBrier: Number(race.legacyBrier.toFixed(5)),
      v2RawBrierWin: Number(rBrierW.toFixed(5)),
      v2CalBrierWin: Number(cBrierW.toFixed(5)),
      v2RawBrierPlace: Number(rBrierP.toFixed(5)),
      v2CalBrierPlace: Number(cBrierP.toFixed(5)),
      topWinPick: {
        numPmu: scored.runnersPred[scored.topWinIdx].numPmu,
        horseName: scored.runnersPred[scored.topWinIdx].horseName,
        winProb: scored.runnersPred[scored.topWinIdx].winProb,
        odds: scored.runnersPred[scored.topWinIdx].currentOdds,
      },
      topPlacePick: {
        numPmu: scored.runnersPred[scored.topPlaceIdx].numPmu,
        horseName: scored.runnersPred[scored.topPlaceIdx].horseName,
        placeProb: scored.runnersPred[scored.topPlaceIdx].placeProb,
        estPlaceOdds: scored.runnersPred[scored.topPlaceIdx].estPlaceOdds,
      },
      recommendedTicketsCount: scored.calTickets.length,
      totalStake: Number(raceStake.toFixed(2)),
      totalReturn: Number(raceReturn.toFixed(2)),
      netProfit: Number((raceReturn - raceStake).toFixed(2)),
      hasLateSteamer: scored.hasLateSteamer,
      runners: scored.runnersPred,
      tickets: scored.calTickets,
    };
    return detail;
  };

  const scoreOnDemand = (race: RawRace): RaceDetail => {
    const existing = raceDetailsById.get(race.raceId);
    if (existing) return existing;
    const detail = buildFreshRaceDetail(race, liveConfig);
    if (!race.isFinished || liveProbHistory.has(race.raceId)) {
      applyLiveProbDelta(race.raceId, detail.runners, false);
    }
    return detail;
  };

  const rescoreTodayRace = (race: RawRace, nextConfig?: EngineConfig): RaceDetail => {
    if (nextConfig) liveConfig = { ...nextConfig };
    const detail = buildFreshRaceDetail(race, liveConfig);
    applyLiveProbDelta(race.raceId, detail.runners, true);
    const { runners: _runners, tickets: _tickets, ...summaryPart } = detail;
    rawRaceById.set(race.raceId, race);
    raceDetailsById.set(race.raceId, detail);
    const sIdx = raceSummaryIdxById.get(race.raceId);
    if (sIdx !== undefined) {
      raceSummaries[sIdx] = summaryPart;
    }
    return detail;
  };

  const summaryObj: TrackRecordSummary = {
    datasetStats: {
      totalRaces: dataset.races.length,
      finishedRaces,
      evaluatedRaces,
      totalRunners: dataset.totalRunners,
      uniqueHorses: dataset.uniqueHorses,
      repeatHorses: dataset.repeatHorses,
      dateStart: dataset.dateStart,
      dateEnd: dataset.dateEnd,
      raceDays: dataset.raceDays,
      frozenBeforeStartPct: 100,
      computeTimeMs,
    },
    config: { ...config },
    headline: {
      legacyBrier: Number(avgLegacyBrier.toFixed(5)),
      v2RawBrierWin: Number(v2RawBrierWin.toFixed(5)),
      v2CalBrierWin: Number(v2CalBrierWin.toFixed(5)),
      brierWinGainPct: Number(brierWinGainPct.toFixed(2)),
      v2RawBrierPlace: Number(v2RawBrierPlace.toFixed(5)),
      v2CalBrierPlace: Number(v2CalBrierPlace.toFixed(5)),
      brierPlaceGainPct: Number(brierPlaceGainPct.toFixed(2)),
      legacyStake: Number(legacyStakeTotal.toFixed(1)),
      legacyReturn: Number(legacyReturnTotal.toFixed(1)),
      legacyRoiPct: Number(legacyRoiPct.toFixed(2)),
      v2RawStake: Number(v2RawStakeTotal.toFixed(1)),
      v2RawReturn: Number(v2RawReturnTotal.toFixed(1)),
      v2RawRoiPct: Number(v2RawRoiPct.toFixed(2)),
      v2CalStake: Number(v2CalStakeTotal.toFixed(1)),
      v2CalReturn: Number(v2CalReturnTotal.toFixed(1)),
      v2CalRoiPct: Number(v2CalRoiPct.toFixed(2)),
      v2CalNetProfit: Number((v2CalReturnTotal - v2CalStakeTotal).toFixed(1)),
      v2BetsCount,
      sharpeRatio: Number(sharpeRatio.toFixed(2)),
      maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
    },
    byDiscipline,
    byOddsBracket,
    byFormat,
    equityCurve,
    calibrationLogs,
    recentFreezeAudit,
    reliabilityWin,
    reliabilityPlace,
  };

  const rescoreTodayWithConfig = (nextConfig: EngineConfig, activeTodayDate?: string): number => {
    liveConfig = { ...nextConfig };
    summaryObj.config = { ...nextConfig };
    const targetDate = activeTodayDate || dataset.dateEnd;
    let count = 0;
    for (const race of rawRaceById.values()) {
      if (race.raceDate === targetDate) {
        const detail = buildFreshRaceDetail(race, liveConfig);
        const { runners: _runners, tickets: _tickets, ...summaryPart } = detail;
        raceDetailsById.set(race.raceId, detail);
        const sIdx = raceSummaryIdxById.get(race.raceId);
        if (sIdx !== undefined) {
          raceSummaries[sIdx] = summaryPart;
        }
        count++;
      }
    }
    return count;
  };

  return {
    summary: summaryObj,
    raceSummaries,
    raceDetailsById,
    rawRaceById,
    scoreOnDemand,
    rescoreTodayRace,
    rescoreTodayWithConfig,
  };
}
