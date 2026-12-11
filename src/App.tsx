import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Calculator,
  Database,
  Flag,
  Layers,
  Menu,
  Moon,
  Scale,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';
import type { EngineConfig, RaceFiltersState, TrackRecordSummary } from './types/turf';
import {
  fetchHealth,
  fetchSimulationBets,
  fetchSummary,
  fmtInt,
  fmtPct,
  loadLocalEngineConfig,
  loadLocalSimulationBets,
  recalibrateEngine,
  restoreSimulationBets,
  saveEngineConfig,
  saveLocalEngineConfig,
  saveLocalSimulationBets,
  syncPmuLive,
} from './lib/api';
import { OverviewView } from './components/OverviewView';
import { MultiBetLabView } from './components/MultiBetLabView';
import { RacesView } from './components/RacesView';
import { AuditCalibrationView } from './components/AuditCalibrationView';
import { WalkForwardLabView } from './components/WalkForwardLabView';
import { SimulatorView } from './components/SimulatorView';
import { SqlSchemaView } from './components/SqlSchemaView';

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

type TabKey = 'overview' | 'multibet' | 'races' | 'audit' | 'lab' | 'simulator' | 'sql';

const NAV_ITEMS: Array<{ key: TabKey; label: string; icon: typeof BarChart3 }> = [
  { key: 'overview', label: 'Vue d’ensemble', icon: BarChart3 },
  { key: 'multibet', label: 'Multi-Paris & Scénarios', icon: Layers },
  { key: 'races', label: 'Courses & Pronostics', icon: Flag },
  { key: 'audit', label: 'Audit & Calibration', icon: Scale },
  { key: 'lab', label: 'Moteur Walk-Forward', icon: SlidersHorizontal },
  { key: 'simulator', label: 'Simulateur Kelly', icon: Calculator },
  { key: 'sql', label: 'Base SQL V2', icon: Database },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [summary, setSummary] = useState<TrackRecordSummary | null>(null);
  const [bootMessage, setBootMessage] = useState('Initialisation du moteur Walk-Forward sur 91 454 partants...');
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(false);
  const [raceFilters, setRaceFilters] = useState<RaceFiltersState>(() => loadSavedRaceFilters());
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [isSyncingPmu, setIsSyncingPmu] = useState(false);
  const [syncVersion, setSyncVersion] = useState(0);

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
        const shouldPushLocalToServer = Boolean(
          savedCfg &&
            savedCfg.userCustomized &&
            (!serverCustomized ||
              (savedCfg.savedAt && (!data.configSavedAt || savedCfg.savedAt > data.configSavedAt))),
        );

        if (savedCfg && shouldPushLocalToServer) {
          try {
            if (JSON.stringify(savedCfg.config) !== JSON.stringify(data.config)) {
              data = await recalibrateEngine(
                savedCfg.config,
                'Restauration automatique des réglages sauvegardés',
              );
            } else {
              const saved = await saveEngineConfig(savedCfg.config);
              data = {
                ...data,
                config: saved.config,
                configPersisted: true,
                configUserCustomized: true,
                configSavedAt: saved.configSavedAt ?? savedCfg.savedAt,
              };
            }
          } catch {
            try {
              const saved = await saveEngineConfig(savedCfg.config);
              data = {
                ...data,
                config: saved.config,
                configPersisted: true,
                configUserCustomized: true,
                configSavedAt: saved.configSavedAt ?? savedCfg.savedAt,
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
          const sim = await fetchSimulationBets();
          const localBets = loadLocalSimulationBets();
          const resetMs = sim.lastResetAt ? Date.parse(sim.lastResetAt) : 0;
          const eligibleLocal =
            resetMs > 0
              ? localBets.filter((b) => !b.createdAt || Date.parse(b.createdAt) > resetMs)
              : localBets;
          const serverIds = new Set(sim.bets.map((b) => b.id));
          const missingOnServer = eligibleLocal.filter((b) => !serverIds.has(b.id));
          if (missingOnServer.length > 0) {
            const restored = await restoreSimulationBets(eligibleLocal);
            if (restored.bets.length > 0 || resetMs > 0) {
              saveLocalSimulationBets(restored.bets);
            }
          } else if (sim.bets.length > 0 || resetMs > 0) {
            saveLocalSimulationBets(sim.bets);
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
  }, []);

  // Automatic app-wide update every 5 minutes
  useEffect(() => {
    if (!summary) return;
    const id = setInterval(() => {
      void handleGlobalPmuSync(true);
    }, 5 * 60 * 1000);
    return () => clearInterval(id);
  }, [summary !== null, handleGlobalPmuSync]);

  const handleEngineConfigDraftSaved = useCallback((cfg: EngineConfig) => {
    const ts = saveLocalEngineConfig(cfg, new Date().toISOString(), true);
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
  }, []);

  const currentNav = NAV_ITEMS.find((n) => n.key === activeTab) || NAV_ITEMS[0];

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-60 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 sticky top-0 h-screen">
        <div className="h-14 px-5 flex items-center border-b border-slate-200 dark:border-slate-800">
          <span className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
            TurfProb RV
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm rounded-md transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 font-semibold'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-slate-100 font-medium'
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
                <span>Base historique</span>
                <span className="text-slate-900 dark:text-slate-100 font-medium">
                  {fmtInt(summary.datasetStats.totalRunners)}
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
          <button
            type="button"
            onClick={() => setDarkMode((d) => !d)}
            className="w-full flex items-center justify-center gap-2 px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
          >
            {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{darkMode ? 'Mode clair' : 'Mode sombre'}</span>
          </button>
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
              <span className="font-display text-base font-bold text-slate-900 dark:text-slate-100">TurfProb RV</span>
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
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.key);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm rounded-md ${
                      active
                        ? 'bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 font-semibold'
                        : 'text-slate-600 dark:text-slate-400 font-medium'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-3 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setDarkMode((d) => !d)}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs rounded-md border border-slate-200 dark:border-slate-700"
              >
                {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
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
              <span className="font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">TurfProb RV</span>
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
                Chargement de l’historique PMU complet (7 076 courses · 91 454 partants) et validation Walk-Forward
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
                />
              )}
              {activeTab === 'sql' && <SqlSchemaView />}
            </>
          )}
        </main>
      </div>

      {/* Transient Feedback Toast */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 max-w-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium px-4 py-3 rounded-lg shadow-lg border border-slate-700 dark:border-slate-300">
          {toast}
        </div>
      )}
    </div>
  );
}
