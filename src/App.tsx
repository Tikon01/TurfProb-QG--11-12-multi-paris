import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  BarChart3,
  Calculator,
  Cloud,
  CloudOff,
  Flag,
  KeyRound,
  Layers,
  LogOut,
  Menu,
  Moon,
  RefreshCw,
  Scale,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';
import type { EngineConfig, RaceFiltersState, TrackRecordSummary } from './types/turf';
import {
  type AuthSessionResponse,
  fetchAuthStatus,
  fetchHealth,
  fetchSimulationBets,
  fetchSummary,
  fmtInt,
  fmtLastSync,
  fmtPct,
  loadLocalDeletedBetIds,
  loadLocalEngineConfig,
  loadLocalSimResetAt,
  loadLocalSimulationBets,
  logoutSession,
  notifyCloudBetsSynced,
  onAuthUnauthorized,
  onSimulationMutation,
  recalibrateEngine,
  recordLocalDeletedBetIds,
  restoreSimulationBets,
  saveEngineConfig,
  saveLocalEngineConfig,
  saveLocalSimResetAt,
  saveLocalSimulationBets,
  syncPmuLive,
} from './lib/api';
import { auth } from './firebase';
import {
  clearPendingBetsFromCloud,
  deleteSimulationBetFromCloud,
  loadCloudWorkspace,
  resetSimulationPortfolioInCloud,
  saveEngineSettingsToCloud,
  signInWithGoogleCloud,
  signOutFromGoogleCloud,
  syncSimulationBetsToCloud,
} from './lib/firestoreSync';
import { AuthGateView, ManageAccountsModal } from './components/AuthGateView';
import { OverviewView } from './components/OverviewView';
import { MultiBetLabView } from './components/MultiBetLabView';
import { RacesView } from './components/RacesView';
import { AuditCalibrationView } from './components/AuditCalibrationView';
import { WalkForwardLabView } from './components/WalkForwardLabView';
import { SimulatorView } from './components/SimulatorView';
import { getBetSelectionSignature } from './lib/pmuRules';

const FILTERS_STORAGE_KEY = 'turfprob_race_filters_v1';
const DEFAULT_RACE_FILTERS: RaceFiltersState = {
  discipline: 'ALL',
  search: '',
  onlyWithTickets: false,
  onlySteamers: false,
};

function loadSavedRaceFilters(): RaceFiltersState {
  try {
    const raw = localStorage.getItem(FILTERS_STORAGE_KEY);
    if (!raw) return DEFAULT_RACE_FILTERS;
    const parsed = JSON.parse(raw) as Partial<RaceFiltersState>;
    return {
      discipline: typeof parsed.discipline === 'string' ? parsed.discipline : 'ALL',
      search: typeof parsed.search === 'string' ? parsed.search : '',
      onlyWithTickets: Boolean(parsed.onlyWithTickets),
      onlySteamers: Boolean(parsed.onlySteamers),
    };
  } catch {
    return DEFAULT_RACE_FILTERS;
  }
}

type TabKey = 'overview' | 'multibet' | 'races' | 'audit' | 'lab' | 'simulator';

const NAV_ITEMS: Array<{ key: TabKey; label: string; icon: typeof BarChart3 }> = [
  { key: 'overview', label: 'Vue d’ensemble', icon: BarChart3 },
  { key: 'multibet', label: 'Multi-Paris & Scénarios', icon: Layers },
  { key: 'races', label: 'Courses & Pronostics', icon: Flag },
  { key: 'audit', label: 'Audit & Calibration', icon: Scale },
  { key: 'lab', label: 'Moteur Walk-Forward', icon: SlidersHorizontal },
  { key: 'simulator', label: 'Simulateur', icon: Calculator },
];

type AuthPhase = 'checking' | 'setup' | 'login' | 'authenticated';

