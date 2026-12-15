import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import type {
  BetFormat,
  CalibrationLogEntry,
  Discipline,
  EngineConfig,
  PmuPool,
  RaceDetail,
  SimulationBet,
  SimulationEquityPoint,
  SimulationWallet,
} from './src/types/turf.ts';
import { loadHistoricalDataset, type LoadedDataset } from './server/engine/csvLoader.ts';
import {
  getParisTodayDate,
  getPmuPool,
  mergeCachedPmuRacesIntoDataset,
  recomputeDatasetMeta,
  setPmuPool,
  syncLiveOddsForRace,
  syncLiveOddsForTodayOpenRaces,
  syncPmuWithDataset,
  type PmuSyncResult,
} from './server/engine/pmuSync.ts';
import {
  ALL_FORMATS,
  computeFractionalKellyStake,
} from './server/engine/exoticsKelly.ts';
import {
  ALL_PMU_FORMATS,
  estimateSelectionMetrics,
  getRaceBettingStatus,
  PMU_RULES,
  settlePmuBet,
  validatePmuBet,
} from './src/lib/pmuRules.ts';
import { SUPABASE_SCHEMA_V2_SQL } from './server/engine/sqlSchemaV2.ts';
import {
  DEFAULT_ENGINE_CONFIG,
  runWalkForwardEngine,
  type WalkForwardEngineResult,
} from './server/engine/walkForward.ts';
import {
  buildDailyProPlan,
  buildRaceScenarioBundle,
  computeCustomDutchingPlan,
} from './server/engine/scenarioOptimizer.ts';
import {
  checkAuthRateLimit,
  clearAuthFailures,
  createSessionToken,
  getAuthStatus,
  recordAuthFailure,
  revokeSessionToken,
  setupInitialTwoAccounts,
  updateClaimedTwoAccounts,
  verifyCredentials,
  verifySessionToken,
} from './server/auth.ts';

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = path.resolve(process.cwd(), 'data');
const SIM_BETS_PATH = path.join(DATA_DIR, 'simulation-bets.json');
const ENGINE_CONFIG_PATH = path.join(DATA_DIR, 'engine-config.json');

let dataset: LoadedDataset | null = null;
let engineResult: WalkForwardEngineResult | null = null;
let isBooting = true;
let bootError: string | null = null;
let currentConfig: EngineConfig = { ...DEFAULT_ENGINE_CONFIG, pmuPool: 'OFFLINE' };
let configPersisted = false;
let configUserCustomized = false;
let configSavedAt: string | null = null;
let simulationBets: SimulationBet[] = [];
let lastSimResetAt: string | null = null;
let autoTriggeredRaceKeys = new Set<string>();
let notifiedRaceKeys = new Set<string>();
let lastAutoBetCheckedAt: string | null = null;
let lastAutoBetPlacedAt: string | null = null;
let lastNotifiedAt: string | null = null;
let lossLimitLocked = false;
let lossLimitBaselineBankroll: number | null = null;
let lossLimitTriggeredAt: string | null = null;
let lossLimitResetAt: string | null = null;
let isAutoBetTickRunning = false;
let isNotifyTickRunning = false;
let lastSyncedAt: string | null = null;
let lastCalibratedParisDate = '';
let activeSyncPromise: Promise<PmuSyncResult | null> | null = null;
let activeLiveOddsPromise: Promise<void> | null = null;
let pendingTrackRecordRecalibration = false;
const lastRaceLiveFetchMs = new Map<number, number>();

function sanitizeNtfyTopic(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return /^[a-zA-Z0-9_-]{6,64}$/.test(trimmed) ? trimmed : '';
}

function isConfigDifferentFromDefault(cfg: EngineConfig): boolean {
  return (
    Math.abs(cfg.l2Lambda - DEFAULT_ENGINE_CONFIG.l2Lambda) > 1e-6 ||
    Math.abs(cfg.learningRate - DEFAULT_ENGINE_CONFIG.learningRate) > 1e-6 ||
    cfg.calibrationMode !== DEFAULT_ENGINE_CONFIG.calibrationMode ||
    Math.abs(cfg.kellyFraction - DEFAULT_ENGINE_CONFIG.kellyFraction) > 1e-6 ||
    Math.abs(cfg.minEvWin - DEFAULT_ENGINE_CONFIG.minEvWin) > 1e-6 ||
    Math.abs(cfg.minEvPlace - DEFAULT_ENGINE_CONFIG.minEvPlace) > 1e-6 ||
    Math.abs(cfg.minEvExotic - DEFAULT_ENGINE_CONFIG.minEvExotic) > 1e-6 ||
    Math.abs(cfg.maxStakePct - DEFAULT_ENGINE_CONFIG.maxStakePct) > 1e-6 ||
    Math.abs(cfg.bankroll - DEFAULT_ENGINE_CONFIG.bankroll) > 1e-6 ||
    Math.abs((cfg.recommendationOpenness ?? DEFAULT_ENGINE_CONFIG.recommendationOpenness!) - DEFAULT_ENGINE_CONFIG.recommendationOpenness!) > 1e-6 ||
    Math.abs((cfg.minBetWinProb ?? DEFAULT_ENGINE_CONFIG.minBetWinProb!) - DEFAULT_ENGINE_CONFIG.minBetWinProb!) > 1e-6 ||
    (cfg.multiBetMode ?? DEFAULT_ENGINE_CONFIG.multiBetMode) !== DEFAULT_ENGINE_CONFIG.multiBetMode ||
    (cfg.dutchingMaxRunners ?? DEFAULT_ENGINE_CONFIG.dutchingMaxRunners) !== DEFAULT_ENGINE_CONFIG.dutchingMaxRunners ||
    (cfg.champReduitMaxAssoc ?? DEFAULT_ENGINE_CONFIG.champReduitMaxAssoc) !== DEFAULT_ENGINE_CONFIG.champReduitMaxAssoc ||
    Math.abs((cfg.minScenarioHitProb ?? DEFAULT_ENGINE_CONFIG.minScenarioHitProb!) - DEFAULT_ENGINE_CONFIG.minScenarioHitProb!) > 1e-6 ||
    Math.abs((cfg.dailyBudgetPct ?? DEFAULT_ENGINE_CONFIG.dailyBudgetPct!) - DEFAULT_ENGINE_CONFIG.dailyBudgetPct!) > 1e-6 ||
    Math.abs((cfg.dailyStopLossPct ?? DEFAULT_ENGINE_CONFIG.dailyStopLossPct!) - DEFAULT_ENGINE_CONFIG.dailyStopLossPct!) > 1e-6 ||
    (cfg.preferFlexi ?? DEFAULT_ENGINE_CONFIG.preferFlexi) !== DEFAULT_ENGINE_CONFIG.preferFlexi ||
    (cfg.autoValidatePreStart ?? DEFAULT_ENGINE_CONFIG.autoValidatePreStart) !== DEFAULT_ENGINE_CONFIG.autoValidatePreStart ||
    (cfg.autoValidateLeadSeconds ?? DEFAULT_ENGINE_CONFIG.autoValidateLeadSeconds) !== DEFAULT_ENGINE_CONFIG.autoValidateLeadSeconds ||
    Math.abs((cfg.maxDailyAutoStakeEur ?? DEFAULT_ENGINE_CONFIG.maxDailyAutoStakeEur!) - DEFAULT_ENGINE_CONFIG.maxDailyAutoStakeEur!) > 1e-6 ||
    Math.abs((cfg.autoLossLimitPct ?? DEFAULT_ENGINE_CONFIG.autoLossLimitPct!) - DEFAULT_ENGINE_CONFIG.autoLossLimitPct!) > 1e-6 ||
    (cfg.notifyNtfyEnabled ?? false) !== (DEFAULT_ENGINE_CONFIG.notifyNtfyEnabled ?? false) ||
    (cfg.notifyNtfyTopic ?? '') !== (DEFAULT_ENGINE_CONFIG.notifyNtfyTopic ?? '') ||
    cfg.enabledFormats.length !== DEFAULT_ENGINE_CONFIG.enabledFormats.length ||
    cfg.enabledFormats.some((f) => !DEFAULT_ENGINE_CONFIG.enabledFormats.includes(f))
  );
}

function normalizeBetSelectionKey(format: BetFormat, selection: number[]): string {
  const ordered = PMU_RULES[format]?.ordered ?? false;
  const arr = ordered ? [...selection] : [...selection].sort((a, b) => a - b);
  return `${format}:${arr.join('-')}`;
}

function isSameRaceIdentity(
  a: { raceId?: number; raceKey?: string; raceDate?: string },
  b: { raceId?: number; raceKey?: string; raceDate?: string },
): boolean {
  const ka = typeof a.raceKey === 'string' ? a.raceKey.trim().toUpperCase() : '';
  const kb = typeof b.raceKey === 'string' ? b.raceKey.trim().toUpperCase() : '';
  if (ka && kb) return ka === kb;
  return Boolean(a.raceId && b.raceId && a.raceId === b.raceId && (!a.raceDate || !b.raceDate || a.raceDate === b.raceDate));
}

function isSameSimulationBet(
  bet: Pick<SimulationBet, 'raceId' | 'raceKey' | 'raceDate' | 'betFormat' | 'selection'>,
  race: { raceId: number; raceKey: string; raceDate?: string },
  format: BetFormat,
  selection: number[],
): boolean {
  if (!isSameRaceIdentity(bet, race)) return false;
  return normalizeBetSelectionKey(bet.betFormat, bet.selection) === normalizeBetSelectionKey(format, selection);
}

function hasDuplicateSimulationBet(
  existingBets: SimulationBet[],
  race: { raceId: number; raceKey: string; raceDate?: string },
  format: BetFormat,
  selection: number[],
): boolean {
  return existingBets.some((b) => isSameSimulationBet(b, race, format, selection));
}

function deduplicateSimulationBets(bets: SimulationBet[]): SimulationBet[] {
  const seenIds = new Set<string>();
  const kept: SimulationBet[] = [];
  for (const b of bets) {
    if (!b || typeof b.id !== 'string' || seenIds.has(b.id)) continue;
    if (kept.some((k) => isSameSimulationBet(k, { raceId: b.raceId, raceKey: b.raceKey, raceDate: b.raceDate }, b.betFormat, b.selection))) {
      continue;
    }
    seenIds.add(b.id);
    kept.push(b);
  }
  return kept;
}

function loadPersistedBets(): SimulationBet[] {
  try {
    if (fs.existsSync(SIM_BETS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(SIM_BETS_PATH, 'utf8'));
      if (Array.isArray(parsed)) return deduplicateSimulationBets(parsed);
      if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { bets?: unknown }).bets)) {
        const wrapper = parsed as {
          bets: SimulationBet[];
          lastResetAt?: string | null;
          autoTriggeredRaceKeys?: unknown;
          notifiedRaceKeys?: unknown;
          lastNotifiedAt?: unknown;
          lossLimitLocked?: unknown;
          lossLimitBaselineBankroll?: unknown;
          lossLimitTriggeredAt?: unknown;
          lossLimitResetAt?: unknown;
        };
        lastSimResetAt = typeof wrapper.lastResetAt === 'string' ? wrapper.lastResetAt : null;
        if (Array.isArray(wrapper.autoTriggeredRaceKeys)) {
          autoTriggeredRaceKeys = new Set(
            wrapper.autoTriggeredRaceKeys.filter((k): k is string => typeof k === 'string' && k.length > 0),
          );
        }
        if (Array.isArray(wrapper.notifiedRaceKeys)) {
          notifiedRaceKeys = new Set(
            wrapper.notifiedRaceKeys.filter((k): k is string => typeof k === 'string' && k.length > 0),
          );
        }
        lastNotifiedAt = typeof wrapper.lastNotifiedAt === 'string' ? wrapper.lastNotifiedAt : null;
        lossLimitLocked = wrapper.lossLimitLocked === true;
        lossLimitBaselineBankroll =
          typeof wrapper.lossLimitBaselineBankroll === 'number' && Number.isFinite(wrapper.lossLimitBaselineBankroll)
            ? wrapper.lossLimitBaselineBankroll
            : null;
        lossLimitTriggeredAt = typeof wrapper.lossLimitTriggeredAt === 'string' ? wrapper.lossLimitTriggeredAt : null;
        lossLimitResetAt = typeof wrapper.lossLimitResetAt === 'string' ? wrapper.lossLimitResetAt : null;
        return deduplicateSimulationBets(wrapper.bets);
      }
    }
  } catch {
    // ignore corrupted file
  }
  return [];
}

