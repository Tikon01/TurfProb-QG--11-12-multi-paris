import type { BetFormat, EngineConfig, SimulationBet } from '../types/turf';

// Verbatim constants & regexes synchronized with firebase-blueprint.json and firestore.rules
export const FIRESTORE_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
export const FIRESTORE_RACE_DATE_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

export const MAX_OWNER_ID_LEN = 128;
export const MAX_DISPLAY_NAME_LEN = 100;
export const MAX_EMAIL_LEN = 200;
export const MAX_BET_ID_LEN = 80;
export const MAX_RACE_KEY_LEN = 40;
export const MAX_RACE_TITLE_LEN = 200;
export const MAX_HIPPODROME_LEN = 100;
export const MAX_RACE_DATE_LEN = 16;
export const MAX_TIMESTAMP_STR_LEN = 40;
export const MAX_SELECTION_LEN = 8;
export const MAX_SELECTION_LABEL_LEN = 120;
export const MAX_WIN_RANK_LEN = 32;
export const MAX_ENABLED_FORMATS_LEN = 14;
export const MAX_OUTCOME_TEXT_LEN = 600;

export const ALLOWED_BET_FORMATS: ReadonlySet<BetFormat> = new Set<BetFormat>([
  'SIMPLE_GAGNANT',
  'SIMPLE_PLACE',
  'COUPLE_GAGNANT',
  'COUPLE_PLACE',
  'COUPLE_ORDRE',
  'DEUX_SUR_QUATRE',
  'TRIO',
  'TRIO_ORDRE',
  'TIERCE',
  'QUARTE_PLUS',
  'SUPER4',
  'MULTI',
  'PICK5',
  'QUINTE',
]);

export const ALLOWED_CALIBRATION_MODES = new Set(['NONE', 'PLATT', 'PLATT_ISOTONIC']);
export const ALLOWED_BET_STATUSES = new Set(['PENDING', 'WON', 'LOST']);

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.min(max, Math.max(min, n));
}

function safeStr(v: unknown, maxLen: number, fallback = ''): string {
  const s = typeof v === 'string' ? v.trim() : '';
  const val = s.length > 0 ? s : fallback;
  return val.slice(0, maxLen);
}

export interface SanitizedUserProfilePayload {
  ownerId: string;
  displayName: string;
  email: string;
  lastSimResetAt?: string | null;
}

export function sanitizeUserProfileForFirestore(
  uid: string,
  displayName: string | null | undefined,
  email: string | null | undefined,
  lastSimResetAt?: string | null,
): SanitizedUserProfilePayload {
  const safeEmail = safeStr(email, MAX_EMAIL_LEN, `${uid}@prob-qg.local`);
  const defaultName = safeEmail.split('@')[0] || 'Utilisateur';
  const payload: SanitizedUserProfilePayload = {
    ownerId: safeStr(uid, MAX_OWNER_ID_LEN),
    displayName: safeStr(displayName, MAX_DISPLAY_NAME_LEN, defaultName),
    email: safeEmail,
  };
  if (lastSimResetAt !== undefined) {
    payload.lastSimResetAt = lastSimResetAt ? safeStr(lastSimResetAt, MAX_TIMESTAMP_STR_LEN) : null;
  }
  return payload;
}

export interface SanitizedEngineSettingsPayload {
  ownerId: string;
  l2Lambda: number;
  learningRate: number;
  calibrationMode: 'NONE' | 'PLATT' | 'PLATT_ISOTONIC';
  kellyFraction: number;
  minEvWin: number;
  minEvPlace: number;
  minEvExotic: number;
  maxStakePct: number;
  bankroll: number;
  stakeScalePct?: number;
  enabledFormats: BetFormat[];
  recommendationOpenness?: number;
  minBetWinProb?: number;
  multiBetMode?: 'CONSERVATIVE' | 'BALANCED' | 'AGGRESSIVE';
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
  focusTopModelHighHit?: boolean;
  antiLateDriftFilter?: boolean;
  targetRacesPerDay?: number;
  excludeForeignRaces?: boolean;
  includeOfflinePmu?: boolean;
  enableEnsembleModel?: boolean;
  ensembleWeight?: number;
  enablePariMutuelPoolModel?: boolean;
  enablePortfolioKelly?: boolean;
  maxRaceExposurePct?: number;
  enableRegimeFilter?: boolean;
  enableClvCalibration?: boolean;
  excludeUnpredictableRaces?: boolean;
  dynamicBankrollCompounding?: boolean;
  configSavedAt: string;
  userCustomized: boolean;
}

