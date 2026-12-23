import type {
  BetFormat,
  CustomDutchingResult,
  DailyProPlan,
  EngineConfig,
  PreStartTruthSummaryResponse,
  RaceDetail,
  RaceMultiScenarioBundle,
  RaceProfileLabel,
  RaceReadabilityLabel,
  RaceSummary,
  SimulationBet,
  SimulationEquityPoint,
  SimulationWallet,
  StrategyComparisonResponse,
  TacticalRole,
  TrackRecordSummary,
  WalkForwardOptimizationResult,
} from '../types/turf';

export const TACTICAL_ROLE_LABELS: Record<TacticalRole, string> = {
  BASE_BETON: 'Base Béton',
  PRIORITE_IA: 'Priorité IA',
  VALUE_TROUBLE_FETE: 'Value / Trouble-fête',
  OUTSIDER_SPEC: 'Outsider spéculatif',
  A_ECARTER: 'À écarter',
};

export const READABILITY_LABELS: Record<RaceReadabilityLabel, string> = {
  TRES_LISIBLE: 'Course très lisible',
  OUVERTE: 'Course ouverte',
  LOTERIE: 'Course aléatoire',
};

export const RACE_PROFILE_LABELS: Record<RaceProfileLabel, string> = {
  FAVORI_SOLIDE: 'Favori solide',
  CHALLENGE_OUVERT: 'Duel / Peloton groupé',
  TERRAIN_OUTSIDERS: 'Terrain d’outsiders',
};

export const FEATURE_LABELS_FR: Record<string, string> = {
  logMarketImplied: 'Logit probabilité marché',
  driftTotal: 'Dérive globale (Matin→Direct)',
  lateSteam: 'Appui tardif (T-30→T-5)',
  finalSteam: 'Appui direct (T-5→Départ)',
  driftAccel: 'Accélération de dérive',
  musiqueForm: 'Forme pondérée (Musique)',
  musiqueRecent3: 'Forme 3 dernières sorties',
  daiRisk: 'Risque disqualification (DAI)',
  chronoRedKmZ: 'Écart chrono / Réd. km (z-score)',
  winRateCareer: 'Taux victoire carrière (EB)',
  placeRateCareer: 'Taux podium carrière (EB)',
  shoeingChange: 'Changement de ferrure (vs préc.)',
  blinkersChange: 'Changement d’œillères (vs préc.)',
  jthSynergy: 'Profil Jockey×Entraîneur×Hippodrome',
  postHandicapAdj: 'Corde / Place / Recul distance',
  freshnessDebutant: 'Âge optimal & Débutant',
  steamEquipInteraction: 'Interaction Appui tardif × Équipement',
  jthChronoInteraction: 'Interaction J×E×H × Chrono normalisé',
  internetDivergence: 'Arbitrage caché PMU Officiel / e-PMU.fr',
  trainerIntent: 'Intention Entraîneur (Avis / Suppl. / Ch. driver)',
  recentYearShare: 'Dynamique gains année en cours',
  fieldFormRankDiff: 'Surclassement Forme+Chrono vs Cotes',
  horseResidualEdge: 'Mémoire erreur cheval (Sur/Sous-perf.)',
  consistencyScore: 'Régularité podiums vs échecs récents',
  daysSinceLastRaceEdge: 'Fraîcheur / Rentrée (jours depuis dern. course)',
  realChronoWeightEdge: 'Chrono réel PMU / Avantage Poids & Valeur',
  cordeGoingAffinity: 'Affinité Corde × Terrain (Cheval & Entraîneur)',
  podiumSecondThirdRatio: 'Profil Placé (2e/3e vs Victoires)',
};

export const DISCIPLINE_LABELS: Record<string, string> = {
  ALL: 'Toutes disciplines',
  ATTELE: 'Trot Attelé',
  MONTE: 'Trot Monté',
  PLAT: 'Galop Plat',
  OBSTACLE: 'Obstacles',
};

