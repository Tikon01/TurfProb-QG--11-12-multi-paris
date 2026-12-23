export type Discipline = 'ATTELE' | 'MONTE' | 'PLAT' | 'OBSTACLE';

export type OddsBracket = '< 3.0' | '3.0 - 6.0' | '6.0 - 12.0' | '12.0 - 25.0' | '25.0+';

export type BetFormat =
  | 'SIMPLE_GAGNANT'
  | 'SIMPLE_PLACE'
  | 'COUPLE_GAGNANT'
  | 'COUPLE_PLACE'
  | 'COUPLE_ORDRE'
  | 'DEUX_SUR_QUATRE'
  | 'TRIO'
  | 'TRIO_ORDRE'
  | 'TIERCE'
  | 'QUARTE_PLUS'
  | 'SUPER4'
  | 'MULTI'
  | 'PICK5'
  | 'QUINTE';

export interface RaceFiltersState {
  discipline: string;
  search: string;
  onlyWithTickets: boolean;
  onlySteamers: boolean;
}

export type PmuPool = 'OFFLINE' | 'INTERNET';

export type MultiBetRiskProfile = 'CONSERVATIVE' | 'BALANCED' | 'AGGRESSIVE';

export interface EngineConfig {
  l2Lambda: number;
  learningRate: number;
  calibrationMode: 'NONE' | 'PLATT' | 'PLATT_ISOTONIC';
  kellyFraction: number;
  minEvWin: number;
  minEvPlace: number;
  minEvExotic: number;
  maxStakePct: number;
  bankroll: number;
  stakeScalePct?: number; // 0..300 % — ajustement global des mises jouées (réduire ou augmenter)
  enabledFormats: BetFormat[];
  recommendationOpenness?: number;
  minBetWinProb?: number;
  // Multi-Paris & Scenario Optimizer parameters
  multiBetMode?: MultiBetRiskProfile;
  dutchingMaxRunners?: 2 | 3;
  champReduitMaxAssoc?: 2 | 3 | 4;
  minScenarioHitProb?: number;
  dailyBudgetPct?: number;
  dailyStopLossPct?: number;
  preferFlexi?: boolean;
  autoValidatePreStart?: boolean;
  autoValidateLeadSeconds?: number;
  maxDailyAutoStakeEur?: number;
  autoLossLimitPct?: number;
  notifyNtfyEnabled?: boolean;
  notifyNtfyTopic?: string;
  prioritizeHighHitFormats?: boolean;
  focusTopModelHighHit?: boolean; // Priorité Simple Placé & signal n°1 du modèle contre favori marché (défaut: false)
  antiLateDriftFilter?: boolean;
  targetRacesPerDay?: number; // 0 = OFF, 1..30 = cible de courses jouées / journée PMU
  excludeForeignRaces?: boolean; // Filtrer les courses hors France (FRA uniquement)
  includeOfflinePmu?: boolean; // false = e-PMU Internet seul (défaut), true = e-PMU Internet + PMU Point de vente
  // V3 Pro Quantitative Engine Blocks (all configurable in Walk-Forward Lab)
  enableEnsembleModel?: boolean; // Bloc 1 : GBDT résiduel non-linéaire + Plackett-Luce Top-3
  ensembleWeight?: number; // Poids du module Ensembliste / Plackett-Luce (0..0.50, défaut 0.22)
  enablePariMutuelPoolModel?: boolean; // Bloc 2 : Henery/Stern par discipline + protection glissement de cote
  enablePortfolioKelly?: boolean; // Bloc 3 : Kelly Conjoint anti-corrélation intra-course + Drawdown-Aware
  maxRaceExposurePct?: number; // Exposition max cumulée / course (0.02..0.15, défaut 0.05)
  enableRegimeFilter?: boolean; // Bloc 4 : Score de convergence multi-modèles & qualité d'edge
  enableClvCalibration?: boolean; // Bloc 5 : Calibration dynamique Favourite-Longshot + métriques LogLoss/T-Stat
  excludeUnpredictableRaces?: boolean; // Auto-élagage Pro : écarte 2 ans / inédits, hippodromes à forte variance et courses à gros prélèvement sans écart de cote (défaut: true)
  dynamicBankrollCompounding?: boolean; // Capitalisation dynamique : recalcule Kelly sur la bankroll vivante (défaut: true)
}