export function sanitizeEngineSettingsForFirestore(
  ownerId: string,
  cfg: EngineConfig,
  configSavedAt: string,
  userCustomized: boolean,
): SanitizedEngineSettingsPayload {
  const filteredFormats = Array.isArray(cfg.enabledFormats)
    ? cfg.enabledFormats.filter((f): f is BetFormat => ALLOWED_BET_FORMATS.has(f)).slice(0, MAX_ENABLED_FORMATS_LEN)
    : [];
  const enabledFormats: BetFormat[] = filteredFormats.length > 0 ? filteredFormats : ['SIMPLE_GAGNANT', 'SIMPLE_PLACE'];

  const calibrationMode = ALLOWED_CALIBRATION_MODES.has(cfg.calibrationMode)
    ? cfg.calibrationMode
    : 'PLATT_ISOTONIC';

  const out: SanitizedEngineSettingsPayload = {
    ownerId: safeStr(ownerId, MAX_OWNER_ID_LEN),
    l2Lambda: clampNum(cfg.l2Lambda, 0, 1000, 12),
    learningRate: clampNum(cfg.learningRate, 0.0001, 5, 0.06),
    calibrationMode,
    kellyFraction: clampNum(cfg.kellyFraction, 0, 1, 0.25),
    minEvWin: clampNum(cfg.minEvWin, -0.5, 2, 0.02),
    minEvPlace: clampNum(cfg.minEvPlace, -0.5, 2, 0.015),
    minEvExotic: clampNum(cfg.minEvExotic, -0.5, 2, 0.04),
    maxStakePct: clampNum(cfg.maxStakePct, 0.001, 0.5, 0.05),
    bankroll: clampNum(cfg.bankroll, 50, 10000000, 200),
    enabledFormats,
    configSavedAt: safeStr(configSavedAt, MAX_TIMESTAMP_STR_LEN, new Date().toISOString()),
    userCustomized: Boolean(userCustomized),
  };

  if (typeof cfg.stakeScalePct === 'number' && Number.isFinite(cfg.stakeScalePct)) {
    out.stakeScalePct = Math.round(clampNum(cfg.stakeScalePct, 0, 300, 100));
  }
  if (typeof cfg.recommendationOpenness === 'number' && Number.isFinite(cfg.recommendationOpenness)) {
    out.recommendationOpenness = clampNum(cfg.recommendationOpenness, 0, 100, 50);
  }
  if (typeof cfg.minBetWinProb === 'number' && Number.isFinite(cfg.minBetWinProb)) {
    out.minBetWinProb = Number(clampNum(cfg.minBetWinProb, 0, 0.75, 0).toFixed(2));
  }
  if (cfg.multiBetMode === 'CONSERVATIVE' || cfg.multiBetMode === 'BALANCED' || cfg.multiBetMode === 'AGGRESSIVE') {
    out.multiBetMode = cfg.multiBetMode;
  }
  if (cfg.dutchingMaxRunners === 2 || cfg.dutchingMaxRunners === 3) {
    out.dutchingMaxRunners = cfg.dutchingMaxRunners;
  }
  if (cfg.champReduitMaxAssoc === 2 || cfg.champReduitMaxAssoc === 3 || cfg.champReduitMaxAssoc === 4) {
    out.champReduitMaxAssoc = cfg.champReduitMaxAssoc;
  }
  if (typeof cfg.minScenarioHitProb === 'number' && Number.isFinite(cfg.minScenarioHitProb)) {
    out.minScenarioHitProb = clampNum(cfg.minScenarioHitProb, 0, 1, 0.2);
  }
  if (typeof cfg.dailyBudgetPct === 'number' && Number.isFinite(cfg.dailyBudgetPct)) {
    out.dailyBudgetPct = clampNum(cfg.dailyBudgetPct, 0.01, 1, 0.15);
  }
  if (typeof cfg.dailyStopLossPct === 'number' && Number.isFinite(cfg.dailyStopLossPct)) {
    out.dailyStopLossPct = clampNum(cfg.dailyStopLossPct, 0.01, 1, 0.1);
  }
  if (typeof cfg.preferFlexi === 'boolean') {
    out.preferFlexi = cfg.preferFlexi;
  }
  if (typeof cfg.autoValidatePreStart === 'boolean') {
    out.autoValidatePreStart = cfg.autoValidatePreStart;
  }
  if (typeof cfg.autoValidateLeadSeconds === 'number' && Number.isFinite(cfg.autoValidateLeadSeconds)) {
    out.autoValidateLeadSeconds = clampNum(cfg.autoValidateLeadSeconds, 60, 120, 60);
  }
  if (typeof cfg.maxDailyAutoStakeEur === 'number' && Number.isFinite(cfg.maxDailyAutoStakeEur)) {
    out.maxDailyAutoStakeEur = Math.round(clampNum(cfg.maxDailyAutoStakeEur, 0, 10000, 0));
  }
  if (typeof cfg.autoLossLimitPct === 'number' && Number.isFinite(cfg.autoLossLimitPct)) {
    out.autoLossLimitPct = Number(clampNum(cfg.autoLossLimitPct, 0, 0.8, 0).toFixed(2));
  }
  if (typeof cfg.notifyNtfyEnabled === 'boolean') {
    out.notifyNtfyEnabled = cfg.notifyNtfyEnabled;
  }
  if (typeof cfg.notifyNtfyTopic === 'string') {
    const trimmed = cfg.notifyNtfyTopic.trim().slice(0, 64);
    out.notifyNtfyTopic = /^[a-zA-Z0-9_-]{6,64}$/.test(trimmed) ? trimmed : '';
  }
  if (typeof cfg.prioritizeHighHitFormats === 'boolean') {
    out.prioritizeHighHitFormats = cfg.prioritizeHighHitFormats;
  }
  if (typeof cfg.focusTopModelHighHit === 'boolean') {
    out.focusTopModelHighHit = cfg.focusTopModelHighHit;
  }
  if (typeof cfg.antiLateDriftFilter === 'boolean') {
    out.antiLateDriftFilter = cfg.antiLateDriftFilter;
  }
  if (typeof cfg.targetRacesPerDay === 'number' && Number.isFinite(cfg.targetRacesPerDay)) {
    out.targetRacesPerDay = Math.round(clampNum(cfg.targetRacesPerDay, 0, 30, 0));
  }
  if (typeof cfg.excludeForeignRaces === 'boolean') {
    out.excludeForeignRaces = cfg.excludeForeignRaces;
  }
  if (typeof cfg.includeOfflinePmu === 'boolean') {
    out.includeOfflinePmu = cfg.includeOfflinePmu;
  }
  if (typeof cfg.enableEnsembleModel === 'boolean') {
    out.enableEnsembleModel = cfg.enableEnsembleModel;
  }
  if (typeof cfg.ensembleWeight === 'number' && Number.isFinite(cfg.ensembleWeight)) {
    out.ensembleWeight = Number(clampNum(cfg.ensembleWeight, 0, 0.5, 0.22).toFixed(2));
  }
  if (typeof cfg.enablePariMutuelPoolModel === 'boolean') {
    out.enablePariMutuelPoolModel = cfg.enablePariMutuelPoolModel;
  }
  if (typeof cfg.enablePortfolioKelly === 'boolean') {
    out.enablePortfolioKelly = cfg.enablePortfolioKelly;
  }
  if (typeof cfg.maxRaceExposurePct === 'number' && Number.isFinite(cfg.maxRaceExposurePct)) {
    out.maxRaceExposurePct = Number(clampNum(cfg.maxRaceExposurePct, 0.02, 0.15, 0.07).toFixed(3));
  }
  if (typeof cfg.enableRegimeFilter === 'boolean') {
    out.enableRegimeFilter = cfg.enableRegimeFilter;
  }
  if (typeof cfg.enableClvCalibration === 'boolean') {
    out.enableClvCalibration = cfg.enableClvCalibration;
  }
  if (typeof cfg.excludeUnpredictableRaces === 'boolean') {
    out.excludeUnpredictableRaces = cfg.excludeUnpredictableRaces;
  }
  if (typeof cfg.dynamicBankrollCompounding === 'boolean') {
    out.dynamicBankrollCompounding = cfg.dynamicBankrollCompounding;
  }

  return out;
}