function savePersistedBets(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(
      SIM_BETS_PATH,
      JSON.stringify(
        {
          bets: simulationBets,
          lastResetAt: lastSimResetAt,
          autoTriggeredRaceKeys: Array.from(autoTriggeredRaceKeys).slice(-400),
          notifiedRaceKeys: Array.from(notifiedRaceKeys).slice(-400),
          lastNotifiedAt,
          lossLimitLocked,
          lossLimitBaselineBankroll,
          lossLimitTriggeredAt,
          lossLimitResetAt,
        },
        null,
        2,
      ),
      'utf8',
    );
  } catch (err) {
    console.error('Failed to persist simulation bets:', err);
  }
}

function loadPersistedEngineConfig(): EngineConfig {
  try {
    if (fs.existsSync(ENGINE_CONFIG_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(ENGINE_CONFIG_PATH, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        const wrapper = parsed as {
          config?: Partial<EngineConfig>;
          savedAt?: string;
          userCustomized?: boolean;
        };
        const rawCfg =
          wrapper.config && typeof wrapper.config === 'object'
            ? wrapper.config
            : (parsed as Partial<EngineConfig>);
        const sanitized = sanitizeConfig(rawCfg);
        configPersisted = true;
        configSavedAt =
          typeof wrapper.savedAt === 'string'
            ? wrapper.savedAt
            : fs.statSync(ENGINE_CONFIG_PATH).mtime.toISOString();
        configUserCustomized =
          typeof wrapper.userCustomized === 'boolean'
            ? wrapper.userCustomized
            : isConfigDifferentFromDefault(sanitized);
        return sanitized;
      }
    }
  } catch {
    // ignore corrupted config file
  }
  configPersisted = false;
  configUserCustomized = false;
  configSavedAt = null;
  return { ...DEFAULT_ENGINE_CONFIG, pmuPool: 'OFFLINE' };
}

function savePersistedEngineConfig(cfg: EngineConfig, userCustomized = true): void {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    configPersisted = true;
    configUserCustomized = userCustomized;
    configSavedAt = new Date().toISOString();
    fs.writeFileSync(
      ENGINE_CONFIG_PATH,
      JSON.stringify({ config: cfg, savedAt: configSavedAt, userCustomized }, null, 2),
      'utf8',
    );
  } catch (err) {
    console.error('Failed to persist engine config:', err);
  }
}

function getActiveTodayDate(): string {
  const parisToday = getParisTodayDate();
  if (engineResult?.raceSummaries.some((r) => r.raceDate === parisToday)) {
    return parisToday;
  }
  return dataset?.dateEnd || parisToday;
}

function buildSummaryResponse() {
  if (!engineResult) return null;
  const activeToday = getActiveTodayDate();
  const todayRacesCount = engineResult.raceSummaries.filter((r) => r.raceDate === activeToday).length;
  return {
    ...engineResult.summary,
    config: { ...currentConfig, pmuPool: getPmuPool() },
    configPersisted,
    configUserCustomized,
    configSavedAt,
    pmuPool: getPmuPool(),
    datasetStats: {
      ...engineResult.summary.datasetStats,
      todayDate: activeToday,
      todayRacesCount,
      lastSyncedAt,
    },
  };
}

function findRaceDetailByIdOrKey(raceId: number, raceKey?: string): RaceDetail | null {
  if (!engineResult) return null;
  let detail = engineResult.raceDetailsById.get(raceId) || null;
  if (!detail) {
    const raw = engineResult.rawRaceById.get(raceId);
    if (raw) detail = engineResult.scoreOnDemand(raw);
  }
  if (detail && (!raceKey || detail.raceKey === raceKey)) {
    return detail;
  }
  if (raceKey) {
    const summary = engineResult.raceSummaries.find((r) => r.raceKey === raceKey);
    if (summary) {
      const cached = engineResult.raceDetailsById.get(summary.raceId);
      if (cached) return cached;
      const raw = engineResult.rawRaceById.get(summary.raceId);
      if (raw) return engineResult.scoreOnDemand(raw);
    }
  }
  return detail;
}

function settlePendingBetsFromEngine(): number {
  if (!engineResult || simulationBets.length === 0) return 0;
  let updated = 0;
  simulationBets = simulationBets.map((bet) => {
    if (bet.status !== 'PENDING') return bet;
    const detail = findRaceDetailByIdOrKey(bet.raceId, bet.raceKey);
    if (!detail) return bet;

    const orderedFormat = PMU_RULES[bet.betFormat]?.ordered ?? false;
    const matched = detail.tickets.find(
      (t) =>
        t.format === bet.betFormat &&
        t.selection.length === bet.selection.length &&
        (orderedFormat
          ? t.selection.every((n, i) => n === bet.selection[i])
          : t.selection.every((n) => bet.selection.includes(n))),
    );
    const estimated = matched
      ? null
      : estimateSelectionMetrics(detail.runners, bet.betFormat, bet.selection);

    const rawProb = matched?.modelProb ?? estimated?.modelProb ?? bet.modelProb;
    const rawOdds = matched?.estOdds ?? estimated?.estOdds ?? bet.oddsAtBet;
    const nextModelProb = Number(
      Math.max(0, Math.min(1, Number.isFinite(rawProb) ? rawProb : bet.modelProb)).toFixed(4),
    );
    const nextOddsAtBet = Number(
      Math.max(1, Math.min(1000, Number.isFinite(rawOdds) ? rawOdds : bet.oddsAtBet)).toFixed(2),
    );
    const kellyEval = computeFractionalKellyStake(
      nextModelProb,
      nextOddsAtBet,
      bet.betFormat,
      currentConfig,
    );
    const rawEv = matched?.ev ?? estimated?.ev ?? kellyEval.ev;
    const nextEvExpected = Number(
      Math.max(-1, Math.min(100, Number.isFinite(rawEv) ? rawEv : bet.evExpected)).toFixed(4),
    );
    const nextKellyRecommended = Number(
      Math.max(0, Math.min(100000, Number.isFinite(kellyEval.stake) ? kellyEval.stake : bet.kellyRecommended)).toFixed(2),
    );
    const nextIsRecommended = Boolean(matched);
    const nextRaceStartTime = detail.startTime || bet.raceStartTime;
    const nextFrozenAt = detail.frozenAt || bet.frozenAt;

    const settled =
      detail.isFinished && detail.officialOrder.length > 0
        ? settleSimulationBet(bet.betFormat, bet.selection, bet.stake, nextOddsAtBet, detail)
        : { status: 'PENDING' as const, winRank: null, payoutReturn: 0, netProfit: 0 };

    const changed =
      settled.status !== 'PENDING' ||
      bet.raceId !== detail.raceId ||
      Math.abs(nextOddsAtBet - bet.oddsAtBet) >= 0.005 ||
      Math.abs(nextModelProb - bet.modelProb) >= 0.0001 ||
      Math.abs(nextEvExpected - bet.evExpected) >= 0.0001 ||
      Math.abs(nextKellyRecommended - bet.kellyRecommended) >= 0.01 ||
      bet.isRecommended !== nextIsRecommended ||
      bet.raceStartTime !== nextRaceStartTime ||
      bet.frozenAt !== nextFrozenAt;

    if (!changed) return bet;
    updated++;
    return {
      ...bet,
      raceId: detail.raceId,
      raceStartTime: nextRaceStartTime,
      oddsAtBet: nextOddsAtBet,
      modelProb: nextModelProb,
      evExpected: nextEvExpected,
      kellyRecommended: nextKellyRecommended,
      isRecommended: nextIsRecommended,
      frozenAt: nextFrozenAt,
      status: settled.status,
      winRank: settled.winRank,
      payoutReturn: settled.payoutReturn,
      netProfit: settled.netProfit,
    };
  });
  if (updated > 0) savePersistedBets();
  evaluateLossLimitState();
  return updated;
}

async function syncPmuAndRecalibrate(
  options: { force?: boolean; resetTodayOdds?: boolean } = {},
): Promise<PmuSyncResult | null> {
  if (!dataset || !engineResult) return null;
  if (activeSyncPromise) return activeSyncPromise;

  const lastMs = lastSyncedAt ? Date.parse(lastSyncedAt) : 0;
  const parisToday = getParisTodayDate();
  const dayRolledOver = parisToday !== lastCalibratedParisDate;

  if (!options.force && !dayRolledOver && Date.now() - lastMs < 20_000) {
    return null;
  }

  activeSyncPromise = (async () => {
    try {
      const syncStats = await syncPmuWithDataset(dataset!, {
        resetTodayOdds: options.resetTodayOdds,
      });
      lastSyncedAt = syncStats.syncedAt;
      const shouldRecalibrate =
        options.resetTodayOdds ||
        dayRolledOver ||
        pendingTrackRecordRecalibration ||
        syncStats.newPastFinishes > 0 ||
        syncStats.newlyFinishedToday > 0 ||
        syncStats.addedRaces > 0 ||
        syncStats.updatedRaces > 0;

      if (shouldRecalibrate && dataset && engineResult) {
        const note = dayRolledOver
          ? `Recalibration quotidienne automatique (${parisToday}) sur toutes les courses passées`
          : `Synchronisation PMU (${syncStats.addedRaces} ajoutées, ${syncStats.updatedRaces} mises à jour, ${syncStats.newPastFinishes + syncStats.newlyFinishedToday} arrivée(s) définitive(s))`;
        const prevLogs = engineResult.summary.calibrationLogs;
        engineResult = runWalkForwardEngine(dataset, currentConfig, prevLogs, note);
        lastCalibratedParisDate = parisToday;
        pendingTrackRecordRecalibration = false;
        const settledCount = settlePendingBetsFromEngine();
        console.log(
          `[TurfProb RV] PMU Sync & Recalibration (${getPmuPool()}): +${syncStats.addedRaces} races, ${syncStats.updatedRaces} updated, ${settledCount} bets settled`,
        );
      } else {
        settlePendingBetsFromEngine();
      }
      return syncStats;
    } catch (err) {
      console.error('[TurfProb RV] PMU sync warning:', err instanceof Error ? err.message : err);
      return null;
    } finally {
      activeSyncPromise = null;
    }
  })();

  return activeSyncPromise;
}

async function refreshSingleRaceLiveIfNeeded(raceId: number): Promise<void> {
  if (!dataset || !engineResult) return;
  const raw = engineResult.rawRaceById.get(raceId);
  if (!raw || raw.isFinished) return;
  const todayParis = getParisTodayDate();
  if (raw.raceDate !== todayParis) return;

  const now = Date.now();
  const prevMs = lastRaceLiveFetchMs.get(raceId) || 0;
  if (now - prevMs < 12_000) return;

  lastRaceLiveFetchMs.set(raceId, now);
  try {
    const status = await syncLiveOddsForRace(raw, true);
    lastSyncedAt = new Date().toISOString();
    if (status.changed && engineResult) {
      recomputeDatasetMeta(dataset);
      engineResult.summary.datasetStats.totalRunners = dataset.totalRunners;
      engineResult.rescoreTodayRace(raw, currentConfig);
      settlePendingBetsFromEngine();
      if (status.newlyFinished) {
        pendingTrackRecordRecalibration = true;
        void syncPmuAndRecalibrate({ force: true });
      }
    }
  } catch {
    // keep current cached race on transient network errors
  }
}

async function refreshTodayOpenOddsBackground(): Promise<void> {
  if (!dataset || !engineResult || activeSyncPromise || activeLiveOddsPromise) return;
  activeLiveOddsPromise = (async () => {
    try {
      const res = await syncLiveOddsForTodayOpenRaces(dataset!);
      lastSyncedAt = res.syncedAt;
      if (res.changedRaces.length > 0 && engineResult) {
        recomputeDatasetMeta(dataset!);
        engineResult.summary.datasetStats.totalRunners = dataset!.totalRunners;
        const now = Date.now();
        for (const race of res.changedRaces) {
          lastRaceLiveFetchMs.set(race.raceId, now);
          engineResult.rescoreTodayRace(race, currentConfig);
        }
        settlePendingBetsFromEngine();
        if (res.newlyFinished > 0) {
          pendingTrackRecordRecalibration = true;
          void syncPmuAndRecalibrate({ force: true });
        }
      }
    } catch {
      // ignore transient network errors
    } finally {
      activeLiveOddsPromise = null;
    }
  })();
  return activeLiveOddsPromise;
}

function getEffectiveLeadSeconds(): number {
  return Math.max(60, Math.min(120, Math.round(currentConfig.autoValidateLeadSeconds ?? 60)));
}

