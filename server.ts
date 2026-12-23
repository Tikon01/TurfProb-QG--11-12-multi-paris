import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import * as webPush from 'web-push';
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
  WalkForwardOptimizationResult,
} from './src/types/turf.ts';
import { loadHistoricalDataset, type LoadedDataset, type RawRace, type RawRaceRealPayouts } from './server/engine/csvLoader.ts';
import {
  getParisTodayDate,
  mergeCachedPmuRacesIntoDataset,
  recomputeDatasetMeta,
  syncLiveOddsForRace,
  syncLiveOddsForTodayOpenRaces,
  syncPmuWithDataset,
  type PmuSyncResult,
} from './server/engine/pmuSync.ts';
import {
  ALL_FORMATS,
  computeFractionalKellyStake,
  resolveRealPayoutReturn,
} from './server/engine/exoticsKelly.ts';
import {
  ALL_PMU_FORMATS,
  estimateSelectionMetrics,
  getBetSelectionSignature,
  getRaceBettingStatus,
  getTicketSignature,
  PMU_RULES,
  scaleStakeToSimBankroll,
  settlePmuBet,
  STARTING_SIM_BANKROLL,
  validatePmuBet,
} from './src/lib/pmuRules.ts';
import { writeJsonAtomic } from './server/fsAtomic.ts';
import {
  DEFAULT_ENGINE_CONFIG,
  optimizeWalkForwardConfigAsync,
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
const WEB_PUSH_PATH = path.join(DATA_DIR, 'web-push.json');
const TELEGRAM_CONFIG_PATH = path.join(DATA_DIR, 'telegram-config.json');
const CRON_SECRET_PATH = path.join(DATA_DIR, 'cron-secret.json');
const PRESTART_SNAPSHOTS_PATH = path.join(DATA_DIR, 'prestart-snapshots.json');
const PRESTART_TRUTH_ARCHIVE_PATH = path.join(DATA_DIR, 'prestart-truth-archive.json');

interface PreStartTruthCheckpoint {
  capturedAt: string;
  secondsToStart: number;
  runners: Array<{
    numPmu: number;
    horseName: string;
    currentOdds: number;
    internetOdds?: number;
    livePlaceOdds?: number;
    winProb: number;
    placeProb: number;
    estPlaceOdds: number;
    winEv: number;
    placeEv: number;
    consensus?: number;
  }>;
  tickets: Array<{
    format: BetFormat;
    selection: number[];
    estOdds: number;
    ev: number;
    modelProb: number;
    recommendedStake: number;
    recommendedPool?: PmuPool;
  }>;
}

interface PreStartTruthEntry {
  raceKey: string;
  raceDate: string;
  hippodrome: string;
  country: string;
  discipline: Discipline;
  allocation: number;
  runnersCount: number;
  startTime: string;
  t5?: PreStartTruthCheckpoint;
  t1?: PreStartTruthCheckpoint;
  latestPreStart?: PreStartTruthCheckpoint;
  officialOrder?: number[];
  realPayouts?: RawRaceRealPayouts;
  settledAt?: string;
}

const preStartSnapshots = new Map<string, RaceDetail>();
let preStartSnapshotsSaveTimer: ReturnType<typeof setTimeout> | null = null;
const preStartTruthArchive = new Map<string, PreStartTruthEntry>();
let preStartTruthSaveTimer: ReturnType<typeof setTimeout> | null = null;

function normalizePreStartRaceKey(raceKey: string): string {
  return raceKey.trim().toUpperCase();
}

function loadPreStartTruthArchive(): void {
  try {
    if (!fs.existsSync(PRESTART_TRUTH_ARCHIVE_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(PRESTART_TRUTH_ARCHIVE_PATH, 'utf8')) as {
      entries?: Record<string, PreStartTruthEntry>;
    };
    const rows = raw?.entries && typeof raw.entries === 'object' ? Object.entries(raw.entries) : [];
    const cutoffDate = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
    preStartTruthArchive.clear();
    for (const [k, entry] of rows) {
      if (!entry || typeof entry !== 'object' || typeof entry.raceDate !== 'string') continue;
      if (entry.raceDate < cutoffDate) continue;
      preStartTruthArchive.set(normalizePreStartRaceKey(k), entry);
    }
  } catch (err) {
    console.error('[TurfProb RV] Failed to load pre-start truth archive:', err);
  }
}

function flushPreStartTruthArchiveToDisk(): void {
  if (preStartTruthSaveTimer) {
    clearTimeout(preStartTruthSaveTimer);
    preStartTruthSaveTimer = null;
  }
  try {
    const cutoffDate = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
    const out: Record<string, PreStartTruthEntry> = {};
    for (const [key, entry] of preStartTruthArchive.entries()) {
      if (typeof entry.raceDate === 'string' && entry.raceDate < cutoffDate) {
        preStartTruthArchive.delete(key);
        continue;
      }
      out[key] = entry;
    }
    writeJsonAtomic(PRESTART_TRUTH_ARCHIVE_PATH, {
      savedAt: new Date().toISOString(),
      totalArchivedRaces: Object.keys(out).length,
      entries: out,
    });
  } catch (err) {
    console.error('[TurfProb RV] Failed to persist pre-start truth archive:', err);
  }
}

function schedulePreStartTruthSave(immediate = false): void {
  if (immediate) {
    flushPreStartTruthArchiveToDisk();
    return;
  }
  if (preStartTruthSaveTimer) return;
  preStartTruthSaveTimer = setTimeout(() => {
    flushPreStartTruthArchiveToDisk();
  }, 3_000);
}

function recordPreStartTruthCheckpoint(
  detail: RaceDetail | undefined | null,
  rawRace?: RawRace | null,
  forceSave = false,
): void {
  if (!detail || detail.isFinished) return;
  if (detail.country && detail.country.trim().toUpperCase() !== 'FRA') return;
  const key = normalizePreStartRaceKey(detail.raceKey);
  if (!key) return;
  const startMs = Date.parse(detail.startTime);
  if (!Number.isFinite(startMs)) return;
  const secToStart = Math.round((startMs - Date.now()) / 1000);
  if (secToStart < 10) return;

  const rawByNum = new Map<number, RawRace['runners'][number]>();
  if (rawRace) {
    for (const rr of rawRace.runners) rawByNum.set(rr.numPmu, rr);
  }

  const checkpoint: PreStartTruthCheckpoint = {
    capturedAt: new Date().toISOString(),
    secondsToStart: secToStart,
    runners: detail.runners.map((r) => {
      const rr = rawByNum.get(r.numPmu);
      return {
        numPmu: r.numPmu,
        horseName: r.horseName,
        currentOdds: r.currentOdds,
        internetOdds: rr?.internetOdds ?? r.signals.internetOdds,
        livePlaceOdds: rr?.livePlaceOdds,
        winProb: r.winProb,
        placeProb: r.placeProb,
        estPlaceOdds: r.estPlaceOdds,
        winEv: r.winEv,
        placeEv: r.placeEv,
        consensus: r.signals.signalConsensus,
      };
    }),
    tickets: detail.tickets.map((t) => ({
      format: t.format,
      selection: [...t.selection],
      estOdds: t.estOdds,
      ev: t.ev,
      modelProb: t.modelProb,
      recommendedStake: t.recommendedStake,
      recommendedPool: t.recommendedPool,
    })),
  };

  let entry = preStartTruthArchive.get(key);
  if (!entry) {
    entry = {
      raceKey: key,
      raceDate: detail.raceDate,
      hippodrome: detail.hippodrome,
      country: detail.country || 'FRA',
      discipline: detail.discipline,
      allocation: detail.allocation,
      runnersCount: detail.runnersCount,
      startTime: detail.startTime,
    };
    preStartTruthArchive.set(key, entry);
  }

  let changed = false;
  // Freeze T-5 min checkpoint cleanly once inside 3m..8m window
  if (secToStart <= 480 && secToStart >= 180) {
    if (!entry.t5 || Math.abs(secToStart - 300) < Math.abs(entry.t5.secondsToStart - 300)) {
      entry.t5 = checkpoint;
      changed = true;
    }
  }
  // Freeze T-1 min checkpoint cleanly once inside 10s..110s window
  if (secToStart <= 110 && secToStart >= 10) {
    if (!entry.t1 || Math.abs(secToStart - 60) < Math.abs(entry.t1.secondsToStart - 60)) {
      entry.t1 = checkpoint;
      changed = true;
    }
  }
  // Always keep latest pre-start fallback while >= 15s before start
  if (secToStart >= 15) {
    entry.latestPreStart = checkpoint;
    changed = true;
  }
  if (changed) {
    schedulePreStartTruthSave(forceSave);
  }
}

function settlePreStartTruthArchiveFromEngine(): void {
  if (!engineResult || preStartTruthArchive.size === 0) return;
  let updated = false;
  for (const raw of engineResult.rawRaceById.values()) {
    if (!raw.isFinished || raw.officialOrder.length === 0) continue;
    const key = normalizePreStartRaceKey(raw.raceKey);
    const entry = preStartTruthArchive.get(key);
    if (!entry) continue;
    const hasNewOrder = !entry.officialOrder || entry.officialOrder.length === 0;
    const hasNewPayouts =
      Boolean(raw.realPayouts && Object.keys(raw.realPayouts).length > 0) &&
      (!entry.realPayouts || Object.keys(entry.realPayouts).length < Object.keys(raw.realPayouts!).length);
    if (hasNewOrder || hasNewPayouts) {
      entry.officialOrder = [...raw.officialOrder];
      if (raw.realPayouts && Object.keys(raw.realPayouts).length > 0) {
        entry.realPayouts = { ...raw.realPayouts };
      }
      entry.settledAt = new Date().toISOString();
      updated = true;
    }
  }
  if (updated) {
    schedulePreStartTruthSave(false);
  }
}

function loadPreStartSnapshots(): void {
  loadPreStartTruthArchive();
  try {
    if (!fs.existsSync(PRESTART_SNAPSHOTS_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(PRESTART_SNAPSHOTS_PATH, 'utf8')) as {
      snapshots?: Record<string, RaceDetail>;
    };
    const entries = raw?.snapshots && typeof raw.snapshots === 'object' ? Object.entries(raw.snapshots) : [];
    const cutoffDate = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    preStartSnapshots.clear();
    for (const [k, detail] of entries) {
      if (!detail || typeof detail !== 'object' || !Array.isArray(detail.runners) || !Array.isArray(detail.tickets)) {
        continue;
      }
      if (typeof detail.raceDate === 'string' && detail.raceDate < cutoffDate) continue;
      preStartSnapshots.set(normalizePreStartRaceKey(k), detail);
    }
  } catch (err) {
    console.error('[TurfProb RV] Failed to load pre-start snapshots:', err);
  }
}

function flushPreStartSnapshotsToDisk(): void {
  if (preStartSnapshotsSaveTimer) {
    clearTimeout(preStartSnapshotsSaveTimer);
    preStartSnapshotsSaveTimer = null;
  }
  try {
    const cutoffDate = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    const out: Record<string, RaceDetail> = {};
    for (const [key, detail] of preStartSnapshots.entries()) {
      if (typeof detail.raceDate === 'string' && detail.raceDate < cutoffDate) {
        preStartSnapshots.delete(key);
        continue;
      }
      out[key] = detail;
    }
    writeJsonAtomic(PRESTART_SNAPSHOTS_PATH, { savedAt: new Date().toISOString(), snapshots: out });
  } catch (err) {
    console.error('[TurfProb RV] Failed to persist pre-start snapshots:', err);
  }
}

function schedulePreStartSnapshotsSave(immediate = false): void {
  if (immediate) {
    flushPreStartSnapshotsToDisk();
    return;
  }
  if (preStartSnapshotsSaveTimer) return;
  preStartSnapshotsSaveTimer = setTimeout(() => {
    flushPreStartSnapshotsToDisk();
  }, 2_000);
}

function capturePreStartSnapshot(detail: RaceDetail | undefined | null, forceSave = false): void {
  if (!detail || detail.isFinished) return;
  const rawRace = engineResult?.rawRaceById.get(detail.raceId) ?? null;
  recordPreStartTruthCheckpoint(detail, rawRace, forceSave);
  const parisToday = getParisTodayDate();
  if (detail.raceDate !== parisToday) return;
  const key = normalizePreStartRaceKey(detail.raceKey);
  if (!key) return;

  // Never overwrite an already-captured pre-start snapshot once within 15s of departure or past start time
  const startMs = Date.parse(detail.startTime);
  if (Number.isFinite(startMs) && Date.now() > startMs - 15_000 && preStartSnapshots.has(key)) {
    return;
  }

  const snapshot: RaceDetail = {
    ...detail,
    isFinished: false,
    frozenAt: new Date().toISOString(),
    runners: detail.runners.map((r) => ({ ...r })),
    tickets: detail.tickets.map((t) => ({ ...t, selection: [...t.selection] })),
  };
  preStartSnapshots.set(key, snapshot);
  schedulePreStartSnapshotsSave(forceSave);
}

function captureAllTodayOpenSnapshots(): void {
  if (!engineResult) return;
  const parisToday = getParisTodayDate();
  for (const race of engineResult.rawRaceById.values()) {
    if (race.raceDate === parisToday && !race.isFinished) {
      const detail = engineResult.raceDetailsById.get(race.raceId);
      if (detail) capturePreStartSnapshot(detail, false);
    }
  }
}

function restoreFrozenPreStartSnapshotsToEngine(): void {
  if (!engineResult) return;
  const parisToday = getParisTodayDate();
  for (const race of engineResult.rawRaceById.values()) {
    const key = normalizePreStartRaceKey(race.raceKey);
    if (race.isFinished) {
      const frozen = preStartSnapshots.get(key);
      if (frozen) {
        engineResult.applyFrozenPreStartDetail(race.raceId, frozen);
      }
    } else if (race.raceDate === parisToday) {
      const detail = engineResult.raceDetailsById.get(race.raceId);
      if (detail) capturePreStartSnapshot(detail, false);
    }
  }
  settlePreStartTruthArchiveFromEngine();
}

let cachedRuntimeCronSecret: string | null = null;
let lastExternalCronAt: string | null = null;

function loadOrProvisionCronSecret(): { secret: string; managedByEnv: boolean } {
  const envSecret = process.env.CRON_SECRET?.trim();
  if (envSecret && envSecret.length >= 12) {
    return { secret: envSecret, managedByEnv: true };
  }
  if (cachedRuntimeCronSecret) {
    return { secret: cachedRuntimeCronSecret, managedByEnv: false };
  }
  try {
    if (fs.existsSync(CRON_SECRET_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(CRON_SECRET_PATH, 'utf8')) as { secret?: unknown };
      if (typeof parsed.secret === 'string' && parsed.secret.trim().length >= 16) {
        cachedRuntimeCronSecret = parsed.secret.trim();
        return { secret: cachedRuntimeCronSecret, managedByEnv: false };
      }
    }
  } catch {
    // regenerate if corrupted
  }
  const generated = crypto.randomBytes(24).toString('hex');
  cachedRuntimeCronSecret = generated;
  try {
    writeJsonAtomic(CRON_SECRET_PATH, { secret: generated, createdAt: new Date().toISOString() }, true);
  } catch (err) {
    console.error('[TurfProb RV] Failed to persist cron secret:', err);
  }
  return { secret: generated, managedByEnv: false };
}

function rotateRuntimeCronSecret(): string {
  const generated = crypto.randomBytes(24).toString('hex');
  cachedRuntimeCronSecret = generated;
  writeJsonAtomic(CRON_SECRET_PATH, { secret: generated, rotatedAt: new Date().toISOString() }, true);
  return generated;
}

interface StoredTelegramConfig {
  enabled: boolean;
  userDisabled?: boolean;
  botToken: string;
  chatId: string;
  updatedAt: string | null;
}

let telegramConfig: StoredTelegramConfig = {
  enabled: false,
  userDisabled: false,
  botToken: '',
  chatId: '',
  updatedAt: null,
};

function sanitizeTelegramBotToken(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return /^\d{6,15}:[A-Za-z0-9_-]{25,60}$/.test(trimmed) ? trimmed : '';
}

function sanitizeTelegramChatId(raw: unknown): string {
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  const trimmed = String(raw).trim();
  return /^-?\d{5,20}$|^@[a-zA-Z0-9_]{5,32}$/.test(trimmed) ? trimmed : '';
}

function getTelegramBotId(token: string): string {
  const colonIdx = token.indexOf(':');
  return colonIdx > 0 ? token.slice(0, colonIdx).trim() : '';
}

function isSameAsTelegramBotId(token: string, chatId: string): boolean {
  const botId = getTelegramBotId(token);
  return Boolean(botId && chatId && chatId.trim() === botId);
}

function maskTelegramBotToken(token: string): string {
  if (!token) return '';
  const colonIdx = token.indexOf(':');
  if (colonIdx <= 0) return '••••••';
  const prefix = token.slice(0, colonIdx);
  const tail = token.slice(-4);
  return `${prefix}:•••••${tail}`;
}

function loadTelegramConfig(): void {
  const envToken = sanitizeTelegramBotToken(process.env.TELEGRAM_BOT_TOKEN);
  const rawEnvChatId = sanitizeTelegramChatId(process.env.TELEGRAM_CHAT_ID);
  const envChatId =
    rawEnvChatId && !isSameAsTelegramBotId(envToken, rawEnvChatId) ? rawEnvChatId : '';

  try {
    if (fs.existsSync(TELEGRAM_CONFIG_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(TELEGRAM_CONFIG_PATH, 'utf8')) as Partial<StoredTelegramConfig>;
      const botToken = sanitizeTelegramBotToken(parsed.botToken) || envToken;
      let chatId = sanitizeTelegramChatId(parsed.chatId);
      let cleanedOrHealed = false;
      if (isSameAsTelegramBotId(botToken, chatId)) {
        chatId = '';
        cleanedOrHealed = true;
      }
      if (!chatId && envChatId && !isSameAsTelegramBotId(botToken, envChatId)) {
        chatId = envChatId;
        cleanedOrHealed = true;
      }
      const userDisabled = parsed.userDisabled === true;
      const canEnable = Boolean(botToken && chatId && !isSameAsTelegramBotId(botToken, chatId));
      const enabled =
        canEnable && !userDisabled && (parsed.enabled === true || Boolean(envToken && envChatId));
      telegramConfig = {
        enabled,
        userDisabled,
        botToken,
        chatId,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
      };
      if (cleanedOrHealed || (enabled && parsed.enabled !== true)) {
        saveTelegramConfig();
      }
      return;
    }
  } catch {
    // ignore corrupted telegram config
  }

  if (envToken) {
    const canEnable = Boolean(envChatId && !isSameAsTelegramBotId(envToken, envChatId));
    telegramConfig = {
      enabled: canEnable && process.env.TELEGRAM_ENABLED !== 'false',
      userDisabled: false,
      botToken: envToken,
      chatId: envChatId,
      updatedAt: new Date().toISOString(),
    };
    saveTelegramConfig();
  }
}

async function autoHealTelegramChatIdIfNeeded(): Promise<void> {
  const cleanToken = sanitizeTelegramBotToken(telegramConfig.botToken);
  if (!cleanToken) return;
  if (telegramConfig.chatId && !isSameAsTelegramBotId(cleanToken, telegramConfig.chatId)) return;

  try {
    const resp = await fetch(`https://api.telegram.org/bot${cleanToken}/getUpdates?limit=25`, {
      signal: AbortSignal.timeout(8000),
    });
    const json = (await resp.json().catch(() => null)) as {
      ok?: boolean;
      result?: Array<{
        message?: {
          from?: { id?: number | string; is_bot?: boolean };
          chat?: { id?: number | string };
        };
        my_chat_member?: {
          chat?: { id?: number | string };
        };
      }>;
    } | null;
    if (!resp.ok || !json?.ok || !Array.isArray(json.result)) return;

    const botId = getTelegramBotId(cleanToken);
    const entries = [...json.result].reverse();
    for (const item of entries) {
      const c = item?.message?.chat || item?.my_chat_member?.chat;
      if (!c || c.id === undefined) continue;
      const cid = sanitizeTelegramChatId(c.id);
      if (!cid || cid === botId) continue;
      if (item?.message?.from?.is_bot && String(item.message.from.id) === cid) continue;
      telegramConfig = {
        enabled: telegramConfig.userDisabled !== true,
        userDisabled: Boolean(telegramConfig.userDisabled),
        botToken: cleanToken,
        chatId: cid,
        updatedAt: new Date().toISOString(),
      };
      saveTelegramConfig();
      console.log(`[TurfProb RV] Telegram Chat ID auto-détecté (${cid}), alertes actives=${telegramConfig.enabled}`);
      return;
    }
  } catch {
    // ignore transient network failure at boot
  }
}

function saveTelegramConfig(): void {
  try {
    writeJsonAtomic(TELEGRAM_CONFIG_PATH, telegramConfig, true);
  } catch (err) {
    console.error('[TurfProb RV] Failed to persist telegram config:', err);
  }
}

interface StoredWebPushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  deviceLabel?: string;
  createdAt: string;
}

let vapidKeys: { publicKey: string; privateKey: string } | null = null;
let pushSubscriptions: StoredWebPushSubscription[] = [];

function saveWebPushStore(): void {
  if (!vapidKeys) return;
  try {
    writeJsonAtomic(WEB_PUSH_PATH, { vapidKeys, subscriptions: pushSubscriptions }, true);
  } catch (err) {
    console.error('[TurfProb RV] Failed to persist web push store:', err);
  }
}

function ensureWebPushInitialized(): { publicKey: string; privateKey: string } {
  if (vapidKeys) return vapidKeys;
  const envPub = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPriv = process.env.VAPID_PRIVATE_KEY?.trim();
  let loadedSubs: StoredWebPushSubscription[] = [];
  let loadedKeys: { publicKey: string; privateKey: string } | null = null;

  try {
    if (fs.existsSync(WEB_PUSH_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(WEB_PUSH_PATH, 'utf8')) as {
        vapidKeys?: { publicKey?: string; privateKey?: string };
        subscriptions?: StoredWebPushSubscription[];
      };
      if (parsed.vapidKeys?.publicKey && parsed.vapidKeys?.privateKey) {
        loadedKeys = {
          publicKey: parsed.vapidKeys.publicKey,
          privateKey: parsed.vapidKeys.privateKey,
        };
      }
      if (Array.isArray(parsed.subscriptions)) {
        loadedSubs = parsed.subscriptions.filter(
          (s) =>
            s &&
            typeof s.endpoint === 'string' &&
            s.endpoint.startsWith('https://') &&
            s.keys &&
            typeof s.keys.p256dh === 'string' &&
            typeof s.keys.auth === 'string',
        );
      }
    }
  } catch {
    // ignore corrupted file
  }

  vapidKeys =
    envPub && envPriv
      ? { publicKey: envPub, privateKey: envPriv }
      : loadedKeys ?? webPush.generateVAPIDKeys();
  pushSubscriptions = loadedSubs;
  webPush.setVapidDetails('mailto:notifications@probqg.app', vapidKeys.publicKey, vapidKeys.privateKey);
  if (!loadedKeys || (envPub && envPriv)) {
    saveWebPushStore();
  }
  return vapidKeys;
}

let dataset: LoadedDataset | null = null;
let engineResult: WalkForwardEngineResult | null = null;
let isBooting = true;
let bootError: string | null = null;
let currentConfig: EngineConfig = { ...DEFAULT_ENGINE_CONFIG };
let configPersisted = false;
let configUserCustomized = false;
let configSavedAt: string | null = null;
let simulationBets: SimulationBet[] = [];
let lastSimResetAt: string | null = null;
let autoTriggeredRaceKeys = new Set<string>();
let notifiedRaceKeys = new Set<string>();
let notifiedBetKeys = new Set<string>();
let notifiedBetIds = new Set<string>();
const inFlightNotifiedKeys = new Set<string>();
let deletedBetIds = new Set<string>();
let deletedAutoBetKeys = new Set<string>();
let lastAutoBetCheckedAt: string | null = null;
let lastAutoBetPlacedAt: string | null = null;
let lastNotifiedAt: string | null = null;
let lossLimitLocked = false;
let lossLimitBaselineBankroll: number | null = null;
let lossLimitTriggeredAt: string | null = null;
let lossLimitResetAt: string | null = null;
let isAutoBetTickRunning = false;
let isNotifyTickRunning = false;
let activePreStartCyclePromise: Promise<void> | null = null;
let lastSyncedAt: string | null = null;
let lastCalibratedParisDate = '';
let activeSyncPromise: Promise<PmuSyncResult | null> | null = null;
let activeLiveOddsPromise: Promise<void> | null = null;
let pendingTrackRecordRecalibration = false;
const lastRaceLiveFetchMs = new Map<number, number>();
const loggedPreStartSkipReasons = new Set<string>();
interface PreStartDiagnosticEvent {
  at: string;
  raceKey: string;
  hippodrome: string;
  status: 'PLACED' | 'NO_TICKETS' | 'LOSS_LIMIT' | 'DAILY_CAP' | 'BUDGET_OR_DUP';
  detail: string;
}
let lastPreStartEvent: PreStartDiagnosticEvent | null = null;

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
    Math.abs((cfg.stakeScalePct ?? 100) - (DEFAULT_ENGINE_CONFIG.stakeScalePct ?? 100)) > 1e-6 ||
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
    (cfg.prioritizeHighHitFormats ?? true) !== (DEFAULT_ENGINE_CONFIG.prioritizeHighHitFormats ?? true) ||
    (cfg.focusTopModelHighHit ?? false) !== (DEFAULT_ENGINE_CONFIG.focusTopModelHighHit ?? false) ||
    (cfg.antiLateDriftFilter ?? false) !== (DEFAULT_ENGINE_CONFIG.antiLateDriftFilter ?? false) ||
    Math.round(cfg.targetRacesPerDay ?? 0) !== Math.round(DEFAULT_ENGINE_CONFIG.targetRacesPerDay ?? 0) ||
    (cfg.excludeForeignRaces ?? false) !== (DEFAULT_ENGINE_CONFIG.excludeForeignRaces ?? false) ||
    (cfg.includeOfflinePmu ?? false) !== (DEFAULT_ENGINE_CONFIG.includeOfflinePmu ?? false) ||
    (cfg.enableEnsembleModel ?? true) !== (DEFAULT_ENGINE_CONFIG.enableEnsembleModel ?? true) ||
    Math.abs((cfg.ensembleWeight ?? 0.22) - (DEFAULT_ENGINE_CONFIG.ensembleWeight ?? 0.22)) > 1e-4 ||
    (cfg.enablePariMutuelPoolModel ?? true) !== (DEFAULT_ENGINE_CONFIG.enablePariMutuelPoolModel ?? true) ||
    (cfg.enablePortfolioKelly ?? true) !== (DEFAULT_ENGINE_CONFIG.enablePortfolioKelly ?? true) ||
    Math.abs((cfg.maxRaceExposurePct ?? 0.07) - (DEFAULT_ENGINE_CONFIG.maxRaceExposurePct ?? 0.07)) > 1e-4 ||
    (cfg.enableRegimeFilter ?? true) !== (DEFAULT_ENGINE_CONFIG.enableRegimeFilter ?? true) ||
    (cfg.enableClvCalibration ?? true) !== (DEFAULT_ENGINE_CONFIG.enableClvCalibration ?? true) ||
    (cfg.excludeUnpredictableRaces ?? true) !== (DEFAULT_ENGINE_CONFIG.excludeUnpredictableRaces ?? true) ||
    (cfg.dynamicBankrollCompounding ?? true) !== (DEFAULT_ENGINE_CONFIG.dynamicBankrollCompounding ?? true) ||
    cfg.enabledFormats.length !== DEFAULT_ENGINE_CONFIG.enabledFormats.length ||
    cfg.enabledFormats.some((f) => !DEFAULT_ENGINE_CONFIG.enabledFormats.includes(f))
  );
}