export interface SanitizedSimulationBetPayload {
  ownerId: string;
  betId: string;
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
  betCreatedAt: string;
  notifiedAt?: string;
  outcomeReason?: string;
  outcomeLesson?: string;
}

export function sanitizeSimulationBetForFirestore(
  ownerId: string,
  bet: SimulationBet,
): SanitizedSimulationBetPayload {
  const safeBetId = safeStr(bet.id, MAX_BET_ID_LEN).replace(/[^a-zA-Z0-9_-]/g, '');
  const safeRaceKey = safeStr(bet.raceKey, MAX_RACE_KEY_LEN, 'R1C1').replace(/[^a-zA-Z0-9_-]/g, '') || 'R1C1';
  const safeRaceDate = FIRESTORE_RACE_DATE_PATTERN.test(bet.raceDate)
    ? bet.raceDate.slice(0, MAX_RACE_DATE_LEN)
    : new Date().toISOString().slice(0, 10);
  const selectionNums = Array.isArray(bet.selection)
    ? bet.selection.filter((n) => typeof n === 'number' && Number.isFinite(n)).slice(0, MAX_SELECTION_LEN)
    : [1];
  const betFormat = ALLOWED_BET_FORMATS.has(bet.betFormat) ? bet.betFormat : 'SIMPLE_GAGNANT';
  const status = ALLOWED_BET_STATUSES.has(bet.status) ? bet.status : 'PENDING';

  const out: SanitizedSimulationBetPayload = {
    ownerId: safeStr(ownerId, MAX_OWNER_ID_LEN),
    betId: safeBetId,
    raceId: clampNum(bet.raceId, 1, Number.MAX_SAFE_INTEGER, 1),
    raceKey: safeRaceKey,
    raceTitle: safeStr(bet.raceTitle, MAX_RACE_TITLE_LEN, 'Course PMU'),
    hippodrome: safeStr(bet.hippodrome, MAX_HIPPODROME_LEN, 'PMU'),
    raceDate: safeRaceDate,
    betFormat,
    selection: selectionNums.length > 0 ? selectionNums : [1],
    selectionLabel: safeStr(bet.selectionLabel, MAX_SELECTION_LABEL_LEN, '#1'),
    stake: clampNum(bet.stake, 0.01, 100000, 1),
    oddsAtBet: clampNum(bet.oddsAtBet, 1, 1000, 1.1),
    modelProb: clampNum(bet.modelProb, 0, 1, 0),
    evExpected: clampNum(bet.evExpected, -1, 100, 0),
    kellyRecommended: clampNum(bet.kellyRecommended, 0, 100000, 0),
    status,
    payoutReturn: clampNum(bet.payoutReturn, 0, 10000000, 0),
    netProfit: clampNum(bet.netProfit, -100000, 10000000, 0),
    frozenAt: safeStr(bet.frozenAt, MAX_TIMESTAMP_STR_LEN),
    betCreatedAt: safeStr(bet.createdAt, MAX_TIMESTAMP_STR_LEN, new Date().toISOString()),
  };

  if (typeof bet.raceStartTime === 'string' && bet.raceStartTime.trim().length > 0) {
    out.raceStartTime = safeStr(bet.raceStartTime, MAX_TIMESTAMP_STR_LEN);
  }
  if (typeof bet.isRecommended === 'boolean') {
    out.isRecommended = bet.isRecommended;
  }
  if (typeof bet.autoPlaced === 'boolean') {
    out.autoPlaced = bet.autoPlaced;
  }
  if (bet.winRank !== undefined) {
    out.winRank = bet.winRank ? safeStr(bet.winRank, MAX_WIN_RANK_LEN) : null;
  }
  if (typeof bet.notifiedAt === 'string' && bet.notifiedAt.trim().length > 0) {
    out.notifiedAt = safeStr(bet.notifiedAt, MAX_TIMESTAMP_STR_LEN);
  }
  if (typeof bet.outcomeReason === 'string' && bet.outcomeReason.trim().length > 0) {
    out.outcomeReason = safeStr(bet.outcomeReason, MAX_OUTCOME_TEXT_LEN);
  }
  if (typeof bet.outcomeLesson === 'string' && bet.outcomeLesson.trim().length > 0) {
    out.outcomeLesson = safeStr(bet.outcomeLesson, MAX_OUTCOME_TEXT_LEN);
  }

  return out;
}