export type TacticalRole =
  | 'BASE_BETON'
  | 'PRIORITE_IA'
  | 'VALUE_TROUBLE_FETE'
  | 'OUTSIDER_SPEC'
  | 'A_ECARTER';

export type RaceReadabilityLabel = 'TRES_LISIBLE' | 'OUVERTE' | 'LOTERIE';
export type RaceProfileLabel = 'FAVORI_SOLIDE' | 'CHALLENGE_OUVERT' | 'TERRAIN_OUTSIDERS';

export interface RunnerSignals {
  driftTotal: number;          // log(morning / current)
  lateSteam: number;           // log(t30 / t5)
  finalSteam: number;          // log(t5 / current)
  driftAccel: number;
  marketTag: 'STEAMER_TARDIF' | 'STEAMER' | 'STABLE' | 'DRIFTER';
  musiqueScore: number;
  daiRisk: number;
  chronoRedKmZ: number;        // Standardized speed/chrono score vs hippodrome x distance
  shoeingDelta: 'DEFERRE_UP' | 'FERRE_DOWN' | 'MAINTIEN_D4' | 'INCHANGE';
  prevShoeing: string | null;
  blinkersDelta: 'AJOUT_OEILLERES' | 'RETRAIT_OEILLERES' | 'INCHANGE';
  prevBlinkers: string | null;
  jthWinRate: number;          // Jockey x Trainer x Hippodrome Empirical-Bayes rate
  jthStarts: number;
  internetOdds?: number;
  grossePrise?: boolean;
  trainerAdvice?: 'POSITIF' | 'NEUTRE' | 'NEGATIF';
  driverChange?: boolean;
  supplemented?: boolean;
  signalConsensus?: number;    // 0..100 composite agreement score across all signals
  consistencyScore?: number;   // Recent musique podium consistency vs consecutive blanks
  horseResidualEdge?: number;  // Strictly historical out-of-sample horse residual EMA
  daysSinceLastRace?: number;  // Days since last recorded race in chronological window
  cordeGoingScore?: number;    // Historical Empirical-Bayes horse/trainer corde x going affinity
  livePlaceOdds?: number;      // Real PMU live pool Simple Placé odds estimate when available
  ensembleAgreement?: number;  // 0..100 convergence entre Stage-1 Fondamental, Stage-2 Linéaire et Stage-3 V3 Pro
  placeWinFlowAnomaly?: number; // Anomalie de flux Simple Placé vs Simple Gagnant (smart money syndicats PMU)
  eloRating?: number;          // Rating Elo dynamique de force d'opposition du cheval
  tacticalPaceEdge?: number;   // Avantage tactique estimé du train de course (lone speed vs meltdown / trafic)
}

export interface RunnerPrediction {
  runnerId: number;
  numPmu: number;
  horseName: string;
  age: number;
  sex: string;
  musique: string;
  earnings: number;
  racesCount: number;
  winsCount: number;
  placesCount: number;
  shoeing: string;
  blinkers: string;
  jockeyDriver: string;
  trainer: string;
  stallOrPost: number;
  handicapDistance: number;
  isDebutant: boolean;
  morningOdds: number;
  t30Odds: number;
  t5Odds: number;
  currentOdds: number;
  estPlaceOdds: number;
  finishPosition: number | null;
  rawWinProb: number;
  winProb: number;             // Calibrated win probability
  prevWinProb?: number;        // Rolling baseline win probability over last 10000 updates
  winProbDelta?: number;       // Change in winProb vs 10000-update rolling baseline
  winProbChangePct?: number;   // Relative % variation vs 10000-update rolling baseline
  rawPlaceProb: number;
  placeProb: number;           // Independently trained & calibrated place probability
  marketWinProb: number;
  marketPlaceProb: number;
  winEv: number;
  placeEv: number;
  kellyWinStake: number;
  kellyPlaceStake: number;
  fairWinOdds?: number;
  fairPlaceOdds?: number;
  valueRatio?: number;
  tacticalRole?: TacticalRole;
  signals: RunnerSignals;
}