function normalizeBetSelectionKey(format: BetFormat, selection: number[]): string {
  return getTicketSignature(format, selection);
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
          notifiedBetKeys?: unknown;
          notifiedBetIds?: unknown;
          deletedBetIds?: unknown;
          deletedAutoBetKeys?: unknown;
          lastNotifiedAt?: unknown;
          lossLimitLocked?: unknown;
          lossLimitBaselineBankroll?: unknown;
          lossLimitTriggeredAt?: unknown;
          lossLimitResetAt?: unknown;
        };
        lastSimResetAt = typeof wrapper.lastResetAt === 'string' ? wrapper.lastResetAt : null;
        if (Array.isArray(wrapper.autoTriggeredRaceKeys)) {
          autoTriggeredRaceKeys = new Set(
            wrapper.autoTriggeredRaceKeys
              .filter((k): k is string => typeof k === 'string' && k.length > 0)
              .map((k) => k.trim().toUpperCase()),
          );
        }
        if (Array.isArray(wrapper.notifiedRaceKeys)) {
          notifiedRaceKeys = new Set(
            wrapper.notifiedRaceKeys
              .filter((k): k is string => typeof k === 'string' && k.length > 0)
              .map((k) => k.trim().toUpperCase()),
          );
        }
        if (Array.isArray(wrapper.notifiedBetKeys)) {
          notifiedBetKeys = new Set(
            wrapper.notifiedBetKeys.filter((k): k is string => typeof k === 'string' && k.length > 0),
          );
        }
        if (Array.isArray(wrapper.notifiedBetIds)) {
          notifiedBetIds = new Set(
            wrapper.notifiedBetIds.filter((k): k is string => typeof k === 'string' && k.length > 0),
          );
        }
        if (Array.isArray(wrapper.deletedBetIds)) {
          deletedBetIds = new Set(
            wrapper.deletedBetIds.filter((k): k is string => typeof k === 'string' && k.length > 0),
          );
        }
        if (Array.isArray(wrapper.deletedAutoBetKeys)) {
          deletedAutoBetKeys = new Set(
            wrapper.deletedAutoBetKeys.filter((k): k is string => typeof k === 'string' && k.length > 0),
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
        const loaded = deduplicateSimulationBets(wrapper.bets.filter((b) => !deletedBetIds.has(b.id)));
        for (const b of loaded) {
          if (b.autoPlaced) {
            notifiedBetIds.add(b.id);
            notifiedBetKeys.add(makeNotifiedBetKey(b.raceKey, b.betFormat, b.selection));
            autoTriggeredRaceKeys.add(b.raceKey.trim().toUpperCase());
          }
        }
        return loaded;
      }
    }
  } catch {
    // ignore corrupted file
  }
  return [];
}

