import type {
  BetFormat,
  CustomDutchingResult,
  DailyProPlan,
  EngineConfig,
  RaceDetail,
  RaceMultiScenarioBundle,
  RaceProfileLabel,
  RaceReadabilityLabel,
  RaceSummary,
  SimulationBet,
  SimulationEquityPoint,
  SimulationWallet,
  TacticalRole,
  TrackRecordSummary,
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

export async function fetchHealth(): Promise<{ ready: boolean; booting: boolean; error: string | null }> {
  return handleJson(await fetch('/api/health'));
}

export async function fetchSummary(): Promise<TrackRecordSummary> {
  return handleJson(await fetch('/api/summary'));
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
  return handleJson(await fetch(`/api/races?${qs.toString()}`));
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
  return handleJson(await fetch('/api/pmu/sync', { method: 'POST' }));
}

export async function fetchRaceDetail(raceId: number, live = true): Promise<RaceDetail> {
  return handleJson(await fetch(`/api/races/${raceId}${live ? '' : '?live=0'}`));
}

export async function saveEngineConfig(
  config: EngineConfig,
): Promise<{
  ok: boolean;
  config: EngineConfig;
  configSavedAt?: string | null;
  configUserCustomized?: boolean;
}> {
  return handleJson(
    await fetch('/api/engine/config', {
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
    await fetch('/api/engine/recalibrate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config, note }),
    }),
  );
}

export async function resetEngine(): Promise<TrackRecordSummary> {
  return handleJson(await fetch('/api/engine/reset', { method: 'POST' }));
}

export interface SimulationBetsResponse {
  bets: SimulationBet[];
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
}

export async function fetchSimulationBets(): Promise<SimulationBetsResponse> {
  return handleJson(await fetch('/api/simulation/bets'));
}

export async function restoreSimulationBets(
  bets: SimulationBet[],
): Promise<SimulationBetsResponse & { restored: boolean }> {
  return handleJson(
    await fetch('/api/simulation/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bets }),
    }),
  );
}

export async function placeSimulationBet(payload: {
  raceId: number;
  betFormat: BetFormat;
  selection: number[];
  stake: number;
}): Promise<SimulationBet> {
  return handleJson(
    await fetch('/api/simulation/bets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  );
}

export async function placeRecommendedBetsForRace(
  raceId: number,
): Promise<{ placedCount: number; totalStakePlaced: number; bets?: SimulationBet[] }> {
  return handleJson(
    await fetch('/api/simulation/place-recommended', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raceId }),
    }),
  );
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
  return handleJson(
    await fetch('/api/simulation/place-all-recommended', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(filters || {}),
    }),
  );
}

export async function resetSimulationPortfolio(): Promise<{ ok: boolean }> {
  return handleJson(await fetch('/api/simulation/reset', { method: 'POST' }));
}

export async function clearPendingSimulationBets(): Promise<{ ok: boolean; deletedCount: number }> {
  return handleJson(await fetch('/api/simulation/bets/pending', { method: 'DELETE' }));
}

export async function deleteSimulationBet(id: string): Promise<void> {
  await handleJson(await fetch(`/api/simulation/bets/${id}`, { method: 'DELETE' }));
}

export async function fetchSchemaSql(): Promise<{ v1: string; v2: string }> {
  return handleJson(await fetch('/api/schema-sql'));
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
  return handleJson(await fetch(`/api/multi-scenarios${query ? `?${query}` : ''}`));
}

export async function computeCustomDutching(payload: {
  raceId: number;
  runnerNums: number[];
  market: 'GAGNANT' | 'PLACE';
  mode: 'EQUAL_RETURN' | 'MULTI_KELLY';
  budget: number;
}): Promise<CustomDutchingResult> {
  return handleJson(
    await fetch('/api/multi-scenarios/dutching', {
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
  return handleJson(
    await fetch('/api/simulation/place-scenario', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  );
}

const ENGINE_CONFIG_STORAGE_KEY = 'turfprob_engine_config_v1';
const SIM_BETS_STORAGE_KEY = 'turfprob_sim_bets_v1';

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

export function saveLocalSimulationBets(bets: SimulationBet[]): void {
  try {
    localStorage.setItem(SIM_BETS_STORAGE_KEY, JSON.stringify(bets));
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
    return Array.isArray(parsed) ? (parsed as SimulationBet[]) : [];
  } catch {
    return [];
  }
}

export function clearLocalSimulationBets(): void {
  try {
    localStorage.removeItem(SIM_BETS_STORAGE_KEY);
  } catch {
    // ignore
  }
}