export interface RecommendedTicket {
  format: BetFormat;
  label: string;
  selection: number[];
  selectionNames: string[];
  modelProb: number;
  estOdds: number;
  takeoutRate: number;
  ev: number;
  kellyRaw: number;
  varianceCap: number;
  recommendedStake: number;
  isHit: boolean | null;
  payoutReturn: number;
  netProfit: number;
  recommendedPool?: PmuPool;
}

export interface RaceSummary {
  raceId: number;
  raceKey: string;
  raceDate: string;
  reunionNum: number;
  courseNum: number;
  hippodrome: string;
  country: string;
  title: string;
  discipline: Discipline;
  distance: number;
  allocation: number;
  corde: string;
  runnersCount: number;
  going: string;
  weather: string;
  startTime: string;
  isFinished: boolean;
  isEventRace?: boolean;
  officialOrder: number[];
  frozenAt: string;
  isFrozenBeforeStart: boolean;
  freezeHash: string;
  confidenceIndex: number;
  readabilityScore?: number;
  readabilityLabel?: RaceReadabilityLabel;
  raceProfile?: RaceProfileLabel;
  legacyBrier: number;
  v2RawBrierWin: number;
  v2CalBrierWin: number;
  v2RawBrierPlace: number;
  v2CalBrierPlace: number;
  topWinPick: { numPmu: number; horseName: string; winProb: number; odds: number };
  topPlacePick: { numPmu: number; horseName: string; placeProb: number; estPlaceOdds: number };
  recommendedTicketsCount: number;
  recordedBetsCount?: number;
  totalStake: number;
  totalReturn: number;
  netProfit: number;
  hasLateSteamer: boolean;
}

export interface RaceDetail extends RaceSummary {
  runners: RunnerPrediction[];
  tickets: RecommendedTicket[];
  recordedBets?: SimulationBet[];
}

export interface WalkForwardOptimizationMetrics {
  roiPct: number;
  hitRatePct: number;
  betsCount: number;
  netProfit: number;
  sharpeRatio: number;
  maxDrawdownPct: number;
  compositeScore: number;
  racesPerDay?: number;
  betsPerDay?: number;
}

export interface WalkForwardOptimizationResult {
  testedCombinations: number;
  computeTimeMs: number;
  improved: boolean;
  before: WalkForwardOptimizationMetrics;
  after: WalkForwardOptimizationMetrics;
  appliedParams: {
    calibrationMode: 'NONE' | 'PLATT' | 'PLATT_ISOTONIC';
    l2Lambda: number;
    learningRate: number;
    recommendationOpenness: number;
    minBetWinProb: number;
    minEvWin: number;
    minEvPlace: number;
    minEvExotic: number;
    kellyFraction: number;
    maxStakePct: number;
    prioritizeHighHitFormats: boolean;
    antiLateDriftFilter: boolean;
    enabledFormatsCount: number;
    targetRacesPerDay?: number;
    excludeForeignRaces?: boolean;
  };
  changedParams?: Array<{
    label: string;
    before: string;
    after: string;
  }>;
}

export type ScenarioStrategyType =
  | 'DUTCHING_MULTI'
  | 'CHAMP_REDUIT'
  | 'BOUCLIER_REGULARITE'
  | 'COUVERTURE_OUTSIDER';

export interface ScenarioLeg {
  format: BetFormat;
  label: string;
  selection: number[];
  selectionNames: string[];
  roleTag: string;
  stake: number;
  estOdds: number;
  modelProb: number;
  ev: number;
  combinationsCount: number;
  isFlexi: boolean;
  potentialPayout: number;
}