function formatLeadTimeLabel(leadSec: number): string {
  const sec = Math.max(60, Math.min(120, Math.round(leadSec)));
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  if (rem === 0) return `${mins} min`;
  return `${mins} min ${String(rem).padStart(2, '0')}`;
}

async function runAutoValidatePreStartTick(): Promise<void> {
  if (!dataset || !engineResult || isAutoBetTickRunning) return;
  if (currentConfig.autoValidatePreStart === false) return;

  isAutoBetTickRunning = true;
  try {
    const nowMs = Date.now();
    lastAutoBetCheckedAt = new Date(nowMs).toISOString();
    evaluateLossLimitState();
    if (lossLimitLocked) return;

    const maxDailyEur = Math.max(0, currentConfig.maxDailyAutoStakeEur ?? 0);
    if (maxDailyEur > 0 && getTodayTotalSimStake() >= maxDailyEur - 0.001) {
      return;
    }

    const leadSec = getEffectiveLeadSeconds();
    const leadMs = leadSec * 1000;

    const candidates = engineResult.raceSummaries
      .filter((r) => {
        if (r.isFinished) return false;
        if (autoTriggeredRaceKeys.has(r.raceKey)) return false;
        const startMs = Date.parse(r.startTime);
        if (!Number.isFinite(startMs)) return false;
        const diffMs = startMs - nowMs;
        // Trigger just before the cutoff and block automatic bets once < leadSec remain
        return diffMs >= leadMs && diffMs <= leadMs + 25_000;
      })
      .sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));

    if (candidates.length === 0) return;

    let keysChanged = false;
    for (const summary of candidates) {
      const raw = engineResult.rawRaceById.get(summary.raceId);
      if (!raw || raw.isFinished) {
        autoTriggeredRaceKeys.add(summary.raceKey);
        keysChanged = true;
        continue;
      }

      try {
        const status = await syncLiveOddsForRace(raw, true);
        lastSyncedAt = new Date().toISOString();
        lastRaceLiveFetchMs.set(raw.raceId, Date.now());
        if (status.changed && engineResult) {
          recomputeDatasetMeta(dataset);
          engineResult.summary.datasetStats.totalRunners = dataset.totalRunners;
        }
      } catch {
        // fallback to latest cached runner odds
      }

      const freshDetail = engineResult.rescoreTodayRace(raw, currentConfig);
      if (freshDetail.isFinished) {
        autoTriggeredRaceKeys.add(freshDetail.raceKey);
        pendingTrackRecordRecalibration = true;
        settlePendingBetsFromEngine();
        keysChanged = true;
        continue;
      }

      const bettingStatus = getRaceBettingStatus(freshDetail, Date.now());
      autoTriggeredRaceKeys.add(freshDetail.raceKey);
      keysChanged = true;

      if (!bettingStatus.allowed) continue;

      const placed = placeRecommendedTicketsForRaceInternal(freshDetail, {
        autoPlaced: true,
        allowPartialBudget: true,
      });
      if (placed.placedCount > 0) {
        lastAutoBetPlacedAt = new Date().toISOString();
        console.log(
          `[TurfProb RV] Auto-validation T-${leadSec}s on ${freshDetail.raceKey} (${freshDetail.hippodrome}): ${placed.placedCount} ticket(s), ${placed.totalStakePlaced} €`,
        );
      }
    }

    if (keysChanged) {
      savePersistedBets();
    }
  } catch (err) {
    console.error('[TurfProb RV] Auto-validation tick error:', err instanceof Error ? err.message : err);
  } finally {
    isAutoBetTickRunning = false;
  }
}

function formatTimeParisHHhMM(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '--h--';
  const parts = new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(dt);
  const hh = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const mm = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return `${hh}h${mm}`;
}

function formatEuroStakeFr(amount: number): string {
  const rounded = Number(amount.toFixed(2));
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace('.', ',');
}

function formatNtfyRaceMessage(
  detail: Pick<RaceDetail, 'reunionNum' | 'courseNum' | 'hippodrome' | 'title' | 'startTime'>,
  tickets: Array<{
    format: BetFormat;
    selection: number[];
    selectionNames: string[];
    recommendedStake: number;
    estOdds: number;
  }>,
  leadSec = getEffectiveLeadSeconds(),
): { title: string; message: string } {
  const title = `🏇 Pari PMU — Départ dans ${formatLeadTimeLabel(leadSec)} (${formatTimeParisHHhMM(detail.startTime)})`;
  const lines: string[] = [
    `Course : R${detail.reunionNum}C${detail.courseNum} — ${detail.hippodrome} · ${detail.title}`,
  ];

  tickets.forEach((t, idx) => {
    const rule = PMU_RULES[t.format];
    const label = rule?.label ?? t.format;
    const isSingle = t.selection.length === 1;
    const sep = rule?.ordered ? ' → ' : ' - ';
    const selectionLine = isSingle
      ? `• Numéro : N° ${t.selection[0]}${t.selectionNames[0] ? ` (${t.selectionNames[0]})` : ''}`
      : `• Numéros : ${t.selection.join(sep)}`;
    const oddsLine = isSingle
      ? `• Cote actuelle : ${t.estOdds.toFixed(1).replace('.', ',')}`
      : `• Cote est. : ${t.estOdds.toFixed(1).replace('.', ',')}`;

    lines.push('');
    lines.push(`Ticket ${idx + 1}`);
    lines.push(`• Formule PMU : ${label}`);
    lines.push(selectionLine);
    lines.push(`• Mise à jouer : ${formatEuroStakeFr(t.recommendedStake)} €`);
    lines.push(oddsLine);
  });

  return { title, message: lines.join('\n') };
}

async function sendNtfyPush(topic: string, title: string, message: string): Promise<void> {
  const cleanTopic = sanitizeNtfyTopic(topic);
  if (!cleanTopic) {
    throw new Error('Nom de canal ntfy invalide (6 à 64 caractères : lettres, chiffres, - ou _).');
  }
  const resp = await fetch('https://ntfy.sh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      topic: cleanTopic,
      title,
      message,
      priority: 4,
      tags: ['horse_racing'],
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`Erreur envoi notification ntfy (${resp.status})${txt ? ` : ${txt.slice(0, 120)}` : ''}`);
  }
}

async function runPreStartNotifyTick(): Promise<void> {
  if (!dataset || !engineResult || isNotifyTickRunning) return;
  if (currentConfig.notifyNtfyEnabled !== true) return;
  const cleanTopic = sanitizeNtfyTopic(currentConfig.notifyNtfyTopic);
  if (!cleanTopic) return;

  isNotifyTickRunning = true;
  try {
    const nowMs = Date.now();
    const leadSec = getEffectiveLeadSeconds();
    const leadMs = leadSec * 1000;
    const candidates = engineResult.raceSummaries
      .filter((r) => {
        if (r.isFinished) return false;
        if (notifiedRaceKeys.has(r.raceKey)) return false;
        const startMs = Date.parse(r.startTime);
        if (!Number.isFinite(startMs)) return false;
        const diffMs = startMs - nowMs;
        return diffMs >= leadMs && diffMs <= leadMs + 25_000;
      })
      .sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));

    if (candidates.length === 0) return;

    let keysChanged = false;
    for (const summary of candidates) {
      const raw = engineResult.rawRaceById.get(summary.raceId);
      if (!raw || raw.isFinished) {
        notifiedRaceKeys.add(summary.raceKey);
        keysChanged = true;
        continue;
      }

      try {
        const status = await syncLiveOddsForRace(raw, true);
        lastSyncedAt = new Date().toISOString();
        lastRaceLiveFetchMs.set(raw.raceId, Date.now());
        if (status.changed && engineResult) {
          recomputeDatasetMeta(dataset);
          engineResult.summary.datasetStats.totalRunners = dataset.totalRunners;
        }
      } catch {
        // fallback to latest cached odds
      }

      const freshDetail = engineResult.rescoreTodayRace(raw, currentConfig);
      notifiedRaceKeys.add(freshDetail.raceKey);
      keysChanged = true;

      if (freshDetail.isFinished || !getRaceBettingStatus(freshDetail, Date.now()).allowed) {
        continue;
      }

      const manualBets = simulationBets.filter((b) => !b.autoPlaced);
      const eligibleTickets = freshDetail.tickets.filter(
        (t) =>
          t.recommendedStake > 0 &&
          !hasDuplicateSimulationBet(manualBets, freshDetail, t.format, t.selection),
      );
      if (eligibleTickets.length === 0) continue;

      try {
        const { title, message } = formatNtfyRaceMessage(freshDetail, eligibleTickets, leadSec);
        await sendNtfyPush(cleanTopic, title, message);
        lastNotifiedAt = new Date().toISOString();
        console.log(
          `[TurfProb RV] Notification T-${leadSec}s envoyée sur ntfy/${cleanTopic} pour ${freshDetail.raceKey} (${eligibleTickets.length} ticket(s))`,
        );
      } catch (err) {
        console.error('[TurfProb RV] Erreur envoi ntfy:', err instanceof Error ? err.message : err);
      }
    }

    if (keysChanged) {
      savePersistedBets();
    }
  } finally {
    isNotifyTickRunning = false;
  }
}

function bootEngine(): void {
  try {
    console.log('[TurfProb RV] Loading historical PMU dataset...');
    currentConfig = loadPersistedEngineConfig();
    setPmuPool(currentConfig.pmuPool || 'OFFLINE');
    dataset = loadHistoricalDataset();
    const cachedMerged = mergeCachedPmuRacesIntoDataset(dataset);
    console.log(
      `[TurfProb RV] Loaded ${dataset.races.length} races / ${dataset.totalRunners} runners in ${dataset.loadTimeMs}ms (cache merged: ${cachedMerged}, pool: ${getPmuPool()})`,
    );
    engineResult = runWalkForwardEngine(
      dataset,
      currentConfig,
      [],
      'Initialisation Walk-Forward V2 (L2 + Platt + Isotonique recalibrés chaque jour)',
    );
    lastCalibratedParisDate = getParisTodayDate();
    console.log(
      `[TurfProb RV] Walk-Forward engine ready in ${engineResult.summary.datasetStats.computeTimeMs}ms · ROI=${engineResult.summary.headline.v2CalRoiPct}% · BrierWin=${engineResult.summary.headline.v2CalBrierWin}`,
    );
    simulationBets = loadPersistedBets();
    settlePendingBetsFromEngine();
    evaluateLossLimitState();
    isBooting = false;

    const runScheduledRaceTicks = async () => {
      await runPreStartNotifyTick();
      await runAutoValidatePreStartTick();
    };

    // Immediate sync + fast pre-start notify / auto-validation check (5s) + live odds (30s) + full recalibration sync (5m)
    setImmediate(() => {
      void runScheduledRaceTicks();
      void syncPmuAndRecalibrate({ force: true }).then(() => {
        void runScheduledRaceTicks();
      });
    });
    setInterval(() => {
      void runScheduledRaceTicks();
    }, 5 * 1000);
    setInterval(() => void refreshTodayOpenOddsBackground(), 30 * 1000);
    setInterval(() => void syncPmuAndRecalibrate({ force: false }), 5 * 60 * 1000);
  } catch (err) {
    bootError = err instanceof Error ? err.message : String(err);
    isBooting = false;
    console.error('[TurfProb RV] Boot error:', err);
  }
}

