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
] as const;

export const NUM_FEATURES = FEATURE_NAMES.length;

export interface FeatureState {
  // Strictly chronological trackers updated ONLY after Day J completes (zero look-ahead)
  horseLastEquip: Map<string, { shoeing: string; blinkers: string; lastDate: string }>;
  horseErrorMemory: Map<string, { winEma: number; placeEma: number; starts: number }>;
  jthStats: Map<string, { starts: number; wins: number; places: number }>;
  jhStats: Map<string, { starts: number; wins: number; places: number }>;
  thStats: Map<string, { starts: number; wins: number; places: number }>;
  trackDistStats: Map<string, { count: number; sumSpeedProxy: number; sumSqSpeedProxy: number }>;
  horseChronoEma: Map<string, { emaZ: number; starts: number }>;
  trackChronoStats: Map<string, { count: number; sumRedKm: number; sumSqRedKm: number }>;
  horseCordeStats: Map<string, { starts: number; wins: number; places: number }>;
  horseGoingStats: Map<string, { starts: number; wins: number; places: number }>;
  trainerGoingCordeStats: Map<string, { starts: number; wins: number; places: number }>;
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
    horseCordeStats: new Map(),
    horseGoingStats: new Map(),
    trainerGoingCordeStats: new Map(),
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
  const marketWinProbs = invOdds.map((v) => v / sumInv);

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

  const featureVectors: number[][] = [];
  const signals: RunnerSignals[] = [];

  for (let i = 0; i < n; i++) {
    const r = race.runners[i];
    const mktP = clamp(marketWinProbs[i], 0.002, 0.96);
    const logMarketImplied = Math.log(mktP / (1 - mktP));

    // Axis 3a: Odds drift & late steam velocity (Matin -> T-30 -> T-5 -> Direct)
    const driftTotal = clamp(Math.log(r.morningOdds / r.currentOdds), -1.6, 1.6);
    const earlyDrift = clamp(Math.log(r.morningOdds / r.t30Odds), -1.2, 1.2);
    const lateSteam = clamp(Math.log(r.t30Odds / r.t5Odds), -1.3, 1.3);
    const finalSteam = clamp(Math.log(r.t5Odds / r.currentOdds), -1.1, 1.1);
    const driftAccel = clamp(lateSteam + 1.15 * finalSteam - 0.4 * earlyDrift, -1.5, 1.5);

    let marketTag: RunnerSignals['marketTag'] = 'STABLE';
    if (lateSteam + finalSteam >= 0.15 && driftTotal >= 0.12) {
      marketTag = 'STEAMER_TARDIF';
    } else if (driftTotal >= 0.15) {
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

    // Feature 25: Historical PMU real reduction km (trot) OR weight/allowance/valeur advantage (galop)
    let realChronoWeightEdge = 0;
    if (race.discipline === 'ATTELE' || race.discipline === 'MONTE') {
      const hChrono = state.horseChronoEma.get(r.horseName);
      if (hChrono && hChrono.starts > 0) {
        const shrink = hChrono.starts / (hChrono.starts + 2.0);
        realChronoWeightEdge = clamp(hChrono.emaZ * shrink, -1.6, 1.6);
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
          // Lower sec/km = faster = positive speed z-score
          const chronoZ = clamp((tcMean - r.reductionKm) / tcStd, -2.5, 2.5);
          const prevCh = state.horseChronoEma.get(r.horseName);
          if (!prevCh) {
            state.horseChronoEma.set(r.horseName, { emaZ: chronoZ, starts: 1 });
          } else {
            prevCh.emaZ = 0.65 * prevCh.emaZ + 0.35 * chronoZ;
            prevCh.starts += 1;
          }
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
    }
  }
}