export interface MultiBetScenario {
  id: string;
  raceId: number;
  raceKey: string;
  strategyType: ScenarioStrategyType;
  title: string;
  subtitle: string;
  bases: Array<{ numPmu: number; horseName: string; winProb: number; placeProb: number; odds: number }>;
  associates: Array<{ numPmu: number; horseName: string; winProb: number; placeProb: number; odds: number }>;
  legs: ScenarioLeg[];
  totalStake: number;
  hitAnyProb: number;        // Probability that >= 1 leg hits (via Plackett-Luce MC)
  breakEvenProb: number;     // Probability that total payout >= totalStake
  expectedReturn: number;
  expectedProfit: number;
  expectedRoiPct: number;
  maxPayout: number;
  riskGrade: 'PRUDENT' | 'EQUILIBRE' | 'DYNAMIQUE';
  qualityScore: number;      // 0..100 composite score for daily ranking
  rationale: string;
  payoutQuantiles?: number[];
}

export interface RaceMultiScenarioBundle {
  race: RaceSummary;
  readabilityScore: number;
  readabilityLabel: RaceReadabilityLabel;
  raceProfile: RaceProfileLabel;
  bases: Array<{ numPmu: number; horseName: string; role: TacticalRole; winProb: number; placeProb: number; currentOdds: number; estPlaceOdds: number; daiRisk: number; fairWinOdds: number }>;
  outsiders: Array<{ numPmu: number; horseName: string; role: TacticalRole; winProb: number; placeProb: number; currentOdds: number; fairWinOdds: number; winEv: number }>;
  scenarios: MultiBetScenario[];
}

export interface DailyReportChain {
  label: string;
  legs: Array<{
    raceId: number;
    raceKey: string;
    hippodrome: string;
    startTime: string;
    numPmu: number;
    horseName: string;
    placeProb: number;
    estPlaceOdds: number;
  }>;
  combinedHitProb: number;
  combinedMultiplier: number;
  suggestedStake: number;
  expectedPayout: number;
}

export interface DailyProPlan {
  date: string;
  totalBankroll: number;
  dailyBudgetLimit: number;
  dailyStopLossEur: number;
  plannedTotalStake: number;
  plannedRacesCount: number;
  expectedNetProfit: number;
  expectedRoiPct: number;
  profitableDayProb: number;      // Monte-Carlo P(daily net > 0)
  p95DrawdownEur: number;         // 95% daily VaR
  selectedScenarios: Array<{
    race: RaceSummary;
    scenario: MultiBetScenario;
  }>;
  reportChain: DailyReportChain | null;
}

export interface CustomDutchingResult {
  raceId: number;
  market: 'GAGNANT' | 'PLACE';
  mode: 'EQUAL_RETURN' | 'MULTI_KELLY';
  totalBudget: number;
  actualTotalStake: number;
  combinedHitProb: number;
  expectedReturn: number;
  expectedProfit: number;
  expectedRoiPct: number;
  equalizedReturn: number;
  allocations: Array<{
    numPmu: number;
    horseName: string;
    odds: number;
    modelProb: number;
    fairOdds: number;
    ev: number;
    stake: number;
    potentialReturn: number;
    potentialProfit: number;
  }>;
}

export interface BracketAuditRow {
  bracket: OddsBracket;
  runnersCount: number;
  actualWinRate: number;
  rawMeanWinProb: number;
  calMeanWinProb: number;
  brierBeforeWin: number;
  brierAfterWin: number;
  brierGainPctWin: number;
  actualPlaceRate: number;
  rawMeanPlaceProb: number;
  calMeanPlaceProb: number;
  brierBeforePlace: number;
  brierAfterPlace: number;
  brierGainPctPlace: number;
  betsCount: number;
  stake: number;
  returnAmount: number;
  roiBeforePct: number;
  roiAfterPct: number;
  roiGainPts: number;
}

export interface DisciplineAuditRow {
  discipline: Discipline;
  racesCount: number;
  runnersCount: number;
  legacyBrier: number;
  brierBeforeWin: number;
  brierAfterWin: number;
  brierGainPctWin: number;
  brierBeforePlace: number;
  brierAfterPlace: number;
  brierGainPctPlace: number;
  logLossBeforeWin: number;
  logLossAfterWin: number;
  betsCount: number;
  stake: number;
  returnAmount: number;
  roiBeforePct: number;
  roiAfterPct: number;
  roiGainPts: number;
  winHitRatePct: number;
  placeHitRatePct: number;
  winWeights: Record<string, number>;
  placeWeights: Record<string, number>;
  plattWin: { a: number; b: number };
  plattPlace: { a: number; b: number };
}

