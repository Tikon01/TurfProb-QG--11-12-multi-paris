import type { Discipline, RunnerSignals } from '../../src/types/turf.ts';
import type { RawRace, RawRunner } from './csvLoader.ts';

export const FEATURE_NAMES = [
  'logMarketImplied',
  'driftTotal',
  'lateSteam',
  'finalSteam',
  'driftAccel',
  'musiqueForm',
  'musiqueRecent3',
  'daiRisk',
  'chronoRedKmZ',
  'winRateCareer',
  'placeRateCareer',
  'shoeingChange',
  'blinkersChange',
  'jthSynergy',
  'postHandicapAdj',
  'freshnessDebutant',
  'steamEquipInteraction',
  'jthChronoInteraction',
  'internetDivergence',
  'trainerIntent',
  'recentYearShare',
  'fieldFormRankDiff',
  'horseResidualEdge',
  'consistencyScore',
  'daysSinceLastRaceEdge',
  'realChronoWeightEdge',
  'cordeGoingAffinity',
  'podiumSecondThirdRatio',
  'classDropEdge',
  'recent30dStableForm',
  'trackPostBiasEdge',
  'engagementCeilingEdge',
  'placeWinFlowAnomaly',
  'eloFieldStrengthEdge',
  'tacticalPaceEdge',
] as const;

export const NUM_FEATURES = FEATURE_NAMES.length;

// Pure fundamental feature indices (ZERO market odds / ZERO drift / ZERO cross-pool arbitrage) for Stage-1 Benter sub-model
export const FUNDAMENTAL_FEATURE_INDICES: readonly number[] = [
  5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17, 19, 20, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 33, 34,
];

export interface FeatureState {
  // Strictly chronological trackers updated ONLY after Day J completes (zero look-ahead)
  horseLastEquip: Map<string, { shoeing: string; blinkers: string; lastDate: string; lastAllocation?: number }>;
  horseErrorMemory: Map<string, { winEma: number; placeEma: number; starts: number }>;
  jthStats: Map<string, { starts: number; wins: number; places: number }>;
  jhStats: Map<string, { starts: number; wins: number; places: number }>;
  thStats: Map<string, { starts: number; wins: number; places: number }>;
  trackDistStats: Map<string, { count: number; sumSpeedProxy: number; sumSqSpeedProxy: number }>;
  horseChronoEma: Map<string, { emaZ: number; starts: number }>;
  trackChronoStats: Map<string, { count: number; sumRedKm: number; sumSqRedKm: number }>;
  dayTrackVariant: Map<string, { count: number; sumDelta: number }>;
  horseCordeStats: Map<string, { starts: number; wins: number; places: number }>;
  horseGoingStats: Map<string, { starts: number; wins: number; places: number }>;
  trainerGoingCordeStats: Map<string, { starts: number; wins: number; places: number }>;
  trainerRecent30d: Map<string, { wStarts: number; wWins: number; wPlaces: number; lastDate: string }>;
  jockeyRecent30d: Map<string, { wStarts: number; wWins: number; wPlaces: number; lastDate: string }>;
  trackPostStats: Map<string, { starts: number; wins: number; places: number }>;
  // Pro Quant Trackers (strictly chronological): Dynamic Horse Elo + Opponent Strength + Hippodrome Variance
  horseElo: Map<string, { rating: number; starts: number; lastFieldElo: number }>;
  hippodromeVarianceStats: Map<
    string,
    { races: number; surpriseBrierSum: number; favTop3Hits: number; longshotWins: number }
  >;
}