function sanitizeConfig(raw: Partial<EngineConfig>): EngineConfig {
  const clamp = (v: unknown, lo: number, hi: number, fallback: number) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(hi, Math.max(lo, n));
  };

  const validMode =
    raw.calibrationMode === 'NONE' || raw.calibrationMode === 'PLATT' || raw.calibrationMode === 'PLATT_ISOTONIC'
      ? raw.calibrationMode
      : currentConfig.calibrationMode;

  const validFormats = Array.isArray(raw.enabledFormats)
    ? raw.enabledFormats.filter((f): f is BetFormat => ALL_FORMATS.includes(f as BetFormat))
    : currentConfig.enabledFormats;

  const validPool: PmuPool = 'OFFLINE';

  const validMultiMode =
    raw.multiBetMode === 'CONSERVATIVE' || raw.multiBetMode === 'BALANCED' || raw.multiBetMode === 'AGGRESSIVE'
      ? raw.multiBetMode
      : currentConfig.multiBetMode ?? 'BALANCED';

  const validDutchMax =
    raw.dutchingMaxRunners === 2 || raw.dutchingMaxRunners === 3
      ? raw.dutchingMaxRunners
      : currentConfig.dutchingMaxRunners ?? 3;

  const validAssocMax =
    raw.champReduitMaxAssoc === 2 || raw.champReduitMaxAssoc === 3 || raw.champReduitMaxAssoc === 4
      ? raw.champReduitMaxAssoc
      : currentConfig.champReduitMaxAssoc ?? 3;

  return {
    l2Lambda: clamp(raw.l2Lambda, 0.0001, 0.08, currentConfig.l2Lambda),
    learningRate: clamp(raw.learningRate, 0.002, 0.08, currentConfig.learningRate),
    calibrationMode: validMode,
    kellyFraction: clamp(raw.kellyFraction, 0.05, 0.75, currentConfig.kellyFraction),
    minEvWin: clamp(raw.minEvWin, 0.01, 0.4, currentConfig.minEvWin),
    minEvPlace: clamp(raw.minEvPlace, 0.01, 0.35, currentConfig.minEvPlace),
    minEvExotic: clamp(raw.minEvExotic, 0.02, 0.5, currentConfig.minEvExotic),
    maxStakePct: clamp(raw.maxStakePct, 0.005, 0.08, currentConfig.maxStakePct),
    bankroll: clamp(raw.bankroll, 100, 100000, currentConfig.bankroll),
    enabledFormats: validFormats.length > 0 ? validFormats : ['SIMPLE_GAGNANT', 'SIMPLE_PLACE'],
    pmuPool: validPool,
    recommendationOpenness: Math.round(clamp(raw.recommendationOpenness, 0, 100, currentConfig.recommendationOpenness ?? 50)),
    minBetWinProb: Number(clamp(raw.minBetWinProb, 0, 0.75, currentConfig.minBetWinProb ?? 0).toFixed(2)),
    multiBetMode: validMultiMode,
    dutchingMaxRunners: validDutchMax,
    champReduitMaxAssoc: validAssocMax,
    minScenarioHitProb: clamp(raw.minScenarioHitProb, 0.2, 0.8, currentConfig.minScenarioHitProb ?? 0.4),
    dailyBudgetPct: clamp(raw.dailyBudgetPct, 0.04, 0.35, currentConfig.dailyBudgetPct ?? 0.15),
    dailyStopLossPct: clamp(raw.dailyStopLossPct, 0.03, 0.25, currentConfig.dailyStopLossPct ?? 0.08),
    preferFlexi: typeof raw.preferFlexi === 'boolean' ? raw.preferFlexi : currentConfig.preferFlexi ?? true,
    autoValidatePreStart:
      typeof raw.autoValidatePreStart === 'boolean'
        ? raw.autoValidatePreStart
        : currentConfig.autoValidatePreStart ?? true,
    autoValidateLeadSeconds: Math.round(
      clamp(
        raw.autoValidateLeadSeconds,
        60,
        120,
        Math.max(60, Math.min(120, currentConfig.autoValidateLeadSeconds ?? 60)),
      ),
    ),
    maxDailyAutoStakeEur: Math.round(
      clamp(raw.maxDailyAutoStakeEur, 0, 10000, currentConfig.maxDailyAutoStakeEur ?? 0),
    ),
    autoLossLimitPct: Number(
      clamp(raw.autoLossLimitPct, 0, 0.8, currentConfig.autoLossLimitPct ?? 0).toFixed(2),
    ),
    notifyNtfyEnabled:
      typeof raw.notifyNtfyEnabled === 'boolean'
        ? raw.notifyNtfyEnabled
        : currentConfig.notifyNtfyEnabled ?? false,
    notifyNtfyTopic:
      typeof raw.notifyNtfyTopic === 'string'
        ? sanitizeNtfyTopic(raw.notifyNtfyTopic)
        : currentConfig.notifyNtfyTopic ?? '',
  };
}

const STARTING_SIM_BANKROLL = 200;

function getTodayTotalSimStake(): number {
  const activeToday = getActiveTodayDate();
  return Number(
    simulationBets
      .filter((b) => b.raceDate === activeToday)
      .reduce((s, b) => s + b.stake, 0)
      .toFixed(2),
  );
}

function evaluateLossLimitState(anchorIfUnset = true): {
  locked: boolean;
  baselineBankroll: number;
  limitPct: number;
  maxLossEur: number;
  currentLossEur: number;
  triggerFloorEur: number | null;
} {
  let settledReturn = 0;
  let settledStake = 0;
  for (const b of simulationBets) {
    if (b.status !== 'PENDING') {
      settledStake += b.stake;
      settledReturn += b.payoutReturn;
    }
  }
  const currentBankroll = Number((STARTING_SIM_BANKROLL + settledReturn - settledStake).toFixed(2));
  if (lossLimitBaselineBankroll === null && anchorIfUnset) {
    lossLimitBaselineBankroll = currentBankroll;
  }
  const baseline = lossLimitBaselineBankroll ?? currentBankroll;
  const limitPct = Math.max(0, Math.min(0.8, currentConfig.autoLossLimitPct ?? 0));
  const maxLossEur = limitPct > 0 ? Number((baseline * limitPct).toFixed(2)) : 0;
  const currentLossEur = Number(Math.max(0, baseline - currentBankroll).toFixed(2));
  const triggerFloorEur = limitPct > 0 ? Number(Math.max(0, baseline - maxLossEur).toFixed(2)) : null;

  if (limitPct > 0 && !lossLimitLocked && maxLossEur > 0 && currentLossEur >= maxLossEur - 0.001) {
    lossLimitLocked = true;
    lossLimitTriggeredAt = new Date().toISOString();
    savePersistedBets();
    console.log(
      `[TurfProb RV] Seuil de perte atteint (${currentLossEur.toFixed(2)} € >= ${maxLossEur.toFixed(2)} €, portefeuille ${currentBankroll.toFixed(2)} €). Mises auto bloquées jusqu'à reset manuel.`,
    );
  }

  return {
    locked: lossLimitLocked,
    baselineBankroll: baseline,
    limitPct,
    maxLossEur,
    currentLossEur,
    triggerFloorEur,
  };
}

function resolveIsRecommendedBet(b: SimulationBet): boolean {
  if (typeof b.isRecommended === 'boolean') return b.isRecommended;
  if (b.kellyRecommended <= 0 || b.evExpected <= 0) return false;
  if (Math.abs(b.kellyRecommended - b.stake) < 0.01 && b.evExpected >= 0.08) return true;
  const detail = engineResult?.raceDetailsById.get(b.raceId);
  if (detail) {
    const ordered = PMU_RULES[b.betFormat]?.ordered ?? false;
    return detail.tickets.some(
      (t) =>
        t.format === b.betFormat &&
        t.selection.length === b.selection.length &&
        (ordered
          ? t.selection.every((n, i) => n === b.selection[i])
          : t.selection.every((n) => b.selection.includes(n))),
    );
  }
  return b.kellyRecommended > 0 && b.evExpected >= 0.08;
}

function computeSimulationWalletAndCurve(): {
  wallet: SimulationWallet;
  equityCurve: SimulationEquityPoint[];
} {
  let pendingStake = 0;
  let settledStake = 0;
  let settledReturn = 0;
  let wonBets = 0;
  let settledBets = 0;

  for (const b of simulationBets) {
    if (b.status === 'PENDING') {
      pendingStake += b.stake;
    } else {
      settledBets++;
      settledStake += b.stake;
      settledReturn += b.payoutReturn;
      if (b.status === 'WON') wonBets++;
    }
  }

  const realizedNet = Number((settledReturn - settledStake).toFixed(2));
  const currentBankroll = Number((STARTING_SIM_BANKROLL + realizedNet).toFixed(2));
  const availableBalance = Number(Math.max(0, currentBankroll - pendingStake).toFixed(2));
  const roiPct = settledStake > 0 ? Number(((realizedNet / settledStake) * 100).toFixed(1)) : 0;
  const winRatePct = settledBets > 0 ? Number(((wonBets / settledBets) * 100).toFixed(1)) : 0;

  const chronologicalSettled = [...simulationBets]
    .filter((b) => b.status !== 'PENDING')
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  let cumNet = 0;
  const equityCurve: SimulationEquityPoint[] = chronologicalSettled.map((b, idx) => {
    cumNet = Number((cumNet + b.netProfit).toFixed(2));
    return {
      index: idx + 1,
      betId: b.id,
      raceKey: b.raceKey,
      hippodrome: b.hippodrome,
      betFormat: b.betFormat,
      selectionLabel: b.selectionLabel,
      stake: b.stake,
      payoutReturn: b.payoutReturn,
      netProfit: b.netProfit,
      cumulativeNet: cumNet,
      bankroll: Number((STARTING_SIM_BANKROLL + cumNet).toFixed(2)),
      isRecommended: resolveIsRecommendedBet(b),
      status: b.status === 'WON' ? 'WON' : 'LOST',
    };
  });

  return {
    wallet: {
      startingBankroll: STARTING_SIM_BANKROLL,
      currentBankroll,
      availableBalance,
      pendingStake: Number(pendingStake.toFixed(2)),
      settledStake: Number(settledStake.toFixed(2)),
      settledReturn: Number(settledReturn.toFixed(2)),
      realizedNet,
      roiPct,
      winRatePct,
      wonBets,
      settledBets,
      totalBets: simulationBets.length,
    },
    equityCurve,
  };
}

function getMinRequiredOrderLength(format: BetFormat, effectiveRunnersCount: number): number {
  let req = 1;
  switch (format) {
    case 'SIMPLE_GAGNANT':
      req = 1;
      break;
    case 'SIMPLE_PLACE':
      req = effectiveRunnersCount <= 7 ? 2 : 3;
      break;
    case 'COUPLE_GAGNANT':
    case 'COUPLE_ORDRE':
      req = 2;
      break;
    case 'COUPLE_PLACE':
    case 'TRIO':
    case 'TRIO_ORDRE':
    case 'TIERCE':
      req = 3;
      break;
    case 'DEUX_SUR_QUATRE':
    case 'QUARTE_PLUS':
    case 'SUPER4':
    case 'MULTI':
      req = 4;
      break;
    case 'PICK5':
    case 'QUINTE':
      req = 5;
      break;
  }
  return Math.min(Math.max(1, effectiveRunnersCount), req);
}

function settleSimulationBet(
  format: BetFormat,
  selection: number[],
  stake: number,
  oddsAtBet: number,
  detail: RaceDetail,
): { status: 'PENDING' | 'WON' | 'LOST'; winRank: string | null; payoutReturn: number; netProfit: number } {
  const effectiveRunnersCount = Math.min(detail.runnersCount || detail.runners.length, detail.runners.length);
  const minReq = getMinRequiredOrderLength(format, effectiveRunnersCount);
  if (!detail.isFinished || detail.officialOrder.length < minReq) {
    return { status: 'PENDING', winRank: null, payoutReturn: 0, netProfit: 0 };
  }
  const res = settlePmuBet(
    format,
    selection,
    stake,
    oddsAtBet,
    detail.officialOrder,
    effectiveRunnersCount,
    Boolean(detail.isEventRace),
  );
  const netProfit = Number((res.payoutReturn - stake).toFixed(2));
  return {
    status: res.won ? 'WON' : 'LOST',
    winRank: res.winRank,
    payoutReturn: res.payoutReturn,
    netProfit,
  };
}