function savePersistedBets(): void {
  try {
    writeJsonAtomic(SIM_BETS_PATH, {
      bets: simulationBets,
      lastResetAt: lastSimResetAt,
      autoTriggeredRaceKeys: Array.from(autoTriggeredRaceKeys).slice(-400),
      notifiedRaceKeys: Array.from(notifiedRaceKeys).slice(-400),
      notifiedBetKeys: Array.from(notifiedBetKeys).slice(-800),
      notifiedBetIds: Array.from(notifiedBetIds).slice(-1200),
      deletedBetIds: Array.from(deletedBetIds).slice(-2000),
      deletedAutoBetKeys: Array.from(deletedAutoBetKeys).slice(-1000),
      lastNotifiedAt,
      lossLimitLocked,
      lossLimitBaselineBankroll,
      lossLimitTriggeredAt,
      lossLimitResetAt,
    });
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
  return { ...DEFAULT_ENGINE_CONFIG };
}

function savePersistedEngineConfig(cfg: EngineConfig, userCustomized = true): void {
  try {
    configPersisted = true;
    configUserCustomized = userCustomized;
    configSavedAt = new Date().toISOString();
    writeJsonAtomic(ENGINE_CONFIG_PATH, { config: cfg, savedAt: configSavedAt, userCustomized });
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
    config: { ...currentConfig },
    configPersisted,
    configUserCustomized,
    configSavedAt,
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

function formatRankLabelFr(pos: number | null | undefined, runnersCount: number): string {
  if (!pos || pos <= 0) return 'non classé (arrêté/tombé/DAI)';
  if (pos === 1) return '1er';
  return `${pos}e/${runnersCount}`;
}

function buildSimulationBetDiagnostic(
  bet: SimulationBet,
  allBets: SimulationBet[],
): { outcomeReason: string; outcomeLesson?: string } {
  const detail = findRaceDetailByIdOrKey(bet.raceId, bet.raceKey);
  const sameRaceBets = allBets.filter((b) => isSameRaceIdentity(b, bet));
  const probPct = (bet.modelProb * 100).toFixed(1);
  const evPct = `${bet.evExpected >= 0 ? '+' : ''}${(bet.evExpected * 100).toFixed(1)}%`;

  if (!detail) {
    if (bet.status === 'PENDING') {
      return {
        outcomeReason: `En attente de départ · Proba modèle ${probPct}%, EV estimée ${evPct} à la cote ${bet.oddsAtBet.toFixed(2)}.`,
      };
    }
    return {
      outcomeReason:
        bet.status === 'WON'
          ? `Pari validé${bet.winRank ? ` (${bet.winRank})` : ''} : gain net +${bet.netProfit.toFixed(2)} € sur une proba estimée de ${probPct}% (EV ${evPct}).`
          : `Sélection hors combinaison gagnante (proba modèle ${probPct}%, EV ${evPct}, cote ${bet.oddsAtBet.toFixed(2)}).`,
    };
  }

  const effRunners = Math.min(detail.runnersCount || detail.runners.length, detail.runners.length);
  const kPlaces = effRunners <= 7 ? 2 : 3;
  const selectedRunners = bet.selection
    .map((num) => detail.runners.find((r) => r.numPmu === num))
    .filter((r): r is NonNullable<typeof r> => Boolean(r));

  const officialArr = detail.officialOrder || [];
  const topStr = officialArr.length > 0 ? officialArr.slice(0, Math.min(4, officialArr.length)).join('-') : 'en attente';

  if (bet.status === 'PENDING') {
    const cues: string[] = [];
    for (const r of selectedRunners) {
      if (r.signals.marketTag === 'STEAMER_TARDIF' || r.signals.marketTag === 'STEAMER') {
        cues.push(`#${r.numPmu} appui marché (${r.morningOdds.toFixed(1)}→${r.currentOdds.toFixed(1)})`);
      }
      if (r.signals.daiRisk >= 0.25) {
        cues.push(`#${r.numPmu} vigilance DAI ${(r.signals.daiRisk * 100).toFixed(0)}%`);
      }
      if (r.signals.shoeingDelta === 'DEFERRE_UP') {
        cues.push(`#${r.numPmu} déferrage amélioré`);
      }
    }
    return {
      outcomeReason: `Proba ${probPct}% · EV ${evPct} · Lisibilité ${detail.readabilityScore}/100${cues.length > 0 ? ` · ${cues.slice(0, 2).join(', ')}` : ''}.`,
    };
  }

  const rankParts = bet.selection.map((num) => {
    const r = detail.runners.find((x) => x.numPmu === num);
    const posFromOrder = officialArr.indexOf(num) >= 0 ? officialArr.indexOf(num) + 1 : null;
    const pos = r?.finishPosition ?? posFromOrder;
    return `#${num} ${formatRankLabelFr(pos, effRunners)}`;
  });

  if (bet.status === 'WON') {
    const drivers: string[] = [];
    for (const r of selectedRunners) {
      if (r.morningOdds > r.currentOdds * 1.12) {
        drivers.push(`baisse de cote ${r.morningOdds.toFixed(1)}→${r.currentOdds.toFixed(1)}`);
      }
      if (r.signals.musiqueScore >= 0.42) {
        drivers.push('musique régulière');
      }
      if (r.signals.shoeingDelta === 'DEFERRE_UP') {
        drivers.push('déferré');
      }
      if (r.signals.trainerAdvice === 'POSITIF') {
        drivers.push('avis entraîneur positif');
      }
    }
    const uniqueDrivers = Array.from(new Set(drivers)).slice(0, 3);
    return {
      outcomeReason: `${rankParts.join(', ')} (officiel ${topStr}) · Sélection validée avec ${probPct}% de proba modèle et EV ${evPct}${uniqueDrivers.length > 0 ? ` (${uniqueDrivers.join(', ')})` : ''}.`,
      outcomeLesson: 'Signal confirmé en course : renforce la confiance sur ce profil.',
    };
  }

  const causes: string[] = [];
  const lessons: string[] = [];

  for (const r of selectedRunners) {
    const posFromOrder = officialArr.indexOf(r.numPmu) >= 0 ? officialArr.indexOf(r.numPmu) + 1 : null;
    const pos = r.finishPosition ?? posFromOrder;
    const isSteamer = r.signals.marketTag === 'STEAMER' || r.signals.marketTag === 'STEAMER_TARDIF' || r.morningOdds > r.currentOdds * 1.2;
    const weakRecentForm = r.signals.musiqueScore < 0.24 || (r.signals.consistencyScore ?? 0) < -0.20;

    if (!pos || pos <= 0) {
      if (r.signals.daiRisk >= 0.20 || detail.discipline === 'ATTELE' || detail.discipline === 'MONTE') {
        causes.push(`#${r.numPmu} disqualifié/arrêté (risque DAI ${(r.signals.daiRisk * 100).toFixed(0)}%)`);
        lessons.push('durcissement du filtre DAI');
      } else {
        causes.push(`#${r.numPmu} arrêté ou tombé en parcours`);
      }
    } else if (isSteamer && weakRecentForm) {
      causes.push(`piège appui de cote sans forme sur #${r.numPmu} (${r.morningOdds.toFixed(1)}→${r.currentOdds.toFixed(1)}, musique ${r.musique || 'faible'})`);
      lessons.push('pénalité renforcée sur les steamers sans podium récent');
    } else if (r.signals.marketTag === 'DRIFTER' || r.currentOdds > r.morningOdds * 1.18) {
      causes.push(`dérive défavorable du marché sur #${r.numPmu} (${r.morningOdds.toFixed(1)}→${r.currentOdds.toFixed(1)})`);
      lessons.push('exclusion stricte des drifters');
    } else if (weakRecentForm) {
      causes.push(`forme récente insuffisante sur #${r.numPmu} (${r.musique || 'irrégulière'})`);
      lessons.push('filtre de régularité récente appliqué');
    }
  }

  if (bet.evExpected < 0.06 || bet.kellyRecommended <= 0) {
    causes.push(`marge EV trop faible (${evPct})`);
    lessons.push('rejet des tickets à valeur marginale');
  }

  if (sameRaceBets.length >= 2) {
    const raceStake = sameRaceBets.reduce((s, x) => s + x.stake, 0);
    causes.push(`sur-exposition sur ${bet.raceKey} (${sameRaceBets.length} tickets / ${raceStake.toFixed(0)} €)`);
    lessons.push('plafond de concentration par course activé');
  }

  if (causes.length === 0) {
    if (bet.betFormat === 'SIMPLE_PLACE' && selectedRunners[0]?.finishPosition === kPlaces + 1) {
      causes.push(`échec au pied du podium (${kPlaces + 1}e pour ${kPlaces} places payées)`);
    } else if (detail.readabilityLabel === 'LOTERIE' || effRunners >= 12) {
      causes.push(`course ouverte à forte variance (${effRunners} partants, lisibilité ${detail.readabilityScore}/100)`);
      lessons.push('rétraction bayésienne accrue sur courses ouvertes');
    } else {
      const winnerNum = officialArr[0];
      const winnerR = winnerNum ? detail.runners.find((x) => x.numPmu === winnerNum) : null;
      causes.push(
        winnerR
          ? `devancé par #${winnerR.numPmu} ${winnerR.horseName} (cote ${winnerR.currentOdds.toFixed(1)}) malgré ${probPct}% estimés`
          : `hors combinaison gagnante malgré ${probPct}% estimés`,
      );
    }
  }

  const uniqueCauses = Array.from(new Set(causes)).slice(0, 2).join(' · ');
  const uniqueLessons = Array.from(new Set(lessons)).slice(0, 2);
  return {
    outcomeReason: `${rankParts.join(', ')} (officiel ${topStr}) · ${uniqueCauses}.`,
    outcomeLesson:
      uniqueLessons.length > 0
        ? `Apprentissage IA : ${uniqueLessons.join(' + ')}.`
        : 'Erreur intégrée dans le calibrage adaptatif des cotes et formats.',
  };
}

function enrichSimulationBet(bet: SimulationBet, allBets: SimulationBet[] = simulationBets): SimulationBet {
  if (bet.status !== 'PENDING' && typeof bet.outcomeReason === 'string' && bet.outcomeReason.trim().length > 0) {
    return {
      ...bet,
      isRecommended: resolveIsRecommendedBet(bet),
    };
  }
  const diag = buildSimulationBetDiagnostic(bet, allBets);
  return {
    ...bet,
    isRecommended: resolveIsRecommendedBet(bet),
    outcomeReason: diag.outcomeReason,
    outcomeLesson: diag.outcomeLesson,
  };
}

function settlePendingBetsFromEngine(): number {
  settlePreStartTruthArchiveFromEngine();
  if (!engineResult || simulationBets.length === 0) return 0;
  let updated = 0;
  simulationBets = simulationBets.map((bet) => {
    if (bet.status !== 'PENDING') {
      if (!bet.outcomeReason || bet.outcomeReason.trim().length === 0) {
        const diag = buildSimulationBetDiagnostic(bet, simulationBets);
        updated++;
        return {
          ...bet,
          outcomeReason: diag.outcomeReason,
          outcomeLesson: diag.outcomeLesson,
        };
      }
      return bet;
    }
    const detail = findRaceDetailByIdOrKey(bet.raceId, bet.raceKey);
    if (!detail) return bet;

    const rawRace = engineResult?.rawRaceById.get(detail.raceId);
    const orderedFormat = PMU_RULES[bet.betFormat]?.ordered ?? false;
    const matched = detail.tickets.find(
      (t) =>
        t.format === bet.betFormat &&
        t.selection.length === bet.selection.length &&
        (orderedFormat
          ? t.selection.every((n, i) => n === bet.selection[i])
          : t.selection.every((n) => bet.selection.includes(n))),
    );

    // Preserve the exact placement snapshot (oddsAtBet, modelProb, evExpected, kellyRecommended)
    // for auto-placed T-Xs bets so late pre-start odds drift or missing live-pool fallback never overwrites
    // a legitimately positive-EV auto bet with a negative post-movement theoretical EV.
    let nextModelProb = bet.modelProb;
    let nextOddsAtBet = bet.oddsAtBet;
    let nextEvExpected = bet.evExpected;
    let nextKellyRecommended = bet.kellyRecommended;

    if (!bet.autoPlaced) {
      const estimated = matched
        ? null
        : estimateSelectionMetrics(detail.runners, bet.betFormat, bet.selection);

      let blendedOdds = matched?.estOdds ?? estimated?.estOdds ?? bet.oddsAtBet;
      // Blend real PMU live pool combination odds when available so manual pending bets match PMU reality
      if (!matched && rawRace?.livePoolCombis) {
        const sortedKey = [...bet.selection].sort((a, b) => a - b).join('-');
        const lpc = rawRace.livePoolCombis;
        let poolOdds: number | undefined;
        let poolWeight = 0;
        if (bet.betFormat === 'COUPLE_PLACE' && bet.selection.length === 2) {
          poolOdds = lpc.couplePlace?.[sortedKey];
          poolWeight = Math.min(0.75, (lpc.couplePlaceTotalEur ?? 0) / 3000);
        } else if (bet.betFormat === 'COUPLE_GAGNANT' && bet.selection.length === 2) {
          poolOdds = lpc.coupleGagnant?.[sortedKey];
          poolWeight = Math.min(0.75, (lpc.coupleGagnantTotalEur ?? 0) / 3000);
        } else if (bet.betFormat === 'DEUX_SUR_QUATRE' && bet.selection.length === 2) {
          poolOdds = lpc.deuxSurQuatre?.[sortedKey];
          poolWeight = Math.min(0.75, (lpc.deuxSurQuatreTotalEur ?? 0) / 3000);
        } else if (bet.betFormat === 'TRIO' && bet.selection.length === 3) {
          poolOdds = lpc.trio?.[sortedKey];
          poolWeight = Math.min(0.75, (lpc.trioTotalEur ?? 0) / 3000);
        }
        if (poolOdds && poolOdds > 1.05 && poolWeight > 0.15) {
          blendedOdds = Number((poolWeight * poolOdds + (1 - poolWeight) * blendedOdds).toFixed(2));
        }
      }

      const rawProb = matched?.modelProb ?? estimated?.modelProb ?? bet.modelProb;
      nextModelProb = Number(
        Math.max(0, Math.min(1, Number.isFinite(rawProb) ? rawProb : bet.modelProb)).toFixed(4),
      );
      nextOddsAtBet = Number(
        Math.max(1, Math.min(1000, Number.isFinite(blendedOdds) ? blendedOdds : bet.oddsAtBet)).toFixed(2),
      );
      const kellyEval = computeFractionalKellyStake(
        nextModelProb,
        nextOddsAtBet,
        bet.betFormat,
        currentConfig,
      );
      const rawEv = matched?.ev ?? (nextModelProb * nextOddsAtBet - 1);
      nextEvExpected = Number(
        Math.max(-1, Math.min(100, Number.isFinite(rawEv) ? rawEv : bet.evExpected)).toFixed(4),
      );
      nextKellyRecommended = Number(
        Math.max(0, Math.min(100000, Number.isFinite(kellyEval.stake) ? kellyEval.stake : bet.kellyRecommended)).toFixed(2),
      );
    }

    const nextIsRecommended = bet.autoPlaced ? true : Boolean(matched);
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
    const nextBet: SimulationBet = {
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
    if (settled.status !== 'PENDING') {
      const diag = buildSimulationBetDiagnostic(nextBet, simulationBets);
      nextBet.outcomeReason = diag.outcomeReason;
      nextBet.outcomeLesson = diag.outcomeLesson;
      // Silent internal Closing Line Value (CLV) tracking for model diagnostics (not shown in UI)
      if (bet.selection.length === 1 && rawRace) {
        const closingRunner = rawRace.runners.find((ru) => ru.numPmu === bet.selection[0]);
        if (closingRunner) {
          let closingOdds: number | undefined;
          if (bet.betFormat === 'SIMPLE_GAGNANT') {
            closingOdds =
              currentConfig.includeOfflinePmu === true
                ? Math.max(closingRunner.currentOdds, closingRunner.internetOdds ?? 0)
                : closingRunner.internetOdds && closingRunner.internetOdds > 1.01
                  ? closingRunner.internetOdds
                  : closingRunner.currentOdds;
          } else if (bet.betFormat === 'SIMPLE_PLACE') {
            closingOdds =
              rawRace.realPayouts?.simplePlace?.[closingRunner.numPmu] ??
              closingRunner.livePlaceOdds;
          }
          if (closingOdds && closingOdds > 1.01 && nextBet.oddsAtBet > 1.01) {
            nextBet.clvPct = Number((((nextBet.oddsAtBet / closingOdds) - 1) * 100).toFixed(2));
          }
        }
      }
    }
    return nextBet;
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

  const promise = (async () => {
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
        syncStats.updatedPastRaces > 0;

      if (shouldRecalibrate && dataset && engineResult) {
        const note = dayRolledOver
          ? `Recalibration quotidienne automatique (${parisToday}) sur toutes les courses passées`
          : `Synchronisation PMU (${syncStats.addedRaces} ajoutées, ${syncStats.updatedRaces} mises à jour, ${syncStats.newPastFinishes + syncStats.newlyFinishedToday} arrivée(s) définitive(s))`;
        const prevLogs = engineResult.summary.calibrationLogs;
        engineResult = runWalkForwardEngine(dataset, currentConfig, prevLogs, note, simulationBets);
        restoreFrozenPreStartSnapshotsToEngine();
        lastCalibratedParisDate = parisToday;
        pendingTrackRecordRecalibration = false;
        const settledCount = settlePendingBetsFromEngine();
        console.log(
          `[TurfProb RV] PMU Sync & Recalibration: +${syncStats.addedRaces} races, ${syncStats.updatedRaces} updated, ${settledCount} bets settled`,
        );
      } else {
        if (syncStats.updatedTodayOddsRaces > 0 && dataset && engineResult) {
          for (const race of dataset.races) {
            if (race.raceDate === parisToday && !race.isFinished) {
              const updatedDetail = engineResult.rescoreTodayRace(race, currentConfig);
              capturePreStartSnapshot(updatedDetail, false);
            }
          }
        }
        settlePendingBetsFromEngine();
      }
      return syncStats;
    } catch (err) {
      console.error('[TurfProb RV] PMU sync warning:', err instanceof Error ? err.message : err);
      return null;
    }
  })();

  activeSyncPromise = promise;
  void promise.finally(() => {
    if (activeSyncPromise === promise) {
      activeSyncPromise = null;
    }
  });

  return promise;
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
      const updatedDetail = engineResult.rescoreTodayRace(raw, currentConfig);
      if (!raw.isFinished) capturePreStartSnapshot(updatedDetail, false);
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
  const promise = (async () => {
    try {
      const res = await syncLiveOddsForTodayOpenRaces(dataset!);
      lastSyncedAt = res.syncedAt;
      if (res.changedRaces.length > 0 && engineResult) {
        recomputeDatasetMeta(dataset!);
        engineResult.summary.datasetStats.totalRunners = dataset!.totalRunners;
        const now = Date.now();
        for (const race of res.changedRaces) {
          lastRaceLiveFetchMs.set(race.raceId, now);
          const updatedDetail = engineResult.rescoreTodayRace(race, currentConfig);
          if (!race.isFinished) capturePreStartSnapshot(updatedDetail, false);
        }
        settlePendingBetsFromEngine();
        if (res.newlyFinished > 0) {
          pendingTrackRecordRecalibration = true;
          void syncPmuAndRecalibrate({ force: true });
        }
      }
    } catch {
      // ignore transient network errors
    }
  })();
  activeLiveOddsPromise = promise;
  void promise.finally(() => {
    if (activeLiveOddsPromise === promise) {
      activeLiveOddsPromise = null;
    }
  });
  return promise;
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

function makeNotifiedBetKey(raceKey: string, format: BetFormat, selection: number[]): string {
  return getBetSelectionSignature(raceKey, format, selection);
}

function formatRemainingLeadLabel(secRaw: number): string {
  const sec = Math.max(1, Math.round(secRaw));
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  if (mins === 0) return `${rem} s`;
  if (rem === 0) return `${mins} min`;
  return `${mins} min ${String(rem).padStart(2, '0')}`;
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

function formatSingleBetNotification(
  detail: Pick<RaceDetail, 'raceKey' | 'reunionNum' | 'courseNum' | 'hippodrome' | 'title' | 'startTime'>,
  ticket: {
    format: BetFormat;
    selection: number[];
    selectionNames: string[];
    recommendedStake: number;
  },
  remainingSec = getEffectiveLeadSeconds(),
): { title: string; body: string; telegramText: string; tag: string } {
  const rule = PMU_RULES[ticket.format];
  const label = rule?.label ?? ticket.format;
  const isSingle = ticket.selection.length === 1;
  const sep = rule?.ordered ? ' → ' : ' - ';
  const selectionLine = isSingle
    ? `• Numéro : N° ${ticket.selection[0]}${ticket.selectionNames[0] ? ` (${ticket.selectionNames[0]})` : ''}`
    : `• Numéros : ${ticket.selection.join(sep)}`;

  const courseLine = `Course : R${detail.reunionNum}C${detail.courseNum} — ${detail.hippodrome} · ${detail.title}`;
  const startLine =
    remainingSec > 0
      ? `Départ : ${formatTimeParisHHhMM(detail.startTime)} (dans ${formatRemainingLeadLabel(remainingSec)})`
      : `Départ : ${formatTimeParisHHhMM(detail.startTime)} (départ imminent)`;
  const formulaLine = `• Formule PMU : ${label}`;
  const stakeLine = `• Mise à jouer : ${formatEuroStakeFr(ticket.recommendedStake)} €`;

  const title = `🏇 R${detail.reunionNum}C${detail.courseNum} — ${detail.hippodrome}`;
  const body = [courseLine, startLine, formulaLine, selectionLine, stakeLine].join('\n');
  const telegramText = [`🏇 ${courseLine}`, startLine, formulaLine, selectionLine, stakeLine].join('\n');
  const tag = `probqg-${makeNotifiedBetKey(detail.raceKey || `R${detail.reunionNum}C${detail.courseNum}`, ticket.format, ticket.selection)}`;

  return { title, body, telegramText, tag };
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
    if (resp.status === 429) {
      throw new Error(
        'Quota quotidien ntfy.sh atteint sur l’IP partagée du serveur (429). Utilisez Telegram ou les notifications Push directes gratuites.',
      );
    }
    const txt = await resp.text().catch(() => '');
    throw new Error(`Erreur envoi notification ntfy (${resp.status})${txt ? ` : ${txt.slice(0, 120)}` : ''}`);
  }
}

async function sendTelegramPush(botToken: string, chatId: string, text: string): Promise<void> {
  const cleanToken = sanitizeTelegramBotToken(botToken);
  const cleanChatId = sanitizeTelegramChatId(chatId);
  if (!cleanToken || !cleanChatId) {
    throw new Error('Configuration Telegram incomplète (Token Bot ou Chat ID invalide).');
  }
  if (isSameAsTelegramBotId(cleanToken, cleanChatId)) {
    throw new Error(
      `Ce Chat ID (${cleanChatId}) est l’identifiant du bot lui-même (un bot ne peut pas s’envoyer de message). Envoyez /start à votre bot dans Telegram puis cliquez sur « Détecter mon Chat ID ».`,
    );
  }
  const resp = await fetch(`https://api.telegram.org/bot${cleanToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: cleanChatId,
      text,
      disable_web_page_preview: true,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) {
    const payload = (await resp.json().catch(() => null)) as { description?: string } | null;
    const rawDesc = payload?.description ?? '';
    if (/can't send messages to.*bot/i.test(rawDesc)) {
      throw new Error(
        'Le Chat ID saisi correspond à un bot Telegram (un bot ne peut pas écrire à un bot). Saisissez votre Chat ID personnel en cliquant sur « Détecter mon Chat ID » après avoir envoyé /start au bot.',
      );
    }
    const desc = rawDesc ? ` : ${rawDesc}` : '';
    throw new Error(`Erreur Telegram (${resp.status})${desc}`);
  }
}

async function sendWebPushToSubscribers(
  title: string,
  body: string,
  tag: string,
): Promise<{ sentCount: number; failedCount: number; lastError?: string }> {
  ensureWebPushInitialized();
  if (pushSubscriptions.length === 0) {
    return { sentCount: 0, failedCount: 0 };
  }
  const payload = JSON.stringify({ title, body, tag, url: '/' });
  let sentCount = 0;
  let failedCount = 0;
  let lastError: string | undefined;
  const expiredEndpoints = new Set<string>();

  await Promise.all(
    pushSubscriptions.map(async (sub) => {
      try {
        await webPush.sendNotification(
          { endpoint: sub.endpoint, keys: sub.keys },
          payload,
          { TTL: 300, urgency: 'high' },
        );
        sentCount += 1;
      } catch (err: unknown) {
        const statusCode =
          typeof err === 'object' && err !== null && 'statusCode' in err
            ? Number((err as { statusCode?: number }).statusCode)
            : 0;
        if (statusCode === 404 || statusCode === 410) {
          expiredEndpoints.add(sub.endpoint);
        } else {
          failedCount += 1;
          lastError = err instanceof Error ? err.message : String(err);
        }
      }
    }),
  );

  if (expiredEndpoints.size > 0) {
    pushSubscriptions = pushSubscriptions.filter((s) => !expiredEndpoints.has(s.endpoint));
    saveWebPushStore();
  }
  return { sentCount, failedCount, lastError };
}

function isTelegramActive(): boolean {
  const cleanToken = sanitizeTelegramBotToken(telegramConfig.botToken);
  const cleanChatId = sanitizeTelegramChatId(telegramConfig.chatId);
  return Boolean(
    telegramConfig.enabled &&
      cleanToken &&
      cleanChatId &&
      !isSameAsTelegramBotId(cleanToken, cleanChatId),
  );
}

function hasAnyNotificationChannelActive(): boolean {
  const hasWebPush = pushSubscriptions.length > 0;
  const hasTelegram = isTelegramActive();
  const hasNtfy =
    currentConfig.notifyNtfyEnabled === true && Boolean(sanitizeNtfyTopic(currentConfig.notifyNtfyTopic));
  return hasWebPush || hasTelegram || hasNtfy;
}

async function dispatchSingleBetNotification(
  detail: Pick<RaceDetail, 'raceKey' | 'reunionNum' | 'courseNum' | 'hippodrome' | 'title' | 'startTime'>,
  ticket: {
    format: BetFormat;
    selection: number[];
    selectionNames: string[];
    recommendedStake: number;
  },
  remainingSec: number,
): Promise<boolean> {
  const { title, body, telegramText, tag } = formatSingleBetNotification(detail, ticket, remainingSec);
  let delivered = false;

  if (isTelegramActive()) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await sendTelegramPush(telegramConfig.botToken, telegramConfig.chatId, telegramText);
        delivered = true;
        console.log(
          `[TurfProb RV] Notification Telegram T-${Math.max(0, Math.round(remainingSec))}s envoyée pour ${detail.raceKey} (${ticket.format})`,
        );
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isClientConfigError = /\(400\)|\(401\)|\(403\)|\(404\)/.test(msg);
        if (attempt < 2 && !isClientConfigError) {
          await new Promise((resolve) => setTimeout(resolve, 900));
          continue;
        }
        console.error('[TurfProb RV] Erreur Telegram:', msg);
      }
    }
  }

  if (pushSubscriptions.length > 0) {
    const pushRes = await sendWebPushToSubscribers(title, body, tag);
    if (pushRes.sentCount > 0) {
      delivered = true;
      console.log(
        `[TurfProb RV] Notification Push Web T-${Math.max(0, Math.round(remainingSec))}s envoyée à ${pushRes.sentCount} appareil(s) pour ${detail.raceKey} (${ticket.format})`,
      );
    } else if (pushRes.lastError) {
      console.error('[TurfProb RV] Erreur Push Web:', pushRes.lastError);
    }
  }

  const cleanTopic = sanitizeNtfyTopic(currentConfig.notifyNtfyTopic);
  if (currentConfig.notifyNtfyEnabled === true && cleanTopic) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await sendNtfyPush(cleanTopic, title, body);
        delivered = true;
        console.log(
          `[TurfProb RV] Notification ntfy T-${Math.max(0, Math.round(remainingSec))}s envoyée sur ${cleanTopic} pour ${detail.raceKey} (${ticket.format})`,
        );
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isQuota = /\(429\)/.test(msg);
        if (attempt < 2 && !isQuota) {
          await new Promise((resolve) => setTimeout(resolve, 900));
          continue;
        }
        console.error('[TurfProb RV] Erreur envoi ntfy:', msg);
      }
    }
  }

  return delivered;
}

async function runPreStartCycle(options: { waitInsideCron?: boolean } = {}): Promise<void> {
  if (!dataset || !engineResult) return;
  if (activePreStartCyclePromise) return activePreStartCyclePromise;

  const autoEnabled = currentConfig.autoValidatePreStart !== false;
  // Strict 1-to-1 reflection: notifications ONLY fire for automatic bets actually created in simulationBets.
  if (!autoEnabled) return;

  const notifyEnabled = hasAnyNotificationChannelActive();

  const promise = (async () => {
    isAutoBetTickRunning = true;
    isNotifyTickRunning = notifyEnabled;
    try {
      const nowMs = Date.now();
      lastAutoBetCheckedAt = new Date(nowMs).toISOString();
      evaluateLossLimitState();

      const leadSec = getEffectiveLeadSeconds();
      const leadMs = leadSec * 1000;
      // Strict pre-start cutoff tied to "Dernier pari avant départ":
      // targets T-leadSec and closes at T-minCutoff (at least 25s before start), NEVER at or after departure.
      const minCutoffMs = Math.max(25_000, leadMs - 35_000);

      const findCandidates = (refMs: number) =>
        engineResult!.raceSummaries
          .filter((r) => {
            if (r.isFinished) return false;
            if (autoTriggeredRaceKeys.has(r.raceKey.trim().toUpperCase())) return false;
            const startMs = Date.parse(r.startTime);
            if (!Number.isFinite(startMs)) return false;
            const diffMs = startMs - refMs;
            // Strictly before departure: never include races already past the pre-start cutoff
            return diffMs >= minCutoffMs && diffMs <= leadMs + 45_000;
          })
          .sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));

      let candidates = findCandidates(nowMs);
      if (candidates.length === 0) return;

      let cronWaitUsedMs = 0;

      // When triggered by a 1-min external cron shortly before entering [0, leadSec] (within 24s of window edge),
      // wait briefly inside the cron request so a 60s tick boundary never misses the bet window completely.
      if (options.waitInsideCron) {
        const firstStartMs = Date.parse(candidates[0].startTime);
        const diffToFirst = firstStartMs - Date.now();
        if (diffToFirst > leadMs && diffToFirst <= leadMs + 24_000) {
          const waitMs = Math.min(24_500, Math.max(250, diffToFirst - leadMs + 350));
          cronWaitUsedMs += waitMs;
          await new Promise((resolve) => setTimeout(resolve, waitMs));
          lastAutoBetCheckedAt = new Date().toISOString();
          candidates = findCandidates(Date.now());
          if (candidates.length === 0) return;
        }
      }

      for (const summary of candidates) {
        const raw = engineResult.rawRaceById.get(summary.raceId);
        if (!raw || raw.isFinished) continue;

        const summaryRaceKey = summary.raceKey.trim().toUpperCase();
        if (autoTriggeredRaceKeys.has(summaryRaceKey)) continue;

        const preFetchDiffMs = Date.parse(summary.startTime) - Date.now();
        const prevLiveFetchMs = lastRaceLiveFetchMs.get(raw.raceId) || 0;
        const shouldFetchLive =
          preFetchDiffMs <= leadMs + 15_000
            ? Date.now() - prevLiveFetchMs >= 3_500
            : Date.now() - prevLiveFetchMs >= 15_000;

        let bettingOpenOnPmu: boolean | null = null;
        if (shouldFetchLive) {
          try {
            const status = await syncLiveOddsForRace(raw, true);
            lastSyncedAt = new Date().toISOString();
            lastRaceLiveFetchMs.set(raw.raceId, Date.now());
            bettingOpenOnPmu = status.bettingOpenOnPmu ?? null;
            if (status.changed && engineResult) {
              recomputeDatasetMeta(dataset);
              engineResult.summary.datasetStats.totalRunners = dataset.totalRunners;
            }
          } catch {
            // fallback to latest cached runner odds
          }
        }

        let freshDetail = engineResult.rescoreTodayRace(raw, currentConfig);
        if (freshDetail.isFinished) {
          pendingTrackRecordRecalibration = true;
          settlePendingBetsFromEngine();
          continue;
        }

        let freshNowMs = Date.now();
        let freshStartMs = Date.parse(freshDetail.startTime);
        if (!Number.isFinite(freshStartMs)) continue;
        let freshDiffMs = freshStartMs - freshNowMs;

        // If external cron arrived seconds before entering the window after PMU live sync, pause briefly within budget
        const remainingCronBudgetMs = Math.max(0, 24_500 - cronWaitUsedMs);
        if (
          options.waitInsideCron &&
          remainingCronBudgetMs >= 500 &&
          freshDiffMs > leadMs &&
          freshDiffMs <= leadMs + Math.min(24_000, remainingCronBudgetMs)
        ) {
          const waitMs = Math.min(remainingCronBudgetMs, Math.max(250, freshDiffMs - leadMs + 350));
          cronWaitUsedMs += waitMs;
          await new Promise((resolve) => setTimeout(resolve, waitMs));
          try {
            const recheck = await syncLiveOddsForRace(raw, true);
            lastSyncedAt = new Date().toISOString();
            lastRaceLiveFetchMs.set(raw.raceId, Date.now());
            bettingOpenOnPmu = recheck.bettingOpenOnPmu ?? bettingOpenOnPmu;
            if (recheck.changed && engineResult) {
              recomputeDatasetMeta(dataset);
              engineResult.summary.datasetStats.totalRunners = dataset.totalRunners;
            }
          } catch {
            // ignore transient error
          }
          freshDetail = engineResult.rescoreTodayRace(raw, currentConfig);
          if (freshDetail.isFinished) {
            pendingTrackRecordRecalibration = true;
            settlePendingBetsFromEngine();
            continue;
          }
          freshNowMs = Date.now();
          freshStartMs = Date.parse(freshDetail.startTime);
          if (!Number.isFinite(freshStartMs)) continue;
          freshDiffMs = freshStartMs - freshNowMs;
        }

        // Archive T-5 min and T-1 min pre-start checkpoints for every French race before departure
        recordPreStartTruthCheckpoint(freshDetail, raw, false);

        if (freshDiffMs > leadMs) {
          continue;
        }

        const inStrictPreStartWindow =
          freshDiffMs >= minCutoffMs &&
          freshDiffMs <= leadMs &&
          !freshDetail.isFinished &&
          bettingOpenOnPmu !== false &&
          getRaceBettingStatus(freshDetail, freshNowMs).allowed;

        if (!inStrictPreStartWindow) {
          continue;
        }

        // Persist the exact T-leadSec pre-start snapshot to disk so finished races NEVER show post-departure odds/tickets
        capturePreStartSnapshot(freshDetail, true);

        const normalizedRaceKey = freshDetail.raceKey.trim().toUpperCase();
        if (
          autoTriggeredRaceKeys.has(normalizedRaceKey) ||
          simulationBets.some((b) => b.autoPlaced && isSameRaceIdentity(b, freshDetail))
        ) {
          autoTriggeredRaceKeys.add(normalizedRaceKey);
          savePersistedBets();
          continue;
        }

        const remainingSec = Math.max(1, Math.round(freshDiffMs / 1000));
        const placed = placeRecommendedTicketsForRaceInternal(freshDetail, {
          autoPlaced: true,
          allowPartialBudget: true,
          allowDelayedPmuStart: false,
        });

        if (placed.placedCount === 0) {
          const lossState = evaluateLossLimitState();
          const maxDailyAutoEur = Math.max(0, currentConfig.maxDailyAutoStakeEur ?? 0);
          const todayAutoStake = getTodayAutoSimStake();
          const reasonCode: PreStartDiagnosticEvent['status'] =
            freshDetail.tickets.length === 0
              ? 'NO_TICKETS'
              : lossState.limitPct > 0 && lossState.locked
                ? 'LOSS_LIMIT'
                : maxDailyAutoEur > 0 && todayAutoStake >= maxDailyAutoEur - 0.001
                  ? 'DAILY_CAP'
                  : 'BUDGET_OR_DUP';
          const reasonDetail =
            reasonCode === 'NO_TICKETS'
              ? `Aucun ticket EV+ lors du contrôle T-${remainingSec}s`
              : reasonCode === 'LOSS_LIMIT'
                ? `Seuil de perte auto atteint (${lossState.currentLossEur.toFixed(2)} €)`
                : reasonCode === 'DAILY_CAP'
                  ? `Plafond quotidien atteint (${todayAutoStake.toFixed(0)}/${maxDailyAutoEur.toFixed(0)} €)`
                  : 'Solde insuffisant ou pari déjà présent';
          lastPreStartEvent = {
            at: new Date().toISOString(),
            raceKey: freshDetail.raceKey,
            hippodrome: freshDetail.hippodrome,
            status: reasonCode,
            detail: reasonDetail,
          };
          const logKey = `${normalizedRaceKey}|${reasonCode}`;
          if (!loggedPreStartSkipReasons.has(logKey)) {
            loggedPreStartSkipReasons.add(logKey);
            console.log(
              `[TurfProb RV] Fenêtre T-${remainingSec}s ${freshDetail.raceKey} (${freshDetail.hippodrome}) ignorée [${reasonCode}] (tickets=${freshDetail.tickets.length}, ouverture=${currentConfig.recommendationOpenness ?? 50}%, lossLocked=${lossState.locked})`,
            );
          }
          continue;
        }

        const nowPlacedIso = new Date().toISOString();
        lastAutoBetPlacedAt = nowPlacedIso;
        lastPreStartEvent = {
          at: nowPlacedIso,
          raceKey: freshDetail.raceKey,
          hippodrome: freshDetail.hippodrome,
          status: 'PLACED',
          detail: `${placed.placedCount} ticket(s) (${placed.totalStakePlaced.toFixed(2)} €) validé(s) à T-${remainingSec}s`,
        };
        console.log(
          `[TurfProb RV] Auto-validation T-${remainingSec}s on ${freshDetail.raceKey} (${freshDetail.hippodrome}): ${placed.placedCount} ticket(s), ${placed.totalStakePlaced} €`,
        );

        if (!notifyEnabled) {
          console.log(
            `[TurfProb RV] Auto-validation ${freshDetail.raceKey} sans notification (Telegram actif=${isTelegramActive()}, Push=${pushSubscriptions.length}, ntfy=${currentConfig.notifyNtfyEnabled === true})`,
          );
          continue;
        }

        // Notify ONLY for bets placed right now; pre-mark & save BEFORE awaiting network dispatch so duplicates cannot occur.
        for (const bet of placed.bets) {
          const betKey = makeNotifiedBetKey(freshDetail.raceKey, bet.betFormat, bet.selection);
          if (
            bet.notifiedAt ||
            notifiedBetIds.has(bet.id) ||
            notifiedBetKeys.has(betKey) ||
            inFlightNotifiedKeys.has(betKey)
          ) {
            continue;
          }

          const nowIso = new Date().toISOString();
          inFlightNotifiedKeys.add(betKey);
          notifiedBetKeys.add(betKey);
          notifiedBetIds.add(bet.id);
          notifiedRaceKeys.add(normalizedRaceKey);
          bet.notifiedAt = nowIso;
          lastNotifiedAt = nowIso;
          savePersistedBets();

          try {
            await dispatchSingleBetNotification(
              freshDetail,
              {
                format: bet.betFormat,
                selection: bet.selection,
                selectionNames: bet.selection.map(
                  (num) => freshDetail.runners.find((r) => r.numPmu === num)?.horseName ?? '',
                ),
                recommendedStake: bet.stake,
              },
              remainingSec,
            );
          } finally {
            inFlightNotifiedKeys.delete(betKey);
          }
        }
      }
    } catch (err) {
      console.error('[TurfProb RV] Pre-start cycle error:', err instanceof Error ? err.message : err);
    } finally {
      isAutoBetTickRunning = false;
      isNotifyTickRunning = false;
    }
  })();

  activePreStartCyclePromise = promise;
  void promise.finally(() => {
    if (activePreStartCyclePromise === promise) {
      activePreStartCyclePromise = null;
    }
  });

  return promise;
}

async function runAutoValidatePreStartTick(options: { waitInsideCron?: boolean } = {}): Promise<void> {
  await runPreStartCycle(options);
}

async function runPreStartNotifyTick(): Promise<void> {
  await runPreStartCycle();
}

async function maybeTriggerPreStartCycle(
  options: { minIntervalMs?: number; waitMaxMs?: number } = {},
): Promise<void> {
  if (isBooting || !engineResult) return;

  const syncedMs = lastSyncedAt ? Date.parse(lastSyncedAt) : 0;
  const syncAgeMs = Number.isFinite(syncedMs) && syncedMs > 0 ? Date.now() - syncedMs : Infinity;
  if (syncAgeMs > 4 * 60_000 || lastCalibratedParisDate !== getParisTodayDate()) {
    void syncPmuAndRecalibrate({ force: false });
  } else if (syncAgeMs > 25_000) {
    void refreshTodayOpenOddsBackground();
  }

  if (currentConfig.autoValidatePreStart === false) return;

  const minIntervalMs = options.minIntervalMs ?? 4_000;
  const lastCheckMs = lastAutoBetCheckedAt ? Date.parse(lastAutoBetCheckedAt) : 0;
  const checkAgeMs = Number.isFinite(lastCheckMs) && lastCheckMs > 0 ? Date.now() - lastCheckMs : Infinity;

  let cyclePromise = activePreStartCyclePromise;
  if (!cyclePromise && checkAgeMs >= minIntervalMs) {
    cyclePromise = runPreStartCycle();
  }
  if (!cyclePromise) return;

  const waitMaxMs = options.waitMaxMs ?? 0;
  if (waitMaxMs > 0) {
    await Promise.race([
      cyclePromise,
      new Promise<void>((resolve) => setTimeout(resolve, waitMaxMs)),
    ]);
  } else {
    void cyclePromise;
  }
}

function bootEngine(): void {
  try {
    console.log('[TurfProb RV] Loading historical PMU dataset...');
    currentConfig = loadPersistedEngineConfig();
    loadTelegramConfig();
    ensureWebPushInitialized();
    dataset = loadHistoricalDataset();
    const cachedMerged = mergeCachedPmuRacesIntoDataset(dataset);
    console.log(
      `[TurfProb RV] Loaded ${dataset.races.length} races / ${dataset.totalRunners} runners in ${dataset.loadTimeMs}ms (cache merged: ${cachedMerged})`,
    );
    simulationBets = loadPersistedBets();
    loadPreStartSnapshots();
    engineResult = runWalkForwardEngine(
      dataset,
      currentConfig,
      [],
      'Initialisation Walk-Forward V2 (L2 + Platt + Isotonique recalibrés chaque jour)',
      simulationBets,
    );
    restoreFrozenPreStartSnapshotsToEngine();
    lastCalibratedParisDate = getParisTodayDate();
    console.log(
      `[TurfProb RV] Walk-Forward engine ready in ${engineResult.summary.datasetStats.computeTimeMs}ms · ROI=${engineResult.summary.headline.v2CalRoiPct}% · BrierWin=${engineResult.summary.headline.v2CalBrierWin}`,
    );
    settlePendingBetsFromEngine();
    evaluateLossLimitState();
    isBooting = false;

    const runScheduledRaceTicks = async () => {
      await runPreStartCycle();
    };

    // Immediate sync + fast pre-start notify / auto-validation check (5s) + live odds (30s) + full recalibration sync (5m)
    setImmediate(() => {
      void autoHealTelegramChatIdIfNeeded().then(() => runScheduledRaceTicks());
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
    l2Lambda: clamp(raw.l2Lambda, 0.0005, 0.05, currentConfig.l2Lambda),
    learningRate: clamp(raw.learningRate, 0.004, 0.05, currentConfig.learningRate),
    calibrationMode: validMode,
    kellyFraction: clamp(raw.kellyFraction, 0.05, 0.6, currentConfig.kellyFraction),
    minEvWin: clamp(raw.minEvWin, 0.01, 0.35, currentConfig.minEvWin),
    minEvPlace: clamp(raw.minEvPlace, 0.01, 0.3, currentConfig.minEvPlace),
    minEvExotic: clamp(raw.minEvExotic, 0.02, 0.45, currentConfig.minEvExotic),
    maxStakePct: clamp(raw.maxStakePct, 0.005, 0.06, currentConfig.maxStakePct),
    bankroll: clamp(raw.bankroll, 50, 50000, currentConfig.bankroll),
    stakeScalePct: Math.round(clamp(raw.stakeScalePct, 0, 300, currentConfig.stakeScalePct ?? 100)),
    enabledFormats: validFormats.length > 0 ? validFormats : ['SIMPLE_GAGNANT', 'SIMPLE_PLACE'],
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
      clamp(raw.autoLossLimitPct, 0, 0.6, currentConfig.autoLossLimitPct ?? 0).toFixed(2),
    ),
    notifyNtfyEnabled:
      typeof raw.notifyNtfyEnabled === 'boolean'
        ? raw.notifyNtfyEnabled
        : currentConfig.notifyNtfyEnabled ?? false,
    notifyNtfyTopic:
      typeof raw.notifyNtfyTopic === 'string'
        ? sanitizeNtfyTopic(raw.notifyNtfyTopic)
        : currentConfig.notifyNtfyTopic ?? '',
    prioritizeHighHitFormats:
      typeof raw.prioritizeHighHitFormats === 'boolean'
        ? raw.prioritizeHighHitFormats
        : currentConfig.prioritizeHighHitFormats ?? true,
    focusTopModelHighHit:
      typeof raw.focusTopModelHighHit === 'boolean'
        ? raw.focusTopModelHighHit
        : currentConfig.focusTopModelHighHit ?? false,
    antiLateDriftFilter:
      typeof raw.antiLateDriftFilter === 'boolean'
        ? raw.antiLateDriftFilter
        : currentConfig.antiLateDriftFilter ?? false,
    targetRacesPerDay: Math.round(
      clamp(raw.targetRacesPerDay, 0, 30, currentConfig.targetRacesPerDay ?? 0),
    ),
    excludeForeignRaces:
      typeof raw.excludeForeignRaces === 'boolean'
        ? raw.excludeForeignRaces
        : currentConfig.excludeForeignRaces ?? false,
    includeOfflinePmu:
      typeof raw.includeOfflinePmu === 'boolean'
        ? raw.includeOfflinePmu
        : currentConfig.includeOfflinePmu ?? false,
    enableEnsembleModel:
      typeof raw.enableEnsembleModel === 'boolean'
        ? raw.enableEnsembleModel
        : currentConfig.enableEnsembleModel ?? true,
    ensembleWeight: Number(
      clamp(raw.ensembleWeight, 0, 0.5, currentConfig.ensembleWeight ?? 0.22).toFixed(2),
    ),
    enablePariMutuelPoolModel:
      typeof raw.enablePariMutuelPoolModel === 'boolean'
        ? raw.enablePariMutuelPoolModel
        : currentConfig.enablePariMutuelPoolModel ?? true,
    enablePortfolioKelly:
      typeof raw.enablePortfolioKelly === 'boolean'
        ? raw.enablePortfolioKelly
        : currentConfig.enablePortfolioKelly ?? true,
    maxRaceExposurePct: Number(
      clamp(raw.maxRaceExposurePct, 0.02, 0.15, currentConfig.maxRaceExposurePct ?? 0.07).toFixed(3),
    ),
    enableRegimeFilter:
      typeof raw.enableRegimeFilter === 'boolean'
        ? raw.enableRegimeFilter
        : currentConfig.enableRegimeFilter ?? true,
    enableClvCalibration:
      typeof raw.enableClvCalibration === 'boolean'
        ? raw.enableClvCalibration
        : currentConfig.enableClvCalibration ?? true,
    excludeUnpredictableRaces:
      typeof raw.excludeUnpredictableRaces === 'boolean'
        ? raw.excludeUnpredictableRaces
        : currentConfig.excludeUnpredictableRaces ?? true,
    dynamicBankrollCompounding:
      typeof raw.dynamicBankrollCompounding === 'boolean'
        ? raw.dynamicBankrollCompounding
        : currentConfig.dynamicBankrollCompounding ?? true,
  };
}

function scaleRecommendedTicketToSimBankroll(
  recommendedStake: number,
  format: BetFormat,
  selectionLength: number,
  configBankroll: number,
  simBankroll: number = STARTING_SIM_BANKROLL,
): number {
  return scaleStakeToSimBankroll(recommendedStake, format, selectionLength, configBankroll, simBankroll);
}

function getTodayAutoSimStake(): number {
  const parisToday = getParisTodayDate();
  return Number(
    simulationBets
      .filter((b) => b.raceDate === parisToday && Boolean(b.autoPlaced))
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

  if (limitPct <= 0) {
    if (lossLimitLocked || lossLimitTriggeredAt !== null) {
      lossLimitLocked = false;
      lossLimitTriggeredAt = null;
      savePersistedBets();
    }
    return {
      locked: false,
      baselineBankroll: baseline,
      limitPct: 0,
      maxLossEur: 0,
      currentLossEur,
      triggerFloorEur: null,
    };
  }

  if (!lossLimitLocked && maxLossEur > 0 && currentLossEur >= maxLossEur - 0.001) {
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
  if (b.autoPlaced) return true;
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
  const rawRace = engineResult?.rawRaceById.get(detail.raceId);
  const realReturn =
    res.won && rawRace?.realPayouts
      ? resolveRealPayoutReturn(
          format,
          selection,
          stake,
          detail.officialOrder,
          effectiveRunnersCount,
          rawRace.realPayouts,
        )
      : null;
  const payoutReturn = realReturn ?? res.payoutReturn;
  const netProfit = Number((payoutReturn - stake).toFixed(2));
  return {
    status: res.won ? 'WON' : 'LOST',
    winRank: res.winRank,
    payoutReturn,
    netProfit,
  };
}

function placeRecommendedTicketsForRaceInternal(
  detail: RaceDetail,
  options: { autoPlaced?: boolean; allowPartialBudget?: boolean; allowDelayedPmuStart?: boolean } = {},
): {
  placedCount: number;
  totalStakePlaced: number;
  bets: SimulationBet[];
  insufficientBalanceError?: string;
} {
  const bettingStatus = getRaceBettingStatus(detail);
  if (!bettingStatus.allowed && !(options.allowDelayedPmuStart && !detail.isFinished)) {
    return { placedCount: 0, totalStakePlaced: 0, bets: [] };
  }

  const effectiveRunnersCount = Math.min(detail.runnersCount || detail.runners.length, detail.runners.length);
  const runnerNumbers = detail.runners.map((r) => r.numPmu);
  const seenTicketKeys = new Set<string>();

  const { wallet: liveWallet } = computeSimulationWalletAndCurve();
  const pendingTickets = detail.tickets
    .map((t) => ({
      ticket: t,
      scaledStake: scaleRecommendedTicketToSimBankroll(
        t.recommendedStake,
        t.format,
        t.selection.length,
        currentConfig.bankroll,
        liveWallet.currentBankroll,
      ),
    }))
    .filter(({ ticket: t, scaledStake }) => {
      if (scaledStake <= 0) return false;
      if (!Number.isFinite(t.ev) || t.ev <= 0) return false;
      const key = normalizeBetSelectionKey(t.format, t.selection);
      if (seenTicketKeys.has(key)) return false;
      if (options.autoPlaced && deletedAutoBetKeys.has(makeNotifiedBetKey(detail.raceKey, t.format, t.selection))) {
        return false;
      }
      if (hasDuplicateSimulationBet(simulationBets, detail, t.format, t.selection)) return false;
      seenTicketKeys.add(key);
      return validatePmuBet({
        format: t.format,
        runnersCount: effectiveRunnersCount,
        isEventRace: Boolean(detail.isEventRace),
        runnerNumbers,
        selection: t.selection,
        stake: scaledStake,
      }).valid;
    });

  if (pendingTickets.length === 0) {
    return { placedCount: 0, totalStakePlaced: 0, bets: [] };
  }

  const normalizedRaceKey = detail.raceKey.trim().toUpperCase();
  if (options.autoPlaced) {
    const lossState = evaluateLossLimitState();
    if (lossState.limitPct > 0 && lossState.locked) {
      return { placedCount: 0, totalStakePlaced: 0, bets: [] };
    }
    const existingRaceAutoBets = simulationBets.filter(
      (b) => b.autoPlaced && isSameRaceIdentity(b, detail),
    );
    if (existingRaceAutoBets.length >= 2 || autoTriggeredRaceKeys.has(normalizedRaceKey)) {
      autoTriggeredRaceKeys.add(normalizedRaceKey);
      return { placedCount: 0, totalStakePlaced: 0, bets: [] };
    }
  }

  const { wallet } = computeSimulationWalletAndCurve();
  const totalNeeded = Number(pendingTickets.reduce((s, item) => s + item.scaledStake, 0).toFixed(2));

  const maxDailyAutoEur = options.autoPlaced ? Math.max(0, currentConfig.maxDailyAutoStakeEur ?? 0) : 0;
  const remainingDailyEur =
    maxDailyAutoEur > 0 ? Number(Math.max(0, maxDailyAutoEur - getTodayAutoSimStake()).toFixed(2)) : Infinity;

  if (options.autoPlaced && maxDailyAutoEur > 0 && remainingDailyEur <= 0.001) {
    return { placedCount: 0, totalStakePlaced: 0, bets: [] };
  }

  const maxAutoTickets = options.autoPlaced
    ? Math.max(
        0,
        2 - simulationBets.filter((b) => b.autoPlaced && isSameRaceIdentity(b, detail)).length,
      )
    : Infinity;

  let chosenTickets = pendingTickets;
  if (options.allowPartialBudget) {
    let remaining = Math.min(wallet.availableBalance, remainingDailyEur);
    const prioritized = [...pendingTickets].sort(
      (a, b) => b.ticket.ev * b.scaledStake - a.ticket.ev * a.scaledStake,
    );
    chosenTickets = [];
    for (const item of prioritized) {
      if (chosenTickets.length >= maxAutoTickets) break;
      if (item.scaledStake <= remaining + 0.001) {
        chosenTickets.push(item);
        remaining = Number((remaining - item.scaledStake).toFixed(2));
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
  for (const { ticket: t, scaledStake } of chosenTickets) {
    if (
      hasDuplicateSimulationBet(simulationBets, detail, t.format, t.selection) ||
      hasDuplicateSimulationBet(createdBets, detail, t.format, t.selection)
    ) {
      continue;
    }
    const stake = Number(scaledStake.toFixed(2));
    actualTotal += stake;
    const settled = settleSimulationBet(t.format, t.selection, stake, t.estOdds, detail);
    const sep = PMU_RULES[t.format].ordered ? ' → ' : ' · ';
    const selectionLabel = t.selection
      .map((num, idx) => `#${num} ${t.selectionNames[idx] || ''}`.trim())
      .join(sep);

    const nextBet: SimulationBet = {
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
    };
    if (settled.status !== 'PENDING') {
      const diag = buildSimulationBetDiagnostic(nextBet, simulationBets);
      nextBet.outcomeReason = diag.outcomeReason;
      nextBet.outcomeLesson = diag.outcomeLesson;
    }
    createdBets.push(nextBet);
  }

  if (options.autoPlaced && createdBets.length > 0) {
    autoTriggeredRaceKeys.add(normalizedRaceKey);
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
  const defaultJsonParser = express.json({ limit: '1mb' });
  app.use((req, res, next) => {
    if (req.path === '/api/prestart-truth/import') return next();
    return defaultJsonParser(req, res, next);
  });
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/health', (_req, res) => {
    void maybeTriggerPreStartCycle({ minIntervalMs: 4_000 });
    res.json({
      ready: !isBooting && engineResult !== null,
      booting: isBooting,
      error: bootError,
      configSavedAt,
      configUserCustomized,
      autoValidatePreStart: currentConfig.autoValidatePreStart !== false,
      autoValidateLeadSeconds: getEffectiveLeadSeconds(),
      betsCount: simulationBets.length,
      lastAutoBetPlacedAt,
      lastExternalCronAt,
    });
  });

  app.get('/api/cron/tick', async (req, res) => {
    const { secret: cronSecret } = loadOrProvisionCronSecret();
    const headerCron =
      typeof req.headers['x-cron-secret'] === 'string' ? req.headers['x-cron-secret'].trim() : '';
    const provided =
      typeof req.query.secret === 'string'
        ? req.query.secret.trim()
        : headerCron || extractBearerToken(req) || '';
    if (!provided) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    const a = crypto.createHash('sha256').update(provided).digest();
    const b = crypto.createHash('sha256').update(cronSecret).digest();
    if (!crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    if (isBooting || !engineResult) {
      return res.status(503).json({ ready: false, booting: isBooting });
    }
    lastExternalCronAt = new Date().toISOString();

    const parisToday = getParisTodayDate();
    const dayRolledOver = parisToday !== lastCalibratedParisDate;
    const lastFullMs = lastSyncedAt ? Date.parse(lastSyncedAt) : 0;
    const syncAgeMs = Number.isFinite(lastFullMs) && lastFullMs > 0 ? Date.now() - lastFullMs : Infinity;
    const hasTodayRaces = Boolean(dataset && dataset.races.some((r) => r.raceDate === parisToday));

    if (!dayRolledOver && hasTodayRaces) {
      // Check imminent pre-start races FIRST so cold wake-ups or 5-min syncs never exceed cron timeout or miss startTime
      await runAutoValidatePreStartTick({ waitInsideCron: true });
      if (syncAgeMs > 4 * 60_000) {
        void syncPmuAndRecalibrate({ force: false }).then(() => {
          void runAutoValidatePreStartTick({ waitInsideCron: false });
        });
      } else if (syncAgeMs > 18_000) {
        void refreshTodayOpenOddsBackground().then(() => {
          void runAutoValidatePreStartTick({ waitInsideCron: false });
        });
      }
    } else {
      if (dayRolledOver || syncAgeMs > 4 * 60_000) {
        await syncPmuAndRecalibrate({ force: dayRolledOver });
      } else if (syncAgeMs > 18_000) {
        await refreshTodayOpenOddsBackground();
      }
      await runAutoValidatePreStartTick({ waitInsideCron: true });
    }

    const autoPlacedTodayCount = simulationBets.filter(
      (bet) => bet.autoPlaced && bet.raceDate === parisToday,
    ).length;

    res.json({
      ok: true,
      ready: true,
      checkedAt: lastAutoBetCheckedAt,
      lastSyncedAt,
      lastExternalCronAt,
      autoPlacedTodayCount,
      lastPreStartEvent,
    });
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
    void maybeTriggerPreStartCycle({ minIntervalMs: 4_000 });
    const summary = buildSummaryResponse();
    if (!summary) return res.status(500).json({ error: bootError || 'Engine unavailable' });
    res.json(summary);
  });

  app.post('/api/pmu/sync', async (_req, res) => {
    if (!dataset || !engineResult) return res.status(503).json({ error: 'Moteur en cours de chargement' });
    lastRaceLiveFetchMs.clear();
    const syncStats = await syncPmuAndRecalibrate({ force: true });
    await refreshTodayOpenOddsBackground();
    settlePendingBetsFromEngine();
    void maybeTriggerPreStartCycle({ minIntervalMs: 0 });
    res.json({
      ok: true,
      syncStats,
      summary: buildSummaryResponse(),
    });
  });

  app.get('/api/races', (req, res) => {
    if (!engineResult) return res.status(503).json({ error: 'Moteur en cours de chargement' });
    void maybeTriggerPreStartCycle({ minIntervalMs: 4_000 });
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
    const getRecordedBetsForRace = (raceRef: { raceId: number; raceKey: string; raceDate: string }) =>
      simulationBets.filter((b) => isSameRaceIdentity(b, raceRef));

    if (onlyWithTickets) {
      filtered = filtered.filter(
        (r) => r.recommendedTicketsCount > 0 || getRecordedBetsForRace(r).length > 0,
      );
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
    const items = filtered.slice(start, start + limit).map((r) => {
      const recBets = getRecordedBetsForRace(r);
      const recStake = recBets.reduce((s, b) => s + b.stake, 0);
      const recProfit = recBets.reduce((s, b) => s + (b.status === 'PENDING' ? 0 : b.netProfit), 0);
      return {
        ...r,
        recordedBetsCount: recBets.length,
        totalStake: r.recommendedTicketsCount > 0 ? r.totalStake : Number(recStake.toFixed(2)),
        netProfit: r.recommendedTicketsCount > 0 ? r.netProfit : Number(recProfit.toFixed(2)),
        hasDetailCached: true,
      };
    });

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
    void maybeTriggerPreStartCycle({ minIntervalMs: 4_000 });
    const raceId = Number(req.params.id);
    if (!Number.isFinite(raceId)) return res.status(400).json({ error: 'Identifiant de course invalide' });

    if (req.query.live !== '0') {
      await refreshSingleRaceLiveIfNeeded(raceId);
    }

    const attachRecorded = (detail: RaceDetail): RaceDetail => {
      const recordedBets = simulationBets.filter((b) => isSameRaceIdentity(b, detail));
      if (detail.tickets.length === 0 && recordedBets.length > 0) {
        const recStake = recordedBets.reduce((s, b) => s + b.stake, 0);
        const recReturn = recordedBets.reduce((s, b) => s + (b.status === 'PENDING' ? 0 : b.payoutReturn), 0);
        const recProfit = recordedBets.reduce((s, b) => s + (b.status === 'PENDING' ? 0 : b.netProfit), 0);
        return {
          ...detail,
          recordedBetsCount: recordedBets.length,
          recordedBets,
          totalStake: Number(recStake.toFixed(2)),
          totalReturn: Number(recReturn.toFixed(2)),
          netProfit: Number(recProfit.toFixed(2)),
        };
      }
      return {
        ...detail,
        recordedBetsCount: recordedBets.length,
        recordedBets,
      };
    };

    const cached = engineResult.raceDetailsById.get(raceId);
    if (cached) {
      return res.json(attachRecorded(cached));
    }
    const raw = engineResult.rawRaceById.get(raceId);
    if (raw) {
      const detail = engineResult.scoreOnDemand(raw);
      return res.json(attachRecorded(detail));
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
      if (lossLimitBaselineBankroll === null || wallet.currentBankroll > lossLimitBaselineBankroll) {
        lossLimitBaselineBankroll = wallet.currentBankroll;
        savePersistedBets();
      }
    }
    const lossEval = evaluateLossLimitState();
    if (
      lossLimitLocked &&
      (currentConfig.autoLossLimitPct ?? 0) > prevLossPct &&
      lossEval.maxLossEur > 0 &&
      lossEval.currentLossEur < lossEval.maxLossEur - 0.001
    ) {
      lossLimitLocked = false;
      lossLimitTriggeredAt = null;
      savePersistedBets();
    }
    savePersistedEngineConfig(currentConfig, true);
    if (engineResult) {
      engineResult.rescoreTodayWithConfig(currentConfig, getActiveTodayDate());
      captureAllTodayOpenSnapshots();
      settlePendingBetsFromEngine();
    }
    if (!isBooting && currentConfig.autoValidatePreStart !== false) {
      setImmediate(() => void runPreStartCycle());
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
      if (lossLimitBaselineBankroll === null || wallet.currentBankroll > lossLimitBaselineBankroll) {
        lossLimitBaselineBankroll = wallet.currentBankroll;
        savePersistedBets();
      }
    }
    const lossEval = evaluateLossLimitState();
    if (
      lossLimitLocked &&
      (currentConfig.autoLossLimitPct ?? 0) > prevLossPct &&
      lossEval.maxLossEur > 0 &&
      lossEval.currentLossEur < lossEval.maxLossEur - 0.001
    ) {
      lossLimitLocked = false;
      lossLimitTriggeredAt = null;
      savePersistedBets();
    }
    savePersistedEngineConfig(currentConfig, true);
    engineResult = runWalkForwardEngine(dataset, currentConfig, prevLogs, note, simulationBets);
    restoreFrozenPreStartSnapshotsToEngine();
    settlePendingBetsFromEngine();
    if (!isBooting && (hasAnyNotificationChannelActive() || currentConfig.autoValidatePreStart !== false)) {
      setImmediate(() => void runPreStartCycle());
    }
    res.json(buildSummaryResponse());
  });

  let isAutoOptimizing = false;
  app.post('/api/engine/auto-optimize', async (req, res) => {
    if (!dataset || !engineResult) return res.status(503).json({ error: 'Moteur non initialisé' });
    if (isAutoOptimizing) {
      return res.status(409).json({ error: 'Une auto-optimisation est déjà en cours. Veuillez patienter quelques secondes.' });
    }
    isAutoOptimizing = true;
    try {
    const baseCfg = req.body?.config ? sanitizeConfig(req.body.config) : currentConfig;
    const prevLogs: CalibrationLogEntry[] = engineResult.summary.calibrationLogs;

    const opt = await optimizeWalkForwardConfigAsync(baseCfg, engineResult.evaluatedDays);
    const nextConfig: EngineConfig = {
      ...baseCfg,
      calibrationMode: opt.bestConfig.calibrationMode,
      l2Lambda: opt.bestConfig.l2Lambda,
      learningRate: opt.bestConfig.learningRate,
      recommendationOpenness: opt.bestConfig.recommendationOpenness,
      minBetWinProb: opt.bestConfig.minBetWinProb,
      minEvWin: opt.bestConfig.minEvWin,
      minEvPlace: opt.bestConfig.minEvPlace,
      minEvExotic: opt.bestConfig.minEvExotic,
      kellyFraction: opt.bestConfig.kellyFraction,
      maxStakePct: opt.bestConfig.maxStakePct,
      prioritizeHighHitFormats: opt.bestConfig.prioritizeHighHitFormats,
      focusTopModelHighHit: baseCfg.focusTopModelHighHit === true,
      antiLateDriftFilter: opt.bestConfig.antiLateDriftFilter,
      targetRacesPerDay: Math.round(opt.bestConfig.targetRacesPerDay ?? baseCfg.targetRacesPerDay ?? 0),
      excludeForeignRaces: baseCfg.excludeForeignRaces === true,
      includeOfflinePmu: baseCfg.includeOfflinePmu === true,
      enableEnsembleModel: baseCfg.enableEnsembleModel !== false,
      ensembleWeight: baseCfg.ensembleWeight ?? 0.22,
      enablePariMutuelPoolModel: baseCfg.enablePariMutuelPoolModel !== false,
      enablePortfolioKelly: baseCfg.enablePortfolioKelly !== false,
      maxRaceExposurePct: baseCfg.maxRaceExposurePct ?? 0.07,
      enableRegimeFilter: baseCfg.enableRegimeFilter !== false,
      enableClvCalibration: baseCfg.enableClvCalibration !== false,
      excludeUnpredictableRaces: baseCfg.excludeUnpredictableRaces !== false,
      dynamicBankrollCompounding: baseCfg.dynamicBankrollCompounding !== false,
      enabledFormats: [...opt.bestConfig.enabledFormats],
    };

    const changedParams: Array<{ label: string; before: string; after: string }> = [];
    const pushDiff = (label: string, bVal: string, aVal: string) => {
      if (bVal !== aVal) changedParams.push({ label, before: bVal, after: aVal });
    };
    const calLbl = (m: EngineConfig['calibrationMode']) =>
      m === 'NONE' ? 'Brut' : m === 'PLATT' ? 'Platt' : 'Platt + Isotonique';
    pushDiff('Calibration', calLbl(baseCfg.calibrationMode), calLbl(nextConfig.calibrationMode));
    pushDiff('L2 (λ)', baseCfg.l2Lambda.toFixed(4), nextConfig.l2Lambda.toFixed(4));
    pushDiff('Apprentissage (η)', baseCfg.learningRate.toFixed(3), nextConfig.learningRate.toFixed(3));
    pushDiff(
      'Ouverture',
      `${Math.round(baseCfg.recommendationOpenness ?? 50)} %`,
      `${Math.round(nextConfig.recommendationOpenness ?? 50)} %`,
    );
    pushDiff(
      'Proba min',
      `${Math.round((baseCfg.minBetWinProb ?? 0) * 100)} %`,
      `${Math.round((nextConfig.minBetWinProb ?? 0) * 100)} %`,
    );
    pushDiff(
      'Kelly (α)',
      `${Math.round(baseCfg.kellyFraction * 100)} %`,
      `${Math.round(nextConfig.kellyFraction * 100)} %`,
    );
    pushDiff(
      'EV min Gagnant',
      `${Math.round(baseCfg.minEvWin * 100)} %`,
      `${Math.round(nextConfig.minEvWin * 100)} %`,
    );
    pushDiff(
      'EV min Placé',
      `${Math.round(baseCfg.minEvPlace * 100)} %`,
      `${Math.round(nextConfig.minEvPlace * 100)} %`,
    );
    pushDiff(
      'EV min Exotique',
      `${Math.round(baseCfg.minEvExotic * 100)} %`,
      `${Math.round(nextConfig.minEvExotic * 100)} %`,
    );
    pushDiff(
      'Mise max / ticket',
      `${(baseCfg.maxStakePct * 100).toFixed(1)} %`,
      `${(nextConfig.maxStakePct * 100).toFixed(1)} %`,
    );
    pushDiff(
      'Priorité haut taux',
      baseCfg.prioritizeHighHitFormats !== false ? 'Activé' : 'Désactivé',
      nextConfig.prioritizeHighHitFormats !== false ? 'Activé' : 'Désactivé',
    );
    pushDiff(
      'Anti-dérive tardive',
      baseCfg.antiLateDriftFilter === true ? 'Activé' : 'Désactivé',
      nextConfig.antiLateDriftFilter === true ? 'Activé' : 'Désactivé',
    );
    if ([...baseCfg.enabledFormats].sort().join(',') !== [...nextConfig.enabledFormats].sort().join(',')) {
      pushDiff('Formats PMU', `${baseCfg.enabledFormats.length} actifs`, `${nextConfig.enabledFormats.length} actifs`);
    }

    const targetLabel =
      (nextConfig.targetRacesPerDay ?? 0) > 0
        ? ` · Cible ${nextConfig.targetRacesPerDay} courses/j`
        : '';
    const note = `Auto-optimisation ROI / Succès / Cadence${targetLabel} · ROI ${opt.after.roiPct >= 0 ? '+' : ''}${opt.after.roiPct.toFixed(1)}% · Réussite ${opt.after.hitRatePct.toFixed(1)}% · ~${opt.after.racesPerDay.toFixed(1)} courses/j · Sharpe ${opt.after.sharpeRatio.toFixed(2)}`;
    currentConfig = nextConfig;
    savePersistedEngineConfig(currentConfig, true);
    engineResult = runWalkForwardEngine(dataset, currentConfig, prevLogs, note, simulationBets);
    restoreFrozenPreStartSnapshotsToEngine();
    engineResult.rescoreTodayWithConfig(currentConfig, getActiveTodayDate());
    captureAllTodayOpenSnapshots();
    settlePendingBetsFromEngine();
    if (!isBooting && (hasAnyNotificationChannelActive() || currentConfig.autoValidatePreStart !== false)) {
      setImmediate(() => void runPreStartCycle());
    }

    const optimization: WalkForwardOptimizationResult = {
      testedCombinations: opt.testedCombinations,
      computeTimeMs: opt.computeTimeMs,
      improved: opt.improved,
      before: {
        roiPct: opt.before.roiPct,
        hitRatePct: opt.before.hitRatePct,
        betsCount: opt.before.betsCount,
        netProfit: opt.before.netProfit,
        sharpeRatio: opt.before.sharpeRatio,
        maxDrawdownPct: opt.before.maxDrawdownPct,
        compositeScore: opt.before.compositeScore,
        racesPerDay: opt.before.racesPerDay,
        betsPerDay: opt.before.betsPerDay,
      },
      after: {
        roiPct: opt.after.roiPct,
        hitRatePct: opt.after.hitRatePct,
        betsCount: opt.after.betsCount,
        netProfit: opt.after.netProfit,
        sharpeRatio: opt.after.sharpeRatio,
        maxDrawdownPct: opt.after.maxDrawdownPct,
        compositeScore: opt.after.compositeScore,
        racesPerDay: opt.after.racesPerDay,
        betsPerDay: opt.after.betsPerDay,
      },
      appliedParams: {
        calibrationMode: nextConfig.calibrationMode,
        l2Lambda: nextConfig.l2Lambda,
        learningRate: nextConfig.learningRate,
        recommendationOpenness: Math.round(nextConfig.recommendationOpenness ?? 50),
        minBetWinProb: Number((nextConfig.minBetWinProb ?? 0).toFixed(2)),
        minEvWin: nextConfig.minEvWin,
        minEvPlace: nextConfig.minEvPlace,
        minEvExotic: nextConfig.minEvExotic,
        kellyFraction: nextConfig.kellyFraction,
        maxStakePct: nextConfig.maxStakePct,
        prioritizeHighHitFormats: nextConfig.prioritizeHighHitFormats !== false,
        antiLateDriftFilter: nextConfig.antiLateDriftFilter === true,
        enabledFormatsCount: nextConfig.enabledFormats.length,
        targetRacesPerDay: Math.round(nextConfig.targetRacesPerDay ?? 0),
      },
      changedParams,
    };

    res.json({
      ok: true,
      summary: buildSummaryResponse(),
      optimization,
    });
    } finally {
      isAutoOptimizing = false;
    }
  });

  app.post('/api/engine/reset', (_req, res) => {
    if (!dataset || !engineResult) return res.status(503).json({ error: 'Moteur non initialisé' });
    const prevLogs = engineResult.summary.calibrationLogs;
    currentConfig = { ...DEFAULT_ENGINE_CONFIG };
    evaluateLossLimitState();
    savePersistedEngineConfig(currentConfig, false);
    engineResult = runWalkForwardEngine(
      dataset,
      currentConfig,
      prevLogs,
      'Réinitialisation des paramètres optimaux Walk-Forward V2',
      simulationBets,
    );
    restoreFrozenPreStartSnapshotsToEngine();
    settlePendingBetsFromEngine();
    res.json(buildSummaryResponse());
  });

  function escapeCsvCell(raw: unknown): string {
    const str = raw == null ? '' : String(raw);
    const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
    if (/[",\n\r]/.test(neutralized)) {
      return `"${neutralized.replace(/"/g, '""')}"`;
    }
    return neutralized;
  }

  function evaluatePreStartTruthSummary() {
    settlePreStartTruthArchiveFromEngine();
    const allEntries = Array.from(preStartTruthArchive.values()).sort((a, b) => {
      const da = `${a.raceDate}T${a.startTime || ''}`;
      const db = `${b.raceDate}T${b.startTime || ''}`;
      return db.localeCompare(da);
    });

    let settledRacesCount = 0;
    let withT5Count = 0;
    let withT1Count = 0;
    let withRealPayoutsCount = 0;
    let minDate: string | null = null;
    let maxDate: string | null = null;

    let ticketsCount = 0;
    let wonTicketsCount = 0;
    let totalStake = 0;
    let totalReturn = 0;

    let modelPickRaces = 0;
    let modelWinHits = 0;
    let modelPlaceHits = 0;
    let marketWinHits = 0;
    let marketPlaceHits = 0;

    const recentEntries = [];

    for (const entry of allEntries) {
      if (entry.t5) withT5Count += 1;
      if (entry.t1) withT1Count += 1;
      if (!minDate || entry.raceDate < minDate) minDate = entry.raceDate;
      if (!maxDate || entry.raceDate > maxDate) maxDate = entry.raceDate;

      const order = Array.isArray(entry.officialOrder) ? entry.officialOrder : [];
      const isSettled = order.length > 0;
      const hasRealPayouts = Boolean(entry.realPayouts && Object.keys(entry.realPayouts).length > 0);
      if (isSettled) settledRacesCount += 1;
      if (hasRealPayouts) withRealPayoutsCount += 1;

      const cp = entry.t1 || entry.t5 || entry.latestPreStart;
      const placeCutoff = entry.runnersCount <= 7 ? 2 : 3;

      let top1ModelNum: number | null = null;
      let top1ModelName: string | null = null;
      let top1MarketNum: number | null = null;
      let top1ModelWon: boolean | null = null;
      let top1ModelPlaced: boolean | null = null;

      if (cp && cp.runners.length > 0) {
        const sortedModel = [...cp.runners].sort((a, b) => b.winProb - a.winProb);
        const sortedMarket = [...cp.runners]
          .filter((r) => (r.internetOdds ?? r.currentOdds) > 1)
          .sort((a, b) => (a.internetOdds ?? a.currentOdds) - (b.internetOdds ?? b.currentOdds));
        top1ModelNum = sortedModel[0]?.numPmu ?? null;
        top1ModelName = sortedModel[0]?.horseName ?? null;
        top1MarketNum = sortedMarket[0]?.numPmu ?? null;

        if (isSettled && top1ModelNum != null && top1MarketNum != null) {
          modelPickRaces += 1;
          top1ModelWon = order[0] === top1ModelNum;
          top1ModelPlaced = order.slice(0, placeCutoff).includes(top1ModelNum);
          if (top1ModelWon) modelWinHits += 1;
          if (top1ModelPlaced) modelPlaceHits += 1;
          if (order[0] === top1MarketNum) marketWinHits += 1;
          if (order.slice(0, placeCutoff).includes(top1MarketNum)) marketPlaceHits += 1;
        }
      }

      let raceTicketsCount = 0;
      let raceWonCount = 0;
      let raceStake = 0;
      let raceReturn = 0;

      if (cp && Array.isArray(cp.tickets) && cp.tickets.length > 0) {
        for (const t of cp.tickets) {
          const stake = Math.max(0, Number(t.recommendedStake) || 0);
          if (stake <= 0) continue;
          raceTicketsCount += 1;
          if (isSettled) {
            ticketsCount += 1;
            totalStake += stake;
            raceStake += stake;
            const realRet = resolveRealPayoutReturn(
              t.format,
              t.selection,
              stake,
              order,
              entry.runnersCount,
              entry.realPayouts,
            );
            const ret =
              realRet !== null
                ? realRet
                : settlePmuBet(t.format, t.selection, stake, t.estOdds, order, entry.runnersCount).payoutReturn;
            totalReturn += ret;
            raceReturn += ret;
            if (ret > 0) {
              wonTicketsCount += 1;
              raceWonCount += 1;
            }
          }
        }
      }

      if (recentEntries.length < 40) {
        recentEntries.push({
          raceKey: entry.raceKey,
          raceDate: entry.raceDate,
          hippodrome: entry.hippodrome,
          country: entry.country,
          discipline: entry.discipline,
          allocation: entry.allocation,
          runnersCount: entry.runnersCount,
          startTime: entry.startTime,
          hasT5: Boolean(entry.t5),
          hasT1: Boolean(entry.t1),
          isSettled,
          hasRealPayouts,
          officialOrder: order.slice(0, 5),
          ticketsCount: raceTicketsCount,
          wonTicketsCount: raceWonCount,
          stake: Number(raceStake.toFixed(2)),
          returnAmount: Number(raceReturn.toFixed(2)),
          netProfit: Number((raceReturn - raceStake).toFixed(2)),
          top1ModelNum,
          top1ModelName,
          top1ModelWon,
          top1ModelPlaced,
          top1MarketNum,
        });
      }
    }

    const netProfit = Number((totalReturn - totalStake).toFixed(2));
    return {
      totalArchivedRaces: allEntries.length,
      settledRacesCount,
      withT5Count,
      withT1Count,
      withRealPayoutsCount,
      minDate,
      maxDate,
      performance: {
        ticketsCount,
        wonTicketsCount,
        hitRatePct: ticketsCount > 0 ? Number(((wonTicketsCount / ticketsCount) * 100).toFixed(1)) : 0,
        totalStake: Number(totalStake.toFixed(2)),
        totalReturn: Number(totalReturn.toFixed(2)),
        netProfit,
        roiPct: totalStake > 0 ? Number(((netProfit / totalStake) * 100).toFixed(2)) : 0,
        top1ModelWinPct: modelPickRaces > 0 ? Number(((modelWinHits / modelPickRaces) * 100).toFixed(1)) : null,
        top1ModelPlacePct: modelPickRaces > 0 ? Number(((modelPlaceHits / modelPickRaces) * 100).toFixed(1)) : null,
        top1MarketWinPct: modelPickRaces > 0 ? Number(((marketWinHits / modelPickRaces) * 100).toFixed(1)) : null,
        top1MarketPlacePct: modelPickRaces > 0 ? Number(((marketPlaceHits / modelPickRaces) * 100).toFixed(1)) : null,
      },
      recentEntries,
    };
  }

  app.get('/api/prestart-truth', (_req, res) => {
    res.json(evaluatePreStartTruthSummary());
  });

  app.get('/api/prestart-truth/export', (req, res) => {
    settlePreStartTruthArchiveFromEngine();
    const format = typeof req.query.format === 'string' ? req.query.format.toLowerCase() : 'json';
    if (format === 'csv') {
      const rows: string[] = [
        'race_key,race_date,hippodrome,discipline,allocation,runners,has_t5,has_t1,is_settled,has_real_payouts,official_order,format,selection,stake_eur,est_odds,model_prob,ev_pct,return_eur,net_profit_eur',
      ];
      const allEntries = Array.from(preStartTruthArchive.values()).sort((a, b) =>
        `${b.raceDate}T${b.startTime || ''}`.localeCompare(`${a.raceDate}T${a.startTime || ''}`),
      );
      for (const entry of allEntries) {
        const cp = entry.t1 || entry.t5 || entry.latestPreStart;
        const order = Array.isArray(entry.officialOrder) ? entry.officialOrder : [];
        const isSettled = order.length > 0;
        const hasReal = Boolean(entry.realPayouts && Object.keys(entry.realPayouts).length > 0);
        const tickets = cp?.tickets ?? [];
        if (tickets.length === 0) {
          rows.push(
            [
              entry.raceKey,
              entry.raceDate,
              entry.hippodrome,
              entry.discipline,
              entry.allocation,
              entry.runnersCount,
              entry.t5 ? '1' : '0',
              entry.t1 ? '1' : '0',
              isSettled ? '1' : '0',
              hasReal ? '1' : '0',
              order.slice(0, 5).join('-'),
              '',
              '',
              '0',
              '',
              '',
              '',
              '0',
              '0',
            ]
              .map(escapeCsvCell)
              .join(','),
          );
          continue;
        }
        for (const t of tickets) {
          const stake = Math.max(0, Number(t.recommendedStake) || 0);
          let ret = 0;
          if (isSettled && stake > 0) {
            const realRet = resolveRealPayoutReturn(
              t.format,
              t.selection,
              stake,
              order,
              entry.runnersCount,
              entry.realPayouts,
            );
            ret =
              realRet !== null
                ? realRet
                : settlePmuBet(t.format, t.selection, stake, t.estOdds, order, entry.runnersCount).payoutReturn;
          }
          rows.push(
            [
              entry.raceKey,
              entry.raceDate,
              entry.hippodrome,
              entry.discipline,
              entry.allocation,
              entry.runnersCount,
              entry.t5 ? '1' : '0',
              entry.t1 ? '1' : '0',
              isSettled ? '1' : '0',
              hasReal ? '1' : '0',
              order.slice(0, 5).join('-'),
              t.format,
              t.selection.join('-'),
              stake.toFixed(2),
              Number(t.estOdds || 0).toFixed(2),
              (Number(t.modelProb || 0) * 100).toFixed(1),
              (Number(t.ev || 0) * 100).toFixed(1),
              ret.toFixed(2),
              (ret - stake).toFixed(2),
            ]
              .map(escapeCsvCell)
              .join(','),
          );
        }
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="prob-qg-prestart-truth-archive.csv"');
      return res.send(rows.join('\n'));
    }

    const out: Record<string, PreStartTruthEntry> = {};
    for (const [k, v] of preStartTruthArchive.entries()) {
      out[k] = v;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="prob-qg-prestart-truth-archive.json"');
    return res.send(
      JSON.stringify(
        {
          version: 1,
          exportedAt: new Date().toISOString(),
          totalArchivedRaces: Object.keys(out).length,
          entries: out,
        },
        null,
        2,
      ),
    );
  });

  app.post('/api/prestart-truth/import', express.json({ limit: '6mb' }), (req, res) => {
    const rawEntries = req.body?.entries;
    if (!rawEntries || typeof rawEntries !== 'object' || Array.isArray(rawEntries)) {
      return res.status(400).json({ error: 'Fichier invalide : objet "entries" requis.' });
    }
    const pairs = Object.entries(rawEntries as Record<string, unknown>);
    if (pairs.length === 0) {
      return res.status(400).json({ error: 'Aucune course trouvée dans le fichier importé.' });
    }
    if (pairs.length > 3500) {
      return res.status(400).json({ error: 'Archive trop volumineuse (maximum 3 500 courses par import).' });
    }

    const cutoffDate = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
    const ALLOWED_FORMATS_SET = new Set<string>(ALL_PMU_FORMATS);
    const ALLOWED_DISCIPLINES = new Set<string>(['ATTELE', 'MONTE', 'PLAT', 'OBSTACLE']);
    const sanitizeImportedCheckpoint = (rawCp: unknown): PreStartTruthCheckpoint | undefined => {
      if (!rawCp || typeof rawCp !== 'object' || Array.isArray(rawCp)) return undefined;
      const cp = rawCp as Partial<PreStartTruthCheckpoint>;
      if (!Array.isArray(cp.runners) || cp.runners.length === 0) return undefined;
      const runners = cp.runners
        .slice(0, 30)
        .filter((r): r is PreStartTruthCheckpoint['runners'][number] => Boolean(r && typeof r === 'object'))
        .map((r) => ({
          numPmu: Math.max(1, Math.min(30, Math.round(Number(r.numPmu) || 0))),
          horseName: typeof r.horseName === 'string' ? r.horseName.slice(0, 80) : '',
          currentOdds: Number.isFinite(Number(r.currentOdds)) ? Math.max(1, Math.min(999, Number(r.currentOdds))) : 1,
          ...(Number.isFinite(Number(r.internetOdds))
            ? { internetOdds: Math.max(1, Math.min(999, Number(r.internetOdds))) }
            : {}),
          ...(Number.isFinite(Number(r.livePlaceOdds))
            ? { livePlaceOdds: Math.max(1, Math.min(999, Number(r.livePlaceOdds))) }
            : {}),
          winProb: Number.isFinite(Number(r.winProb)) ? Math.max(0, Math.min(1, Number(r.winProb))) : 0,
          placeProb: Number.isFinite(Number(r.placeProb)) ? Math.max(0, Math.min(1, Number(r.placeProb))) : 0,
          estPlaceOdds: Number.isFinite(Number(r.estPlaceOdds)) ? Math.max(1, Math.min(999, Number(r.estPlaceOdds))) : 1,
          winEv: Number.isFinite(Number(r.winEv)) ? Math.max(-1, Math.min(50, Number(r.winEv))) : 0,
          placeEv: Number.isFinite(Number(r.placeEv)) ? Math.max(-1, Math.min(50, Number(r.placeEv))) : 0,
          ...(Number.isFinite(Number(r.consensus))
            ? { consensus: Math.max(0, Math.min(100, Number(r.consensus))) }
            : {}),
        }))
        .filter((r) => r.numPmu >= 1);
      if (runners.length === 0) return undefined;
      const tickets = Array.isArray(cp.tickets)
        ? cp.tickets
            .slice(0, 20)
            .filter(
              (t): t is PreStartTruthCheckpoint['tickets'][number] =>
                Boolean(t && typeof t === 'object' && typeof t.format === 'string' && ALLOWED_FORMATS_SET.has(t.format) && Array.isArray(t.selection)),
            )
            .map((t) => ({
              format: t.format,
              selection: t.selection
                .slice(0, 8)
                .map((n) => Math.round(Number(n)))
                .filter((n) => Number.isFinite(n) && n >= 1 && n <= 30),
              estOdds: Number.isFinite(Number(t.estOdds)) ? Math.max(1, Math.min(10000, Number(t.estOdds))) : 1,
              ev: Number.isFinite(Number(t.ev)) ? Math.max(-1, Math.min(50, Number(t.ev))) : 0,
              modelProb: Number.isFinite(Number(t.modelProb)) ? Math.max(0, Math.min(1, Number(t.modelProb))) : 0,
              recommendedStake: Number.isFinite(Number(t.recommendedStake))
                ? Math.max(0, Math.min(10000, Number(t.recommendedStake)))
                : 0,
              ...(t.recommendedPool === 'INTERNET' || t.recommendedPool === 'OFFLINE'
                ? { recommendedPool: t.recommendedPool }
                : {}),
            }))
            .filter((t) => t.selection.length > 0)
        : [];
      return {
        capturedAt: typeof cp.capturedAt === 'string' ? cp.capturedAt.slice(0, 40) : new Date().toISOString(),
        secondsToStart: Number.isFinite(Number(cp.secondsToStart))
          ? Math.max(0, Math.min(86400, Math.round(Number(cp.secondsToStart))))
          : 0,
        runners,
        tickets,
      };
    };

    const sanitizeImportedRealPayouts = (rawPayouts: unknown): RawRaceRealPayouts | undefined => {
      if (!rawPayouts || typeof rawPayouts !== 'object' || Array.isArray(rawPayouts)) return undefined;
      const out: Record<string, Record<string, number>> = Object.create(null);
      let sections = 0;
      for (const [k, v] of Object.entries(rawPayouts as Record<string, unknown>)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
        const inner: Record<string, number> = Object.create(null);
        let count = 0;
        for (const [selKey, mult] of Object.entries(v as Record<string, unknown>)) {
          if (selKey === '__proto__' || selKey === 'constructor' || selKey === 'prototype') continue;
          if (selKey.length > 32) continue;
          const num = Number(mult);
          if (Number.isFinite(num) && num >= 0 && num <= 100000) {
            inner[selKey] = num;
            count += 1;
            if (count >= 40) break;
          }
        }
        if (count > 0) {
          out[k] = { ...inner };
          sections += 1;
          if (sections >= 20) break;
        }
      }
      return sections > 0 ? ({ ...out } as RawRaceRealPayouts) : undefined;
    };

    let importedCount = 0;

    for (const [rawKey, rawVal] of pairs) {
      if (!rawVal || typeof rawVal !== 'object' || Array.isArray(rawVal)) continue;
      const e = rawVal as Partial<PreStartTruthEntry>;
      const raceKey = normalizePreStartRaceKey(typeof e.raceKey === 'string' ? e.raceKey : rawKey);
      if (!raceKey || raceKey.length > 48 || !/^[A-Z0-9_-]+$/.test(raceKey)) continue;
      if (typeof e.raceDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.raceDate)) continue;
      if (e.raceDate < cutoffDate) continue;
      if (typeof e.hippodrome !== 'string' || e.hippodrome.length === 0 || e.hippodrome.length > 100) continue;

      const existing = preStartTruthArchive.get(raceKey);
      const disciplineStr = typeof e.discipline === 'string' && ALLOWED_DISCIPLINES.has(e.discipline) ? e.discipline : undefined;
      const cleanT5 = sanitizeImportedCheckpoint(e.t5);
      const cleanT1 = sanitizeImportedCheckpoint(e.t1);
      const cleanLatest = sanitizeImportedCheckpoint(e.latestPreStart);
      const cleanPayouts = sanitizeImportedRealPayouts(e.realPayouts);
      const merged: PreStartTruthEntry = {
        raceKey,
        raceDate: e.raceDate,
        hippodrome: e.hippodrome.slice(0, 100),
        country: typeof e.country === 'string' ? e.country.slice(0, 12) : existing?.country ?? 'FRA',
        discipline: (disciplineStr ?? existing?.discipline ?? 'ATTELE') as Discipline,
        allocation: Number.isFinite(Number(e.allocation)) ? Math.max(0, Number(e.allocation)) : existing?.allocation ?? 0,
        runnersCount: Number.isFinite(Number(e.runnersCount)) ? Math.max(0, Math.min(30, Math.round(Number(e.runnersCount)))) : existing?.runnersCount ?? 0,
        startTime: typeof e.startTime === 'string' ? e.startTime.slice(0, 40) : existing?.startTime ?? '',
        t5: existing?.t5 ?? cleanT5,
        t1: existing?.t1 ?? cleanT1,
        latestPreStart: existing?.latestPreStart ?? cleanLatest,
        officialOrder:
          existing?.officialOrder && existing.officialOrder.length > 0
            ? existing.officialOrder
            : Array.isArray(e.officialOrder)
              ? e.officialOrder.filter((n): n is number => typeof n === 'number' && Number.isFinite(n)).slice(0, 20)
              : undefined,
        realPayouts:
          existing?.realPayouts && Object.keys(existing.realPayouts).length > 0
            ? existing.realPayouts
            : cleanPayouts,
        settledAt: existing?.settledAt ?? (typeof e.settledAt === 'string' ? e.settledAt.slice(0, 40) : undefined),
      };
      preStartTruthArchive.set(raceKey, merged);
      importedCount += 1;
    }

    settlePreStartTruthArchiveFromEngine();
    flushPreStartTruthArchiveToDisk();
    return res.json({
      ok: true,
      importedCount,
      summary: evaluatePreStartTruthSummary(),
    });
  });

  app.post('/api/engine/compare-strategies', (req, res) => {
    if (!dataset || !engineResult) return res.status(503).json({ error: 'Moteur non initialisé' });
    const t0 = Date.now();
    const baseCfg = req.body?.config ? sanitizeConfig(req.body.config) : currentConfig;

    const allFinishedDates = Array.from(
      new Set(
        dataset.races
          .filter((r) => r.isFinished && typeof r.raceDate === 'string')
          .map((r) => r.raceDate),
      ),
    ).sort();
    const latestDate = allFinishedDates[allFinishedDates.length - 1] || getParisTodayDate();
    const latestMs = Date.parse(`${latestDate}T12:00:00Z`);
    const cutoff30d = Number.isFinite(latestMs)
      ? new Date(latestMs - 30 * 86_400_000).toISOString().slice(0, 10)
      : latestDate;
    const recentDatesSet = new Set(allFinishedDates.filter((d) => d >= cutoff30d));

    const buildSide = (
      key: 'standard' | 'focusTopModelHighHit',
      label: string,
      focusFlag: boolean,
    ) => {
      const cfg: EngineConfig = { ...baseCfg, focusTopModelHighHit: focusFlag };
      const run = runWalkForwardEngine(dataset!, cfg, [], undefined, simulationBets);
      const h = run.summary.headline;

      let recentBets = 0;
      let recentWon = 0;
      let recentStake = 0;
      let recentReturn = 0;
      const recentActiveDays = new Set<string>();
      const recentRacesWithBets = new Set<number>();

      for (const detail of run.raceDetailsById.values()) {
        if (!detail.isFinished || detail.raceDate < cutoff30d) continue;
        if (!detail.tickets || detail.tickets.length === 0) continue;
        let raceHadBet = false;
        for (const t of detail.tickets) {
          if (t.recommendedStake <= 0) continue;
          raceHadBet = true;
          recentBets += 1;
          recentStake += t.recommendedStake;
          recentReturn += t.payoutReturn;
          if (t.isHit === true || t.payoutReturn > 0) recentWon += 1;
        }
        if (raceHadBet) {
          recentActiveDays.add(detail.raceDate);
          recentRacesWithBets.add(detail.raceId);
        }
      }

      const recentDaysDenom = Math.max(1, recentDatesSet.size || recentActiveDays.size);
      const recentNet = Number((recentReturn - recentStake).toFixed(2));
      const globalHitRate = h.v2CalHitRatePct ?? 0;
      const globalWon = Math.round((h.v2BetsCount * globalHitRate) / 100);

      return {
        key,
        label,
        global: {
          betsCount: h.v2BetsCount,
          wonCount: globalWon,
          hitRatePct: globalHitRate,
          totalStake: h.v2CalStake,
          totalReturn: h.v2CalReturn,
          netProfit: h.v2CalNetProfit,
          roiPct: h.v2CalRoiPct,
          racesPerDay: h.racesPerDay,
          sharpeRatio: h.sharpeRatio,
          maxDrawdownPct: h.maxDrawdownPct,
        },
        recent30d: {
          betsCount: recentBets,
          wonCount: recentWon,
          hitRatePct: recentBets > 0 ? Number(((recentWon / recentBets) * 100).toFixed(1)) : 0,
          totalStake: Number(recentStake.toFixed(2)),
          totalReturn: Number(recentReturn.toFixed(2)),
          netProfit: recentNet,
          roiPct: recentStake > 0 ? Number(((recentNet / recentStake) * 100).toFixed(2)) : 0,
          racesPerDay: Number((recentRacesWithBets.size / recentDaysDenom).toFixed(1)),
        },
        topFormats: run.summary.byFormat
          .filter((f) => f.betsCount > 0)
          .sort((a, b) => b.betsCount - a.betsCount)
          .slice(0, 5)
          .map((f) => ({
            format: f.format,
            label: f.label,
            betsCount: f.betsCount,
            hitRatePct: f.hitRatePct,
            roiPct: f.roiPct,
            netProfit: Number((f.totalReturn - f.totalStake).toFixed(2)),
          })),
      };
    };

    const standard = buildSide('standard', 'Stratégie Standard (défaut)', false);
    const focusTopModelHighHit = buildSide(
      'focusTopModelHighHit',
      'Simple Placé & N°1 contre favori',
      true,
    );

    return res.json({
      activeStrategy: baseCfg.focusTopModelHighHit === true ? 'focusTopModelHighHit' : 'standard',
      recentWindowLabel: `${cutoff30d} → ${latestDate}`,
      recentDaysCount: recentDatesSet.size,
      computeTimeMs: Date.now() - t0,
      standard,
      focusTopModelHighHit,
    });
  });

  function buildSimulationPayload() {
    settlePendingBetsFromEngine();
    const lossState = evaluateLossLimitState();
    const totalStake = simulationBets.reduce((s, b) => s + b.stake, 0);
    const totalReturn = simulationBets.reduce((s, b) => s + b.payoutReturn, 0);
    const settled = simulationBets.filter((b) => b.status !== 'PENDING');
    const won = settled.filter((b) => b.status === 'WON').length;
    const { wallet, equityCurve } = computeSimulationWalletAndCurve();
    const parisToday = getParisTodayDate();
    const autoPlacedTodayCount = simulationBets.filter(
      (b) => b.autoPlaced && b.raceDate === parisToday,
    ).length;
    const todayTotalStake = getTodayAutoSimStake();
    const maxDailyAutoStakeEur = Math.max(0, currentConfig.maxDailyAutoStakeEur ?? 0);
    const { secret: cronSecret, managedByEnv: cronManagedByEnv } = loadOrProvisionCronSecret();
    return {
      bets: simulationBets.map((b) => enrichSimulationBet(b, simulationBets)),
      deletedBetIds: Array.from(deletedBetIds).slice(-500),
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
        lastExternalCronAt,
        cronConfigured: Boolean(cronSecret),
        cronManagedByEnv,
        cronPathWithSecret: `/api/cron/tick?secret=${encodeURIComponent(cronSecret)}`,
        autoPlacedTodayCount,
        maxDailyAutoStakeEur,
        todayTotalStake,
        dailyLimitReached: maxDailyAutoStakeEur > 0 && todayTotalStake >= maxDailyAutoStakeEur - 0.001,
        autoLossLimitPct: lossState.limitPct,
        lossLimitLocked: lossState.limitPct > 0 && lossState.locked,
        lossLimitBaselineBankroll: lossState.baselineBankroll,
        lossLimitTriggerFloorEur: lossState.triggerFloorEur,
        lossLimitCurrentLossEur: lossState.currentLossEur,
        lossLimitTriggeredAt,
        lossLimitResetAt,
        notifyNtfyEnabled: currentConfig.notifyNtfyEnabled === true,
        notifyNtfyTopic: currentConfig.notifyNtfyTopic ?? '',
        webPushSubscriptionCount: pushSubscriptions.length,
        telegramEnabled: isTelegramActive(),
        telegramConfigured: Boolean(
          sanitizeTelegramBotToken(telegramConfig.botToken) &&
            sanitizeTelegramChatId(telegramConfig.chatId) &&
            !isSameAsTelegramBotId(telegramConfig.botToken, telegramConfig.chatId),
        ),
        telegramHasToken: Boolean(sanitizeTelegramBotToken(telegramConfig.botToken)),
        telegramBotTokenMasked: maskTelegramBotToken(telegramConfig.botToken),
        telegramChatId: isSameAsTelegramBotId(telegramConfig.botToken, telegramConfig.chatId)
          ? ''
          : telegramConfig.chatId,
        lastNotifiedAt,
        lastPreStartEvent,
      },
    };
  }

  app.post('/api/cron/rotate', (_req, res) => {
    const { managedByEnv } = loadOrProvisionCronSecret();
    if (managedByEnv) {
      return res.status(400).json({
        error: 'La clé cron est gérée par la variable serveur CRON_SECRET et ne peut pas être régénérée ici.',
      });
    }
    const nextSecret = rotateRuntimeCronSecret();
    res.json({
      ok: true,
      cronPathWithSecret: `/api/cron/tick?secret=${encodeURIComponent(nextSecret)}`,
    });
  });

  app.post('/api/cron/run-now', async (_req, res) => {
    if (isBooting || !engineResult) {
      return res.status(503).json({ error: 'Moteur en cours de chargement' });
    }
    const parisToday = getParisTodayDate();
    if (parisToday !== lastCalibratedParisDate || !lastSyncedAt) {
      await syncPmuAndRecalibrate({ force: parisToday !== lastCalibratedParisDate });
    } else {
      await refreshTodayOpenOddsBackground();
    }
    await runAutoValidatePreStartTick({ waitInsideCron: false });
    res.json({
      ok: true,
      checkedAt: lastAutoBetCheckedAt,
      lastSyncedAt,
      simulation: buildSimulationPayload(),
    });
  });

  app.post('/api/telegram/config', (req, res) => {
    const enabled = req.body?.enabled !== false;
    const rawToken = typeof req.body?.botToken === 'string' ? req.body.botToken.trim() : '';
    const nextToken = rawToken ? sanitizeTelegramBotToken(rawToken) : telegramConfig.botToken;
    const nextChatId =
      req.body?.chatId !== undefined
        ? sanitizeTelegramChatId(req.body.chatId)
        : telegramConfig.chatId;

    if (rawToken && !nextToken) {
      return res.status(400).json({
        error: 'Token Bot Telegram invalide (format attendu : 123456789:ABCdef...).',
      });
    }
    if (nextToken && nextChatId && isSameAsTelegramBotId(nextToken, nextChatId)) {
      return res.status(400).json({
        error: `Ce numéro (${nextChatId}) est l’identifiant du bot lui-même (la partie avant ":" du Bot Token). Envoyez /start à votre bot dans Telegram puis cliquez sur « Détecter mon Chat ID » pour obtenir votre Chat ID personnel.`,
      });
    }
    if (enabled && (!nextToken || !nextChatId)) {
      return res.status(400).json({
        error: 'Renseignez votre Token Bot Telegram et votre Chat ID avant d’activer.',
      });
    }

    telegramConfig = {
      enabled: enabled && Boolean(nextToken && nextChatId),
      userDisabled: !enabled,
      botToken: nextToken,
      chatId: nextChatId,
      updatedAt: new Date().toISOString(),
    };
    saveTelegramConfig();

    res.json({
      ok: true,
      telegramEnabled: isTelegramActive(),
      telegramConfigured: Boolean(
        telegramConfig.botToken &&
          telegramConfig.chatId &&
          !isSameAsTelegramBotId(telegramConfig.botToken, telegramConfig.chatId),
      ),
      telegramHasToken: Boolean(telegramConfig.botToken),
      telegramBotTokenMasked: maskTelegramBotToken(telegramConfig.botToken),
      telegramChatId: telegramConfig.chatId,
    });
  });

  app.post('/api/telegram/detect-chat', async (req, res) => {
    const rawToken = typeof req.body?.botToken === 'string' ? req.body.botToken.trim() : '';
    const tokenToUse = rawToken ? sanitizeTelegramBotToken(rawToken) : telegramConfig.botToken;
    if (!tokenToUse) {
      return res.status(400).json({
        error: 'Collez d’abord votre Token Bot Telegram valide obtenu auprès de @BotFather.',
      });
    }

    try {
      const resp = await fetch(`https://api.telegram.org/bot${tokenToUse}/getUpdates?limit=25`, {
        signal: AbortSignal.timeout(8000),
      });
      const json = (await resp.json().catch(() => null)) as {
        ok?: boolean;
        description?: string;
        result?: Array<{
          message?: {
            from?: { id?: number | string; is_bot?: boolean };
            chat?: { id?: number | string; type?: string; first_name?: string; username?: string; title?: string };
          };
          my_chat_member?: {
            chat?: { id?: number | string; type?: string; first_name?: string; username?: string; title?: string };
          };
        }>;
      } | null;

      if (!resp.ok || !json?.ok) {
        return res.status(400).json({
          error: json?.description || 'Token Bot Telegram refusé par Telegram.',
        });
      }

      const botId = getTelegramBotId(tokenToUse);
      const entries = Array.isArray(json.result) ? [...json.result].reverse() : [];
      let foundChat: { id?: number | string; type?: string; first_name?: string; username?: string; title?: string } | null = null;
      for (const item of entries) {
        const c = item?.message?.chat || item?.my_chat_member?.chat;
        if (!c || c.id === undefined) continue;
        const cid = String(c.id);
        if (cid === botId) continue;
        if (item?.message?.from?.is_bot && String(item.message.from.id) === cid) continue;
        foundChat = c;
        break;
      }

      if (!foundChat || foundChat.id === undefined) {
        return res.status(404).json({
          error:
            'Aucun message détecté pour ce bot. Ouvrez votre bot dans Telegram, cliquez sur « Démarrer » (ou envoyez « ok »), puis cliquez à nouveau sur Détecter.',
        });
      }

      const chatId = String(foundChat.id);
      const chatLabel =
        foundChat.title ||
        [foundChat.first_name, foundChat.username ? `@${foundChat.username}` : '']
          .filter(Boolean)
          .join(' ') ||
        chatId;

      telegramConfig = {
        enabled: true,
        userDisabled: false,
        botToken: tokenToUse,
        chatId,
        updatedAt: new Date().toISOString(),
      };
      saveTelegramConfig();

      res.json({
        ok: true,
        chatId,
        chatLabel,
        telegramEnabled: isTelegramActive(),
        telegramConfigured: isTelegramActive(),
        telegramHasToken: true,
        telegramBotTokenMasked: maskTelegramBotToken(tokenToUse),
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Impossible de joindre l’API Telegram.',
      });
    }
  });

  app.post('/api/telegram/test', async (req, res) => {
    const rawToken = typeof req.body?.botToken === 'string' ? req.body.botToken.trim() : '';
    const tokenToUse = rawToken ? sanitizeTelegramBotToken(rawToken) : telegramConfig.botToken;
    const chatIdToUse =
      req.body?.chatId !== undefined
        ? sanitizeTelegramChatId(req.body.chatId)
        : telegramConfig.chatId;
    const activateIfValid = req.body?.activateIfValid === true;

    if (!tokenToUse || !chatIdToUse) {
      return res.status(400).json({
        error: 'Token Bot Telegram ou Chat ID manquant ou invalide.',
      });
    }
    if (isSameAsTelegramBotId(tokenToUse, chatIdToUse)) {
      return res.status(400).json({
        error: `Ce numéro (${chatIdToUse}) est l’identifiant du bot lui-même (un bot ne peut pas s’envoyer de message). Envoyez /start à votre bot dans Telegram puis cliquez sur « Détecter mon Chat ID ».`,
      });
    }

    const leadSec = getEffectiveLeadSeconds();
    const { telegramText } = formatSingleBetNotification(
      {
        raceKey: 'TEST-R1-C4',
        reunionNum: 1,
        courseNum: 4,
        hippodrome: 'VINCENNES',
        title: 'PRIX DE BRETAGNE (TEST)',
        startTime: new Date(Date.now() + leadSec * 1000).toISOString(),
      },
      {
        format: 'SIMPLE_PLACE',
        selection: [7],
        selectionNames: ['HURRICANE WIND'],
        recommendedStake: 12,
      },
      leadSec,
    );

    try {
      await sendTelegramPush(tokenToUse, chatIdToUse, telegramText);
      if (activateIfValid) {
        telegramConfig = {
          enabled: true,
          userDisabled: false,
          botToken: tokenToUse,
          chatId: chatIdToUse,
          updatedAt: new Date().toISOString(),
        };
        saveTelegramConfig();
      }
      lastNotifiedAt = new Date().toISOString();
      savePersistedBets();
      res.json({
        ok: true,
        message: telegramText,
        telegramEnabled: isTelegramActive(),
        telegramConfigured: Boolean(
          telegramConfig.botToken &&
            telegramConfig.chatId &&
            !isSameAsTelegramBotId(telegramConfig.botToken, telegramConfig.chatId),
        ),
        telegramHasToken: Boolean(telegramConfig.botToken),
        telegramBotTokenMasked: maskTelegramBotToken(telegramConfig.botToken),
        telegramChatId: telegramConfig.chatId,
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Échec d’envoi sur Telegram.',
      });
    }
  });

  app.get('/api/push/public-key', (_req, res) => {
    const keys = ensureWebPushInitialized();
    res.json({
      publicKey: keys.publicKey,
      subscriptionCount: pushSubscriptions.length,
    });
  });

  app.post('/api/push/subscribe', (req, res) => {
    ensureWebPushInitialized();
    const sub = req.body?.subscription ?? req.body;
    const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint.trim() : '';
    const p256dh = typeof sub?.keys?.p256dh === 'string' ? sub.keys.p256dh.trim() : '';
    const authKey = typeof sub?.keys?.auth === 'string' ? sub.keys.auth.trim() : '';
    const deviceLabel =
      typeof req.body?.deviceLabel === 'string' ? req.body.deviceLabel.trim().slice(0, 80) : undefined;

    if (!endpoint.startsWith('https://') || !p256dh || !authKey) {
      return res.status(400).json({ error: 'Abonnement Push Web invalide.' });
    }

    const existingIdx = pushSubscriptions.findIndex((s) => s.endpoint === endpoint);
    const entry: StoredWebPushSubscription = {
      endpoint,
      keys: { p256dh, auth: authKey },
      deviceLabel,
      createdAt: existingIdx >= 0 ? pushSubscriptions[existingIdx].createdAt : new Date().toISOString(),
    };
    if (existingIdx >= 0) {
      pushSubscriptions[existingIdx] = entry;
    } else {
      pushSubscriptions = [entry, ...pushSubscriptions].slice(0, 20);
    }
    saveWebPushStore();
    res.json({ ok: true, subscriptionCount: pushSubscriptions.length });
  });

  app.post('/api/push/unsubscribe', (req, res) => {
    ensureWebPushInitialized();
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
    const clearAll = req.body?.all === true;
    if (clearAll) {
      pushSubscriptions = [];
    } else if (endpoint) {
      pushSubscriptions = pushSubscriptions.filter((s) => s.endpoint !== endpoint);
    }
    saveWebPushStore();
    res.json({ ok: true, subscriptionCount: pushSubscriptions.length });
  });

  app.post('/api/push/test', async (_req, res) => {
    ensureWebPushInitialized();
    if (pushSubscriptions.length === 0) {
      return res.status(400).json({
        error: 'Aucun appareil abonné. Cliquez d’abord sur « Activer sur cet appareil ».',
      });
    }
    const leadSec = getEffectiveLeadSeconds();
    const { title, body } = formatSingleBetNotification(
      {
        raceKey: 'TEST-R1-C4',
        reunionNum: 1,
        courseNum: 4,
        hippodrome: 'VINCENNES',
        title: 'PRIX DE BRETAGNE (TEST)',
        startTime: new Date(Date.now() + leadSec * 1000).toISOString(),
      },
      {
        format: 'SIMPLE_PLACE',
        selection: [7],
        selectionNames: ['HURRICANE WIND'],
        recommendedStake: 12,
      },
      leadSec,
    );
    const result = await sendWebPushToSubscribers(title, body, 'probqg-test');
    if (result.sentCount === 0) {
      return res.status(502).json({
        error: result.lastError || 'Échec d’envoi de la notification Push Web.',
      });
    }
    lastNotifiedAt = new Date().toISOString();
    savePersistedBets();
    res.json({ ok: true, sentCount: result.sentCount, subscriptionCount: pushSubscriptions.length });
  });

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
    const { title, body } = formatSingleBetNotification(
      {
        raceKey: 'TEST-R1-C4',
        reunionNum: 1,
        courseNum: 4,
        hippodrome: 'VINCENNES',
        title: 'PRIX DE BRETAGNE (TEST)',
        startTime: new Date(Date.now() + leadSec * 1000).toISOString(),
      },
      {
        format: 'SIMPLE_PLACE',
        selection: [7],
        selectionNames: ['HURRICANE WIND'],
        recommendedStake: 12,
      },
      leadSec,
    );

    try {
      await sendNtfyPush(cleanTopic, title, body);
      lastNotifiedAt = new Date().toISOString();
      savePersistedBets();
      res.json({ ok: true, topic: cleanTopic, message: body });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Échec d’envoi vers ntfy.sh.',
      });
    }
  });

  app.get('/api/simulation/bets', async (_req, res) => {
    if (!isBooting && engineResult && currentConfig.autoValidatePreStart !== false) {
      const nowMs = Date.now();
      const leadMs = getEffectiveLeadSeconds() * 1000;
      const hasImminentRace = engineResult.raceSummaries.some((r) => {
        if (r.isFinished) return false;
        if (autoTriggeredRaceKeys.has(r.raceKey.trim().toUpperCase())) return false;
        const startMs = Date.parse(r.startTime);
        if (!Number.isFinite(startMs)) return false;
        const diffMs = startMs - nowMs;
        return diffMs >= -15_000 && diffMs <= leadMs + 25_000;
      });
      if (hasImminentRace) {
        await maybeTriggerPreStartCycle({ minIntervalMs: 2_000, waitMaxMs: 3_500 });
      } else {
        void maybeTriggerPreStartCycle({ minIntervalMs: 6_000 });
      }
    }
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
          deletedBetIds.has(b.id) ||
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
        for (const b of validNewBets) {
          if (b.autoPlaced) {
            notifiedBetIds.add(b.id);
            notifiedBetKeys.add(makeNotifiedBetKey(b.raceKey, b.betFormat, b.selection));
            autoTriggeredRaceKeys.add(b.raceKey.trim().toUpperCase());
          }
        }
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
      evExpected: Number(((matched?.ev ?? estimated?.ev ?? kellyEval.ev) as number).toFixed(4)),
      kellyRecommended: kellyEval.stake,
      isRecommended: Boolean(matched),
      status: settled.status,
      winRank: settled.winRank,
      payoutReturn: settled.payoutReturn,
      netProfit: settled.netProfit,
      frozenAt: detail.frozenAt,
      createdAt: new Date().toISOString(),
    };
    if (settled.status !== 'PENDING') {
      const diag = buildSimulationBetDiagnostic(bet, simulationBets);
      bet.outcomeReason = diag.outcomeReason;
      bet.outcomeLesson = diag.outcomeLesson;
    }

    deletedAutoBetKeys.delete(makeNotifiedBetKey(detail.raceKey, betFormat, selection));
    simulationBets = [bet, ...simulationBets];
    savePersistedBets();
    res.status(201).json(enrichSimulationBet(bet, simulationBets));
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
    for (const placedBet of result.bets) {
      deletedAutoBetKeys.delete(
        makeNotifiedBetKey(placedBet.raceKey, placedBet.betFormat, placedBet.selection),
      );
    }
    savePersistedBets();
    res.status(201).json({
      placedCount: result.placedCount,
      totalStakePlaced: result.totalStakePlaced,
      bets: result.bets.map((b) => enrichSimulationBet(b, simulationBets)),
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

    const lossState = evaluateLossLimitState();
    if (lossState.limitPct > 0 && lossState.locked) {
      return res.status(400).json({
        error: `Limite de perte active (${Math.round(lossState.limitPct * 100)} % · perte actuelle ${Math.abs(lossState.currentLossEur).toFixed(2)} €). Réinitialisez le stop-loss avant de valider de nouveaux paris.`,
      });
    }

    const { wallet } = computeSimulationWalletAndCurve();
    let remainingBalance = wallet.availableBalance;
    const maxDailyStakeEur = Math.max(0, currentConfig.maxDailyAutoStakeEur ?? 0);
    const todayTotalSimStake = simulationBets
      .filter((b) => b.raceDate === getParisTodayDate())
      .reduce((s, b) => s + b.stake, 0);
    let remainingDailyBudget =
      maxDailyStakeEur > 0 ? Number(Math.max(0, maxDailyStakeEur - todayTotalSimStake).toFixed(2)) : Infinity;
    const createdBets: SimulationBet[] = [];
    let skippedForBalanceCount = 0;
    let skippedForDailyLimitCount = 0;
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
        if (!Number.isFinite(t.ev) || t.ev <= 0) continue;
        const scaledStake = scaleRecommendedTicketToSimBankroll(
          t.recommendedStake,
          t.format,
          t.selection.length,
          currentConfig.bankroll,
          wallet.currentBankroll,
        );
        if (scaledStake <= 0) continue;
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
          stake: scaledStake,
        });
        if (!check.valid) continue;

        const stake = Number(scaledStake.toFixed(2));
        if (stake > remainingDailyBudget + 0.001) {
          skippedForDailyLimitCount++;
          continue;
        }
        if (stake > remainingBalance + 0.001) {
          skippedForBalanceCount++;
          continue;
        }

        remainingBalance = Number((remainingBalance - stake).toFixed(2));
        if (Number.isFinite(remainingDailyBudget)) {
          remainingDailyBudget = Number((remainingDailyBudget - stake).toFixed(2));
        }

        const settled = settleSimulationBet(t.format, t.selection, stake, t.estOdds, detail);
        const sep = PMU_RULES[t.format].ordered ? ' → ' : ' · ';
        const selectionLabel = t.selection
          .map((num, idx) => `#${num} ${t.selectionNames[idx] || ''}`.trim())
          .join(sep);

        const nextBet: SimulationBet = {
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
        };
        if (settled.status !== 'PENDING') {
          const diag = buildSimulationBetDiagnostic(nextBet, simulationBets);
          nextBet.outcomeReason = diag.outcomeReason;
          nextBet.outcomeLesson = diag.outcomeLesson;
        }
        createdBets.push(nextBet);
      }
    }

    if (createdBets.length === 0 && skippedForDailyLimitCount > 0 && skippedForBalanceCount === 0) {
      return res.status(400).json({
        error: `Plafond journalier atteint (${maxDailyStakeEur.toFixed(0)} €/jour · déjà ${todayTotalSimStake.toFixed(2)} € engagés aujourd’hui).`,
      });
    }
    if (createdBets.length === 0 && skippedForBalanceCount > 0) {
      return res.status(400).json({
        error: `Solde disponible insuffisant (${wallet.availableBalance.toFixed(2)} € disponibles) pour engager les paris recommandés restants.`,
      });
    }

    const totalStakePlaced = Number(createdBets.reduce((s, b) => s + b.stake, 0).toFixed(2));
    if (createdBets.length > 0) {
      for (const b of createdBets) {
        deletedAutoBetKeys.delete(makeNotifiedBetKey(b.raceKey, b.betFormat, b.selection));
      }
      simulationBets = [...createdBets.reverse(), ...simulationBets];
      savePersistedBets();
    }

    res.status(createdBets.length > 0 ? 201 : 200).json({
      placedCount: createdBets.length,
      skippedForBalanceCount,
      skippedForDailyLimitCount,
      skippedTooCloseCount,
      totalStakePlaced,
      bets: createdBets.map((b) => enrichSimulationBet(b, simulationBets)),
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

      const nextBet: SimulationBet = {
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
        evExpected: Number(((matched?.ev ?? estimated?.ev ?? kellyEval.ev) as number).toFixed(4)),
        kellyRecommended: kellyEval.stake,
        isRecommended: true,
        status: settled.status,
        winRank: settled.winRank,
        payoutReturn: settled.payoutReturn,
        netProfit: settled.netProfit,
        frozenAt: detail.frozenAt,
        createdAt: new Date().toISOString(),
      };
      if (settled.status !== 'PENDING') {
        const diag = buildSimulationBetDiagnostic(nextBet, simulationBets);
        nextBet.outcomeReason = diag.outcomeReason;
        nextBet.outcomeLesson = diag.outcomeLesson;
      }
      createdBets.push(nextBet);
    }

    if (createdBets.length === 0) {
      return res.status(400).json({
        error: `Solde disponible insuffisant (${wallet.availableBalance.toFixed(2)} € disponibles) ou mises fermées pour ce scénario.`,
      });
    }

    for (const b of createdBets) {
      deletedAutoBetKeys.delete(makeNotifiedBetKey(b.raceKey, b.betFormat, b.selection));
    }
    simulationBets = [...createdBets.reverse(), ...simulationBets];
    savePersistedBets();

    const totalStakePlaced = Number(createdBets.reduce((s, b) => s + b.stake, 0).toFixed(2));
    res.status(201).json({
      placedCount: createdBets.length,
      skippedCount,
      totalStakePlaced,
      bets: createdBets.map((b) => enrichSimulationBet(b, simulationBets)),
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
    for (const b of simulationBets) {
      deletedBetIds.add(b.id);
    }
    deletedAutoBetKeys.clear();
    simulationBets = [];
    autoTriggeredRaceKeys.clear();
    notifiedRaceKeys.clear();
    notifiedBetKeys.clear();
    notifiedBetIds.clear();
    inFlightNotifiedKeys.clear();
    lastAutoBetPlacedAt = null;
    lastPreStartEvent = null;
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
      for (const b of simulationBets) {
        deletedBetIds.add(b.id);
        deletedAutoBetKeys.add(makeNotifiedBetKey(b.raceKey, b.betFormat, b.selection));
      }
      simulationBets = [];
      savePersistedBets();
      return res.json({ ok: true, deletedCount });
    }
    if (id === 'pending') {
      const removed = simulationBets.filter((b) => b.status === 'PENDING');
      for (const b of removed) {
        deletedBetIds.add(b.id);
        deletedAutoBetKeys.add(makeNotifiedBetKey(b.raceKey, b.betFormat, b.selection));
      }
      simulationBets = simulationBets.filter((b) => b.status !== 'PENDING');
      savePersistedBets();
      return res.json({ ok: true, deletedCount: removed.length });
    }
    const target = simulationBets.find((b) => b.id === id);
    deletedBetIds.add(id);
    if (target) {
      deletedAutoBetKeys.add(makeNotifiedBetKey(target.raceKey, target.betFormat, target.selection));
    }
    simulationBets = simulationBets.filter((b) => b.id !== id);
    savePersistedBets();
    res.json({ ok: true });
  });

  const httpServer = http.createServer(app);

  // Vite dev middleware or static dist in production
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
        ws: { server: httpServer },
      },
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

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[TurfProb RV] Server listening on http://0.0.0.0:${PORT}`);
    // Boot Walk-Forward engine right after port binds
    setImmediate(() => bootEngine());
  });
}

startServer();