export interface FreezeAuditEntry {
  raceId: number;
  raceKey: string;
  raceDate: string;
  hippodrome: string;
  discipline: Discipline;
  startTime: string;
  frozenAt: string;
  leadMinutes: number;
  freezeHash: string;
  topWinPick: string;
  topPlacePick: string;
  officialTop3: string;
  brierWin: number;
  brierPlace: number;
  netProfit: number;
}

export interface FormatAuditRow {
  format: BetFormat;
  label: string;
  takeoutPct: number;
  varianceFactor: number;
  maxStakePct: number;
  betsCount: number;
  hitsCount: number;
  hitRatePct: number;
  avgOdds: number;
  avgEvPct: number;
  totalStake: number;
  totalReturn: number;
  netProfit: number;
  roiPct: number;
}

export interface EquityPoint {
  period: string;
  races: number;
  legacyCumProfit: number;
  rawCumProfit: number;
  calCumProfit: number;
  calRoiPct: number;
  brierWin: number;
  brierPlace: number;
}

export interface CalibrationLogEntry {
  id: string;
  timestamp: string;
  racesEvaluated: number;
  runnersEvaluated: number;
  calibrationMode: EngineConfig['calibrationMode'];
  l2Lambda: number;
  kellyFraction: number;
  legacyBrier: number;
  v2BrierWin: number;
  v2BrierPlace: number;
  legacyRoiPct: number;
  v2RoiPct: number;
  note: string;
}

export interface TrackRecordSummary {
  datasetStats: {
    totalRaces: number;
    finishedRaces: number;
    evaluatedRaces: number;
    totalRunners: number;
    uniqueHorses: number;
    repeatHorses: number;
    dateStart: string;
    dateEnd: string;
    raceDays: number;
    frozenBeforeStartPct: number;
    computeTimeMs: number;
    todayDate?: string;
    todayRacesCount?: number;
    lastSyncedAt?: string | null;
  };
  config: EngineConfig;
  configPersisted?: boolean;
  configUserCustomized?: boolean;
  configSavedAt?: string | null;
  headline: {
    legacyBrier: number;
    v2RawBrierWin: number;
    v2CalBrierWin: number;
    brierWinGainPct: number;
    v2RawBrierPlace: number;
    v2CalBrierPlace: number;
    brierPlaceGainPct: number;
    legacyStake: number;
    legacyReturn: number;
    legacyRoiPct: number;
    v2RawStake: number;
    v2RawReturn: number;
    v2RawRoiPct: number;
    v2CalStake: number;
    v2CalReturn: number;
    v2CalRoiPct: number;
    v2CalNetProfit: number;
    v2BetsCount: number;
    v2CalHitRatePct?: number;
    racesPerDay?: number;
    betsPerDay?: number;
    sharpeRatio: number;
    maxDrawdownPct: number;
  };
  byDiscipline: DisciplineAuditRow[];
  byOddsBracket: BracketAuditRow[];
  byFormat: FormatAuditRow[];
  equityCurve: EquityPoint[];
  calibrationLogs: CalibrationLogEntry[];
  recentFreezeAudit: FreezeAuditEntry[];
  reliabilityWin: Array<{ bin: string; rawPred: number; calPred: number; actual: number; count: number }>;
  reliabilityPlace: Array<{ bin: string; rawPred: number; calPred: number; actual: number; count: number }>;
  v3QuantHealth?: V3QuantHealthMetrics;
}

export interface V3QuantHealthMetrics {
  engineVersion: 'V3_PRO';
  marketLogLossWin: number;
  v3LogLossWin: number;
  logLossGainPct: number;
  marketBrierWin: number;
  v3BrierWin: number;
  brierVsMarketGainPct: number;
  tStatRoi: number;
  avgEnsembleAgreementPct: number;
  portfolioKellyCappedRaces: number;
  activeBlocksCount: number;
  avgClvPct?: number;
  beatSpRatePct?: number;
  clvSampleSize?: number;
  unpredictableRacesFiltered?: number;
  compoundedFinalBankroll?: number;
}