export const FORMAT_LABELS: Record<BetFormat, string> = {
  SIMPLE_GAGNANT: 'Simple Gagnant',
  SIMPLE_PLACE: 'Simple Placé',
  COUPLE_GAGNANT: 'Couplé Gagnant',
  COUPLE_PLACE: 'Couplé Placé',
  COUPLE_ORDRE: 'Couplé Ordre',
  DEUX_SUR_QUATRE: '2 sur 4',
  TRIO: 'Trio',
  TRIO_ORDRE: 'Trio Ordre',
  TIERCE: 'Tiercé',
  QUARTE_PLUS: 'Quarté+',
  SUPER4: 'Super 4',
  MULTI: 'Multi / Mini Multi',
  PICK5: 'Super Pick5 / Pick 5',
  QUINTE: 'Quinté+',
};

export function fmtPct(v: number, signed = false, digits = 2): string {
  const prefix = signed && v > 0 ? '+' : '';
  return `${prefix}${v.toFixed(digits)} %`;
}

export function fmtEur(v: number, signed = false): string {
  const absStr = Math.abs(v).toLocaleString('fr-FR', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  if (v < 0) return `-${absStr} €`;
  return `${signed && v > 0 ? '+' : ''}${absStr} €`;
}

export function fmtInt(v: number): string {
  return Math.round(v).toLocaleString('fr-FR');
}

export function fmtBrier(v: number): string {
  return v.toFixed(5);
}

export function fmtOdds(v: number): string {
  const rounded = Math.round(v * 100) / 100;
  return Math.abs(rounded * 10 - Math.round(rounded * 10)) < 1e-6
    ? rounded.toFixed(1)
    : rounded.toFixed(2);
}

export function fmtLastSync(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const dateStr = d.toLocaleDateString('fr-FR', {
    timeZone: 'Europe/Paris',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  const timeStr = d.toLocaleTimeString('fr-FR', {
    timeZone: 'Europe/Paris',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  return `${dateStr} à ${timeStr}`;
}

// In-memory session token ONLY (never stored in localStorage/sessionStorage)
let authToken: string | null = null;
const unauthorizedListeners = new Set<() => void>();

export type SimulationMutationEvent =
  | { type: 'SYNC_BETS'; bets: SimulationBet[]; lastResetAt?: string | null }
  | { type: 'UPSERT_BETS'; bets: SimulationBet[] }
  | { type: 'DELETE_BET'; betId: string }
  | { type: 'CLEAR_PENDING'; deletedIds?: string[] }
  | { type: 'RESET_PORTFOLIO'; resetAt: string };

const simulationListeners = new Set<(ev: SimulationMutationEvent) => void | Promise<void>>();

export function onSimulationMutation(
  listener: (ev: SimulationMutationEvent) => void | Promise<void>,
): () => void {
  simulationListeners.add(listener);
  return () => {
    simulationListeners.delete(listener);
  };
}

async function emitSimulationMutation(ev: SimulationMutationEvent): Promise<void> {
  const pending: Promise<void>[] = [];
  for (const cb of simulationListeners) {
    try {
      const res = cb(ev);
      if (res && typeof (res as Promise<void>).then === 'function') {
        pending.push(res);
      }
    } catch {
      // ignore individual listener sync error
    }
  }
  if (pending.length > 0) {
    await Promise.allSettled(pending);
  }
}

export async function notifyCloudBetsSynced(
  bets: SimulationBet[],
  lastResetAt?: string | null,
): Promise<void> {
  await emitSimulationMutation({ type: 'SYNC_BETS', bets, lastResetAt });
}

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function onAuthUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (authToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  const res = await fetch(input, { ...init, headers });
  if (
    res.status === 401 &&
    !input.startsWith('/api/auth/login') &&
    !input.startsWith('/api/auth/setup') &&
    !input.startsWith('/api/auth/status')
  ) {
    authToken = null;
    for (const cb of unauthorizedListeners) {
      cb();
    }
  }
  return res;
}

async function handleJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = `Erreur HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body?.error) msg = body.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export interface AuthStatusResponse {
  configured: boolean;
  setupRequired: boolean;
  managedByEnv: boolean;
  accountsCount: number;
}

export interface AuthSessionResponse {
  ok: boolean;
  token: string;
  expiresAt: string;
  username: string;
  usernames?: string[];
  managedByEnv?: boolean;
}

export async function fetchAuthStatus(): Promise<AuthStatusResponse> {
  return handleJson(await fetch('/api/auth/status'));
}

export async function setupAuthAccounts(
  accounts: Array<{ username: string; password: string }>,
): Promise<AuthSessionResponse> {
  const data = await handleJson<AuthSessionResponse>(
    await fetch('/api/auth/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accounts }),
    }),
  );
  if (data.token) setAuthToken(data.token);
  return data;
}

export async function loginWithCredentials(
  username: string,
  password: string,
): Promise<AuthSessionResponse> {
  const data = await handleJson<AuthSessionResponse>(
    await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    }),
  );
  if (data.token) setAuthToken(data.token);
  return data;
}

export async function logoutSession(): Promise<void> {
  try {
    if (authToken) {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    }
  } catch {
    // ignore network error on logout
  } finally {
    setAuthToken(null);
  }
}

export async function updateAuthAccounts(
  currentPassword: string,
  accounts: Array<{ username: string; password: string }>,
): Promise<AuthSessionResponse> {
  const data = await handleJson<AuthSessionResponse>(
    await apiFetch('/api/auth/update-accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword, accounts }),
    }),
  );
  if (data.token) setAuthToken(data.token);
  return data;
}

export async function fetchHealth(): Promise<{
  ready: boolean;
  booting: boolean;
  error: string | null;
  configSavedAt?: string | null;
  configUserCustomized?: boolean;
  autoValidatePreStart?: boolean;
  autoValidateLeadSeconds?: number;
  betsCount?: number;
  lastAutoBetPlacedAt?: string | null;
  lastExternalCronAt?: string | null;
}> {
  return handleJson(await fetch('/api/health'));
}

export async function fetchSummary(): Promise<TrackRecordSummary> {
  return handleJson(await apiFetch('/api/summary'));
}

export interface RacesPageResponse {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  activeTodayDate?: string;
  pastFinishedCount?: number;
  lastSyncedAt?: string | null;
  items: Array<RaceSummary & { hasDetailCached: boolean }>;
}

export async function fetchRaces(params: {
  discipline?: string;
  search?: string;
  onlyWithTickets?: boolean;
  onlySteamers?: boolean;
  onlyToday?: boolean;
  date?: string;
  page?: number;
  limit?: number;
}): Promise<RacesPageResponse> {
  const qs = new URLSearchParams();
  if (params.discipline) qs.set('discipline', params.discipline);
  if (params.search) qs.set('search', params.search);
  if (params.onlyWithTickets) qs.set('onlyWithTickets', 'true');
  if (params.onlySteamers) qs.set('onlySteamers', 'true');
  if (params.onlyToday) qs.set('onlyToday', 'true');
  if (params.date) qs.set('date', params.date);
  if (params.page) qs.set('page', String(params.page));
  if (params.limit) qs.set('limit', String(params.limit));
  return handleJson(await apiFetch(`/api/races?${qs.toString()}`));
}

export async function syncPmuLive(): Promise<{
  ok: boolean;
  syncStats: {
    addedRaces: number;
    updatedRaces: number;
    newPastFinishes: number;
    newlyFinishedToday: number;
    syncedDates: string[];
    syncedAt: string;
  } | null;
  summary: TrackRecordSummary;
}> {
  return handleJson(await apiFetch('/api/pmu/sync', { method: 'POST' }));
}

export async function fetchRaceDetail(raceId: number, live = true): Promise<RaceDetail> {
  return handleJson(await apiFetch(`/api/races/${raceId}${live ? '' : '?live=0'}`));
}

export async function saveEngineConfig(
  config: EngineConfig,
): Promise<{
  ok: boolean;
  config: EngineConfig;
  configSavedAt?: string | null;
  configUserCustomized?: boolean;
  summary?: TrackRecordSummary | null;
}> {
  return handleJson(
    await apiFetch('/api/engine/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config }),
    }),
  );
}

export async function recalibrateEngine(
  config: EngineConfig,
  note?: string,
): Promise<TrackRecordSummary> {
  return handleJson(
    await apiFetch('/api/engine/recalibrate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config, note }),
    }),
  );
}

export async function autoOptimizeEngine(
  config?: EngineConfig,
): Promise<{
  ok: boolean;
  summary: TrackRecordSummary;
  optimization: WalkForwardOptimizationResult;
}> {
  return handleJson(
    await apiFetch('/api/engine/auto-optimize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config ? { config } : {}),
    }),
  );
}

export async function resetEngine(): Promise<TrackRecordSummary> {
  return handleJson(await apiFetch('/api/engine/reset', { method: 'POST' }));
}

export async function compareWalkForwardStrategies(
  config?: EngineConfig,
): Promise<StrategyComparisonResponse> {
  return handleJson(
    await apiFetch('/api/engine/compare-strategies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config ? { config } : {}),
    }),
  );
}

export async function fetchPreStartTruthArchive(): Promise<PreStartTruthSummaryResponse> {
  return handleJson(await apiFetch('/api/prestart-truth'));
}

export async function downloadPreStartTruthArchive(format: 'json' | 'csv' = 'json'): Promise<void> {
  const res = await apiFetch(`/api/prestart-truth/export?format=${format}`);
  if (!res.ok) {
    throw new Error(`Erreur export archive pré-départ (${res.status})`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download =
    format === 'csv'
      ? 'prob-qg-prestart-truth-archive.csv'
      : 'prob-qg-prestart-truth-archive.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function importPreStartTruthArchive(payload: unknown): Promise<{
  ok: boolean;
  importedCount: number;
  summary: PreStartTruthSummaryResponse;
}> {
  return handleJson(
    await apiFetch('/api/prestart-truth/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  );
}

export interface SimulationBetsResponse {
  bets: SimulationBet[];
  deletedBetIds?: string[];
  lastResetAt?: string | null;
  wallet: SimulationWallet;
  equityCurve: SimulationEquityPoint[];
  stats: {
    count: number;
    settledCount: number;
    wonCount: number;
    hitRatePct: number;
    totalStake: number;
    totalReturn: number;
    netProfit: number;
    roiPct: number;
  };
  autoBetting?: {
    enabled: boolean;
    leadSeconds: number;
    lastCheckedAt: string | null;
    lastAutoPlacedAt: string | null;
    lastExternalCronAt?: string | null;
    cronConfigured?: boolean;
    cronManagedByEnv?: boolean;
    cronPathWithSecret?: string;
    autoPlacedTodayCount: number;
    maxDailyAutoStakeEur?: number;
    todayTotalStake?: number;
    dailyLimitReached?: boolean;
    autoLossLimitPct?: number;
    lossLimitLocked?: boolean;
    lossLimitBaselineBankroll?: number;
    lossLimitTriggerFloorEur?: number | null;
    lossLimitCurrentLossEur?: number;
    lossLimitTriggeredAt?: string | null;
    lossLimitResetAt?: string | null;
    notifyNtfyEnabled?: boolean;
    notifyNtfyTopic?: string;
    webPushSubscriptionCount?: number;
    telegramEnabled?: boolean;
    telegramConfigured?: boolean;
    telegramHasToken?: boolean;
    telegramBotTokenMasked?: string;
    telegramChatId?: string;
    lastNotifiedAt?: string | null;
    lastPreStartEvent?: {
      at: string;
      raceKey: string;
      hippodrome: string;
      status: 'PLACED' | 'NO_TICKETS' | 'LOSS_LIMIT' | 'DAILY_CAP' | 'BUDGET_OR_DUP';
      detail: string;
    } | null;
  };
}

export async function fetchSimulationBets(emitSync = true): Promise<SimulationBetsResponse> {
  const data = await handleJson<SimulationBetsResponse>(await apiFetch('/api/simulation/bets'));
  if (Array.isArray(data.deletedBetIds) && data.deletedBetIds.length > 0) {
    recordLocalDeletedBetIds(data.deletedBetIds);
  }
  if (data.lastResetAt) {
    saveLocalSimResetAt(data.lastResetAt);
  }
  if (emitSync) {
    void emitSimulationMutation({ type: 'SYNC_BETS', bets: data.bets, lastResetAt: data.lastResetAt });
  }
  return data;
}

export async function restoreSimulationBets(
  bets: SimulationBet[],
  lastResetAt?: string | null,
): Promise<SimulationBetsResponse & { restored: boolean }> {
  const deleted = loadLocalDeletedBetIds();
  const filtered = bets.filter((b) => b && typeof b.id === 'string' && !deleted.has(b.id));
  const res = await handleJson<SimulationBetsResponse & { restored: boolean }>(
    await apiFetch('/api/simulation/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bets: filtered,
        ...(lastResetAt ? { lastResetAt } : {}),
      }),
    }),
  );
  if (Array.isArray(res.deletedBetIds) && res.deletedBetIds.length > 0) {
    recordLocalDeletedBetIds(res.deletedBetIds);
  }
  return res;
}

export async function placeSimulationBet(payload: {
  raceId: number;
  betFormat: BetFormat;
  selection: number[];
  stake: number;
}): Promise<SimulationBet> {
  const bet = await handleJson<SimulationBet>(
    await apiFetch('/api/simulation/bets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  );
  emitSimulationMutation({ type: 'UPSERT_BETS', bets: [bet] });
  return bet;
}

export async function placeRecommendedBetsForRace(
  raceId: number,
): Promise<{ placedCount: number; totalStakePlaced: number; bets?: SimulationBet[] }> {
  const res = await handleJson<{ placedCount: number; totalStakePlaced: number; bets?: SimulationBet[] }>(
    await apiFetch('/api/simulation/place-recommended', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raceId }),
    }),
  );
  if (res.bets && res.bets.length > 0) {
    emitSimulationMutation({ type: 'UPSERT_BETS', bets: res.bets });
  }
  return res;
}

export async function placeAllRecommendedBets(filters?: {
  discipline?: string;
  search?: string;
  onlyWithTickets?: boolean;
  onlySteamers?: boolean;
  onlyToday?: boolean;
}): Promise<{
  placedCount: number;
  skippedForBalanceCount: number;
  skippedTooCloseCount?: number;
  totalStakePlaced: number;
  bets?: SimulationBet[];
}> {
  const res = await handleJson<{
    placedCount: number;
    skippedForBalanceCount: number;
    skippedTooCloseCount?: number;
    totalStakePlaced: number;
    bets?: SimulationBet[];
  }>(
    await apiFetch('/api/simulation/place-all-recommended', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(filters || {}),
    }),
  );
  if (res.bets && res.bets.length > 0) {
    emitSimulationMutation({ type: 'UPSERT_BETS', bets: res.bets });
  }
  return res;
}

export async function resetSimulationPortfolio(
  resetAt?: string,
): Promise<SimulationBetsResponse & { ok: boolean }> {
  const reqResetAt = resetAt || new Date().toISOString();
  const res = await handleJson<SimulationBetsResponse & { ok: boolean }>(
    await apiFetch('/api/simulation/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resetAt: reqResetAt }),
    }),
  );
  const effectiveResetAt = res.lastResetAt || reqResetAt;
  clearLocalSimulationBets(effectiveResetAt);
  await emitSimulationMutation({ type: 'RESET_PORTFOLIO', resetAt: effectiveResetAt });
  return res;
}

export async function resetSimulationLossLimit(): Promise<SimulationBetsResponse & { ok: boolean }> {
  return handleJson<SimulationBetsResponse & { ok: boolean }>(
    await apiFetch('/api/simulation/reset-loss-limit', { method: 'POST' }),
  );
}

export async function sendTestPhoneNotification(
  topic?: string,
): Promise<{ ok: boolean; topic: string; message: string }> {
  return handleJson(
    await apiFetch('/api/notifications/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(topic !== undefined ? { topic } : {}),
    }),
  );
}

export async function rotateCronSecret(): Promise<{ ok: boolean; cronPathWithSecret: string }> {
  return handleJson(await apiFetch('/api/cron/rotate', { method: 'POST' }));
}

export async function runCronTickNow(): Promise<{
  ok: boolean;
  checkedAt: string | null;
  lastSyncedAt: string | null;
  simulation: SimulationBetsResponse;
}> {
  return handleJson(await apiFetch('/api/cron/run-now', { method: 'POST' }));
}

export async function fetchWebPushPublicKey(): Promise<{
  publicKey: string;
  subscriptionCount: number;
}> {
  return handleJson(await apiFetch('/api/push/public-key'));
}

export async function subscribeWebPush(
  subscription: PushSubscriptionJSON,
  deviceLabel?: string,
): Promise<{ ok: boolean; subscriptionCount: number }> {
  return handleJson(
    await apiFetch('/api/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription, deviceLabel }),
    }),
  );
}

export async function unsubscribeWebPush(
  endpoint?: string,
  all = false,
): Promise<{ ok: boolean; subscriptionCount: number }> {
  return handleJson(
    await apiFetch('/api/push/unsubscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint, all }),
    }),
  );
}

export async function sendTestWebPush(): Promise<{
  ok: boolean;
  sentCount: number;
  subscriptionCount: number;
}> {
  return handleJson(
    await apiFetch('/api/push/test', {
      method: 'POST',
    }),
  );
}

export async function saveTelegramConfig(payload: {
  enabled: boolean;
  botToken?: string;
  chatId: string;
}): Promise<{
  ok: boolean;
  telegramEnabled: boolean;
  telegramConfigured: boolean;
  telegramHasToken: boolean;
  telegramBotTokenMasked: string;
  telegramChatId: string;
}> {
  return handleJson(
    await apiFetch('/api/telegram/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  );
}

export async function detectTelegramChatId(botToken?: string): Promise<{
  ok: boolean;
  chatId: string;
  chatLabel: string;
  telegramEnabled: boolean;
  telegramConfigured: boolean;
  telegramHasToken: boolean;
  telegramBotTokenMasked: string;
}> {
  return handleJson(
    await apiFetch('/api/telegram/detect-chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(botToken ? { botToken } : {}),
    }),
  );
}

export async function sendTestTelegramNotification(payload?: {
  botToken?: string;
  chatId?: string;
  activateIfValid?: boolean;
}): Promise<{
  ok: boolean;
  message: string;
  telegramEnabled?: boolean;
  telegramConfigured?: boolean;
  telegramHasToken?: boolean;
  telegramBotTokenMasked?: string;
  telegramChatId?: string;
}> {
  return handleJson(
    await apiFetch('/api/telegram/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload ?? {}),
    }),
  );
}

export async function clearPendingSimulationBets(
  pendingIds: string[] = [],
): Promise<{ ok: boolean; deletedCount: number }> {
  if (pendingIds.length > 0) {
    recordLocalDeletedBetIds(pendingIds);
  }
  const res = await handleJson<{ ok: boolean; deletedCount: number }>(
    await apiFetch('/api/simulation/bets/pending', { method: 'DELETE' }),
  );
  await emitSimulationMutation({ type: 'CLEAR_PENDING', deletedIds: pendingIds });
  return res;
}

export async function deleteSimulationBet(id: string): Promise<void> {
  if (id !== 'all' && id !== 'pending') {
    recordLocalDeletedBetIds([id]);
  }
  await handleJson(await apiFetch(`/api/simulation/bets/${id}`, { method: 'DELETE' }));
  await emitSimulationMutation({ type: 'DELETE_BET', betId: id });
}

export async function downloadAuditCsv(): Promise<void> {
  const res = await apiFetch('/api/audit/export.csv');
  if (!res.ok) {
    throw new Error(`Erreur export CSV (${res.status})`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'prob-qg-audit-walkforward.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export interface MultiScenariosResponse {
  date: string;
  lastSyncedAt?: string | null;
  config: EngineConfig;
  plan?: DailyProPlan;
  bundles?: RaceMultiScenarioBundle[];
  bundle?: RaceMultiScenarioBundle;
}

export async function fetchMultiScenarios(params?: {
  date?: string;
  discipline?: string;
  search?: string;
  raceId?: number;
}): Promise<MultiScenariosResponse> {
  const qs = new URLSearchParams();
  if (params?.date) qs.set('date', params.date);
  if (params?.discipline) qs.set('discipline', params.discipline);
  if (params?.search) qs.set('search', params.search);
  if (params?.raceId) qs.set('raceId', String(params.raceId));
  const query = qs.toString();
  return handleJson(await apiFetch(`/api/multi-scenarios${query ? `?${query}` : ''}`));
}

export async function computeCustomDutching(payload: {
  raceId: number;
  runnerNums: number[];
  market: 'GAGNANT' | 'PLACE';
  mode: 'EQUAL_RETURN' | 'MULTI_KELLY';
  budget: number;
}): Promise<CustomDutchingResult> {
  return handleJson(
    await apiFetch('/api/multi-scenarios/dutching', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  );
}

export async function placeScenarioInSimulation(payload: {
  items: Array<{
    raceId: number;
    legs: Array<{ format: BetFormat; selection: number[]; stake: number }>;
  }>;
  scaleToWallet?: boolean;
}): Promise<{
  placedCount: number;
  skippedCount: number;
  totalStakePlaced: number;
  bets: SimulationBet[];
}> {
  const res = await handleJson<{
    placedCount: number;
    skippedCount: number;
    totalStakePlaced: number;
    bets: SimulationBet[];
  }>(
    await apiFetch('/api/simulation/place-scenario', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  );
  if (res.bets && res.bets.length > 0) {
    emitSimulationMutation({ type: 'UPSERT_BETS', bets: res.bets });
  }
  return res;
}

const ENGINE_CONFIG_STORAGE_KEY = 'turfprob_engine_config_v1';
const SIM_BETS_STORAGE_KEY = 'turfprob_sim_bets_v1';
const SIM_RESET_AT_STORAGE_KEY = 'turfprob_sim_reset_at_v1';
const SIM_DELETED_IDS_STORAGE_KEY = 'turfprob_deleted_bet_ids_v1';

export function loadLocalDeletedBetIds(): Set<string> {
  try {
    const raw = localStorage.getItem(SIM_DELETED_IDS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === 'string' && id.length > 0));
  } catch {
    return new Set();
  }
}

export function recordLocalDeletedBetIds(ids: string[]): void {
  if (!Array.isArray(ids) || ids.length === 0) return;
  try {
    const existing = loadLocalDeletedBetIds();
    let changed = false;
    for (const id of ids) {
      if (typeof id === 'string' && id.length > 0 && !existing.has(id)) {
        existing.add(id);
        changed = true;
      }
    }
    if (!changed) return;
    localStorage.setItem(
      SIM_DELETED_IDS_STORAGE_KEY,
      JSON.stringify(Array.from(existing).slice(-2000)),
    );
  } catch {
    // ignore storage quota errors
  }
}

export function saveLocalEngineConfig(
  config: EngineConfig,
  savedAt = new Date().toISOString(),
  userCustomized = true,
): string {
  try {
    localStorage.setItem(
      ENGINE_CONFIG_STORAGE_KEY,
      JSON.stringify({ config, savedAt, userCustomized }),
    );
  } catch {
    // ignore storage quota errors
  }
  return savedAt;
}

export function loadLocalEngineConfig(): {
  config: EngineConfig;
  savedAt: string;
  userCustomized: boolean;
} | null {
  try {
    const raw = localStorage.getItem(ENGINE_CONFIG_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      config?: EngineConfig;
      savedAt?: string;
      userCustomized?: boolean;
    };
    if (parsed?.config && typeof parsed.config === 'object') {
      return {
        config: parsed.config,
        savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : '',
        userCustomized: parsed.userCustomized !== false,
      };
    }
  } catch {
    // ignore
  }
  return null;
}

export function saveLocalSimResetAt(resetAtIso?: string | null): string | null {
  if (!resetAtIso) return loadLocalSimResetAt();
  const nextMs = Date.parse(resetAtIso);
  if (!Number.isFinite(nextMs) || nextMs <= 0) return loadLocalSimResetAt();
  const normalized = new Date(nextMs).toISOString();
  try {
    const prev = loadLocalSimResetAt();
    const prevMs = prev ? Date.parse(prev) : 0;
    if (!prev || !Number.isFinite(prevMs) || nextMs > prevMs) {
      localStorage.setItem(SIM_RESET_AT_STORAGE_KEY, normalized);
      return normalized;
    }
    return prev;
  } catch {
    return normalized;
  }
}

export function loadLocalSimResetAt(): string | null {
  try {
    const raw = localStorage.getItem(SIM_RESET_AT_STORAGE_KEY);
    if (!raw) return null;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
  } catch {
    return null;
  }
}

function filterPostResetBets(bets: SimulationBet[]): SimulationBet[] {
  const deleted = loadLocalDeletedBetIds();
  const resetIso = loadLocalSimResetAt();
  const resetMs = resetIso ? Date.parse(resetIso) : 0;
  return bets.filter((b) => {
    if (!b || typeof b.id !== 'string' || deleted.has(b.id)) return false;
    if (Number.isFinite(resetMs) && resetMs > 0) {
      return typeof b.createdAt === 'string' && Date.parse(b.createdAt) > resetMs;
    }
    return true;
  });
}

export function saveLocalSimulationBets(bets: SimulationBet[], resetAtIso?: string | null): void {
  if (resetAtIso) {
    saveLocalSimResetAt(resetAtIso);
  }
  try {
    const filtered = filterPostResetBets(bets);
    localStorage.setItem(SIM_BETS_STORAGE_KEY, JSON.stringify(filtered));
  } catch {
    // ignore storage quota errors
  }
}

export function appendLocalSimulationBet(bet: SimulationBet): void {
  const existing = loadLocalSimulationBets();
  const deduped = [bet, ...existing.filter((b) => b.id !== bet.id)];
  saveLocalSimulationBets(deduped);
}

export function appendLocalSimulationBets(bets: SimulationBet[]): void {
  if (bets.length === 0) return;
  const existing = loadLocalSimulationBets();
  const newIds = new Set(bets.map((b) => b.id));
  const deduped = [...bets, ...existing.filter((b) => !newIds.has(b.id))];
  saveLocalSimulationBets(deduped);
}

export function loadLocalSimulationBets(): SimulationBet[] {
  try {
    const raw = localStorage.getItem(SIM_BETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? filterPostResetBets(parsed as SimulationBet[]) : [];
  } catch {
    return [];
  }
}

export function clearLocalSimulationBets(resetAtIso?: string | null): void {
  if (resetAtIso) {
    saveLocalSimResetAt(resetAtIso);
  }
  try {
    localStorage.removeItem(SIM_BETS_STORAGE_KEY);
  } catch {
    // ignore
  }
}