export function createFeatureState(): FeatureState {
  return {
    horseLastEquip: new Map(),
    horseErrorMemory: new Map(),
    jthStats: new Map(),
    jhStats: new Map(),
    thStats: new Map(),
    trackDistStats: new Map(),
    horseChronoEma: new Map(),
    trackChronoStats: new Map(),
    dayTrackVariant: new Map(),
    horseCordeStats: new Map(),
    horseGoingStats: new Map(),
    trainerGoingCordeStats: new Map(),
    trainerRecent30d: new Map(),
    jockeyRecent30d: new Map(),
    trackPostStats: new Map(),
    horseElo: new Map(),
    hippodromeVarianceStats: new Map(),
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Decodes PMU musique string (e.g. "Da3a2a1a8a(25)4a") into:
 * - exponentially weighted recent form score
 * - recent-3 mean score
 * - disqualification (DAI) risk
 */
function parseMusique(musique: string): {
  formScore: number;
  recent3: number;
  daiRisk: number;
  consistencyScore: number;
} {
  if (!musique || musique.trim().length === 0) {
    return { formScore: 0.25, recent3: 0.25, daiRisk: 0.08, consistencyScore: 0 };
  }
  const cleaned = musique.replace(/\(\d+\)/g, '');
  const tokens = cleaned.match(/([0-9]|[DATR])[a-zA-Z]?/g);
  if (!tokens || tokens.length === 0) {
    return { formScore: 0.25, recent3: 0.25, daiRisk: 0.08, consistencyScore: 0 };
  }

  const maxTokens = Math.min(tokens.length, 8);
  let weightedSum = 0;
  let weightTotal = 0;
  let recent3Sum = 0;
  let recent3Count = 0;
  let daiCount = 0;
  let top3Recent5 = 0;
  let blankRecent5 = 0;
  const recent5Count = Math.min(tokens.length, 5);
  let lastRunAdj = 0;

  for (let i = 0; i < maxTokens; i++) {
    const ch = tokens[i][0].toUpperCase();
    const decay = Math.pow(0.75, i);
    let score = 0.05;
    if (ch === '1') score = 1.0;
    else if (ch === '2') score = 0.74;
    else if (ch === '3') score = 0.58;
    else if (ch === '4') score = 0.41;
    else if (ch === '5') score = 0.28;
    else if (ch === '6') score = 0.16;
    else if (ch === '7' || ch === '8' || ch === '9') score = 0.08;
    else if (ch === '0') score = 0.02;
    else if (ch === 'D' || ch === 'A' || ch === 'T' || ch === 'R') {
      score = -0.18;
      daiCount++;
    }

    if (i < recent5Count) {
      if (ch === '1' || ch === '2' || ch === '3') top3Recent5++;
      else if (ch === '6' || ch === '7' || ch === '8' || ch === '9' || ch === '0' || ch === 'D' || ch === 'A' || ch === 'T' || ch === 'R') {
        blankRecent5++;
      }
    }
    if (i === 0) {
      if (ch === '1' || ch === '2' || ch === '3') lastRunAdj = 0.20;
      else if (ch === 'D' || ch === 'A' || ch === 'T' || ch === 'R' || ch === '0') lastRunAdj = -0.22;
      else if (ch === '7' || ch === '8' || ch === '9') lastRunAdj = -0.12;
    }

    weightedSum += score * decay;
    weightTotal += decay;
    if (i < 3) {
      recent3Sum += score;
      recent3Count++;
    }
  }

  const rawConsistency =
    recent5Count > 0 ? (top3Recent5 - 0.65 * blankRecent5) / recent5Count + lastRunAdj : 0;

  return {
    formScore: weightTotal > 0 ? weightedSum / weightTotal : 0.25,
    recent3: recent3Count > 0 ? recent3Sum / recent3Count : 0.25,
    daiRisk: maxTokens > 0 ? daiCount / maxTokens : 0,
    consistencyScore: clamp(rawConsistency, -1.0, 1.0),
  };
}

function shoeingLevel(shoeing: string): number {
  if (shoeing === 'D4') return 3;
  if (shoeing === 'DA' || shoeing === 'DP') return 2;
  return 1;
}

function computeSpeedProxy(runner: RawRunner, race: RawRace, formScore: number): number {
  const starts = Math.max(runner.racesCount, 1);
  const earningsPerStart = Math.log1p(Math.max(0, runner.earnings) / starts);
  const placeEff = (runner.placesCount + 1.5) / (starts + 6);
  const winEff = (runner.winsCount + 0.5) / (starts + 6);
  if (race.discipline === 'PLAT') {
    return 0.16 * earningsPerStart + 1.85 * placeEff + 1.95 * winEff + 1.75 * formScore;
  }
  const reculPenalty =
    race.discipline === 'ATTELE' || race.discipline === 'MONTE'
      ? (Math.max(0, runner.handicapDistance - race.distance) / 25) * 0.34
      : 0;
  return 0.34 * earningsPerStart + 2.1 * placeEff + 1.5 * winEff + 1.3 * formScore - reculPenalty;
}

function distanceBucket(distance: number): number {
  return Math.round(distance / 200) * 200;
}

function normalizeGoingBucket(going: string): string {
  const up = String(going || '').trim().toUpperCase();
  if (up.includes('PSF') || up.includes('FIBR')) return 'PSF';
  if (up.includes('SABL')) return 'SABLE';
  if (up.includes('LOURD') || up.includes('COLLANT') || up.includes('TRES_SOUPLE')) return 'LOURD';
  if (up.includes('SOUPLE')) return 'SOUPLE';
  if (up.includes('LEGER') || up.includes('SEC')) return 'LEGER';
  return 'BON';
}

function diffCalendarDays(prevIso: string, curIso: string): number | null {
  if (!prevIso || !curIso) return null;
  const pMs = Date.parse(`${prevIso.slice(0, 10)}T12:00:00Z`);
  const cMs = Date.parse(`${curIso.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(pMs) || !Number.isFinite(cMs) || cMs <= pMs) return null;
  return Math.round((cMs - pMs) / 86_400_000);
}

export interface RaceFeatures {
  featureVectors: number[][];
  marketWinProbs: number[];
  signals: RunnerSignals[];
  speedProxies: number[];
}

export function extractRaceFeatures(race: RawRace, state: FeatureState): RaceFeatures {
  const n = race.runners.length;
  const invOdds = race.runners.map((r) => 1 / Math.max(1.05, r.currentOdds));
  const sumInv = invOdds.reduce((s, v) => s + v, 0) || 1;

  // Balanced 50/50 Proportional + Power/Shin overround removal:
  // pure Power (gamma ~1.18) over-predicts <3.0 favorites (+1.7pts Win, +9.6pts Place),
  // whereas 50/50 blend aligns Win & Place probabilities across all 5 PMU odds brackets.
  const propProbs = invOdds.map((v) => v / sumInv);
  let marketWinProbs: number[];
  if (sumInv > 1.002 && n >= 2) {
    let lo = 1.0;
    let hi = 1.45;
    for (let iter = 0; iter < 16; iter++) {
      const mid = 0.5 * (lo + hi);
      let s = 0;
      for (let i = 0; i < n; i++) s += Math.pow(invOdds[i], mid);
      if (s > 1.0) lo = mid;
      else hi = mid;
    }
    const gamma = 0.5 * (lo + hi);
    const powVals = invOdds.map((v) => Math.pow(v, gamma));
    const sumPow = powVals.reduce((s, v) => s + v, 0) || 1;
    // 15/85 Proportional + Power/Shin blend: nails 3-6 (20.3% vs 20.4%) & 6-12 (10.2% vs 10.3%) while softening <3.0 bias
    const blended = propProbs.map((p, i) => 0.15 * p + 0.85 * (powVals[i] / sumPow));
    const sumBlend = blended.reduce((s, v) => s + v, 0) || 1;
    marketWinProbs = blended.map((v) => v / sumBlend);
  } else {
    marketWinProbs = propProbs;
  }

  const trackKey = `${race.hippodrome}|${race.discipline}|${distanceBucket(race.distance)}`;
  const tdStat = state.trackDistStats.get(trackKey);
  const tdMean = tdStat && tdStat.count >= 15 ? tdStat.sumSpeedProxy / tdStat.count : null;
  const tdStd =
    tdStat && tdStat.count >= 15
      ? Math.sqrt(Math.max(0.15, tdStat.sumSqSpeedProxy / tdStat.count - (tdMean || 0) ** 2))
      : null;

  const musiqueParsed = race.runners.map((r) => parseMusique(r.musique));
  const speedProxies = race.runners.map((r, i) => computeSpeedProxy(r, race, musiqueParsed[i].formScore));

  const raceSpeedMean = speedProxies.reduce((s, v) => s + v, 0) / n;
  const raceSpeedStd = Math.sqrt(
    Math.max(0.08, speedProxies.reduce((s, v) => s + (v - raceSpeedMean) ** 2, 0) / n),
  );
  const raceFormMean = musiqueParsed.reduce((s, m) => s + m.formScore, 0) / n;

  const recentShares = race.runners.map((r) =>
    typeof r.recentYearEarnings === 'number' && r.earnings > 500
      ? clamp(r.recentYearEarnings / Math.max(500, r.earnings), 0, 1)
      : null,
  );
  const validRecentShares = recentShares.filter((v): v is number => v !== null);
  const meanRecentShare =
    validRecentShares.length > 0
      ? validRecentShares.reduce((s, v) => s + v, 0) / validRecentShares.length
      : 0;

  const validWeights = race.runners
    .map((r) => r.handicapWeightKg)
    .filter((w): w is number => typeof w === 'number' && Number.isFinite(w) && w > 25);
  const meanWeightKg =
    validWeights.length >= 2
      ? validWeights.reduce((s, v) => s + v, 0) / validWeights.length
      : null;

  const validHandicapVals = race.runners
    .map((r) => r.handicapValeur)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
  const meanHandicapVal =
    validHandicapVals.length >= 2
      ? validHandicapVals.reduce((s, v) => s + v, 0) / validHandicapVals.length
      : null;

  const goingBucket = normalizeGoingBucket(race.going);

  // Field earnings distribution for Trot/Galop engagement-ceiling edge (strictly pre-start)
  const sortedEarnings = race.runners.map((ru) => Math.max(0, ru.earnings || 0)).sort((a, b) => a - b);
  const medianEarnings = sortedEarnings[Math.floor(sortedEarnings.length / 2)] || 1;
  const maxBaseEarnings = Math.max(
    1,
    ...race.runners
      .filter((ru) => Math.max(0, ru.handicapDistance - race.distance) <= 5)
      .map((ru) => Math.max(0, ru.earnings || 0)),
  );
  const postZoneOf = (stall: number): string => {
    const ratio = stall / Math.max(1, n);
    if (ratio <= 0.34) return 'INNER';
    if (ratio <= 0.68) return 'MID';
    return 'OUTER';
  };
  const decay30d = (rec: { wStarts: number; wWins: number; wPlaces: number; lastDate: string } | undefined) => {
    if (!rec) return null;
    const days = diffCalendarDays(rec.lastDate, race.raceDate);
    if (days === null || days > 90) return null;
    const f = Math.pow(0.5, Math.max(0, days) / 21);
    return { wStarts: rec.wStarts * f, wWins: rec.wWins * f, wPlaces: rec.wPlaces * f };
  };

  // Precompute field-level Elo & record speed figures & tactical pace shape (strictly pre-start)
  const kPlacesField = n <= 7 ? 2 : 3;
  const runnerElos = race.runners.map((ru) => {
    const rec = state.horseElo.get(ru.horseName);
    return rec ? rec.rating : 1500;
  });
  const fieldMeanElo = runnerElos.reduce((s, v) => s + v, 0) / Math.max(1, n);

  const validRecords = race.runners
    .map((ru) => ru.recordRedKm)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 60 && v < 115);
  const meanRecordRedKm =
    validRecords.length >= 2
      ? validRecords.reduce((s, v) => s + v, 0) / validRecords.length
      : null;

  // Tactical pace propensity (front-runner / stalker vs closer) & Trot first-echelon density
  const isTrotRace = race.discipline === 'ATTELE' || race.discipline === 'MONTE';
  const firstEchelonCount = isTrotRace
    ? race.runners.filter((ru) => Math.max(0, ru.handicapDistance - race.distance) <= 5).length
    : n;
  const pacePropensities = race.runners.map((ru, idx) => {
    const recul = isTrotRace ? Math.max(0, ru.handicapDistance - race.distance) : 0;
    const winRatio = (ru.winsCount + 0.4) / (Math.max(1, ru.racesCount) + 5);
    const form = musiqueParsed[idx].formScore;
    const dai = musiqueParsed[idx].daiRisk;
    if (isTrotRace) {
      const autoFrontBonus = race.distance <= 2150 && ru.stallOrPost <= 8 ? 0.35 : race.distance <= 2150 ? -0.35 : 0;
      const reculShift = recul >= 25 ? -0.65 : 0.2;
      const shoeSpeed = ru.shoeing === 'D4' ? 0.2 : 0;
      return clamp(reculShift + autoFrontBonus + shoeSpeed + (winRatio - 0.1) * 1.6 + (form - 0.3) * 0.45 - dai * 0.6, -1.2, 1.4);
    }
    const innerStallBonus =
      race.distance <= 1800
        ? (0.5 - ru.stallOrPost / Math.max(2, n)) * 0.65
        : (0.5 - ru.stallOrPost / Math.max(2, n)) * 0.25;
    return clamp(innerStallBonus + (winRatio - 0.1) * 1.9 + (form - 0.3) * 0.55, -1.2, 1.4);
  });
  const frontRunnersCount = pacePropensities.filter((p) => p >= 0.42).length;

  // Quick Stern/Henery Win-implied place probabilities for Place-to-Win pool flow anomaly
  const quickPlaceProbs = marketWinProbs.map((p) =>
    clamp(1 - Math.pow(Math.max(0.02, 1 - p), kPlacesField * 0.86), 0.02, 0.96),
  );
  const quickPlaceSum = quickPlaceProbs.reduce((s, v) => s + v, 0) || 1;
  const impliedPlaceFromWin = quickPlaceProbs.map((v) => clamp((v / quickPlaceSum) * kPlacesField, 0.02, 0.96));

  const featureVectors: number[][] = [];
  const signals: RunnerSignals[] = [];

  for (let i = 0; i < n; i++) {
    const r = race.runners[i];
    const mktP = clamp(marketWinProbs[i], 0.002, 0.96);
    // Exact multinomial log-probability so softmax(1.0 * log(mktP)) === mktP (no favorite inflation bias)
    const logMarketImplied = Math.log(mktP);

    // Axis 3a: Odds drift & late steam velocity (Matin -> T-30 -> T-5 -> Direct)
    // Anti-skew guard: PMU live API often only provides morning reference + direct odds (t30 === t5 === morning).
    // Never triple-count a single morning->direct drop across driftTotal + finalSteam + driftAccel when no real
    // intermediate T-30 / T-5 odds snapshot was captured.
    const hasRealIntermediateOdds =
      Math.abs(r.t30Odds - r.morningOdds) > 0.005 || Math.abs(r.t5Odds - r.morningOdds) > 0.005;
    const isForeignRace = Boolean(race.country && race.country.trim().toUpperCase() !== 'FRA');
    const rawDriftTotal = clamp(Math.log(r.morningOdds / r.currentOdds), -1.6, 1.6);
    const driftTotal = isForeignRace ? clamp(rawDriftTotal * 0.55, -1.0, 1.0) : rawDriftTotal;
    const earlyDrift = hasRealIntermediateOdds ? clamp(Math.log(r.morningOdds / r.t30Odds), -1.2, 1.2) : 0;
    const lateSteam = hasRealIntermediateOdds ? clamp(Math.log(r.t30Odds / r.t5Odds), -1.3, 1.3) : 0;
    const finalSteam = hasRealIntermediateOdds ? clamp(Math.log(r.t5Odds / r.currentOdds), -1.1, 1.1) : 0;
    const driftAccel = hasRealIntermediateOdds
      ? clamp(lateSteam + 1.15 * finalSteam - 0.4 * earlyDrift, -1.5, 1.5)
      : 0;

    let marketTag: RunnerSignals['marketTag'] = 'STABLE';
    if (hasRealIntermediateOdds && lateSteam + finalSteam >= 0.15 && driftTotal >= 0.12) {
      marketTag = 'STEAMER_TARDIF';
    } else if (driftTotal >= (isForeignRace ? 0.28 : 0.16)) {
      marketTag = 'STEAMER';
    } else if (driftTotal <= -0.18) {
      marketTag = 'DRIFTER';
    }

    // Axis 3b: Normalized reduction kilometrique / chrono proxy by hippodrome x distance
    const chronoRedKmZ =
      tdMean !== null && tdStd !== null
        ? clamp(
            0.55 * ((speedProxies[i] - tdMean) / tdStd) + 0.45 * ((speedProxies[i] - raceSpeedMean) / raceSpeedStd),
            -3,
            3,
          )
        : clamp((speedProxies[i] - raceSpeedMean) / raceSpeedStd, -3, 3);

    // Axis 3c: Shoeing & Blinkers changes vs strictly previous chronological outing
    const prev = state.horseLastEquip.get(r.horseName);
    let shoeingChange = 0;
    let shoeingDelta: RunnerSignals['shoeingDelta'] = 'INCHANGE';
    if (prev) {
      const prevLv = shoeingLevel(prev.shoeing);
      const curLv = shoeingLevel(r.shoeing);
      if (curLv > prevLv) {
        shoeingChange = curLv === 3 && prevLv === 1 ? 1.0 : 0.6;
        shoeingDelta = 'DEFERRE_UP';
      } else if (curLv < prevLv) {
        shoeingChange = -0.55;
        shoeingDelta = 'FERRE_DOWN';
      } else if (curLv === 3) {
        shoeingChange = 0.25;
        shoeingDelta = 'MAINTIEN_D4';
      }
    } else if (r.shoeing === 'D4') {
      shoeingChange = 0.2;
      shoeingDelta = 'MAINTIEN_D4';
    }

    let blinkersChange = 0;
    let blinkersDelta: RunnerSignals['blinkersDelta'] = 'INCHANGE';
    if (prev) {
      const hadBlinkers = prev.blinkers !== 'SANS';
      const hasBlinkers = r.blinkers !== 'SANS';
      if (!hadBlinkers && hasBlinkers) {
        blinkersChange = r.blinkers === 'OEILLERES' ? 0.85 : 0.55;
        blinkersDelta = 'AJOUT_OEILLERES';
      } else if (hadBlinkers && !hasBlinkers) {
        blinkersChange = -0.35;
        blinkersDelta = 'RETRAIT_OEILLERES';
      }
    } else if (r.blinkers !== 'SANS') {
      blinkersChange = 0.15;
    }

    // Axis 3d: Jockey x Trainer x Hippodrome Empirical-Bayes synergy (strictly historical)
    const jthKey = `${r.jockeyDriver}|${r.trainer}|${race.hippodrome}`;
    const jhKey = `${r.jockeyDriver}|${race.hippodrome}`;
    const thKey = `${r.trainer}|${race.hippodrome}`;
    const jth = state.jthStats.get(jthKey);
    const jh = state.jhStats.get(jhKey);
    const th = state.thStats.get(thKey);

    const priorBase = clamp(0.45 * r.duoSynergy + 0.3 * r.jockeyWinRate + 0.25 * r.trainerWinRate, 0.03, 0.35);
    const jhRate = jh ? (jh.wins + 6 * r.jockeyWinRate) / (jh.starts + 6) : r.jockeyWinRate;
    const thRate = th ? (th.wins + 6 * r.trainerWinRate) / (th.starts + 6) : r.trainerWinRate;
    const hierPrior = 0.5 * priorBase + 0.25 * jhRate + 0.25 * thRate;
    const jthStarts = jth ? jth.starts : 0;
    const jthWinRate = jth ? (jth.wins + 8 * hierPrior) / (jth.starts + 8) : hierPrior;
    const jthSynergyFeature = clamp((jthWinRate - 0.11) * 5.0, -1.5, 2.5);

    const winRateCareer = (r.winsCount + 0.8) / (r.racesCount + 8) - 0.10;
    const placeRateCareer = (r.placesCount + 2.4) / (r.racesCount + 8) - 0.30;

    let postHandicapAdj = 0;
    if (race.discipline === 'ATTELE' || race.discipline === 'MONTE') {
      const recul = Math.max(0, r.handicapDistance - race.distance);
      postHandicapAdj = -(recul / 25) * 0.45;
      if (race.distance <= 2150) {
        const normPost = (r.stallOrPost - (n + 1) / 2) / Math.max(1, n / 2);
        postHandicapAdj -= 0.18 * normPost;
      }
    } else if (race.discipline === 'PLAT') {
      const normStall = (r.stallOrPost - (n + 1) / 2) / Math.max(1, n / 2);
      const stallFactor = race.distance <= 1700 ? -0.18 : race.distance <= 2100 ? -0.07 : 0;
      postHandicapAdj = stallFactor * normStall;
    }

    const peakAge: Record<Discipline, number> = {
      ATTELE: 6,
      MONTE: 6,
      PLAT: 4,
      OBSTACLE: 6,
    };
    const ageDist = Math.abs(r.age - peakAge[race.discipline]);
    const freshnessDebutant = clamp(-0.08 * ageDist - (r.isDebutant ? 0.35 : 0), -1.2, 0.5);

    // High-signal domain interactions (strictly leak-free)
    const steamEquipInteraction = clamp(
      Math.max(0, lateSteam + finalSteam) * Math.max(0, shoeingChange + blinkersChange),
      0,
      1.8,
    );
    const jthChronoInteraction = clamp(jthSynergyFeature * chronoRedKmZ * 0.35, -1.5, 1.8);

    // Fused hidden market arbitrage (PMU Officiel vs e-PMU.fr + grossePrise + online ref drop)
    const poolSpread =
      r.internetOdds && r.internetOdds > 1.01
        ? clamp(Math.log(r.currentOdds / r.internetOdds), -1.0, 1.2)
        : 0;
    const netLateDrop =
      r.internetRefOdds && r.internetRefOdds > 1.01 && r.internetOdds && r.internetOdds > 1.01
        ? clamp(Math.log(r.internetRefOdds / r.internetOdds) * 0.35, -0.4, 0.5)
        : 0;
    const internetDivergence = clamp(poolSpread + netLateDrop + (r.grossePrise ? 0.35 : 0), -1.2, 1.5);

    // Trainer intent signals (avisEntraineur + supplement + driverChange)
    const trainerAdviceVal =
      r.trainerAdvice === 'POSITIF' ? 0.65 : r.trainerAdvice === 'NEGATIF' ? -0.45 : 0;
    const trainerIntent = clamp(
      trainerAdviceVal + (r.supplemented ? 0.55 : 0) + (r.driverChange ? 0.18 : 0),
      -0.8,
      1.3,
    );

    // Recent-year earnings momentum vs field
    const recentYearShare =
      recentShares[i] !== null && validRecentShares.length >= 2
        ? clamp((recentShares[i]! - meanRecentShare) * 2.5, -1.2, 1.5)
        : 0;

    // Class+Form superiority not yet fully priced into official odds (works across CSV + live)
    const fieldFormRankDiff = clamp(
      0.45 * chronoRedKmZ +
        0.55 * clamp((musiqueParsed[i].formScore - raceFormMean) * 3.0, -2.0, 2.0) -
        0.35 * clamp(logMarketImplied + 2.0, -2.2, 2.2),
      -2.2,
      2.2,
    );

    // Strictly chronological horse residual error memory (learned from prior prediction surprises)
    const hMem = state.horseErrorMemory.get(r.horseName);
    const horseResidualEdge = hMem
      ? clamp((hMem.starts / (hMem.starts + 3.0)) * (1.8 * hMem.placeEma + 2.2 * hMem.winEma), -1.2, 1.2)
      : 0;
    const consistencyScore = musiqueParsed[i].consistencyScore;

    // Feature 24: Days since last chronological race (freshness / lay-off curve)
    const daysSinceLastRace = prev ? diffCalendarDays(prev.lastDate, race.raceDate) : null;
    let daysSinceLastRaceEdge = 0;
    if (daysSinceLastRace !== null) {
      if (daysSinceLastRace <= 6) daysSinceLastRaceEdge = -0.22;
      else if (daysSinceLastRace <= 28) daysSinceLastRaceEdge = 0.24;
      else if (daysSinceLastRace <= 60) daysSinceLastRaceEdge = 0.05;
      else if (daysSinceLastRace <= 110) daysSinceLastRaceEdge = -0.28;
      else daysSinceLastRaceEdge = -0.55;
    }

    // Feature 25: Historical PMU real reduction km (trot, track-variant adjusted + recordAbsolu fallback) OR weight/allowance/valeur advantage (galop)
    let realChronoWeightEdge = 0;
    if (race.discipline === 'ATTELE' || race.discipline === 'MONTE') {
      const hChrono = state.horseChronoEma.get(r.horseName);
      if (hChrono && hChrono.starts > 0) {
        const shrink = hChrono.starts / (hChrono.starts + 2.0);
        realChronoWeightEdge = clamp(hChrono.emaZ * shrink, -1.6, 1.6);
      }
      if (
        meanRecordRedKm !== null &&
        typeof r.recordRedKm === 'number' &&
        r.recordRedKm > 60 &&
        r.recordRedKm < 115
      ) {
        // Lower sec/km = faster career record
        const recZ = clamp((meanRecordRedKm - r.recordRedKm) / 1.4, -1.5, 1.5);
        realChronoWeightEdge =
          hChrono && hChrono.starts > 0
            ? clamp(0.68 * realChronoWeightEdge + 0.32 * recZ, -1.6, 1.6)
            : clamp(recZ * 0.55, -1.2, 1.2);
      }
    } else {
      let wEdge = 0;
      if (meanWeightKg !== null && typeof r.handicapWeightKg === 'number' && r.handicapWeightKg > 25) {
        wEdge += (meanWeightKg - r.handicapWeightKg) * 0.14;
      }
      if (typeof r.weightAllowanceKg === 'number' && r.weightAllowanceKg > 0) {
        wEdge += Math.min(3.5, r.weightAllowanceKg) * 0.18;
      }
      if (meanHandicapVal !== null && typeof r.handicapValeur === 'number' && r.handicapValeur > 0) {
        wEdge += (r.handicapValeur - meanHandicapVal) * 0.045;
      }
      realChronoWeightEdge = clamp(wEdge, -1.6, 1.6);
    }

    // Feature 26: Strictly historical Empirical-Bayes affinity for Corde x Going
    const hcStat = state.horseCordeStats.get(`${r.horseName}|${race.corde}`);
    const hgStat = state.horseGoingStats.get(`${r.horseName}|${goingBucket}`);
    const tgcStat = state.trainerGoingCordeStats.get(`${r.trainer}|${race.corde}|${goingBucket}`);
    const basePlacePrior = 0.28;
    const hcDelta = hcStat ? ((hcStat.places + 4 * basePlacePrior) / (hcStat.starts + 4) - basePlacePrior) * 2.1 : 0;
    const hgDelta = hgStat ? ((hgStat.places + 4 * basePlacePrior) / (hgStat.starts + 4) - basePlacePrior) * 2.2 : 0;
    const tgcDelta = tgcStat ? ((tgcStat.places + 8 * basePlacePrior) / (tgcStat.starts + 8) - basePlacePrior) * 1.6 : 0;
    const cordeGoingAffinity = clamp(hcDelta + hgDelta + tgcDelta, -1.2, 1.4);

    // Feature 27: Specific 2nd+3rd podium tendency vs win-only profile
    const startsForRatio = Math.max(4, r.racesCount);
    const hasExact23 =
      typeof r.placesSecond === 'number' &&
      typeof r.placesThird === 'number' &&
      r.racesCount >= 2;
    const secondThirdShare = hasExact23
      ? (r.placesSecond! + r.placesThird!) / startsForRatio
      : Math.max(0, r.placesCount - r.winsCount) / startsForRatio;
    const winShare = r.winsCount / startsForRatio;
    const podiumSecondThirdRatio = clamp((secondThirdShare - 0.16) * 1.8 - winShare * 0.35, -0.8, 1.2);

    // Feature 28: Class Drop / Allocation shift vs horse's strictly previous chronological outing
    let classDropEdge = 0;
    if (
      prev?.lastAllocation &&
      prev.lastAllocation >= 5000 &&
      race.allocation >= 5000
    ) {
      classDropEdge = clamp(Math.log(prev.lastAllocation / race.allocation) * 0.55, -0.9, 1.1);
    }

    // Feature 29: 30-day rolling hot Trainer & Jockey form (Empirical-Bayes decayed by 21d half-life)
    const tr30 = decay30d(state.trainerRecent30d.get(r.trainer));
    const jk30 = decay30d(state.jockeyRecent30d.get(r.jockeyDriver));
    const trHot =
      tr30 && tr30.wStarts >= 1.5
        ? (tr30.wPlaces + 5 * 0.28) / (tr30.wStarts + 5) - 0.28 + ((tr30.wWins + 5 * 0.10) / (tr30.wStarts + 5) - 0.10) * 1.3
        : 0;
    const jkHot =
      jk30 && jk30.wStarts >= 1.5
        ? (jk30.wPlaces + 5 * 0.28) / (jk30.wStarts + 5) - 0.28 + ((jk30.wWins + 5 * 0.10) / (jk30.wStarts + 5) - 0.10) * 1.3
        : 0;
    const recent30dStableForm = clamp((trHot + jkHot) * 2.2, -1.2, 1.4);

    // Feature 30: Empirically learned Track x Distance x Post/Stall bias (strictly chronological)
    const postKey = `${trackKey}|${postZoneOf(r.stallOrPost)}`;
    const tpStat = state.trackPostStats.get(postKey);
    const trackPostBiasEdge =
      tpStat && tpStat.starts >= 8
        ? clamp(((tpStat.places + 10 * 0.28) / (tpStat.starts + 10) - 0.28) * 3.0, -0.9, 0.9)
        : 0;

    // Feature 31: Trot/Galop earnings engagement-ceiling quality (top of non-recul band = classic pro Trot signal)
    const earnRatio = Math.log1p(Math.max(0, r.earnings || 0)) - Math.log1p(Math.max(1, medianEarnings));
    const isTrotNoRecul =
      (race.discipline === 'ATTELE' || race.discipline === 'MONTE') &&
      Math.max(0, r.handicapDistance - race.distance) <= 5;
    const nearCeilingBonus =
      isTrotNoRecul && maxBaseEarnings > 10000
        ? clamp(((r.earnings || 0) / maxBaseEarnings - 0.72) * 1.1, -0.25, 0.55)
        : 0;
    const engagementCeilingEdge = clamp(earnRatio * 0.28 + nearCeilingBonus, -1.1, 1.2);

    // Feature 32: Place-to-Win Pool Flow Anomaly (PMU syndicate smart-money tell: sharp money loading Simple Placé vs Win)
    let placeWinFlowAnomaly = 0;
    if (
      (typeof r.livePlacePoolShare === 'number' && r.livePlacePoolShare > 0.005) ||
      (typeof r.livePlaceOdds === 'number' && r.livePlaceOdds > 1.05)
    ) {
      const poolPlaceProb =
        typeof r.livePlacePoolShare === 'number' && r.livePlacePoolShare > 0.005
          ? clamp(r.livePlacePoolShare * kPlacesField, 0.02, 0.96)
          : clamp(0.845 / Math.max(1.08, r.livePlaceOdds!), 0.02, 0.96);
      const refPlaceProb = impliedPlaceFromWin[i];
      placeWinFlowAnomaly = clamp(Math.log(poolPlaceProb / refPlaceProb) * 1.35, -1.2, 1.45);
    }

    // Feature 33: Dynamic Chronological Horse Elo + Strength-of-Schedule Opponent Elo vs Field
    const hEloRec = state.horseElo.get(r.horseName);
    const horseElo = hEloRec ? hEloRec.rating : 1500;
    const eloShrink = hEloRec ? hEloRec.starts / (hEloRec.starts + 2.5) : 0;
    const oppStrengthDrop = hEloRec && hEloRec.starts >= 1 ? (hEloRec.lastFieldElo - fieldMeanElo) / 210 : 0;
    const eloFieldStrengthEdge = clamp(
      ((horseElo - fieldMeanElo) / 155) * eloShrink + oppStrengthDrop * 0.42,
      -1.5,
      1.7,
    );

    // Feature 34: Tactical Pace / Running-Style Shape & Dynamic Recul/Autostart Traffic Density
    const myPace = pacePropensities[i];
    let tacticalPaceEdge = 0;
    if (frontRunnersCount === 1 && myPace >= 0.42) {
      // Lone speed advantage
      tacticalPaceEdge += 0.48;
    } else if (frontRunnersCount >= 4) {
      // Pace meltdown: penalize front-runners, reward strong low-DAI closers
      if (myPace >= 0.42) {
        tacticalPaceEdge -= 0.28;
      } else if (musiqueParsed[i].formScore >= 0.30 && musiqueParsed[i].daiRisk <= 0.22) {
        tacticalPaceEdge += 0.30 + Math.max(0, podiumSecondThirdRatio) * 0.22;
      }
    }
    if (isTrotRace) {
      const recul = Math.max(0, r.handicapDistance - race.distance);
      if (recul >= 25 && firstEchelonCount >= 8) {
        // Dynamic traffic penalty when chasing through a dense first echelon
        tacticalPaceEdge -= clamp((firstEchelonCount - 7) * 0.065 * (recul / 25), 0, 0.55);
      } else if (race.distance <= 2150 && r.stallOrPost >= 9 && n >= 12) {
        // Autostart second-row traffic penalty
        tacticalPaceEdge -= 0.22;
      }
    }
    tacticalPaceEdge = clamp(tacticalPaceEdge, -1.1, 1.1);

    // Composite 0-100 multi-signal consensus quality score (strictly pre-start)
    let rawConsensus = 50;
    rawConsensus += clamp(musiqueParsed[i].formScore - raceFormMean, -0.4, 0.4) * 24;
    rawConsensus += consistencyScore * 8;
    rawConsensus += clamp(chronoRedKmZ, -1.5, 1.5) * 6;
    rawConsensus += clamp(lateSteam + finalSteam + driftTotal * 0.35, -0.6, 0.6) * 12;
    rawConsensus -= musiqueParsed[i].daiRisk * (race.discipline === 'ATTELE' || race.discipline === 'MONTE' ? 38 : 16);
    rawConsensus += clamp((jthWinRate - 0.10) * 60, -8, 12);
    rawConsensus += shoeingChange * 5 + blinkersChange * 4;
    rawConsensus += internetDivergence * 10 + trainerIntent * 9 + recentYearShare * 4 + horseResidualEdge * 7;
    rawConsensus += daysSinceLastRaceEdge * 4 + realChronoWeightEdge * 5 + cordeGoingAffinity * 6;
    rawConsensus += classDropEdge * 4 + recent30dStableForm * 6 + trackPostBiasEdge * 4 + engagementCeilingEdge * 4;
    rawConsensus += placeWinFlowAnomaly * 7 + eloFieldStrengthEdge * 6 + tacticalPaceEdge * 5;
    const signalConsensus = Math.round(clamp(rawConsensus, 5, 99));

    const vec = [
      logMarketImplied,
      driftTotal,
      lateSteam,
      finalSteam,
      driftAccel,
      musiqueParsed[i].formScore - raceFormMean,
      musiqueParsed[i].recent3 - 0.35,
      musiqueParsed[i].daiRisk,
      chronoRedKmZ,
      winRateCareer * 4.0,
      placeRateCareer * 2.5,
      shoeingChange,
      blinkersChange,
      jthSynergyFeature,
      postHandicapAdj,
      freshnessDebutant,
      steamEquipInteraction,
      jthChronoInteraction,
      internetDivergence,
      trainerIntent,
      recentYearShare,
      fieldFormRankDiff,
      horseResidualEdge,
      consistencyScore,
      daysSinceLastRaceEdge,
      realChronoWeightEdge,
      cordeGoingAffinity,
      podiumSecondThirdRatio,
      classDropEdge,
      recent30dStableForm,
      trackPostBiasEdge,
      engagementCeilingEdge,
      placeWinFlowAnomaly,
      eloFieldStrengthEdge,
      tacticalPaceEdge,
    ];

    featureVectors.push(vec);
    signals.push({
      driftTotal: Number(driftTotal.toFixed(3)),
      lateSteam: Number(lateSteam.toFixed(3)),
      finalSteam: Number(finalSteam.toFixed(3)),
      driftAccel: Number(driftAccel.toFixed(3)),
      marketTag,
      musiqueScore: Number(musiqueParsed[i].formScore.toFixed(3)),
      daiRisk: Number(musiqueParsed[i].daiRisk.toFixed(3)),
      chronoRedKmZ: Number(chronoRedKmZ.toFixed(2)),
      shoeingDelta,
      prevShoeing: prev ? prev.shoeing : null,
      blinkersDelta,
      prevBlinkers: prev ? prev.blinkers : null,
      jthWinRate: Number(jthWinRate.toFixed(3)),
      jthStarts,
      internetOdds: r.internetOdds,
      grossePrise: r.grossePrise,
      trainerAdvice: r.trainerAdvice,
      driverChange: r.driverChange,
      supplemented: r.supplemented,
      signalConsensus,
      consistencyScore: Number(consistencyScore.toFixed(3)),
      horseResidualEdge: Number(horseResidualEdge.toFixed(3)),
      ...(daysSinceLastRace !== null ? { daysSinceLastRace } : {}),
      ...(Math.abs(cordeGoingAffinity) > 0.005
        ? { cordeGoingScore: Number(cordeGoingAffinity.toFixed(3)) }
        : {}),
      ...(r.livePlaceOdds && r.livePlaceOdds > 1.01
        ? { livePlaceOdds: Number(r.livePlaceOdds.toFixed(2)) }
        : {}),
      ...(Math.abs(placeWinFlowAnomaly) > 0.02
        ? { placeWinFlowAnomaly: Number(placeWinFlowAnomaly.toFixed(3)) }
        : {}),
      ...(hEloRec && hEloRec.starts > 0 ? { eloRating: Math.round(horseElo) } : {}),
      ...(Math.abs(tacticalPaceEdge) > 0.02
        ? { tacticalPaceEdge: Number(tacticalPaceEdge.toFixed(3)) }
        : {}),
    });
  }

  return { featureVectors, marketWinProbs, signals, speedProxies };
}

export function updateFeatureStateAfterRace(
  race: RawRace,
  speedProxies: number[],
  state: FeatureState,
  calWinProbs?: number[],
  calPlaceProbs?: number[],
): void {
  const trackKey = `${race.hippodrome}|${race.discipline}|${distanceBucket(race.distance)}`;
  let td = state.trackDistStats.get(trackKey);
  if (!td) {
    td = { count: 0, sumSpeedProxy: 0, sumSqSpeedProxy: 0 };
    state.trackDistStats.set(trackKey, td);
  }

  const goingBucket = normalizeGoingBucket(race.going);
  const tcStat = state.trackChronoStats.get(trackKey);
  const tcMean = tcStat && tcStat.count >= 8 ? tcStat.sumRedKm / tcStat.count : null;
  const tcStd =
    tcStat && tcStat.count >= 8
      ? Math.sqrt(Math.max(0.25, tcStat.sumSqRedKm / tcStat.count - (tcMean || 0) ** 2))
      : null;

  const placeCutoff = race.runnersCount <= 7 ? 2 : 3;

  for (let i = 0; i < race.runners.length; i++) {
    const r = race.runners[i];
    state.horseLastEquip.set(r.horseName, {
      shoeing: r.shoeing,
      blinkers: r.blinkers,
      lastDate: race.raceDate,
      lastAllocation: race.allocation > 0 ? race.allocation : undefined,
    });

    const sp = speedProxies[i];
    td.count++;
    td.sumSpeedProxy += sp;
    td.sumSqSpeedProxy += sp * sp;

    if (race.isFinished) {
      const won = r.finishPosition === 1 ? 1 : 0;
      const placed = r.finishPosition !== null && r.finishPosition <= placeCutoff ? 1 : 0;

      if (calWinProbs && calPlaceProbs) {
        const pW = calWinProbs[i] ?? 0;
        const pP = calPlaceProbs[i] ?? 0;
        const errW = won - pW;
        const errP = placed - pP;
        const cur = state.horseErrorMemory.get(r.horseName);
        if (!cur) {
          state.horseErrorMemory.set(r.horseName, {
            winEma: errW * 0.5,
            placeEma: errP * 0.5,
            starts: 1,
          });
        } else {
          cur.winEma = 0.72 * cur.winEma + 0.28 * errW;
          cur.placeEma = 0.72 * cur.placeEma + 0.28 * errP;
          cur.starts += 1;
        }
      }

      if (
        (race.discipline === 'ATTELE' || race.discipline === 'MONTE') &&
        typeof r.reductionKm === 'number' &&
        r.reductionKm > 60 &&
        r.reductionKm < 115
      ) {
        let tc = state.trackChronoStats.get(trackKey);
        if (!tc) {
          tc = { count: 0, sumRedKm: 0, sumSqRedKm: 0 };
          state.trackChronoStats.set(trackKey, tc);
        }
        tc.count++;
        tc.sumRedKm += r.reductionKm;
        tc.sumSqRedKm += r.reductionKm * r.reductionKm;
        if (tcMean !== null && tcStd !== null) {
          // Daily track-variant adjustment (captures faster/slower piste conditions on raceDate)
          const dayTrackKey = `${race.raceDate}|${race.hippodrome}|${race.discipline}`;
          const dtv = state.dayTrackVariant.get(dayTrackKey);
          const variantOffset = dtv && dtv.count >= 4 ? clamp(dtv.sumDelta / dtv.count, -2.5, 2.5) : 0;
          const adjustedRedKm = r.reductionKm - variantOffset * 0.6;
          // Lower sec/km = faster = positive speed z-score
          const chronoZ = clamp((tcMean - adjustedRedKm) / tcStd, -2.5, 2.5);
          const prevCh = state.horseChronoEma.get(r.horseName);
          if (!prevCh) {
            state.horseChronoEma.set(r.horseName, { emaZ: chronoZ, starts: 1 });
          } else {
            prevCh.emaZ = 0.65 * prevCh.emaZ + 0.35 * chronoZ;
            prevCh.starts += 1;
          }
          let curDtv = state.dayTrackVariant.get(dayTrackKey);
          if (!curDtv) {
            curDtv = { count: 0, sumDelta: 0 };
            state.dayTrackVariant.set(dayTrackKey, curDtv);
          }
          curDtv.count++;
          curDtv.sumDelta += r.reductionKm - tcMean;
        }
      }

      const jthKey = `${r.jockeyDriver}|${r.trainer}|${race.hippodrome}`;
      const jhKey = `${r.jockeyDriver}|${race.hippodrome}`;
      const thKey = `${r.trainer}|${race.hippodrome}`;

      const updateBucket = (map: Map<string, { starts: number; wins: number; places: number }>, key: string) => {
        let b = map.get(key);
        if (!b) {
          b = { starts: 0, wins: 0, places: 0 };
          map.set(key, b);
        }
        b.starts++;
        b.wins += won;
        b.places += placed;
      };

      updateBucket(state.jthStats, jthKey);
      updateBucket(state.jhStats, jhKey);
      updateBucket(state.thStats, thKey);
      updateBucket(state.horseCordeStats, `${r.horseName}|${race.corde}`);
      updateBucket(state.horseGoingStats, `${r.horseName}|${goingBucket}`);
      updateBucket(state.trainerGoingCordeStats, `${r.trainer}|${race.corde}|${goingBucket}`);

      // Update Track x Distance x Post/Stall bias
      const nRun = Math.max(1, race.runners.length);
      const pRatio = r.stallOrPost / nRun;
      const pZone = pRatio <= 0.34 ? 'INNER' : pRatio <= 0.68 ? 'MID' : 'OUTER';
      updateBucket(state.trackPostStats, `${trackKey}|${pZone}`);

      // Update 30-day rolling exponentially-decayed Trainer & Jockey form
      const updateRecent30d = (
        map: Map<string, { wStarts: number; wWins: number; wPlaces: number; lastDate: string }>,
        key: string,
      ) => {
        if (!key || key === 'Inconnu') return;
        const cur = map.get(key);
        if (!cur) {
          map.set(key, { wStarts: 1, wWins: won, wPlaces: placed, lastDate: race.raceDate });
          return;
        }
        const days = diffCalendarDays(cur.lastDate, race.raceDate);
        const f = days !== null && days > 0 ? Math.pow(0.5, days / 21) : 1;
        cur.wStarts = cur.wStarts * f + 1;
        cur.wWins = cur.wWins * f + won;
        cur.wPlaces = cur.wPlaces * f + placed;
        cur.lastDate = race.raceDate;
      };
      updateRecent30d(state.trainerRecent30d, r.trainer);
      updateRecent30d(state.jockeyRecent30d, r.jockeyDriver);
    }
  }

  // Strictly post-race updates for Dynamic Horse Elo + Hippodrome Variance Tracker
  if (race.isFinished && race.officialOrder.length > 0 && race.runners.length >= 3) {
    const nRun = race.runners.length;
    const preElos = race.runners.map((ru) => state.horseElo.get(ru.horseName)?.rating ?? 1500);
    const fieldMeanElo = preElos.reduce((s, v) => s + v, 0) / nRun;
    const rankByNum = new Map<number, number>();
    race.officialOrder.forEach((num, idx) => rankByNum.set(num, idx + 1));

    for (let i = 0; i < nRun; i++) {
      const ru = race.runners[i];
      const cur = state.horseElo.get(ru.horseName) ?? { rating: 1500, starts: 0, lastFieldElo: fieldMeanElo };
      const finishRank = rankByNum.get(ru.numPmu) ?? (ru.finishPosition && ru.finishPosition > 0 ? ru.finishPosition : nRun);
      // Actual percentile score in [0, 1] with podium emphasis (1st=1.0, 2nd=0.80, 3rd=0.65, unplaced<=0.25)
      const actualScore =
        finishRank === 1
          ? 1.0
          : finishRank === 2
            ? 0.80
            : finishRank === 3
              ? 0.65
              : finishRank === 4
                ? 0.45
                : Math.max(0.05, 0.30 * (1 - (finishRank - 4) / Math.max(4, nRun)));
      const expectedScore = 1 / (1 + Math.pow(10, (fieldMeanElo - cur.rating) / 380));
      const kFactor = cur.starts < 4 ? 28 : 18;
      const nextRating = clamp(cur.rating + kFactor * (actualScore - expectedScore), 1150, 1950);
      state.horseElo.set(ru.horseName, {
        rating: nextRating,
        starts: cur.starts + 1,
        lastFieldElo: fieldMeanElo,
      });
    }

    // Update chronological Hippodrome Variance & Unpredictability stats
    const hipKey = `${race.hippodrome}|${race.discipline}`;
    let hv = state.hippodromeVarianceStats.get(hipKey);
    if (!hv) {
      hv = { races: 0, surpriseBrierSum: 0, favTop3Hits: 0, longshotWins: 0 };
      state.hippodromeVarianceStats.set(hipKey, hv);
    }
    const winnerNum = race.officialOrder[0];
    const top3Set = new Set(race.officialOrder.slice(0, placeCutoff));
    let favIdx = 0;
    let bestOdds = Infinity;
    let winnerOdds = 5;
    let raceSurpriseBrier = 0;
    const invS = race.runners.reduce((s, ru) => s + 1 / Math.max(1.05, ru.currentOdds), 0) || 1;
    for (let i = 0; i < nRun; i++) {
      const ru = race.runners[i];
      if (ru.currentOdds < bestOdds) {
        bestOdds = ru.currentOdds;
        favIdx = i;
      }
      if (ru.numPmu === winnerNum) winnerOdds = ru.currentOdds;
      const pMkt = (1 / Math.max(1.05, ru.currentOdds)) / invS;
      const yW = ru.numPmu === winnerNum ? 1 : 0;
      raceSurpriseBrier += (pMkt - yW) ** 2;
    }
    hv.races += 1;
    hv.surpriseBrierSum += raceSurpriseBrier / nRun;
    if (top3Set.has(race.runners[favIdx].numPmu)) hv.favTop3Hits += 1;
    if (winnerOdds >= 15) hv.longshotWins += 1;
  }
}