export interface SimulationBet {
  id: string;
  raceId: number;
  raceKey: string;
  raceTitle: string;
  hippodrome: string;
  raceDate: string;
  raceStartTime?: string;
  betFormat: BetFormat;
  selection: number[];
  selectionLabel: string;
  stake: number;
  oddsAtBet: number;
  modelProb: number;
  evExpected: number;
  kellyRecommended: number;
  isRecommended?: boolean;
  autoPlaced?: boolean;
  status: 'PENDING' | 'WON' | 'LOST';
  winRank?: string | null;
  payoutReturn: number;
  netProfit: number;
  frozenAt: string;
  createdAt: string;
  notifiedAt?: string;
  outcomeReason?: string;
  outcomeLesson?: string;
  clvPct?: number; // Internal Closing Line Value vs official closing odds
}

export interface SimulationWallet {
  startingBankroll: number;
  currentBankroll: number;
  availableBalance: number;
  pendingStake: number;
  settledStake: number;
  settledReturn: number;
  realizedNet: number;
  roiPct: number;
  winRatePct: number;
  wonBets: number;
  settledBets: number;
  totalBets: number;
}

export interface SimulationEquityPoint {
  index: number;
  betId: string;
  raceKey: string;
  hippodrome: string;
  betFormat: BetFormat;
  selectionLabel: string;
  stake: number;
  payoutReturn: number;
  netProfit: number;
  cumulativeNet: number;
  bankroll: number;
  isRecommended?: boolean;
  status?: 'WON' | 'LOST';
}

export interface PreStartTruthRecentEntry {
  raceKey: string;
  raceDate: string;
  hippodrome: string;
  country: string;
  discipline: Discipline;
  allocation: number;
  runnersCount: number;
  startTime: string;
  hasT5: boolean;
  hasT1: boolean;
  isSettled: boolean;
  hasRealPayouts: boolean;
  officialOrder: number[];
  ticketsCount: number;
  wonTicketsCount: number;
  stake: number;
  returnAmount: number;
  netProfit: number;
  top1ModelNum: number | null;
  top1ModelName: string | null;
  top1ModelWon: boolean | null;
  top1ModelPlaced: boolean | null;
  top1MarketNum: number | null;
}

export interface PreStartTruthSummaryResponse {
  totalArchivedRaces: number;
  settledRacesCount: number;
  withT5Count: number;
  withT1Count: number;
  withRealPayoutsCount: number;
  minDate: string | null;
  maxDate: string | null;
  performance: {
    ticketsCount: number;
    wonTicketsCount: number;
    hitRatePct: number;
    totalStake: number;
    totalReturn: number;
    netProfit: number;
    roiPct: number;
    top1ModelWinPct: number | null;
    top1ModelPlacePct: number | null;
    top1MarketWinPct: number | null;
    top1MarketPlacePct: number | null;
  };
  recentEntries: PreStartTruthRecentEntry[];
}

export interface StrategyWindowMetrics {
  betsCount: number;
  wonCount: number;
  hitRatePct: number;
  totalStake: number;
  totalReturn: number;
  netProfit: number;
  roiPct: number;
  racesPerDay: number;
  sharpeRatio?: number;
  maxDrawdownPct?: number;
}

export interface StrategyComparisonSide {
  key: 'standard' | 'focusTopModelHighHit';
  label: string;
  global: StrategyWindowMetrics;
  recent30d: StrategyWindowMetrics;
  topFormats: Array<{
    format: BetFormat;
    label: string;
    betsCount: number;
    hitRatePct: number;
    roiPct: number;
    netProfit: number;
  }>;
}

export interface StrategyComparisonResponse {
  activeStrategy: 'standard' | 'focusTopModelHighHit';
  recentWindowLabel: string;
  recentDaysCount: number;
  computeTimeMs: number;
  standard: StrategyComparisonSide;
  focusTopModelHighHit: StrategyComparisonSide;
}