function placeRecommendedTicketsForRaceInternal(
  detail: RaceDetail,
  options: { autoPlaced?: boolean; allowPartialBudget?: boolean } = {},
): {
  placedCount: number;
  totalStakePlaced: number;
  bets: SimulationBet[];
  insufficientBalanceError?: string;
} {
  const bettingStatus = getRaceBettingStatus(detail);
  if (!bettingStatus.allowed) {
    return { placedCount: 0, totalStakePlaced: 0, bets: [] };
  }

  const effectiveRunnersCount = Math.min(detail.runnersCount || detail.runners.length, detail.runners.length);
  const runnerNumbers = detail.runners.map((r) => r.numPmu);
  const seenTicketKeys = new Set<string>();

  const pendingTickets = detail.tickets.filter((t) => {
    const key = normalizeBetSelectionKey(t.format, t.selection);
    if (seenTicketKeys.has(key)) return false;
    if (hasDuplicateSimulationBet(simulationBets, detail, t.format, t.selection)) return false;
    seenTicketKeys.add(key);
    return validatePmuBet({
      format: t.format,
      runnersCount: effectiveRunnersCount,
      isEventRace: Boolean(detail.isEventRace),
      runnerNumbers,
      selection: t.selection,
      stake: t.recommendedStake,
    }).valid;
  });

  if (pendingTickets.length === 0) {
    return { placedCount: 0, totalStakePlaced: 0, bets: [] };
  }

  if (options.autoPlaced) {
    evaluateLossLimitState();
    if (lossLimitLocked) {
      return { placedCount: 0, totalStakePlaced: 0, bets: [] };
    }
  }

  const { wallet } = computeSimulationWalletAndCurve();
  const totalNeeded = Number(pendingTickets.reduce((s, t) => s + t.recommendedStake, 0).toFixed(2));

  const maxDailyAutoEur = options.autoPlaced ? Math.max(0, currentConfig.maxDailyAutoStakeEur ?? 0) : 0;
  const remainingDailyEur =
    maxDailyAutoEur > 0 ? Number(Math.max(0, maxDailyAutoEur - getTodayTotalSimStake()).toFixed(2)) : Infinity;

  if (options.autoPlaced && maxDailyAutoEur > 0 && remainingDailyEur <= 0.001) {
    return { placedCount: 0, totalStakePlaced: 0, bets: [] };
  }

  let chosenTickets = pendingTickets;
  if (options.allowPartialBudget) {
    let remaining = Math.min(wallet.availableBalance, remainingDailyEur);
    const prioritized = [...pendingTickets].sort(
      (a, b) => b.ev * b.recommendedStake - a.ev * a.recommendedStake,
    );
    chosenTickets = [];
    for (const t of prioritized) {
      if (t.recommendedStake <= remaining + 0.001) {
        chosenTickets.push(t);
        remaining = Number((remaining - t.recommendedStake).toFixed(2));
      }
    }
    if (chosenTickets.length === 0) {
      return { placedCount: 0, totalStakePlaced: 0, bets: [] };
    }
  } else if (totalNeeded > wallet.availableBalance + 0.001) {
    return {
      placedCount: 0,
      totalStakePlaced: 0,
      bets: [],
      insufficientBalanceError: `Solde disponible insuffisant (${totalNeeded.toFixed(2)} € requis, ${wallet.availableBalance.toFixed(2)} € disponibles).`,
    };
  }

  const createdBets: SimulationBet[] = [];
  let actualTotal = 0;
  for (const t of chosenTickets) {
    if (
      hasDuplicateSimulationBet(simulationBets, detail, t.format, t.selection) ||
      hasDuplicateSimulationBet(createdBets, detail, t.format, t.selection)
    ) {
      continue;
    }
    const stake = Number(t.recommendedStake.toFixed(2));
    actualTotal += stake;
    const settled = settleSimulationBet(t.format, t.selection, stake, t.estOdds, detail);
    const sep = PMU_RULES[t.format].ordered ? ' → ' : ' · ';
    const selectionLabel = t.selection
      .map((num, idx) => `#${num} ${t.selectionNames[idx] || ''}`.trim())
      .join(sep);

    createdBets.push({
      id: crypto.randomBytes(5).toString('hex'),
      raceId: detail.raceId,
      raceKey: detail.raceKey,
      raceTitle: detail.title,
      hippodrome: detail.hippodrome,
      raceDate: detail.raceDate,
      raceStartTime: detail.startTime,
      betFormat: t.format,
      selection: t.selection,
      selectionLabel,
      stake,
      oddsAtBet: Number(t.estOdds.toFixed(2)),
      modelProb: t.modelProb,
      evExpected: t.ev,
      kellyRecommended: stake,
      isRecommended: true,
      autoPlaced: Boolean(options.autoPlaced),
      status: settled.status,
      winRank: settled.winRank,
      payoutReturn: settled.payoutReturn,
      netProfit: settled.netProfit,
      frozenAt: detail.frozenAt,
      createdAt: new Date().toISOString(),
    });
  }

  simulationBets = [...createdBets.reverse(), ...simulationBets];
  savePersistedBets();
  return {
    placedCount: createdBets.length,
    totalStakePlaced: Number(actualTotal.toFixed(2)),
    bets: createdBets,
  };
}