export default function App() {
  const [authPhase, setAuthPhase] = useState<AuthPhase>('checking');
  const [authUser, setAuthUser] = useState<string | null>(null);
  const [authUsernames, setAuthUsernames] = useState<string[]>([]);
  const [managedByEnv, setManagedByEnv] = useState(false);
  const [manageAccountsOpen, setManageAccountsOpen] = useState(false);

  const [firebaseAuthReady, setFirebaseAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [cloudSyncing, setCloudSyncing] = useState(false);
  const [lastCloudSyncAt, setLastCloudSyncAt] = useState<string | null>(null);
  const cloudInitializedUidRef = useRef<string | null>(null);
  const summaryRef = useRef<TrackRecordSummary | null>(null);
  const resyncingAfterRestartRef = useRef(false);
  const lastSeenServerAutoBetAtRef = useRef<string | null>(null);

  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [summary, setSummary] = useState<TrackRecordSummary | null>(null);
  const [bootMessage, setBootMessage] = useState('Initialisation du moteur Walk-Forward sur l’historique PMU...');
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(false);
  const [raceFilters, setRaceFilters] = useState<RaceFiltersState>(() => loadSavedRaceFilters());
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [isSyncingPmu, setIsSyncingPmu] = useState(false);
  const [syncVersion, setSyncVersion] = useState(0);

  useEffect(() => {
    summaryRef.current = summary;
  }, [summary]);

  useEffect(() => {
    try {
      localStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify(raceFilters));
    } catch {
      // ignore storage quota errors
    }
  }, [raceFilters]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((current) => (current === msg ? null : current));
    }, 4500);
  }, []);

  useEffect(() => {
    let active = true;
    const checkStatus = async () => {
      try {
        const status = await fetchAuthStatus();
        if (!active) return;
        setManagedByEnv(status.managedByEnv);
        setAuthPhase(status.setupRequired ? 'setup' : 'login');
      } catch {
        if (!active) return;
        setTimeout(checkStatus, 800);
      }
    };
    void checkStatus();

    const unsubscribe = onAuthUnauthorized(() => {
      setAuthUser(null);
      setSummary(null);
      setManageAccountsOpen(false);
      setAuthPhase('login');
      showToast('Session expirée. Veuillez vous reconnecter.');
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [showToast]);

  const handleAuthenticated = useCallback((session: AuthSessionResponse) => {
    setAuthUser(session.username);
    if (session.usernames) setAuthUsernames(session.usernames);
    if (typeof session.managedByEnv === 'boolean') setManagedByEnv(session.managedByEnv);
    setError(null);
    setSummary(null);
    setAuthPhase('authenticated');
  }, []);

  const handleLogout = useCallback(async () => {
    await logoutSession();
    setAuthUser(null);
    setSummary(null);
    setManageAccountsOpen(false);
    setMobileMenuOpen(false);
    cloudInitializedUidRef.current = null;
    setAuthPhase('login');
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setFirebaseAuthReady(true);
      if (!user) {
        cloudInitializedUidRef.current = null;
      }
    });
    return unsubscribe;
  }, []);

  const syncWithCloudWorkspace = useCallback(
    async (user: User, notify = false) => {
      const currentSummary = summaryRef.current;
      if (!currentSummary) return;
      setCloudSyncing(true);
      try {
        const cloud = await loadCloudWorkspace(user);
        const serverSavedMs = currentSummary.configSavedAt ? Date.parse(currentSummary.configSavedAt) : 0;
        const cloudSavedMs = cloud.configSavedAt ? Date.parse(cloud.configSavedAt) : 0;

        if (
          cloud.engineConfig &&
          cloud.userCustomized &&
          (!currentSummary.configUserCustomized || cloudSavedMs > serverSavedMs)
        ) {
          const updated = await recalibrateEngine(
            cloud.engineConfig,
            'Restauration des paramètres depuis Cloud Firestore',
          );
          setSummary(updated);
          saveLocalEngineConfig(
            cloud.engineConfig,
            cloud.configSavedAt || new Date().toISOString(),
            true,
          );
        } else {
          await saveEngineSettingsToCloud(
            user,
            currentSummary.config,
            currentSummary.configSavedAt || new Date().toISOString(),
            Boolean(currentSummary.configUserCustomized),
          );
        }

        const sim = await fetchSimulationBets(false);
        if (Array.isArray(sim.deletedBetIds) && sim.deletedBetIds.length > 0) {
          recordLocalDeletedBetIds(sim.deletedBetIds);
        }
        const deletedIds = loadLocalDeletedBetIds();
        const serverResetMs = sim.lastResetAt ? Date.parse(sim.lastResetAt) : 0;
        const cloudResetMs = cloud.lastSimResetAt ? Date.parse(cloud.lastSimResetAt) : 0;
        const localResetIso = loadLocalSimResetAt();
        const localResetMs = localResetIso ? Date.parse(localResetIso) : 0;
        const effectiveResetMs = Math.max(
          Number.isFinite(serverResetMs) ? serverResetMs : 0,
          Number.isFinite(cloudResetMs) ? cloudResetMs : 0,
          Number.isFinite(localResetMs) ? localResetMs : 0,
        );
        const effectiveResetIso =
          effectiveResetMs > 0 ? new Date(effectiveResetMs).toISOString() : null;
        if (effectiveResetIso) {
          saveLocalSimResetAt(effectiveResetIso);
        }

        const validServerBets = sim.bets.filter((b) => {
          if (deletedIds.has(b.id)) return false;
          if (effectiveResetMs > 0) {
            return Boolean(b.createdAt && Date.parse(b.createdAt) > effectiveResetMs);
          }
          return true;
        });
        const serverHasPreResetBets = validServerBets.length !== sim.bets.length;
        const serverNeedsResetTimestamp =
          effectiveResetMs > (Number.isFinite(serverResetMs) ? serverResetMs : 0);

        const zombieCloudBets = cloud.bets.filter((b) => deletedIds.has(b.id));
        if (zombieCloudBets.length > 0) {
          await Promise.allSettled(
            zombieCloudBets.map((zb) => deleteSimulationBetFromCloud(user, zb.id)),
          );
        }

        const serverIds = new Set(validServerBets.map((b) => b.id));
        const sigOf = (b: { raceKey?: string; raceId?: number; betFormat: string; selection: number[] }) => {
          const ordered = b.betFormat === 'COUPLE_ORDRE' || b.betFormat === 'TRIO_ORDRE' || b.betFormat === 'TIERCE' || b.betFormat === 'QUARTE_PLUS' || b.betFormat === 'SUPER4';
          const nums = ordered ? [...b.selection] : [...b.selection].sort((x, y) => x - y);
          const rk = (b.raceKey || '').trim().toUpperCase() || String(b.raceId || '');
          return `${rk}|${b.betFormat}|${nums.join('-')}`;
        };
        const serverSigs = new Set(validServerBets.map(sigOf));
        const missingOnServer = cloud.bets.filter((b) => {
          if (deletedIds.has(b.id)) return false;
          if (serverIds.has(b.id)) return false;
          if (effectiveResetMs > 0 && (!b.createdAt || Date.parse(b.createdAt) <= effectiveResetMs)) return false;
          const sig = sigOf(b);
          if (serverSigs.has(sig)) return false;
          serverSigs.add(sig);
          return true;
        });

        let mergedBets = validServerBets;
        if (missingOnServer.length > 0 || serverHasPreResetBets || serverNeedsResetTimestamp) {
          const restored = await restoreSimulationBets([...validServerBets, ...missingOnServer], effectiveResetIso);
          mergedBets = restored.bets.filter((b) => !deletedIds.has(b.id));
        }
        saveLocalSimulationBets(mergedBets, effectiveResetIso);

        if (effectiveResetIso && mergedBets.length === 0 && cloud.bets.length > 0) {
          await resetSimulationPortfolioInCloud(user, effectiveResetIso);
        } else {
          await syncSimulationBetsToCloud(user, mergedBets, effectiveResetIso);
        }
        setLastCloudSyncAt(new Date().toISOString());
        setSyncVersion((v) => v + 1);
        if (notify) {
          showToast('Données synchronisées avec Cloud Firestore.');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Erreur de synchronisation Cloud Firestore.';
        if (notify) {
          showToast(msg);
        }
      } finally {
        setCloudSyncing(false);
      }
    },
    [showToast],
  );

  const handleConnectFirestore = useCallback(async () => {
    try {
      setCloudSyncing(true);
      const user = await signInWithGoogleCloud();
      cloudInitializedUidRef.current = user.uid;
      await syncWithCloudWorkspace(user, true);
    } catch (err) {
      const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: string }).code) : '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        showToast('Connexion Google annulée.');
      } else {
        showToast(err instanceof Error ? err.message : 'Connexion Google impossible.');
      }
    } finally {
      setCloudSyncing(false);
    }
  }, [showToast, syncWithCloudWorkspace]);

  const handleDisconnectFirestore = useCallback(async () => {
    try {
      await signOutFromGoogleCloud();
      cloudInitializedUidRef.current = null;
      setLastCloudSyncAt(null);
      showToast('Session Cloud Firestore déconnectée.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erreur lors de la déconnexion Cloud.');
    }
  }, [showToast]);

  useEffect(() => {
    if (authPhase !== 'authenticated' || !firebaseAuthReady || !firebaseUser || !summary) return;
    if (cloudInitializedUidRef.current === firebaseUser.uid) return;
    cloudInitializedUidRef.current = firebaseUser.uid;
    void syncWithCloudWorkspace(firebaseUser, false);
  }, [authPhase, firebaseAuthReady, firebaseUser, summary !== null, syncWithCloudWorkspace]);

  useEffect(() => {
    if (authPhase !== 'authenticated' || !firebaseAuthReady || !firebaseUser) return;
    return onSimulationMutation(async (ev) => {
      try {
        if (ev.type === 'SYNC_BETS') {
          await syncSimulationBetsToCloud(firebaseUser, ev.bets, ev.lastResetAt);
        } else if (ev.type === 'UPSERT_BETS') {
          await syncSimulationBetsToCloud(firebaseUser, ev.bets);
        } else if (ev.type === 'DELETE_BET') {
          await deleteSimulationBetFromCloud(firebaseUser, ev.betId);
        } else if (ev.type === 'CLEAR_PENDING') {
          await clearPendingBetsFromCloud(firebaseUser, ev.deletedIds ?? []);
        } else if (ev.type === 'RESET_PORTFOLIO') {
          await resetSimulationPortfolioInCloud(firebaseUser, ev.resetAt);
        }
        setLastCloudSyncAt(new Date().toISOString());
      } catch (err) {
        console.error('Firestore mutation sync error:', err);
      }
    });
  }, [authPhase, firebaseAuthReady, firebaseUser]);

  const handleGlobalPmuSync = useCallback(
    async (silent = false) => {
      setIsSyncingPmu(true);
      try {
        const res = await syncPmuLive();
        setSummary(res.summary);
        const ts = res.syncStats?.syncedAt || res.summary.datasetStats.lastSyncedAt || new Date().toISOString();
        setLastSyncedAt(ts);
        setSyncVersion((v) => v + 1);
        if (!silent) {
          const st = res.syncStats;
          showToast(
            st
              ? `Programme PMU actualisé (${st.addedRaces} ajoutée(s), ${st.updatedRaces} mise(s) à jour) · Application synchronisée.`
              : 'Programme PMU et application actualisés.',
          );
        }
      } catch (err) {
        if (!silent) {
          showToast(err instanceof Error ? err.message : 'Erreur lors de l’actualisation PMU.');
        }
      } finally {
        setIsSyncingPmu(false);
      }
    },
    [showToast],
  );

  useEffect(() => {
    if (authPhase !== 'authenticated') return;
    let active = true;
    const poll = async () => {
      try {
        const health = await fetchHealth();
        if (!active) return;
        if (health.error) {
          setError(health.error);
          return;
        }
        if (!health.ready) {
          setBootMessage('Entraînement Walk-Forward L2 + Platt + Isotonique sur l’historique PMU...');
          setTimeout(poll, 700);
          return;
        }
        let data = await fetchSummary();
        if (!active) return;

        // Restore saved Walk-Forward settings: NEVER overwrite a user-customized config with server defaults
        const savedCfg = loadLocalEngineConfig();
        const serverCustomized = Boolean(data.configUserCustomized);
        const localSavedMs = savedCfg?.savedAt ? Date.parse(savedCfg.savedAt) : 0;
        const serverSavedMs = data.configSavedAt ? Date.parse(data.configSavedAt) : 0;
        const isLocalNewer =
          Number.isFinite(localSavedMs) &&
          localSavedMs > 0 &&
          (!Number.isFinite(serverSavedMs) || serverSavedMs <= 0 || localSavedMs > serverSavedMs + 1000);
        const shouldPushLocalToServer = Boolean(
          savedCfg &&
            savedCfg.userCustomized &&
            (!serverCustomized || isLocalNewer),
        );

        if (savedCfg && shouldPushLocalToServer) {
          try {
            if (JSON.stringify(savedCfg.config) !== JSON.stringify(data.config)) {
              data = await recalibrateEngine(
                savedCfg.config,
                'Restauration automatique des réglages sauvegardés',
              );
              saveLocalEngineConfig(
                data.config,
                data.configSavedAt ?? savedCfg.savedAt ?? new Date().toISOString(),
                true,
              );
            } else {
              const saved = await saveEngineConfig(savedCfg.config);
              const syncedTs = saved.configSavedAt ?? savedCfg.savedAt ?? new Date().toISOString();
              saveLocalEngineConfig(saved.config, syncedTs, true);
              data = {
                ...data,
                config: saved.config,
                configPersisted: true,
                configUserCustomized: true,
                configSavedAt: syncedTs,
              };
            }
          } catch {
            try {
              const saved = await saveEngineConfig(savedCfg.config);
              const syncedTs = saved.configSavedAt ?? savedCfg.savedAt ?? new Date().toISOString();
              saveLocalEngineConfig(saved.config, syncedTs, true);
              data = {
                ...data,
                config: saved.config,
                configPersisted: true,
                configUserCustomized: true,
                configSavedAt: syncedTs,
              };
            } catch {
              data = {
                ...data,
                config: savedCfg.config,
                configPersisted: true,
                configUserCustomized: true,
                configSavedAt: savedCfg.savedAt || data.configSavedAt,
              };
            }
          }
        } else if (serverCustomized && data.configSavedAt) {
          saveLocalEngineConfig(data.config, data.configSavedAt, true);
        }

        // Restore saved simulation portfolio/bets BEFORE rendering views so history never flashes empty
        try {
          const sim = await fetchSimulationBets(false);
          if (Array.isArray(sim.deletedBetIds) && sim.deletedBetIds.length > 0) {
            recordLocalDeletedBetIds(sim.deletedBetIds);
          }
          const deletedIds = loadLocalDeletedBetIds();
          const serverResetMs = sim.lastResetAt ? Date.parse(sim.lastResetAt) : 0;
          const localResetIso = loadLocalSimResetAt();
          const localResetMs = localResetIso ? Date.parse(localResetIso) : 0;
          const resetMs = Math.max(
            Number.isFinite(serverResetMs) ? serverResetMs : 0,
            Number.isFinite(localResetMs) ? localResetMs : 0,
          );
          const effectiveResetIso = resetMs > 0 ? new Date(resetMs).toISOString() : null;
          if (effectiveResetIso) {
            saveLocalSimResetAt(effectiveResetIso);
          }

          const validServerBets = sim.bets.filter((b) => {
            if (deletedIds.has(b.id)) return false;
            if (resetMs > 0) {
              return Boolean(b.createdAt && Date.parse(b.createdAt) > resetMs);
            }
            return true;
          });
          const serverHasPreResetBets = validServerBets.length !== sim.bets.length;
          const serverNeedsResetTimestamp =
            resetMs > (Number.isFinite(serverResetMs) ? serverResetMs : 0);

          const localBets = loadLocalSimulationBets().filter((b) => !deletedIds.has(b.id));
          const eligibleLocal =
            resetMs > 0
              ? localBets.filter((b) => b.createdAt && Date.parse(b.createdAt) > resetMs)
              : localBets;
          const serverIds = new Set(validServerBets.map((b) => b.id));
          const sigOf = (b: { raceKey?: string; raceId?: number; betFormat: string; selection: number[] }) =>
            getBetSelectionSignature(b, b.betFormat, b.selection);
          const serverSigs = new Set(validServerBets.map(sigOf));
          const missingOnServer = eligibleLocal.filter((b) => {
            if (deletedIds.has(b.id)) return false;
            if (serverIds.has(b.id)) return false;
            const sig = sigOf(b);
            if (serverSigs.has(sig)) return false;
            serverSigs.add(sig);
            return true;
          });
          if (missingOnServer.length > 0 || serverHasPreResetBets || serverNeedsResetTimestamp) {
            const restored = await restoreSimulationBets(
              [...validServerBets, ...missingOnServer],
              effectiveResetIso,
            );
            saveLocalSimulationBets(
              restored.bets.filter((b) => !deletedIds.has(b.id)),
              restored.lastResetAt ?? effectiveResetIso,
            );
          } else if (validServerBets.length > 0 || resetMs > 0) {
            saveLocalSimulationBets(validServerBets, effectiveResetIso);
          }
        } catch {
          // keep existing local bets untouched on transient error
        }

        if (!active) return;
        setSummary(data);
        setLastSyncedAt(data.datasetStats.lastSyncedAt || new Date().toISOString());
      } catch {
        if (!active) return;
        setTimeout(poll, 900);
      }
    };
    poll();
    return () => {
      active = false;
    };
  }, [authPhase]);

  // Automatic app-wide update every 5 minutes
  useEffect(() => {
    if (authPhase !== 'authenticated' || !summary) return;
    const id = setInterval(() => {
      void handleGlobalPmuSync(true);
    }, 5 * 60 * 1000);
    return () => clearInterval(id);
  }, [authPhase, summary !== null, handleGlobalPmuSync]);

  // Lightweight 15s keepalive + cold-start recovery across all tabs so pre-start auto-bet & notifications stay active
  useEffect(() => {
    if (authPhase !== 'authenticated' || !summary) return;
    let active = true;
    let lastHeartbeatMs = 0;

    const runHeartbeat = async () => {
      const now = Date.now();
      if (now - lastHeartbeatMs < 5_000) return;
      lastHeartbeatMs = now;
      try {
        const health = await fetchHealth();
        if (!active || !health.ready) return;

        const savedCfg = loadLocalEngineConfig();
        const serverSavedMs = health.configSavedAt ? Date.parse(health.configSavedAt) : 0;
        const localSavedMs = savedCfg?.savedAt ? Date.parse(savedCfg.savedAt) : 0;
        const needsConfigRestore = Boolean(
          savedCfg &&
            savedCfg.userCustomized &&
            (!health.configUserCustomized ||
              (Number.isFinite(localSavedMs) &&
                localSavedMs > 0 &&
                (!Number.isFinite(serverSavedMs) || serverSavedMs <= 0 || localSavedMs > serverSavedMs + 1000))),
        );

        const deletedIds = loadLocalDeletedBetIds();
        const resetIso = loadLocalSimResetAt();
        const resetMs = resetIso ? Date.parse(resetIso) : 0;
        const eligibleLocalBets = loadLocalSimulationBets().filter((b) => {
          if (deletedIds.has(b.id)) return false;
          if (resetMs > 0 && (!b.createdAt || Date.parse(b.createdAt) <= resetMs)) return false;
          return true;
        });
        const needsBetsRestore =
          typeof health.betsCount === 'number' && eligibleLocalBets.length > health.betsCount;
        const serverHasNewBets =
          (typeof health.betsCount === 'number' && health.betsCount > eligibleLocalBets.length) ||
          Boolean(
            health.lastAutoBetPlacedAt &&
              health.lastAutoBetPlacedAt !== lastSeenServerAutoBetAtRef.current,
          );

        if ((needsConfigRestore || needsBetsRestore || serverHasNewBets) && !resyncingAfterRestartRef.current) {
          resyncingAfterRestartRef.current = true;
          try {
            if (needsConfigRestore && savedCfg) {
              try {
                const updated = await recalibrateEngine(
                  savedCfg.config,
                  'Synchronisation automatique après redémarrage serveur',
                );
                if (!active) return;
                saveLocalEngineConfig(
                  updated.config,
                  updated.configSavedAt ?? new Date().toISOString(),
                  true,
                );
                setSummary(updated);
              } catch {
                const saved = await saveEngineConfig(savedCfg.config);
                if (!active) return;
                saveLocalEngineConfig(
                  saved.config,
                  saved.configSavedAt ?? new Date().toISOString(),
                  true,
                );
                if (saved.summary) {
                  setSummary(saved.summary);
                }
              }
            }
            if (needsBetsRestore || serverHasNewBets) {
              const sim = await fetchSimulationBets(false);
              if (Array.isArray(sim.deletedBetIds) && sim.deletedBetIds.length > 0) {
                recordLocalDeletedBetIds(sim.deletedBetIds);
              }
              const latestDeletedIds = loadLocalDeletedBetIds();
              const serverResetMs = sim.lastResetAt ? Date.parse(sim.lastResetAt) : 0;
              const effectiveResetMs = Math.max(
                Number.isFinite(resetMs) ? resetMs : 0,
                Number.isFinite(serverResetMs) ? serverResetMs : 0,
              );
              const effectiveResetIso =
                effectiveResetMs > 0 ? new Date(effectiveResetMs).toISOString() : null;
              if (effectiveResetIso) {
                saveLocalSimResetAt(effectiveResetIso);
              }
              const filteredServerBets = sim.bets.filter((b) => {
                if (latestDeletedIds.has(b.id)) return false;
                if (effectiveResetMs > 0 && (!b.createdAt || Date.parse(b.createdAt) <= effectiveResetMs)) {
                  return false;
                }
                return true;
              });
              const serverIds = new Set(filteredServerBets.map((b) => b.id));
              const serverSigs = new Set(
                filteredServerBets.map((b) => getBetSelectionSignature(b, b.betFormat, b.selection)),
              );
              const missing = eligibleLocalBets.filter((b) => {
                if (latestDeletedIds.has(b.id)) return false;
                if (effectiveResetMs > 0 && (!b.createdAt || Date.parse(b.createdAt) <= effectiveResetMs)) {
                  return false;
                }
                if (serverIds.has(b.id)) return false;
                const sig = getBetSelectionSignature(b, b.betFormat, b.selection);
                if (serverSigs.has(sig)) return false;
                serverSigs.add(sig);
                return true;
              });
              if (missing.length > 0) {
                const restored = await restoreSimulationBets(
                  [...filteredServerBets, ...missing],
                  effectiveResetIso,
                );
                const cleanRestored = restored.bets.filter((b) => !latestDeletedIds.has(b.id));
                const restoredResetIso = restored.lastResetAt ?? effectiveResetIso;
                saveLocalSimulationBets(cleanRestored, restoredResetIso);
                await notifyCloudBetsSynced(cleanRestored, restoredResetIso);
              } else {
                const finalResetIso = sim.lastResetAt ?? effectiveResetIso;
                saveLocalSimulationBets(filteredServerBets, finalResetIso);
                await notifyCloudBetsSynced(filteredServerBets, finalResetIso);
              }
              lastSeenServerAutoBetAtRef.current = health.lastAutoBetPlacedAt ?? null;
            }
            if (active) {
              setSyncVersion((v) => v + 1);
            }
          } catch {
            // keep running on transient error
          } finally {
            resyncingAfterRestartRef.current = false;
          }
        } else if (health.lastAutoBetPlacedAt !== undefined) {
          lastSeenServerAutoBetAtRef.current = health.lastAutoBetPlacedAt ?? null;
        }
      } catch {
        // ignore transient keepalive error
      }
    };

    const id = setInterval(() => {
      void runHeartbeat();
    }, 15_000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void runHeartbeat();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      active = false;
      clearInterval(id);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [authPhase, summary !== null]);

  const handleEngineConfigDraftSaved = useCallback(
    (cfg: EngineConfig, nextSummary?: TrackRecordSummary | null) => {
      const ts = saveLocalEngineConfig(
        cfg,
        nextSummary?.configSavedAt || new Date().toISOString(),
        true,
      );
      if (nextSummary) {
        setSummary(nextSummary);
      } else {
        setSummary((prev) =>
          prev
            ? {
                ...prev,
                config: { ...cfg },
                configPersisted: true,
                configUserCustomized: true,
                configSavedAt: ts,
              }
            : prev,
        );
      }
      if (firebaseUser) {
        void saveEngineSettingsToCloud(firebaseUser, cfg, ts, true)
          .then(() => setLastCloudSyncAt(new Date().toISOString()))
          .catch((err) => console.error('Firestore engine settings sync error:', err));
      }
      setSyncVersion((v) => v + 1);
    },
    [firebaseUser],
  );

  const currentNav = NAV_ITEMS.find((n) => n.key === activeTab) || NAV_ITEMS[0];

  if (authPhase !== 'authenticated') {
    return (
      <AuthGateView
        mode={authPhase}
        managedByEnv={managedByEnv}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-60 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 sticky top-0 h-screen">
        <div className="h-14 px-5 flex items-center border-b border-slate-200 dark:border-slate-800">
          <span className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
            Prob QG
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            const isSim = item.key === 'simulator';
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
                className={`w-full flex items-center gap-2.5 px-3 rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  isSim
                    ? active
                      ? 'py-2.5 text-sm font-bold bg-emerald-700 text-white border border-emerald-700 shadow-sm'
                      : 'py-2.5 text-sm font-bold bg-emerald-50/90 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700 hover:bg-emerald-100 dark:hover:bg-emerald-950/80'
                    : active
                      ? 'py-2 text-sm bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 font-semibold'
                      : 'py-2 text-sm text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-slate-100 font-medium'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3 text-xs text-slate-500 dark:text-slate-400">
          {summary && (
            <div className="font-mono-num space-y-1">
              <div className="flex justify-between">
                <span>Partants intégrés</span>
                <span className="text-slate-900 dark:text-slate-100 font-medium">
                  {fmtInt(summary.datasetStats.totalRunners)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Courses terminées</span>
                <span className="text-slate-900 dark:text-slate-100 font-medium">
                  {fmtInt(summary.datasetStats.finishedRaces)} / {fmtInt(summary.datasetStats.totalRaces)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>ROI Walk-Forward</span>
                <span
                  className={`font-semibold ${
                    summary.headline.v2CalRoiPct >= 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-rose-700 dark:text-rose-400'
                  }`}
                >
                  {fmtPct(summary.headline.v2CalRoiPct, true)}
                </span>
              </div>
            </div>
          )}
          <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-slate-500 dark:text-slate-400">Cloud</span>
              <span className="font-mono-num text-[11px] font-medium text-slate-900 dark:text-slate-100 truncate">
                {!firebaseAuthReady
                  ? 'Initialisation…'
                  : firebaseUser
                    ? firebaseUser.email || firebaseUser.displayName || 'Connecté'
                    : 'Local uniquement'}
              </span>
            </div>
            {firebaseAuthReady &&
              (firebaseUser ? (
                <div className="space-y-1.5">
                  {lastCloudSyncAt && (
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      Sync {fmtLastSync(lastCloudSyncAt)}
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={cloudSyncing}
                      onClick={() => void syncWithCloudWorkspace(firebaseUser, true)}
                      className="flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <RefreshCw className={`w-3 h-3 shrink-0 ${cloudSyncing ? 'animate-spin' : ''}`} />
                      <span>Sync</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDisconnectFirestore()}
                      className="flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <CloudOff className="w-3 h-3 shrink-0" />
                      <span>Quitter</span>
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={cloudSyncing}
                  onClick={() => void handleConnectFirestore()}
                  className="w-full flex items-center justify-center gap-2 px-3 py-1.5 rounded-md border border-teal-200 dark:border-teal-800 bg-teal-50/70 dark:bg-teal-950/40 text-teal-800 dark:text-teal-300 hover:bg-teal-100 dark:hover:bg-teal-950/70 disabled:opacity-60 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Cloud className="w-3.5 h-3.5 shrink-0" />
                  <span>{cloudSyncing ? 'Connexion…' : 'Activer Sync Cloud'}</span>
                </button>
              ))}
          </div>

          <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-slate-500 dark:text-slate-400">Session</span>
              <span className="font-mono-num font-semibold text-slate-900 dark:text-slate-100 truncate">
                {authUser}
              </span>
            </div>
            {!managedByEnv && (
              <button
                type="button"
                onClick={() => setManageAccountsOpen(true)}
                className="w-full flex items-center justify-center gap-2 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5 shrink-0" />
                <span>Gérer les 2 accès</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="w-full flex items-center justify-center gap-2 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 dark:hover:bg-rose-950/30 dark:hover:text-rose-300 dark:hover:border-rose-800 transition-colors whitespace-nowrap cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" />
              <span>Se déconnecter</span>
            </button>
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              className="w-full flex items-center justify-center gap-2 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
            >
              {darkMode ? <Sun className="w-3.5 h-3.5 shrink-0" /> : <Moon className="w-3.5 h-3.5 shrink-0" />}
              <span>{darkMode ? 'Mode clair' : 'Mode sombre'}</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <div className="relative w-64 max-w-[80vw] bg-white dark:bg-slate-900 h-full flex flex-col border-r border-slate-200 dark:border-slate-800 z-10">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
              <span className="font-display text-base font-bold text-slate-900 dark:text-slate-100">Prob QG</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
                aria-label="Fermer le menu"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.key;
                const isSim = item.key === 'simulator';
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.key);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 rounded-md whitespace-nowrap ${
                      isSim
                        ? active
                          ? 'py-2.5 text-sm font-bold bg-emerald-700 text-white border border-emerald-700'
                          : 'py-2.5 text-sm font-bold bg-emerald-50/90 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700'
                        : active
                          ? 'py-2 text-sm bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 font-semibold'
                          : 'py-2 text-sm text-slate-600 dark:text-slate-400 font-medium'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
              {firebaseAuthReady &&
                (firebaseUser ? (
                  <button
                    type="button"
                    disabled={cloudSyncing}
                    onClick={() => {
                      setMobileMenuOpen(false);
                      void syncWithCloudWorkspace(firebaseUser, true);
                    }}
                    className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${cloudSyncing ? 'animate-spin' : ''}`} />
                    <span>Synchroniser Firestore</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={cloudSyncing}
                    onClick={() => {
                      setMobileMenuOpen(false);
                      void handleConnectFirestore();
                    }}
                    className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs rounded-md border border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-300 whitespace-nowrap"
                  >
                    <Cloud className="w-3.5 h-3.5 shrink-0" />
                    <span>Activer Sync Cloud</span>
                  </button>
                ))}
              <div className="flex items-center justify-between px-1 text-slate-500 dark:text-slate-400">
                <span>Session</span>
                <span className="font-mono-num font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {authUser}
                </span>
              </div>
              {!managedByEnv && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setManageAccountsOpen(true);
                  }}
                  className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 whitespace-nowrap"
                >
                  <KeyRound className="w-3.5 h-3.5 shrink-0" />
                  <span>Gérer les 2 accès</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 text-rose-700 dark:text-rose-300 whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5 shrink-0" />
                <span>Se déconnecter</span>
              </button>
              <button
                type="button"
                onClick={() => setDarkMode((d) => !d)}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 whitespace-nowrap"
              >
                {darkMode ? <Sun className="w-3.5 h-3.5 shrink-0" /> : <Moon className="w-3.5 h-3.5 shrink-0" />}
                <span>{darkMode ? 'Mode clair' : 'Mode sombre'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean Contextual Top Bar */}
        <header className="h-14 sticky top-0 z-20 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs border-b border-slate-200 dark:border-slate-800 px-4 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 dark:text-slate-300 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Ouvrir la navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400 truncate">
              <span className="font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">Prob QG</span>
              <span aria-hidden="true">/</span>
              <span className="truncate">{currentNav.label}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setActiveTab('lab')}
            className="px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            Recalibrer le moteur
          </button>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          {error ? (
            <div className="border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 rounded-lg p-6 text-sm text-rose-800 dark:text-rose-200">
              Erreur d’initialisation du moteur : {error}
            </div>
          ) : !summary ? (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-10 text-center space-y-3">
              <p className="text-base font-semibold text-slate-900 dark:text-slate-100">{bootMessage}</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Chargement de l’historique PMU complet, fusion des arrivées définitives et validation Walk-Forward
                stricte…
              </p>
              <div className="w-48 h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full mx-auto overflow-hidden">
                <div className="h-full w-1/2 bg-teal-600 rounded-full animate-pulse" />
              </div>
            </div>
          ) : (
            <>
              {activeTab === 'overview' && (
                <OverviewView summary={summary} onNavigate={(tab) => setActiveTab(tab)} />
              )}
              {activeTab === 'multibet' && (
                <MultiBetLabView
                  filters={raceFilters}
                  onFiltersChange={setRaceFilters}
                  onTicketSimulated={showToast}
                  onNavigate={(tab) => setActiveTab(tab)}
                  onSyncPmu={() => handleGlobalPmuSync(false)}
                  lastSyncedAt={lastSyncedAt}
                  isSyncingPmu={isSyncingPmu}
                  syncVersion={syncVersion}
                />
              )}
              {activeTab === 'races' && (
                <RacesView
                  filters={raceFilters}
                  onFiltersChange={setRaceFilters}
                  onTicketSimulated={showToast}
                  onSyncPmu={() => handleGlobalPmuSync(false)}
                  lastSyncedAt={lastSyncedAt}
                  isSyncingPmu={isSyncingPmu}
                  syncVersion={syncVersion}
                />
              )}
              {activeTab === 'audit' && <AuditCalibrationView summary={summary} />}
              {activeTab === 'lab' && (
                <WalkForwardLabView
                  summary={summary}
                  onConfigDraftSaved={handleEngineConfigDraftSaved}
                  onNotify={showToast}
                  onSummaryUpdated={(next, msg) => {
                    setSummary(next);
                    setSyncVersion((v) => v + 1);
                    showToast(msg);
                  }}
                />
              )}
              {activeTab === 'simulator' && (
                <SimulatorView
                  filters={raceFilters}
                  onFiltersChange={setRaceFilters}
                  onSyncPmu={() => handleGlobalPmuSync(false)}
                  lastSyncedAt={lastSyncedAt}
                  isSyncingPmu={isSyncingPmu}
                  syncVersion={syncVersion}
                  engineConfig={summary.config}
                  onEngineConfigUpdated={handleEngineConfigDraftSaved}
                />
              )}
            </>
          )}
        </main>
      </div>

      <ManageAccountsModal
        open={manageAccountsOpen}
        existingUsernames={authUsernames}
        onClose={() => setManageAccountsOpen(false)}
        onUpdated={(next) => {
          setAuthUser(next.username);
          if (next.usernames) setAuthUsernames(next.usernames);
          showToast('Les 2 identifiants et mots de passe Prob QG ont été mis à jour.');
        }}
      />

      {/* Transient Feedback Toast */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 max-w-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium px-4 py-3 rounded-lg shadow-lg border border-slate-700 dark:border-slate-300">
          {toast}
        </div>
      )}
    </div>
  );
}
