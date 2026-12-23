import { signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { OperationType, auth, db, googleProvider, handleFirestoreError } from '../firebase';
import type { EngineConfig, SimulationBet } from '../types/turf';
import {
  sanitizeEngineSettingsForFirestore,
  sanitizeSimulationBetForFirestore,
  sanitizeUserProfileForFirestore,
  validateSimulationBetPayload,
} from './firestoreValidation';

interface CachedCloudBetMeta {
  status: 'PENDING' | 'WON' | 'LOST';
  signature: string;
  createdMs: number;
}

const cloudBetCache = new Map<string, Map<string, CachedCloudBetMeta>>();
const hydratedUids = new Set<string>();
const uidQueueMap = new Map<string, Promise<void>>();
const ensuredUserProfileResetMap = new Map<string, string | null>();

function enqueueUidTask<T>(uid: string, task: () => Promise<T>): Promise<T> {
  const prev = uidQueueMap.get(uid) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  uidQueueMap.set(
    uid,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}

function getUidCache(uid: string): Map<string, CachedCloudBetMeta> {
  let m = cloudBetCache.get(uid);
  if (!m) {
    m = new Map();
    cloudBetCache.set(uid, m);
  }
  return m;
}

function betSignature(
  bet: Pick<
    SimulationBet,
    | 'status'
    | 'payoutReturn'
    | 'netProfit'
    | 'winRank'
    | 'oddsAtBet'
    | 'modelProb'
    | 'evExpected'
    | 'kellyRecommended'
    | 'isRecommended'
    | 'raceStartTime'
    | 'frozenAt'
    | 'notifiedAt'
    | 'outcomeReason'
    | 'outcomeLesson'
  >,
): string {
  return [
    bet.status,
    bet.oddsAtBet,
    bet.modelProb,
    bet.evExpected,
    bet.kellyRecommended,
    bet.isRecommended ?? false,
    bet.raceStartTime ?? '',
    bet.frozenAt ?? '',
    bet.payoutReturn,
    bet.netProfit,
    bet.winRank ?? '',
    bet.notifiedAt ?? '',
    bet.outcomeReason ?? '',
    bet.outcomeLesson ?? '',
  ].join('|');
}

export async function signInWithGoogleCloud(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function signOutFromGoogleCloud(): Promise<void> {
  cloudBetCache.clear();
  hydratedUids.clear();
  ensuredUserProfileResetMap.clear();
  await signOut(auth);
}

function pickNewerResetAt(a: string | null | undefined, b: string | null | undefined): string | null {
  const msA = a ? Date.parse(a) : 0;
  const msB = b ? Date.parse(b) : 0;
  const validA = Number.isFinite(msA) ? msA : 0;
  const validB = Number.isFinite(msB) ? msB : 0;
  if (validA === 0 && validB === 0) return a ?? b ?? null;
  return validB >= validA ? (b ?? null) : (a ?? null);
}

async function ensureUserProfileUnlocked(
  user: User,
  lastSimResetAt?: string | null,
): Promise<{ lastSimResetAt: string | null }> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  let snap;
  try {
    snap = await getDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  const profileData = sanitizeUserProfileForFirestore(
    user.uid,
    user.displayName,
    user.email,
    lastSimResetAt,
  );

  if (!snap.exists()) {
    try {
      await setDoc(ref, {
        ...profileData,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
    const createdReset = profileData.lastSimResetAt ?? null;
    ensuredUserProfileResetMap.set(user.uid, createdReset);
    return { lastSimResetAt: createdReset };
  }

  const existingData = snap.data() as {
    displayName?: string;
    email?: string;
    lastSimResetAt?: string | null;
  };
  const nextResetAt = pickNewerResetAt(existingData.lastSimResetAt ?? null, profileData.lastSimResetAt ?? null);

  const needsProfileUpdate =
    existingData.displayName !== profileData.displayName ||
    existingData.email !== profileData.email ||
    (nextResetAt !== null && existingData.lastSimResetAt !== nextResetAt);

  if (needsProfileUpdate) {
    try {
      await updateDoc(ref, {
        displayName: profileData.displayName,
        email: profileData.email,
        lastSimResetAt: nextResetAt,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }

  ensuredUserProfileResetMap.set(user.uid, nextResetAt);
  return { lastSimResetAt: nextResetAt };
}

export async function ensureUserProfile(
  user: User,
  lastSimResetAt?: string | null,
): Promise<{ lastSimResetAt: string | null }> {
  return enqueueUidTask(user.uid, () => ensureUserProfileUnlocked(user, lastSimResetAt));
}

function mapCloudBetDocs(uid: string, docs: Array<{ id: string; data: () => Record<string, unknown> }>): SimulationBet[] {
  const cache = getUidCache(uid);
  cache.clear();

  return docs
    .map((d) => {
      const r = d.data();
      const bet: SimulationBet = {
        id: String(r.betId || d.id),
        raceId: Number(r.raceId),
        raceKey: String(r.raceKey || ''),
        raceTitle: String(r.raceTitle || ''),
        hippodrome: String(r.hippodrome || ''),
        raceDate: String(r.raceDate || ''),
        ...(typeof r.raceStartTime === 'string' ? { raceStartTime: r.raceStartTime } : {}),
        betFormat: r.betFormat as SimulationBet['betFormat'],
        selection: Array.isArray(r.selection) ? (r.selection as number[]) : [],
        selectionLabel: String(r.selectionLabel || ''),
        stake: Number(r.stake),
        oddsAtBet: Number(r.oddsAtBet),
        modelProb: Number(r.modelProb),
        evExpected: Number(r.evExpected),
        kellyRecommended: Number(r.kellyRecommended),
        ...(typeof r.isRecommended === 'boolean' ? { isRecommended: r.isRecommended } : {}),
        ...(typeof r.autoPlaced === 'boolean' ? { autoPlaced: r.autoPlaced } : {}),
        status: (r.status as SimulationBet['status']) || 'PENDING',
        winRank: typeof r.winRank === 'string' ? r.winRank : null,
        payoutReturn: Number(r.payoutReturn ?? 0),
        netProfit: Number(r.netProfit ?? 0),
        frozenAt: String(r.frozenAt || ''),
        createdAt: String(r.betCreatedAt || new Date().toISOString()),
        ...(typeof r.notifiedAt === 'string' && r.notifiedAt ? { notifiedAt: r.notifiedAt } : {}),
        ...(typeof r.outcomeReason === 'string' && r.outcomeReason ? { outcomeReason: r.outcomeReason } : {}),
        ...(typeof r.outcomeLesson === 'string' && r.outcomeLesson ? { outcomeLesson: r.outcomeLesson } : {}),
      };
      const createdMs = Date.parse(bet.createdAt);
      cache.set(bet.id, {
        status: bet.status,
        signature: betSignature(bet),
        createdMs: Number.isFinite(createdMs) ? createdMs : 0,
      });
      return bet;
    })
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

async function fetchAndCacheCloudBets(user: User): Promise<SimulationBet[]> {
  const betsPath = `users/${user.uid}/simulationBets`;
  const betsQuery = query(
    collection(db, 'users', user.uid, 'simulationBets'),
    where('ownerId', '==', user.uid),
    limit(500),
  );

  let betsSnap;
  try {
    betsSnap = await getDocs(betsQuery);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, betsPath);
  }

  const bets = mapCloudBetDocs(user.uid, betsSnap.docs);
  hydratedUids.add(user.uid);
  return bets;
}

export interface LoadedCloudWorkspace {
  engineConfig: EngineConfig | null;
  configSavedAt: string | null;
  userCustomized: boolean;
  bets: SimulationBet[];
  lastSimResetAt: string | null;
}

export async function loadCloudWorkspace(user: User): Promise<LoadedCloudWorkspace> {
  return enqueueUidTask(user.uid, async () => {
    const { lastSimResetAt } = await ensureUserProfileUnlocked(user);

    const enginePath = `users/${user.uid}/settings/engine`;
    const engineRef = doc(db, 'users', user.uid, 'settings', 'engine');
    let engineSnap;
    try {
      engineSnap = await getDoc(engineRef);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, enginePath);
    }

    let engineConfig: EngineConfig | null = null;
    let configSavedAt: string | null = null;
    let userCustomized = false;

    if (engineSnap.exists()) {
      const raw = engineSnap.data() as Record<string, unknown>;
      configSavedAt = typeof raw.configSavedAt === 'string' ? raw.configSavedAt : null;
      userCustomized = Boolean(raw.userCustomized);
      engineConfig = {
        l2Lambda: Number(raw.l2Lambda ?? 12),
        learningRate: Number(raw.learningRate ?? 0.06),
        calibrationMode: (raw.calibrationMode as EngineConfig['calibrationMode']) ?? 'PLATT_ISOTONIC',
        kellyFraction: Number(raw.kellyFraction ?? 0.25),
        minEvWin: Number(raw.minEvWin ?? 0.02),
        minEvPlace: Number(raw.minEvPlace ?? 0.015),
        minEvExotic: Number(raw.minEvExotic ?? 0.04),
        maxStakePct: Number(raw.maxStakePct ?? 0.05),
        bankroll: Number(raw.bankroll ?? 200),
        stakeScalePct: typeof raw.stakeScalePct === 'number' ? raw.stakeScalePct : 100,
        enabledFormats: Array.isArray(raw.enabledFormats)
          ? (raw.enabledFormats as EngineConfig['enabledFormats'])
          : ['SIMPLE_GAGNANT', 'SIMPLE_PLACE'],
        ...(typeof raw.recommendationOpenness === 'number'
          ? { recommendationOpenness: raw.recommendationOpenness }
          : {}),
        ...(typeof raw.minBetWinProb === 'number'
          ? { minBetWinProb: raw.minBetWinProb }
          : {}),
        ...(raw.multiBetMode ? { multiBetMode: raw.multiBetMode as EngineConfig['multiBetMode'] } : {}),
        ...(raw.dutchingMaxRunners === 2 || raw.dutchingMaxRunners === 3
          ? { dutchingMaxRunners: raw.dutchingMaxRunners }
          : {}),
        ...(raw.champReduitMaxAssoc === 2 ||
        raw.champReduitMaxAssoc === 3 ||
        raw.champReduitMaxAssoc === 4
          ? { champReduitMaxAssoc: raw.champReduitMaxAssoc }
          : {}),
        ...(typeof raw.minScenarioHitProb === 'number'
          ? { minScenarioHitProb: raw.minScenarioHitProb }
          : {}),
        ...(typeof raw.dailyBudgetPct === 'number' ? { dailyBudgetPct: raw.dailyBudgetPct } : {}),
        ...(typeof raw.dailyStopLossPct === 'number'
          ? { dailyStopLossPct: raw.dailyStopLossPct }
          : {}),
        ...(typeof raw.preferFlexi === 'boolean' ? { preferFlexi: raw.preferFlexi } : {}),
        ...(typeof raw.autoValidatePreStart === 'boolean'
          ? { autoValidatePreStart: raw.autoValidatePreStart }
          : {}),
        ...(typeof raw.autoValidateLeadSeconds === 'number'
          ? { autoValidateLeadSeconds: raw.autoValidateLeadSeconds }
          : {}),
        ...(typeof raw.maxDailyAutoStakeEur === 'number'
          ? { maxDailyAutoStakeEur: raw.maxDailyAutoStakeEur }
          : {}),
        ...(typeof raw.autoLossLimitPct === 'number'
          ? { autoLossLimitPct: raw.autoLossLimitPct }
          : {}),
        ...(typeof raw.notifyNtfyEnabled === 'boolean'
          ? { notifyNtfyEnabled: raw.notifyNtfyEnabled }
          : {}),
        ...(typeof raw.notifyNtfyTopic === 'string'
          ? { notifyNtfyTopic: raw.notifyNtfyTopic }
          : {}),
        ...(typeof raw.prioritizeHighHitFormats === 'boolean'
          ? { prioritizeHighHitFormats: raw.prioritizeHighHitFormats }
          : {}),
        ...(typeof raw.focusTopModelHighHit === 'boolean'
          ? { focusTopModelHighHit: raw.focusTopModelHighHit }
          : {}),
        ...(typeof raw.antiLateDriftFilter === 'boolean'
          ? { antiLateDriftFilter: raw.antiLateDriftFilter }
          : {}),
        ...(typeof raw.targetRacesPerDay === 'number' && Number.isFinite(raw.targetRacesPerDay)
          ? { targetRacesPerDay: Math.max(0, Math.min(30, Math.round(raw.targetRacesPerDay))) }
          : {}),
        ...(typeof raw.excludeForeignRaces === 'boolean'
          ? { excludeForeignRaces: raw.excludeForeignRaces }
          : {}),
        ...(typeof raw.includeOfflinePmu === 'boolean'
          ? { includeOfflinePmu: raw.includeOfflinePmu }
          : {}),
        ...(typeof raw.enableEnsembleModel === 'boolean'
          ? { enableEnsembleModel: raw.enableEnsembleModel }
          : {}),
        ...(typeof raw.ensembleWeight === 'number' && Number.isFinite(raw.ensembleWeight)
          ? { ensembleWeight: Number(Math.max(0, Math.min(0.5, raw.ensembleWeight)).toFixed(2)) }
          : {}),
        ...(typeof raw.enablePariMutuelPoolModel === 'boolean'
          ? { enablePariMutuelPoolModel: raw.enablePariMutuelPoolModel }
          : {}),
        ...(typeof raw.enablePortfolioKelly === 'boolean'
          ? { enablePortfolioKelly: raw.enablePortfolioKelly }
          : {}),
        ...(typeof raw.maxRaceExposurePct === 'number' && Number.isFinite(raw.maxRaceExposurePct)
          ? { maxRaceExposurePct: Number(Math.max(0.02, Math.min(0.15, raw.maxRaceExposurePct)).toFixed(3)) }
          : {}),
        ...(typeof raw.enableRegimeFilter === 'boolean'
          ? { enableRegimeFilter: raw.enableRegimeFilter }
          : {}),
        ...(typeof raw.enableClvCalibration === 'boolean'
          ? { enableClvCalibration: raw.enableClvCalibration }
          : {}),
        ...(typeof raw.excludeUnpredictableRaces === 'boolean'
          ? { excludeUnpredictableRaces: raw.excludeUnpredictableRaces }
          : {}),
        ...(typeof raw.dynamicBankrollCompounding === 'boolean'
          ? { dynamicBankrollCompounding: raw.dynamicBankrollCompounding }
          : {}),
      };
    }

    const bets = await fetchAndCacheCloudBets(user);

    return {
      engineConfig,
      configSavedAt,
      userCustomized,
      bets,
      lastSimResetAt,
    };
  });
}

export async function saveEngineSettingsToCloud(
  user: User,
  config: EngineConfig,
  configSavedAt: string,
  userCustomized: boolean,
): Promise<void> {
  return enqueueUidTask(user.uid, async () => {
    await ensureUserProfileUnlocked(user);
    const path = `users/${user.uid}/settings/engine`;
    const ref = doc(db, 'users', user.uid, 'settings', 'engine');

    let existingSnap;
    try {
      existingSnap = await getDoc(ref);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }

    const sanitized = sanitizeEngineSettingsForFirestore(
      user.uid,
      config,
      configSavedAt,
      userCustomized,
    );

    if (!existingSnap.exists()) {
      try {
        await setDoc(ref, {
          ...sanitized,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, path);
      }
      return;
    }

    const { ownerId: _ignoredOwner, ...mutableFields } = sanitized;
    const existingData = existingSnap.data() as Record<string, unknown> | undefined;
    try {
      await updateDoc(ref, {
        ...mutableFields,
        ...(existingData && 'pmuPool' in existingData ? { pmuPool: deleteField() } : {}),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  });
}

export async function syncSimulationBetsToCloud(
  user: User,
  bets: SimulationBet[],
  lastSimResetAt?: string | null,
): Promise<number> {
  return enqueueUidTask(user.uid, async () => {
    const cachedReset = ensuredUserProfileResetMap.get(user.uid) ?? null;
    const reqResetMs = lastSimResetAt ? Date.parse(lastSimResetAt) : 0;
    const cachedResetMs = cachedReset ? Date.parse(cachedReset) : 0;
    const hasNewerReset =
      lastSimResetAt !== undefined &&
      Number.isFinite(reqResetMs) &&
      reqResetMs > (Number.isFinite(cachedResetMs) ? cachedResetMs : 0);

    let effectiveResetIso = cachedReset;
    if (!ensuredUserProfileResetMap.has(user.uid) || hasNewerReset) {
      const profile = await ensureUserProfileUnlocked(user, lastSimResetAt);
      effectiveResetIso = profile.lastSimResetAt;
    }

    if (!hydratedUids.has(user.uid)) {
      await fetchAndCacheCloudBets(user);
    }

    const cache = getUidCache(user.uid);
    const effectiveResetMs = effectiveResetIso ? Date.parse(effectiveResetIso) : 0;
    const resetMs = Math.max(
      Number.isFinite(reqResetMs) ? reqResetMs : 0,
      Number.isFinite(effectiveResetMs) ? effectiveResetMs : 0,
    );

    const committedUpdates: Array<() => void> = [];
    let batch = writeBatch(db);
    let batchOps = 0;
    let writtenCount = 0;

    const flushIfNeeded = async (force = false) => {
      if (batchOps >= 400 || (force && batchOps > 0)) {
        const path = `users/${user.uid}/simulationBets`;
        try {
          await batch.commit();
          for (const fn of committedUpdates) fn();
          committedUpdates.length = 0;
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, path);
        }
        batch = writeBatch(db);
        batchOps = 0;
      }
    };

    // Purge any stale cached pre-reset bets still sitting in Firestore
    if (resetMs > 0) {
      for (const [id, meta] of cache.entries()) {
        if (meta.createdMs <= resetMs) {
          batch.delete(doc(db, 'users', user.uid, 'simulationBets', id));
          batchOps += 1;
          writtenCount += 1;
          committedUpdates.push(() => cache.delete(id));
          await flushIfNeeded();
        }
      }
    }

    const eligible = bets
      .filter((b) => {
        if (!b?.id) return false;
        const createdMs = b.createdAt ? Date.parse(b.createdAt) : NaN;
        if (resetMs > 0 && (!Number.isFinite(createdMs) || createdMs <= resetMs)) return false;
        return true;
      })
      .slice(0, 500);

    for (const bet of eligible) {
      const sanitized = sanitizeSimulationBetForFirestore(user.uid, bet);
      if (!sanitized.betId) continue;

      const validation = validateSimulationBetPayload(
        { ...sanitized, createdAt: 1, updatedAt: 1 },
        user.uid,
        sanitized.betId,
      );
      if (!validation.valid) {
        console.warn('Skipping invalid simulationBet for Firestore:', sanitized.betId, validation.reason);
        continue;
      }

      const cached = cache.get(sanitized.betId);
      const sig = betSignature(sanitized);
      const createdMs = Date.parse(sanitized.betCreatedAt);
      const safeCreatedMs = Number.isFinite(createdMs) ? createdMs : 0;

      if (!cached) {
        const ref = doc(db, 'users', user.uid, 'simulationBets', sanitized.betId);
        batch.set(ref, {
          ...sanitized,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        batchOps += 1;
        writtenCount += 1;
        committedUpdates.push(() =>
          cache.set(sanitized.betId, {
            status: sanitized.status,
            signature: sig,
            createdMs: safeCreatedMs,
          }),
        );
        await flushIfNeeded();
      } else if (cached.status === 'PENDING' && cached.signature !== sig) {
        // Terminal State Locking: while PENDING in Firestore, sync live odds/proba/EV or settle to WON/LOST
        const ref = doc(db, 'users', user.uid, 'simulationBets', sanitized.betId);
        const updatePayload: Record<string, unknown> = {
          raceId: sanitized.raceId,
          oddsAtBet: sanitized.oddsAtBet,
          modelProb: sanitized.modelProb,
          evExpected: sanitized.evExpected,
          kellyRecommended: sanitized.kellyRecommended,
          frozenAt: sanitized.frozenAt,
          status: sanitized.status,
          winRank: sanitized.winRank ?? null,
          payoutReturn: sanitized.payoutReturn,
          netProfit: sanitized.netProfit,
          updatedAt: serverTimestamp(),
        };
        if (sanitized.raceStartTime !== undefined) {
          updatePayload.raceStartTime = sanitized.raceStartTime;
        }
        if (sanitized.isRecommended !== undefined) {
          updatePayload.isRecommended = sanitized.isRecommended;
        }
        if (sanitized.notifiedAt !== undefined) {
          updatePayload.notifiedAt = sanitized.notifiedAt;
        }
        if (sanitized.outcomeReason !== undefined) {
          updatePayload.outcomeReason = sanitized.outcomeReason;
        }
        if (sanitized.outcomeLesson !== undefined) {
          updatePayload.outcomeLesson = sanitized.outcomeLesson;
        }
        batch.update(ref, updatePayload);
        batchOps += 1;
        writtenCount += 1;
        committedUpdates.push(() =>
          cache.set(sanitized.betId, {
            status: sanitized.status,
            signature: sig,
            createdMs: safeCreatedMs,
          }),
        );
        await flushIfNeeded();
      }
    }

    await flushIfNeeded(true);
    return writtenCount;
  });
}

export async function deleteSimulationBetFromCloud(user: User, betId: string): Promise<void> {
  return enqueueUidTask(user.uid, async () => {
    const cleanId = betId.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!cleanId) return;
    const path = `users/${user.uid}/simulationBets/${cleanId}`;
    try {
      await deleteDoc(doc(db, 'users', user.uid, 'simulationBets', cleanId));
      getUidCache(user.uid).delete(cleanId);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  });
}

export async function clearPendingBetsFromCloud(user: User, pendingBetIds: string[]): Promise<void> {
  return enqueueUidTask(user.uid, async () => {
    const path = `users/${user.uid}/simulationBets`;
    if (!hydratedUids.has(user.uid)) {
      await fetchAndCacheCloudBets(user);
    }
    const cache = getUidCache(user.uid);
    const targets =
      pendingBetIds.length > 0
        ? pendingBetIds
        : Array.from(cache.entries())
            .filter(([, meta]) => meta.status === 'PENDING')
            .map(([id]) => id);

    if (targets.length === 0) return;
    let batch = writeBatch(db);
    let count = 0;
    const deletedIds: string[] = [];

    for (const rawId of targets) {
      const id = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
      if (!id) continue;
      batch.delete(doc(db, 'users', user.uid, 'simulationBets', id));
      deletedIds.push(id);
      count += 1;
      if (count >= 400) {
        try {
          await batch.commit();
          for (const dId of deletedIds) cache.delete(dId);
          deletedIds.length = 0;
        } catch (error) {
          handleFirestoreError(error, OperationType.DELETE, path);
        }
        batch = writeBatch(db);
        count = 0;
      }
    }
    if (count > 0) {
      try {
        await batch.commit();
        for (const dId of deletedIds) cache.delete(dId);
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, path);
      }
    }
  });
}

export async function resetSimulationPortfolioInCloud(user: User, resetAtIso: string): Promise<void> {
  return enqueueUidTask(user.uid, async () => {
    await ensureUserProfileUnlocked(user, resetAtIso);
    const path = `users/${user.uid}/simulationBets`;
    const cache = getUidCache(user.uid);

    while (true) {
      const q = query(
        collection(db, 'users', user.uid, 'simulationBets'),
        where('ownerId', '==', user.uid),
        limit(400),
      );
      let snap;
      try {
        snap = await getDocs(q);
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }

      if (snap.empty) {
        break;
      }

      const batch = writeBatch(db);
      for (const d of snap.docs) {
        batch.delete(d.ref);
      }
      try {
        await batch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, path);
      }
      if (snap.size < 400) {
        break;
      }
    }

    cache.clear();
    hydratedUids.add(user.uid);
  });
}