export function validateSimulationBetPayload(
  data: Record<string, unknown>,
  expectedOwnerId: string,
  expectedBetId: string,
): { valid: boolean; reason?: string } {
  const requiredKeys = [
    'ownerId', 'betId', 'raceId', 'raceKey', 'raceTitle', 'hippodrome', 'raceDate',
    'betFormat', 'selection', 'selectionLabel', 'stake', 'oddsAtBet', 'modelProb',
    'evExpected', 'kellyRecommended', 'status', 'payoutReturn', 'netProfit',
    'frozenAt', 'betCreatedAt', 'createdAt', 'updatedAt',
  ];
  const allowedKeys = new Set([
    ...requiredKeys,
    'raceStartTime', 'isRecommended', 'autoPlaced', 'winRank', 'notifiedAt', 'outcomeReason', 'outcomeLesson',
  ]);
  const keys = Object.keys(data);
  for (const req of requiredKeys) {
    if (!keys.includes(req)) return { valid: false, reason: `Missing required key: ${req}` };
  }
  for (const k of keys) {
    if (!allowedKeys.has(k)) return { valid: false, reason: `Disallowed ghost field: ${k}` };
  }
  if (typeof data.ownerId !== 'string' || !FIRESTORE_ID_PATTERN.test(data.ownerId) || data.ownerId !== expectedOwnerId) {
    return { valid: false, reason: 'Invalid ownerId' };
  }
  if (
    typeof data.betId !== 'string' ||
    data.betId.length === 0 ||
    data.betId.length > MAX_BET_ID_LEN ||
    !FIRESTORE_ID_PATTERN.test(data.betId) ||
    data.betId !== expectedBetId
  ) {
    return { valid: false, reason: 'Invalid betId' };
  }
  if (typeof data.raceId !== 'number' || data.raceId <= 0) {
    return { valid: false, reason: 'Invalid raceId' };
  }
  if (
    typeof data.raceKey !== 'string' ||
    data.raceKey.length < 2 ||
    data.raceKey.length > MAX_RACE_KEY_LEN ||
    !FIRESTORE_ID_PATTERN.test(data.raceKey)
  ) {
    return { valid: false, reason: 'Invalid raceKey' };
  }
  if (typeof data.raceDate !== 'string' || !FIRESTORE_RACE_DATE_PATTERN.test(data.raceDate)) {
    return { valid: false, reason: 'Invalid raceDate' };
  }
  if (typeof data.betFormat !== 'string' || !ALLOWED_BET_FORMATS.has(data.betFormat as BetFormat)) {
    return { valid: false, reason: 'Invalid betFormat' };
  }
  if (
    !Array.isArray(data.selection) ||
    data.selection.length < 1 ||
    data.selection.length > MAX_SELECTION_LEN ||
    typeof data.selection[0] !== 'number'
  ) {
    return { valid: false, reason: 'Invalid selection array' };
  }
  if (typeof data.stake !== 'number' || data.stake <= 0 || data.stake > 100000) {
    return { valid: false, reason: 'Invalid stake' };
  }
  if (typeof data.oddsAtBet !== 'number' || data.oddsAtBet < 1 || data.oddsAtBet > 1000) {
    return { valid: false, reason: 'Invalid oddsAtBet' };
  }
  if (typeof data.status !== 'string' || !ALLOWED_BET_STATUSES.has(data.status)) {
    return { valid: false, reason: 'Invalid status' };
  }
  return { valid: true };
}