function extractBearerToken(req: express.Request): string | null {
  const raw = req.headers.authorization;
  if (typeof raw !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match ? match[1].trim() : null;
}

interface AuthenticatedRequest extends express.Request {
  authUser?: { username: string; displayName: string };
}

function requireAuth(req: AuthenticatedRequest, res: express.Response, next: express.NextFunction): void {
  const token = extractBearerToken(req);
  const verified = verifySessionToken(token);
  if (!verified.valid) {
    res.status(401).json({ error: 'Authentification requise. Veuillez vous connecter.' });
    return;
  }
  req.authUser = { username: verified.username, displayName: verified.displayName };
  next();
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/health', (_req, res) => {
    if (!isBooting && engineResult && currentConfig.autoValidatePreStart !== false) {
      const lastCheckMs = lastAutoBetCheckedAt ? Date.parse(lastAutoBetCheckedAt) : 0;
      if (Date.now() - lastCheckMs > 10_000) {
        setImmediate(() => void runAutoValidatePreStartTick());
      }
    }
    res.json({
      ready: !isBooting && engineResult !== null,
      booting: isBooting,
      error: bootError,
    });
  });

  app.get('/api/cron/tick', async (req, res) => {
    const cronSecret = process.env.CRON_SECRET?.trim();
    if (cronSecret) {
      const provided =
        typeof req.query.secret === 'string'
          ? req.query.secret.trim()
          : extractBearerToken(req) || '';
      const a = crypto.createHash('sha256').update(provided).digest();
      const b = crypto.createHash('sha256').update(cronSecret).digest();
      if (!crypto.timingSafeEqual(a, b)) {
        return res.status(401).json({ error: 'Unauthorized' });
      }
    }
    if (isBooting || !engineResult) {
      return res.status(503).json({ ready: false, booting: isBooting });
    }
    await runAutoValidatePreStartTick();
    void refreshTodayOpenOddsBackground();
    const lastFullMs = lastSyncedAt ? Date.parse(lastSyncedAt) : 0;
    if (Date.now() - lastFullMs > 4 * 60_000) {
      void syncPmuAndRecalibrate({ force: false });
    }
    res.json({ ok: true, ready: true });
  });

  // Public authentication endpoints
  app.get('/api/auth/status', (_req, res) => {
    res.json(getAuthStatus());
  });

  app.post('/api/auth/setup', (req, res) => {
    const clientIp = req.ip || 'unknown';
    const rate = checkAuthRateLimit(clientIp);
    if (!rate.allowed) {
      return res.status(429).json({
        error: `Trop de tentatives. Réessayez dans ${rate.retryAfterSec} secondes.`,
      });
    }
    const result = setupInitialTwoAccounts(req.body?.accounts);
    if (!result.ok) {
      recordAuthFailure(clientIp);
      return res.status(result.status).json({ error: result.error });
    }
    clearAuthFailures(clientIp);
    const firstUser = result.usernames[0];
    const session = createSessionToken(firstUser.trim().toLowerCase(), firstUser);
    res.status(201).json({
      ok: true,
      token: session.token,
      expiresAt: session.expiresAt,
      username: firstUser,
      usernames: result.usernames,
      managedByEnv: false,
    });
  });

  app.post('/api/auth/login', (req, res) => {
    const clientIp = req.ip || 'unknown';
    const rate = checkAuthRateLimit(clientIp);
    if (!rate.allowed) {
      return res.status(429).json({
        error: `Trop de tentatives échouées. Réessayez dans ${rate.retryAfterSec} secondes.`,
      });
    }
    const status = getAuthStatus();
    if (!status.configured) {
      return res.status(409).json({
        error: 'Les 2 accès autorisés doivent d’abord être définis.',
        setupRequired: true,
      });
    }
    const check = verifyCredentials(req.body?.username, req.body?.password);
    if (!check.ok) {
      recordAuthFailure(clientIp);
      return res.status(401).json({ error: 'Identifiant ou mot de passe incorrect.' });
    }
    clearAuthFailures(clientIp);
    const session = createSessionToken(check.username, check.displayName);
    res.json({
      ok: true,
      token: session.token,
      expiresAt: session.expiresAt,
      username: check.displayName,
      managedByEnv: status.managedByEnv,
    });
  });

  // Protect ALL subsequent /api/* routes (data, engine config, simulation, exports)
  app.use('/api', requireAuth);

  app.get('/api/auth/me', (req: AuthenticatedRequest, res) => {
    const status = getAuthStatus();
    res.json({
      username: req.authUser?.displayName || req.authUser?.username || '',
      managedByEnv: status.managedByEnv,
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    revokeSessionToken(extractBearerToken(req));
    res.json({ ok: true });
  });

  app.post('/api/auth/update-accounts', (req: AuthenticatedRequest, res) => {
    const actingUsername = req.authUser?.username || '';
    const result = updateClaimedTwoAccounts(
      actingUsername,
      req.body?.currentPassword,
      req.body?.accounts,
    );
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    // Issue a fresh session token for the first updated username and revoke previous token
    revokeSessionToken(extractBearerToken(req));
    const nextUser = result.usernames[0];
    const session = createSessionToken(nextUser.trim().toLowerCase(), nextUser);
    res.json({
      ok: true,
      token: session.token,
      expiresAt: session.expiresAt,
      username: nextUser,
      usernames: result.usernames,
    });
  });

  app.get('/api/summary', (_req, res) => {
    if (isBooting) return res.status(503).json({ error: 'Moteur Walk-Forward en cours de chargement...' });
    const summary = buildSummaryResponse();
    if (!summary) return res.status(500).json({ error: bootError || 'Engine unavailable' });
    res.json(summary);
  });

  app.post('/api/pmu/pool', async (_req, res) => {
    if (!dataset || !engineResult) return res.status(503).json({ error: 'Moteur en cours de chargement' });
    setPmuPool('OFFLINE');
    currentConfig = { ...currentConfig, pmuPool: 'OFFLINE' };
    savePersistedEngineConfig(currentConfig, configUserCustomized);
    const syncStats = await syncPmuAndRecalibrate({ force: true });
    settlePendingBetsFromEngine();
    res.json({
      ok: true,
      pmuPool: getPmuPool(),
      syncStats,
      summary: buildSummaryResponse(),
    });
  });

  app.post('/api/pmu/sync', async (_req, res) => {
    if (!dataset || !engineResult) return res.status(503).json({ error: 'Moteur en cours de chargement' });
    lastRaceLiveFetchMs.clear();
    const syncStats = await syncPmuAndRecalibrate({ force: true });
    await refreshTodayOpenOddsBackground();
    settlePendingBetsFromEngine();
    res.json({
      ok: true,
      syncStats,
      summary: buildSummaryResponse(),
    });
  });

  app.get('/api/races', (req, res) => {
    if (!engineResult) return res.status(503).json({ error: 'Moteur en cours de chargement' });
    const discipline = typeof req.query.discipline === 'string' ? req.query.discipline.toUpperCase() : 'ALL';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const onlyWithTickets = req.query.onlyWithTickets === 'true';
    const onlySteamers = req.query.onlySteamers === 'true';
    const onlyToday = req.query.onlyToday === 'true';
    const dateFilter = typeof req.query.date === 'string' ? req.query.date.trim() : '';
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(250, Math.max(10, Number(req.query.limit) || 30));

    const activeTodayDate = getActiveTodayDate();
    const pastFinishedCount = engineResult.raceSummaries.filter(
      (r) => r.raceDate < activeTodayDate && r.isFinished,
    ).length;

    let filtered = engineResult.raceSummaries;
    if (onlyToday) {
      filtered = filtered.filter((r) => r.raceDate === activeTodayDate);
    } else if (dateFilter) {
      filtered = filtered.filter((r) => r.raceDate === dateFilter);
    }

    if (discipline !== 'ALL' && ['ATTELE', 'MONTE', 'PLAT', 'OBSTACLE'].includes(discipline)) {
      filtered = filtered.filter((r) => r.discipline === (discipline as Discipline));
    }
    if (onlyWithTickets) {
      filtered = filtered.filter((r) => r.recommendedTicketsCount > 0);
    }
    if (onlySteamers) {
      filtered = filtered.filter((r) => r.hasLateSteamer);
    }
    if (search) {
      filtered = filtered.filter(
        (r) =>
          r.hippodrome.toLowerCase().includes(search) ||
          r.title.toLowerCase().includes(search) ||
          r.raceKey.toLowerCase().includes(search) ||
          `r${r.reunionNum}c${r.courseNum}`.includes(search) ||
          r.raceDate.includes(search) ||
          r.topWinPick.horseName.toLowerCase().includes(search),
      );
    }

    if (onlyToday || dateFilter) {
      filtered = [...filtered].sort(
        (a, b) => a.reunionNum - b.reunionNum || a.courseNum - b.courseNum || a.raceId - b.raceId,
      );
    }

    const total = filtered.length;
    const start = (page - 1) * limit;
    const items = filtered.slice(start, start + limit).map((r) => ({
      ...r,
      hasDetailCached: true,
    }));

    res.json({
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      activeTodayDate,
      pastFinishedCount,
      lastSyncedAt,
      items,
    });
  });

  app.get('/api/races/:id', async (req, res) => {
    if (!engineResult) return res.status(503).json({ error: 'Moteur en cours de chargement' });
    const raceId = Number(req.params.id);
    if (!Number.isFinite(raceId)) return res.status(400).json({ error: 'Identifiant de course invalide' });

    if (req.query.live !== '0') {
      await refreshSingleRaceLiveIfNeeded(raceId);
    }

    const cached = engineResult.raceDetailsById.get(raceId);
    if (cached) {
      return res.json(cached);
    }
    const raw = engineResult.rawRaceById.get(raceId);
    if (raw) {
      const detail = engineResult.scoreOnDemand(raw);
      return res.json(detail);
    }
    return res.status(404).json({ error: 'Course introuvable dans l’historique.' });
  });

  app.get('/api/multi-scenarios', (req, res) => {
    if (!engineResult) return res.status(503).json({ error: 'Moteur en cours de chargement' });
    const activeTodayDate =
      typeof req.query.date === 'string' && req.query.date.trim()
        ? req.query.date.trim()
        : getActiveTodayDate();
    const discipline = typeof req.query.discipline === 'string' ? req.query.discipline.toUpperCase() : 'ALL';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const raceIdParam = req.query.raceId ? Number(req.query.raceId) : null;

    if (raceIdParam && Number.isFinite(raceIdParam)) {
      const detail = findRaceDetailByIdOrKey(raceIdParam);
      if (!detail) return res.status(404).json({ error: 'Course introuvable.' });
      const bundle = buildRaceScenarioBundle(detail, currentConfig);
      return res.json({ date: detail.raceDate, bundle, config: currentConfig });
    }

    let daySummaries = engineResult.raceSummaries.filter((r) => r.raceDate === activeTodayDate);
    if (discipline !== 'ALL' && ['ATTELE', 'MONTE', 'PLAT', 'OBSTACLE'].includes(discipline)) {
      daySummaries = daySummaries.filter((r) => r.discipline === (discipline as Discipline));
    }
    if (search) {
      daySummaries = daySummaries.filter(
        (r) =>
          r.hippodrome.toLowerCase().includes(search) ||
          r.title.toLowerCase().includes(search) ||
          r.raceKey.toLowerCase().includes(search) ||
          `r${r.reunionNum}c${r.courseNum}`.includes(search) ||
          r.topWinPick.horseName.toLowerCase().includes(search),
      );
    }

    daySummaries = [...daySummaries].sort(
      (a, b) => a.reunionNum - b.reunionNum || a.courseNum - b.courseNum || a.raceId - b.raceId,
    );

    const bundles = daySummaries
      .slice(0, 48)
      .map((s) => findRaceDetailByIdOrKey(s.raceId, s.raceKey))
      .filter((d): d is RaceDetail => Boolean(d))
      .map((d) => buildRaceScenarioBundle(d, currentConfig));

    const plan = buildDailyProPlan(activeTodayDate, bundles, currentConfig);

    res.json({
      date: activeTodayDate,
      lastSyncedAt,
      config: currentConfig,
      plan,
      bundles,
    });
  });

  app.post('/api/multi-scenarios/dutching', (req, res) => {
    if (!engineResult) return res.status(503).json({ error: 'Moteur en cours de chargement' });
    const raceId = Number(req.body?.raceId);
    const runnerNums: number[] = Array.isArray(req.body?.runnerNums)
      ? req.body.runnerNums.map((n: unknown) => Number(n)).filter((n: number) => Number.isFinite(n) && n > 0)
      : [];
    const market = req.body?.market === 'PLACE' ? 'PLACE' : 'GAGNANT';
    const mode = req.body?.mode === 'MULTI_KELLY' ? 'MULTI_KELLY' : 'EQUAL_RETURN';
    const budget = Math.max(4, Math.min(2000, Number(req.body?.budget) || 20));

    if (!Number.isFinite(raceId)) return res.status(400).json({ error: 'Course invalide.' });
    const detail = findRaceDetailByIdOrKey(raceId);
    if (!detail) return res.status(404).json({ error: 'Course introuvable.' });

    const result = computeCustomDutchingPlan(detail, runnerNums, market, mode, budget, currentConfig);
    res.json(result);
  });

  app.get('/api/audit/export.csv', (_req, res) => {
    if (!engineResult) return res.status(503).json({ error: 'Moteur en cours de chargement' });
    const s = engineResult.summary;
    const rows: string[] = [
      'section,segment,races_or_runners,brier_win_before,brier_win_after,brier_place_before,brier_place_after,roi_before_pct,roi_after_pct,roi_gain_pts,bets_count,stake_eur,return_eur',
    ];
    for (const d of s.byDiscipline) {
      rows.push(
        `DISCIPLINE,${d.discipline},${d.racesCount},${d.brierBeforeWin},${d.brierAfterWin},${d.brierBeforePlace},${d.brierAfterPlace},${d.roiBeforePct},${d.roiAfterPct},${d.roiGainPts},${d.betsCount},${d.stake},${d.returnAmount}`,
      );
    }
    for (const b of s.byOddsBracket) {
      rows.push(
        `ODDS_BRACKET,"${b.bracket}",${b.runnersCount},${b.brierBeforeWin},${b.brierAfterWin},${b.brierBeforePlace},${b.brierAfterPlace},${b.roiBeforePct},${b.roiAfterPct},${b.roiGainPts},${b.betsCount},${b.stake},${b.returnAmount}`,
      );
    }
    for (const f of s.byFormat) {
      rows.push(
        `PMU_FORMAT,${f.format},${f.betsCount},,,,,${f.avgEvPct},${f.roiPct},,${f.betsCount},${f.totalStake},${f.totalReturn}`,
      );
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="prob-qg-audit-walkforward.csv"');
    res.send(rows.join('\n'));
  });

  app.post('/api/engine/config', (req, res) => {
    const prevLossPct = currentConfig.autoLossLimitPct ?? 0;
    const nextConfig = sanitizeConfig(req.body?.config || req.body || {});
    currentConfig = nextConfig;
    if (prevLossPct <= 0 && (currentConfig.autoLossLimitPct ?? 0) > 0 && !lossLimitLocked) {
      const { wallet } = computeSimulationWalletAndCurve();
      lossLimitBaselineBankroll = wallet.currentBankroll;
      savePersistedBets();
    }
    evaluateLossLimitState();
    savePersistedEngineConfig(currentConfig, true);
    if (engineResult) {
      engineResult.rescoreTodayWithConfig(currentConfig, getActiveTodayDate());
      settlePendingBetsFromEngine();
    }
    if (currentConfig.notifyNtfyEnabled || currentConfig.autoValidatePreStart !== false) {
      setImmediate(async () => {
        await runPreStartNotifyTick();
        await runAutoValidatePreStartTick();
      });
    }
    res.json({
      ok: true,
      config: currentConfig,
      configSavedAt,
      configUserCustomized: true,
      summary: buildSummaryResponse(),
    });
  });

  app.post('/api/engine/recalibrate', (req, res) => {
    if (!dataset || !engineResult) return res.status(503).json({ error: 'Moteur non initialisé' });
    const prevLossPct = currentConfig.autoLossLimitPct ?? 0;
    const nextConfig = sanitizeConfig(req.body?.config || req.body || {});
    const note =
      typeof req.body?.note === 'string' && req.body.note.trim().length > 0
        ? req.body.note.trim().slice(0, 140)
        : `Recalibration Walk-Forward · ${nextConfig.calibrationMode} · L2=${nextConfig.l2Lambda} · Kelly=${Math.round(nextConfig.kellyFraction * 100)}%`;

    const prevLogs: CalibrationLogEntry[] = engineResult.summary.calibrationLogs;
    currentConfig = nextConfig;
    if (prevLossPct <= 0 && (currentConfig.autoLossLimitPct ?? 0) > 0 && !lossLimitLocked) {
      const { wallet } = computeSimulationWalletAndCurve();
      lossLimitBaselineBankroll = wallet.currentBankroll;
      savePersistedBets();
    }
    evaluateLossLimitState();
    savePersistedEngineConfig(currentConfig, true);
    engineResult = runWalkForwardEngine(dataset, currentConfig, prevLogs, note);
    settlePendingBetsFromEngine();
    res.json(buildSummaryResponse());
  });

  app.post('/api/engine/reset', (_req, res) => {
    if (!dataset || !engineResult) return res.status(503).json({ error: 'Moteur non initialisé' });
    const prevLogs = engineResult.summary.calibrationLogs;
    currentConfig = { ...DEFAULT_ENGINE_CONFIG, pmuPool: getPmuPool() };
    evaluateLossLimitState();
    savePersistedEngineConfig(currentConfig, false);
    engineResult = runWalkForwardEngine(
      dataset,
      currentConfig,
      prevLogs,
      'Réinitialisation des paramètres optimaux Walk-Forward V2',
    );
    settlePendingBetsFromEngine();
    res.json(buildSummaryResponse());
  });

  function buildSimulationPayload() {
    settlePendingBetsFromEngine();
    const lossState = evaluateLossLimitState();
    const totalStake = simulationBets.reduce((s, b) => s + b.stake, 0);
    const totalReturn = simulationBets.reduce((s, b) => s + b.payoutReturn, 0);
    const settled = simulationBets.filter((b) => b.status !== 'PENDING');
    const won = settled.filter((b) => b.status === 'WON').length;
    const { wallet, equityCurve } = computeSimulationWalletAndCurve();
    const activeToday = getActiveTodayDate();
    const autoPlacedTodayCount = simulationBets.filter(
      (b) => b.autoPlaced && b.raceDate === activeToday,
    ).length;
    const todayTotalStake = getTodayTotalSimStake();
    const maxDailyAutoStakeEur = Math.max(0, currentConfig.maxDailyAutoStakeEur ?? 0);
    return {
      bets: simulationBets.map((b) => ({ ...b, isRecommended: resolveIsRecommendedBet(b) })),
      lastResetAt: lastSimResetAt,
      wallet,
      equityCurve,
      stats: {
        count: simulationBets.length,
        settledCount: settled.length,
        wonCount: won,
        hitRatePct: settled.length > 0 ? Number(((won / settled.length) * 100).toFixed(1)) : 0,
        totalStake: Number(totalStake.toFixed(2)),
        totalReturn: Number(totalReturn.toFixed(2)),
        netProfit: Number((totalReturn - totalStake).toFixed(2)),
        roiPct: totalStake > 0 ? Number((((totalReturn - totalStake) / totalStake) * 100).toFixed(2)) : 0,
      },
      autoBetting: {
        enabled: currentConfig.autoValidatePreStart !== false,
        leadSeconds: getEffectiveLeadSeconds(),
        lastCheckedAt: lastAutoBetCheckedAt,
        lastAutoPlacedAt: lastAutoBetPlacedAt,
        autoPlacedTodayCount,
        maxDailyAutoStakeEur,
        todayTotalStake,
        dailyLimitReached: maxDailyAutoStakeEur > 0 && todayTotalStake >= maxDailyAutoStakeEur - 0.001,
        autoLossLimitPct: lossState.limitPct,
        lossLimitLocked: lossState.locked,
        lossLimitBaselineBankroll: lossState.baselineBankroll,
        lossLimitTriggerFloorEur: lossState.triggerFloorEur,
        lossLimitCurrentLossEur: lossState.currentLossEur,
        lossLimitTriggeredAt,
        lossLimitResetAt,
        notifyNtfyEnabled: currentConfig.notifyNtfyEnabled === true,
        notifyNtfyTopic: currentConfig.notifyNtfyTopic ?? '',
        lastNotifiedAt,
      },
    };
  }

  app.post('/api/notifications/test', async (req, res) => {
    const requestedTopic =
      typeof req.body?.topic === 'string' ? req.body.topic : currentConfig.notifyNtfyTopic ?? '';
    const cleanTopic = sanitizeNtfyTopic(requestedTopic);
    if (!cleanTopic) {
      return res.status(400).json({
        error:
          'Nom de canal ntfy manquant ou invalide (6 à 64 caractères : lettres, chiffres, tirets - ou _).',
      });
    }

    const leadSec = getEffectiveLeadSeconds();
    const { title, message } = formatNtfyRaceMessage(
      {
        reunionNum: 1,
        courseNum: 4,
        hippodrome: 'Vincennes',
        title: 'Prix de Bretagne (Test)',
        startTime: new Date(Date.now() + leadSec * 1000).toISOString(),
      },
      [
        {
          format: 'SIMPLE_PLACE',
          selection: [7],
          selectionNames: ['HURRICANE WIND'],
          recommendedStake: 12,
          estOdds: 3.4,
        },
        {
          format: 'COUPLE_PLACE',
          selection: [7, 11],
          selectionNames: ['HURRICANE WIND', 'KILOWATT'],
          recommendedStake: 6,
          estOdds: 6.8,
        },
      ],
      leadSec,
    );

    try {
      await sendNtfyPush(cleanTopic, title, message);
      lastNotifiedAt = new Date().toISOString();
      savePersistedBets();
      res.json({ ok: true, topic: cleanTopic, message });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Échec d’envoi vers ntfy.sh.',
      });
    }
  });

  app.get('/api/simulation/bets', (_req, res) => {
    res.json(buildSimulationPayload());
  });

  app.post('/api/simulation/restore', (req, res) => {
    if (!engineResult) return res.status(503).json({ error: 'Moteur en cours de chargement' });
    const incoming = Array.isArray(req.body?.bets) ? (req.body.bets as SimulationBet[]) : [];
    const reqResetRaw = typeof req.body?.lastResetAt === 'string' ? req.body.lastResetAt : null;
    const reqResetMs = reqResetRaw ? Date.parse(reqResetRaw) : 0;
    const curResetMs = lastSimResetAt ? Date.parse(lastSimResetAt) : 0;
    let restored = false;

    if (Number.isFinite(reqResetMs) && reqResetMs > curResetMs) {
      lastSimResetAt = new Date(reqResetMs).toISOString();
      const beforeCount = simulationBets.length;
      simulationBets = simulationBets.filter(
        (b) => typeof b.createdAt === 'string' && Date.parse(b.createdAt) > reqResetMs,
      );
      if (simulationBets.length === 0) {
        autoTriggeredRaceKeys.clear();
        lastAutoBetPlacedAt = null;
        lossLimitLocked = false;
        lossLimitBaselineBankroll = STARTING_SIM_BANKROLL;
        lossLimitTriggeredAt = null;
        lossLimitResetAt = lastSimResetAt;
      }
      if (beforeCount !== simulationBets.length || reqResetMs > curResetMs) {
        savePersistedBets();
        restored = true;
      }
    }

    if (incoming.length > 0) {
      const existingIds = new Set(simulationBets.map((b) => b.id));
      const resetMs = lastSimResetAt ? Date.parse(lastSimResetAt) : 0;
      const validNewBets: SimulationBet[] = [];
      for (const b of incoming) {
        if (
          !b ||
          typeof b.id !== 'string' ||
          existingIds.has(b.id) ||
          typeof b.raceKey !== 'string' ||
          !ALL_PMU_FORMATS.includes(b.betFormat) ||
          !Array.isArray(b.selection) ||
          !Number.isFinite(Number(b.stake)) ||
          Number(b.stake) <= 0
        ) {
          continue;
        }
        const betCreatedMs = typeof b.createdAt === 'string' ? Date.parse(b.createdAt) : NaN;
        if (resetMs > 0 && (!Number.isFinite(betCreatedMs) || betCreatedMs <= resetMs)) {
          continue;
        }
        const raceRef = { raceId: b.raceId, raceKey: b.raceKey, raceDate: b.raceDate };
        if (
          hasDuplicateSimulationBet(simulationBets, raceRef, b.betFormat, b.selection) ||
          hasDuplicateSimulationBet(validNewBets, raceRef, b.betFormat, b.selection)
        ) {
          continue;
        }
        existingIds.add(b.id);
        validNewBets.push(b);
      }
      if (validNewBets.length > 0) {
        simulationBets = [...simulationBets, ...validNewBets].sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
        );
        settlePendingBetsFromEngine();
        savePersistedBets();
        restored = true;
      }
    }
    res.json({ restored, ...buildSimulationPayload() });
  });

  app.post('/api/simulation/bets', async (req, res) => {
    if (!engineResult) return res.status(503).json({ error: 'Moteur en cours de chargement' });
    const raceId = Number(req.body?.raceId);
    const betFormat = req.body?.betFormat as BetFormat;
    const selection: number[] = Array.isArray(req.body?.selection)
      ? req.body.selection.map((n: unknown) => Number(n)).filter((n: number) => Number.isFinite(n) && n > 0)
      : [];
    const stake = Number(req.body?.stake);

    if (!Number.isFinite(raceId) || !ALL_PMU_FORMATS.includes(betFormat) || selection.length === 0) {
      return res.status(400).json({ error: 'Paramètres de ticket invalides.' });
    }

    await refreshSingleRaceLiveIfNeeded(raceId);

    let detail = engineResult.raceDetailsById.get(raceId);
    if (!detail) {
      const raw = engineResult.rawRaceById.get(raceId);
      if (raw) detail = engineResult.scoreOnDemand(raw);
    }
    if (!detail) {
      return res.status(404).json({ error: 'Course introuvable dans l’historique.' });
    }

    const bettingStatus = getRaceBettingStatus(detail);
    if (!bettingStatus.allowed) {
      return res.status(400).json({ error: bettingStatus.reason || 'Mises fermées : le départ de la course est atteint.' });
    }

    if (hasDuplicateSimulationBet(simulationBets, detail, betFormat, selection)) {
      return res.status(409).json({
        error: 'Ce pari existe déjà sur cette course (doublon interdit, même si la mise ou la cote change).',
      });
    }

    const effectiveRunnersCount = Math.min(detail.runnersCount || detail.runners.length, detail.runners.length);
    const pmuCheck = validatePmuBet({
      format: betFormat,
      runnersCount: effectiveRunnersCount,
      isEventRace: Boolean(detail.isEventRace),
      runnerNumbers: detail.runners.map((r) => r.numPmu),
      selection,
      stake,
    });
    if (!pmuCheck.valid) {
      return res.status(400).json({ error: pmuCheck.reason || 'Règles PMU non respectées.' });
    }

    const { wallet } = computeSimulationWalletAndCurve();
    if (stake > wallet.availableBalance + 0.001) {
      return res.status(400).json({
        error: `Solde disponible insuffisant (${wallet.availableBalance.toFixed(2)} € disponibles sur le portefeuille).`,
      });
    }

    // Match recommended ticket if identical, otherwise estimate odds & probability directly via shared PMU model
    const orderedFormat = PMU_RULES[betFormat]?.ordered ?? false;
    const matched = detail.tickets.find(
      (t) =>
        t.format === betFormat &&
        t.selection.length === selection.length &&
        (orderedFormat
          ? t.selection.every((n, i) => n === selection[i])
          : t.selection.every((n) => selection.includes(n))),
    );

    const estimated = matched ? null : estimateSelectionMetrics(detail.runners, betFormat, selection);
    const modelProb = matched?.modelProb ?? estimated?.modelProb ?? 0.08;
    const oddsAtBet = matched?.estOdds ?? estimated?.estOdds ?? 6.0;
    const selectedRunners = selection
      .map((num) => detail.runners.find((r) => r.numPmu === num))
      .filter((r): r is NonNullable<typeof r> => Boolean(r));

    const kellyEval = computeFractionalKellyStake(modelProb, oddsAtBet, betFormat, currentConfig);
    const settled = settleSimulationBet(betFormat, selection, stake, oddsAtBet, detail);
    const sep = PMU_RULES[betFormat].ordered ? ' → ' : ' · ';

    const selectionLabel =
      selectedRunners.length > 0
        ? selectedRunners.map((r) => `#${r.numPmu} ${r.horseName}`).join(sep)
        : selection.map((n) => `#${n}`).join(sep);

    const bet: SimulationBet = {
      id: crypto.randomBytes(5).toString('hex'),
      raceId: detail.raceId,
      raceKey: detail.raceKey,
      raceTitle: detail.title,
      hippodrome: detail.hippodrome,
      raceDate: detail.raceDate,
      raceStartTime: detail.startTime,
      betFormat,
      selection,
      selectionLabel,
      stake: Number(stake.toFixed(2)),
      oddsAtBet: Number(oddsAtBet.toFixed(2)),
      modelProb: Number(modelProb.toFixed(4)),
      evExpected: Number((estimated?.ev ?? kellyEval.ev).toFixed(4)),
      kellyRecommended: kellyEval.stake,
      isRecommended: Boolean(matched),
      status: settled.status,
      winRank: settled.winRank,
      payoutReturn: settled.payoutReturn,
      netProfit: settled.netProfit,
      frozenAt: detail.frozenAt,
      createdAt: new Date().toISOString(),
    };

    simulationBets = [bet, ...simulationBets];
    savePersistedBets();
    res.status(201).json(bet);
  });

  app.post('/api/simulation/place-recommended', async (req, res) => {
    if (!engineResult) return res.status(503).json({ error: 'Moteur en cours de chargement' });
    const raceId = Number(req.body?.raceId);
    if (!Number.isFinite(raceId)) return res.status(400).json({ error: 'Identifiant de course invalide.' });

    await refreshSingleRaceLiveIfNeeded(raceId);

    let detail = engineResult.raceDetailsById.get(raceId);
    if (!detail) {
      const raw = engineResult.rawRaceById.get(raceId);
      if (raw) detail = engineResult.scoreOnDemand(raw);
    }
    if (!detail) return res.status(404).json({ error: 'Course introuvable.' });

    const bettingStatus = getRaceBettingStatus(detail);
    if (!bettingStatus.allowed) {
      return res.status(400).json({ error: bettingStatus.reason || 'Mises fermées : le départ de la course est atteint.' });
    }

    const result = placeRecommendedTicketsForRaceInternal(detail, {
      autoPlaced: false,
      allowPartialBudget: false,
    });
    if (result.insufficientBalanceError) {
      return res.status(400).json({ error: result.insufficientBalanceError });
    }
    if (result.placedCount === 0) {
      return res.json({ placedCount: 0, totalStakePlaced: 0 });
    }
    res.status(201).json({
      placedCount: result.placedCount,
      totalStakePlaced: result.totalStakePlaced,
      bets: result.bets,
    });
  });

  app.post('/api/simulation/place-all-recommended', (req, res) => {
    if (!engineResult) return res.status(503).json({ error: 'Moteur en cours de chargement' });
    const activeTodayDate = getActiveTodayDate();
    const discipline = typeof req.body?.discipline === 'string' ? req.body.discipline.toUpperCase() : 'ALL';
    const search = typeof req.body?.search === 'string' ? req.body.search.trim().toLowerCase() : '';
    const onlySteamers = req.body?.onlySteamers === true;

    let todayRaces = engineResult.raceSummaries.filter(
      (r) => r.raceDate === activeTodayDate && r.recommendedTicketsCount > 0,
    );
    if (discipline !== 'ALL' && ['ATTELE', 'MONTE', 'PLAT', 'OBSTACLE'].includes(discipline)) {
      todayRaces = todayRaces.filter((r) => r.discipline === (discipline as Discipline));
    }
    if (onlySteamers) {
      todayRaces = todayRaces.filter((r) => r.hasLateSteamer);
    }
    if (search) {
      todayRaces = todayRaces.filter(
        (r) =>
          r.hippodrome.toLowerCase().includes(search) ||
          r.title.toLowerCase().includes(search) ||
          r.raceKey.toLowerCase().includes(search) ||
          `r${r.reunionNum}c${r.courseNum}`.includes(search) ||
          r.raceDate.includes(search) ||
          r.topWinPick.horseName.toLowerCase().includes(search),
      );
    }
    todayRaces = todayRaces.sort((a, b) => {
      if (a.isFinished !== b.isFinished) return a.isFinished ? 1 : -1;
      const ta = Date.parse(a.startTime);
      const tb = Date.parse(b.startTime);
      const va = Number.isFinite(ta) ? ta : Number.MAX_SAFE_INTEGER;
      const vb = Number.isFinite(tb) ? tb : Number.MAX_SAFE_INTEGER;
      if (va !== vb) return va - vb;
      return a.reunionNum - b.reunionNum || a.courseNum - b.courseNum || a.raceId - b.raceId;
    });

    const { wallet } = computeSimulationWalletAndCurve();
    let remainingBalance = wallet.availableBalance;
    const createdBets: SimulationBet[] = [];
    let skippedForBalanceCount = 0;
    let skippedTooCloseCount = 0;

    for (const summary of todayRaces) {
      if (!getRaceBettingStatus(summary).allowed) {
        skippedTooCloseCount++;
        continue;
      }

      let detail = engineResult.raceDetailsById.get(summary.raceId);
      if (!detail) {
        const raw = engineResult.rawRaceById.get(summary.raceId);
        if (raw) detail = engineResult.scoreOnDemand(raw);
      }
      if (!detail || !getRaceBettingStatus(detail).allowed) {
        skippedTooCloseCount++;
        continue;
      }

      const effectiveRunnersCount = Math.min(detail.runnersCount || detail.runners.length, detail.runners.length);
      const runnerNumbers = detail.runners.map((r) => r.numPmu);

      for (const t of detail.tickets) {
        if (
          hasDuplicateSimulationBet(simulationBets, detail, t.format, t.selection) ||
          hasDuplicateSimulationBet(createdBets, detail, t.format, t.selection)
        ) {
          continue;
        }

        const check = validatePmuBet({
          format: t.format,
          runnersCount: effectiveRunnersCount,
          isEventRace: Boolean(detail.isEventRace),
          runnerNumbers,
          selection: t.selection,
          stake: t.recommendedStake,
        });
        if (!check.valid) continue;

        const stake = Number(t.recommendedStake.toFixed(2));
        if (stake > remainingBalance + 0.001) {
          skippedForBalanceCount++;
          continue;
        }

        remainingBalance = Number((remainingBalance - stake).toFixed(2));

        const settled = settleSimulationBet(t.format, t.selection, stake, t.estOdds, detail);
        const sep = PMU_RULES[t.format].ordered ? ' → ' : ' · ';
        const selectionLabel = t.selection
          .map((num, idx) => `#${num} ${t.selectionNames[idx] || ''}`.trim())
          .join(sep);

        createdBets.push({
          id: crypto.randomBytes(5).toString('hex'),
          raceId: detail.raceId,
          raceKey: detail.raceKey,
          raceTitle: detail.title,
          hippodrome: detail.hippodrome,
          raceDate: detail.raceDate,
          raceStartTime: detail.startTime,
          betFormat: t.format,
          selection: t.selection,
          selectionLabel,
          stake,
          oddsAtBet: Number(t.estOdds.toFixed(2)),
          modelProb: t.modelProb,
          evExpected: t.ev,
          kellyRecommended: stake,
          isRecommended: true,
          status: settled.status,
          winRank: settled.winRank,
          payoutReturn: settled.payoutReturn,
          netProfit: settled.netProfit,
          frozenAt: detail.frozenAt,
          createdAt: new Date().toISOString(),
        });
      }
    }

    if (createdBets.length === 0 && skippedForBalanceCount > 0) {
      return res.status(400).json({
        error: `Solde disponible insuffisant (${wallet.availableBalance.toFixed(2)} € disponibles) pour engager les paris recommandés restants.`,
      });
    }

    const totalStakePlaced = Number(createdBets.reduce((s, b) => s + b.stake, 0).toFixed(2));
    if (createdBets.length > 0) {
      simulationBets = [...createdBets.reverse(), ...simulationBets];
      savePersistedBets();
    }

    res.status(createdBets.length > 0 ? 201 : 200).json({
      placedCount: createdBets.length,
      skippedForBalanceCount,
      skippedTooCloseCount,
      totalStakePlaced,
      bets: createdBets,
    });
  });

  app.post('/api/simulation/place-scenario', async (req, res) => {
    if (!engineResult) return res.status(503).json({ error: 'Moteur en cours de chargement' });
    const items: Array<{
      raceId: number;
      legs: Array<{ format: BetFormat; selection: number[]; stake: number }>;
    }> = Array.isArray(req.body?.items)
      ? req.body.items
      : req.body?.raceId && Array.isArray(req.body?.legs)
        ? [{ raceId: Number(req.body.raceId), legs: req.body.legs }]
        : [];

    if (items.length === 0) {
      return res.status(400).json({ error: 'Aucun ticket de scénario fourni.' });
    }

    const scaleToWallet = req.body?.scaleToWallet !== false;
    const { wallet } = computeSimulationWalletAndCurve();
    let remainingBalance = wallet.availableBalance;

    // Flatten candidate legs after refreshing open races
    const candidates: Array<{
      detail: RaceDetail;
      format: BetFormat;
      selection: number[];
      stake: number;
    }> = [];

    for (const item of items) {
      const raceId = Number(item.raceId);
      if (!Number.isFinite(raceId) || !Array.isArray(item.legs)) continue;
      await refreshSingleRaceLiveIfNeeded(raceId);
      const detail = findRaceDetailByIdOrKey(raceId);
      if (!detail || !getRaceBettingStatus(detail).allowed) continue;

      for (const leg of item.legs) {
        const format = leg.format;
        const selection = Array.isArray(leg.selection)
          ? leg.selection.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0)
          : [];
        const stake = Number(leg.stake);
        if (!ALL_PMU_FORMATS.includes(format) || selection.length === 0 || !Number.isFinite(stake)) continue;
        if (hasDuplicateSimulationBet(simulationBets, detail, format, selection)) continue;
        if (candidates.some((c) => isSameRaceIdentity(c.detail, detail) && normalizeBetSelectionKey(c.format, c.selection) === normalizeBetSelectionKey(format, selection))) {
          continue;
        }
        candidates.push({ detail, format, selection, stake });
      }
    }

    if (candidates.length === 0) {
      return res.status(400).json({ error: 'Aucun nouveau pari disponible pour ce scénario (déjà validés ou départ atteint).' });
    }

    const rawTotalStake = candidates.reduce((s, c) => s + c.stake, 0);
    const scaleFactor =
      scaleToWallet && rawTotalStake > remainingBalance && remainingBalance > 0
        ? (remainingBalance * 0.96) / rawTotalStake
        : 1;

    const createdBets: SimulationBet[] = [];
    let skippedCount = 0;

    for (const c of candidates) {
      const { detail, format, selection } = c;
      const effRunners = Math.min(detail.runnersCount || detail.runners.length, detail.runners.length);
      const runnerNumbers = detail.runners.map((r) => r.numPmu);
      const rule = PMU_RULES[format];
      const minStake =
        rule.flexiAllowed && selection.length > rule.selectionSize
          ? Math.max(rule.minStakeEur, Math.ceil((c.stake * scaleFactor) * 2) / 2)
          : rule.minStakeEur;

      const scaledRaw = Math.max(minStake, Math.round(c.stake * scaleFactor * 2) / 2);
      const check = validatePmuBet({
        format,
        runnersCount: effRunners,
        isEventRace: Boolean(detail.isEventRace),
        runnerNumbers,
        selection,
        stake: scaledRaw,
      });

      const finalStake = check.valid ? scaledRaw : c.stake;
      const finalCheck = check.valid
        ? check
        : validatePmuBet({
            format,
            runnersCount: effRunners,
            isEventRace: Boolean(detail.isEventRace),
            runnerNumbers,
            selection,
            stake: finalStake,
          });

      if (!finalCheck.valid || finalStake > remainingBalance + 0.001) {
        skippedCount++;
        continue;
      }

      remainingBalance = Number((remainingBalance - finalStake).toFixed(2));
      const matched = detail.tickets.find(
        (t) =>
          t.format === format &&
          t.selection.length === selection.length &&
          (rule.ordered
            ? t.selection.every((n, i) => n === selection[i])
            : t.selection.every((n) => selection.includes(n))),
      );
      const estimated = matched ? null : estimateSelectionMetrics(detail.runners, format, selection);
      const modelProb = matched?.modelProb ?? estimated?.modelProb ?? 0.1;
      const oddsAtBet = matched?.estOdds ?? estimated?.estOdds ?? 5.0;
      const kellyEval = computeFractionalKellyStake(modelProb, oddsAtBet, format, currentConfig);
      const settled = settleSimulationBet(format, selection, finalStake, oddsAtBet, detail);
      const sep = rule.ordered ? ' → ' : ' · ';
      const selectionLabel = selection
        .map((num) => {
          const r = detail.runners.find((x) => x.numPmu === num);
          return r ? `#${r.numPmu} ${r.horseName}` : `#${num}`;
        })
        .join(sep);

      createdBets.push({
        id: crypto.randomBytes(5).toString('hex'),
        raceId: detail.raceId,
        raceKey: detail.raceKey,
        raceTitle: detail.title,
        hippodrome: detail.hippodrome,
        raceDate: detail.raceDate,
        raceStartTime: detail.startTime,
        betFormat: format,
        selection,
        selectionLabel,
        stake: Number(finalStake.toFixed(2)),
        oddsAtBet: Number(oddsAtBet.toFixed(2)),
        modelProb: Number(modelProb.toFixed(4)),
        evExpected: Number((estimated?.ev ?? kellyEval.ev).toFixed(4)),
        kellyRecommended: kellyEval.stake,
        isRecommended: true,
        status: settled.status,
        winRank: settled.winRank,
        payoutReturn: settled.payoutReturn,
        netProfit: settled.netProfit,
        frozenAt: detail.frozenAt,
        createdAt: new Date().toISOString(),
      });
    }

    if (createdBets.length === 0) {
      return res.status(400).json({
        error: `Solde disponible insuffisant (${wallet.availableBalance.toFixed(2)} € disponibles) ou mises fermées pour ce scénario.`,
      });
    }

    simulationBets = [...createdBets.reverse(), ...simulationBets];
    savePersistedBets();

    const totalStakePlaced = Number(createdBets.reduce((s, b) => s + b.stake, 0).toFixed(2));
    res.status(201).json({
      placedCount: createdBets.length,
      skippedCount,
      totalStakePlaced,
      bets: createdBets,
    });
  });

  app.post('/api/simulation/reset-loss-limit', (_req, res) => {
    const { wallet } = computeSimulationWalletAndCurve();
    lossLimitLocked = false;
    lossLimitBaselineBankroll = wallet.currentBankroll;
    lossLimitTriggeredAt = null;
    lossLimitResetAt = new Date().toISOString();
    savePersistedBets();
    if (!isBooting && engineResult && currentConfig.autoValidatePreStart !== false) {
      setImmediate(() => void runAutoValidatePreStartTick());
    }
    res.json({ ok: true, ...buildSimulationPayload() });
  });

  app.post('/api/simulation/reset', (req, res) => {
    const clientResetMs = typeof req.body?.resetAt === 'string' ? Date.parse(req.body.resetAt) : 0;
    const prevResetMs = lastSimResetAt ? Date.parse(lastSimResetAt) : 0;
    const effectiveResetMs = Math.max(
      Date.now(),
      Number.isFinite(clientResetMs) ? clientResetMs : 0,
      Number.isFinite(prevResetMs) ? prevResetMs + 1 : 0,
    );
    simulationBets = [];
    autoTriggeredRaceKeys.clear();
    lastAutoBetPlacedAt = null;
    lastSimResetAt = new Date(effectiveResetMs).toISOString();
    lossLimitLocked = false;
    lossLimitBaselineBankroll = STARTING_SIM_BANKROLL;
    lossLimitTriggeredAt = null;
    lossLimitResetAt = lastSimResetAt;
    savePersistedBets();
    res.json({ ok: true, ...buildSimulationPayload() });
  });

  app.delete('/api/simulation/bets/:id', (req, res) => {
    const id = req.params.id;
    if (id === 'all') {
      const deletedCount = simulationBets.length;
      simulationBets = [];
      savePersistedBets();
      return res.json({ ok: true, deletedCount });
    }
    if (id === 'pending') {
      const before = simulationBets.length;
      simulationBets = simulationBets.filter((b) => b.status !== 'PENDING');
      const deletedCount = before - simulationBets.length;
      savePersistedBets();
      return res.json({ ok: true, deletedCount });
    }
    simulationBets = simulationBets.filter((b) => b.id !== id);
    savePersistedBets();
    res.json({ ok: true });
  });

  app.get('/api/schema-sql', (_req, res) => {
    let v1Sql = '';
    try {
      v1Sql = fs.readFileSync(
        path.resolve(process.cwd(), 'public/assets/aistudio/turfprob-supabase-schema_877f62a6.sql'),
        'utf8',
      );
    } catch {
      v1Sql = '-- Schéma V1 indisponible';
    }
    res.json({
      v1: v1Sql,
      v2: SUPABASE_SCHEMA_V2_SQL,
    });
  });

  // Vite dev middleware or static dist in production
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[TurfProb RV] Server listening on http://0.0.0.0:${PORT}`);
    // Boot Walk-Forward engine right after port binds
    setImmediate(() => bootEngine());
  });
}

startServer();
