import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Calculator,
  CheckCircle2,
  Layers,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  TrendingUp,
} from 'lucide-react';
import type {
  CustomDutchingResult,
  DailyProPlan,
  MultiBetScenario,
  RaceDetail,
  RaceFiltersState,
  RaceMultiScenarioBundle,
} from '../types/turf';
import {
  appendLocalSimulationBets,
  computeCustomDutching,
  DISCIPLINE_LABELS,
  fetchMultiScenarios,
  fetchRaceDetail,
  fmtEur,
  fmtLastSync,
  fmtOdds,
  fmtPct,
  FORMAT_LABELS,
  placeScenarioInSimulation,
  RACE_PROFILE_LABELS,
  READABILITY_LABELS,
  TACTICAL_ROLE_LABELS,
} from '../lib/api';
import { getRaceBettingStatus } from '../lib/pmuRules';

interface MultiBetLabViewProps {
  filters: RaceFiltersState;
  onFiltersChange: (next: RaceFiltersState) => void;
  onTicketSimulated: (message: string) => void;
  onNavigate: (tab: 'simulator' | 'lab' | 'races') => void;
  onSyncPmu: () => Promise<void>;
  lastSyncedAt: string | null;
  isSyncingPmu: boolean;
  syncVersion: number;
}

const DISCIPLINE_TABS = ['ALL', 'ATTELE', 'MONTE', 'PLAT', 'OBSTACLE'] as const;

const STRATEGY_LABELS: Record<MultiBetScenario['strategyType'], string> = {
  DUTCHING_MULTI: 'Dutching Multi-Bases',
  BOUCLIER_REGULARITE: 'Bouclier Régularité',
  CHAMP_REDUIT: 'Champ Réduit Combiné',
  COUVERTURE_OUTSIDER: 'Couverture Base + Value',
};

const RISK_GRADE_LABELS: Record<MultiBetScenario['riskGrade'], string> = {
  PRUDENT: 'Prudent',
  EQUILIBRE: 'Équilibré',
  DYNAMIQUE: 'Dynamique',
};

export function MultiBetLabView({
  filters,
  onFiltersChange,
  onTicketSimulated,
  onNavigate,
  onSyncPmu,
  lastSyncedAt,
  isSyncingPmu,
  syncVersion,
}: MultiBetLabViewProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeDate, setActiveDate] = useState('');
  const [serverLastSyncedAt, setServerLastSyncedAt] = useState<string | null>(null);
  const [plan, setPlan] = useState<DailyProPlan | null>(null);
  const [bundles, setBundles] = useState<RaceMultiScenarioBundle[]>([]);
  const [selectedRaceId, setSelectedRaceId] = useState<number | null>(null);
  const [selectedRaceDetail, setSelectedRaceDetail] = useState<RaceDetail | null>(null);
  const [simulatingKey, setSimulatingKey] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Custom Dutching / Multi-Kelly Interactive Calculator state
  const [dutchMarket, setDutchMarket] = useState<'GAGNANT' | 'PLACE'>('GAGNANT');
  const [dutchMode, setDutchMode] = useState<'EQUAL_RETURN' | 'MULTI_KELLY'>('EQUAL_RETURN');
  const [dutchBudget, setDutchBudget] = useState<number>(10);
  const [dutchRunnerNums, setDutchRunnerNums] = useState<number[]>([]);
  const [dutchResult, setDutchResult] = useState<CustomDutchingResult | null>(null);
  const [dutchLoading, setDutchLoading] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);

  const loadScenarios = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setError(null);
      try {
        const res = await fetchMultiScenarios({
          discipline: filters.discipline,
          search: filters.search,
        });
        setActiveDate(res.date);
        if (res.lastSyncedAt) setServerLastSyncedAt(res.lastSyncedAt);
        setPlan(res.plan ?? null);
        const list = res.bundles ?? [];
        setBundles(list);
        setSelectedRaceId((prev) => {
          if (prev !== null && list.some((b) => b.race.raceId === prev)) return prev;
          const firstWithScenarios =
            list.find((b) => !b.race.isFinished && b.scenarios.length > 0) ||
            list.find((b) => b.scenarios.length > 0) ||
            list[0];
          return firstWithScenarios ? firstWithScenarios.race.raceId : null;
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Impossible de charger les scénarios multi-paris.');
      } finally {
        setLoading(false);
      }
    },
    [filters.discipline, filters.search],
  );

  useEffect(() => {
    void loadScenarios(false);
  }, [loadScenarios, syncVersion]);

  const selectedBundle = useMemo(
    () => bundles.find((b) => b.race.raceId === selectedRaceId) ?? null,
    [bundles, selectedRaceId],
  );

  useEffect(() => {
    if (!selectedRaceId) {
      setSelectedRaceDetail(null);
      setDutchRunnerNums([]);
      setDutchResult(null);
      return;
    }
    let active = true;
    fetchRaceDetail(selectedRaceId, false)
      .then((detail) => {
        if (!active) return;
        setSelectedRaceDetail(detail);
        const defaultTop = [...detail.runners]
          .sort((a, b) => b.winProb - a.winProb)
          .slice(0, 3)
          .map((r) => r.numPmu);
        setDutchRunnerNums(defaultTop);
      })
      .catch(() => {
        if (active) setSelectedRaceDetail(null);
      });
    return () => {
      active = false;
    };
  }, [selectedRaceId]);

  useEffect(() => {
    if (!selectedRaceId || dutchRunnerNums.length < 2) {
      setDutchResult(null);
      return;
    }
    let active = true;
    setDutchLoading(true);
    computeCustomDutching({
      raceId: selectedRaceId,
      runnerNums: dutchRunnerNums,
      market: dutchMarket,
      mode: dutchMode,
      budget: dutchBudget,
    })
      .then((res) => {
        if (active) setDutchResult(res);
      })
      .catch(() => {
        if (active) setDutchResult(null);
      })
      .finally(() => {
        if (active) setDutchLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedRaceId, dutchRunnerNums, dutchMarket, dutchMode, dutchBudget]);

  const effectiveLastSyncedAt =
    serverLastSyncedAt && (!lastSyncedAt || serverLastSyncedAt > lastSyncedAt)
      ? serverLastSyncedAt
      : lastSyncedAt;

  const toggleDutchRunner = (numPmu: number) => {
    setDutchRunnerNums((prev) => {
      if (prev.includes(numPmu)) {
        if (prev.length <= 2) return prev;
        return prev.filter((n) => n !== numPmu);
      }
      if (prev.length >= 6) return [...prev.slice(1), numPmu];
      return [...prev, numPmu];
    });
  };

  const handleSimulateScenario = async (scenario: MultiBetScenario, key: string) => {
    setSimulatingKey(key);
    try {
      const res = await placeScenarioInSimulation({
        items: [
          {
            raceId: scenario.raceId,
            legs: scenario.legs.map((l) => ({
              format: l.format,
              selection: l.selection,
              stake: l.stake,
            })),
          },
        ],
        scaleToWallet: true,
      });
      if (res.bets.length > 0) appendLocalSimulationBets(res.bets);
      onTicketSimulated(
        `${scenario.title} simulé (${res.placedCount} ticket${res.placedCount > 1 ? 's' : ''} · ${fmtEur(res.totalStakePlaced)} engagés sur le portefeuille 200 €).`,
      );
    } catch (err) {
      onTicketSimulated(err instanceof Error ? err.message : 'Erreur lors de la simulation du scénario.');
    } finally {
      setSimulatingKey(null);
    }
  };

  const handleSimulateDailyPlan = async () => {
    if (!plan || plan.selectedScenarios.length === 0) return;
    setSimulatingKey('daily-plan');
    try {
      const res = await placeScenarioInSimulation({
        items: plan.selectedScenarios.map((entry) => ({
          raceId: entry.race.raceId,
          legs: entry.scenario.legs.map((l) => ({
            format: l.format,
            selection: l.selection,
            stake: l.stake,
          })),
        })),
        scaleToWallet: true,
      });
      if (res.bets.length > 0) appendLocalSimulationBets(res.bets);
      onTicketSimulated(
        `Plan du jour simulé : ${res.placedCount} tickets validés (${fmtEur(res.totalStakePlaced)} engagés, proportionnels au solde 200 €).`,
      );
    } catch (err) {
      onTicketSimulated(err instanceof Error ? err.message : 'Impossible de simuler le plan du jour.');
    } finally {
      setSimulatingKey(null);
    }
  };

  const handleSimulateReportChain = async () => {
    if (!plan?.reportChain || plan.reportChain.legs.length === 0) return;
    setSimulatingKey('report-chain');
    try {
      const perLegStake = Math.max(
        2,
        Math.round((plan.reportChain.suggestedStake / plan.reportChain.legs.length) * 2) / 2,
      );
      const res = await placeScenarioInSimulation({
        items: plan.reportChain.legs.map((l) => ({
          raceId: l.raceId,
          legs: [
            {
              format: 'SIMPLE_PLACE',
              selection: [l.numPmu],
              stake: perLegStake,
            },
          ],
        })),
        scaleToWallet: true,
      });
      if (res.bets.length > 0) appendLocalSimulationBets(res.bets);
      onTicketSimulated(
        `Enchaînement de Bases simulé (${res.placedCount} Simple Placé · ${fmtEur(res.totalStakePlaced)} engagés).`,
      );
    } catch (err) {
      onTicketSimulated(err instanceof Error ? err.message : 'Impossible de simuler le report.');
    } finally {
      setSimulatingKey(null);
    }
  };

  const handleSimulateCustomDutching = async () => {
    if (!dutchResult || dutchResult.allocations.length === 0) return;
    setSimulatingKey('custom-dutching');
    try {
      const fmt = dutchResult.market === 'PLACE' ? 'SIMPLE_PLACE' : 'SIMPLE_GAGNANT';
      const res = await placeScenarioInSimulation({
        items: [
          {
            raceId: dutchResult.raceId,
            legs: dutchResult.allocations.map((a) => ({
              format: fmt,
              selection: [a.numPmu],
              stake: a.stake,
            })),
          },
        ],
        scaleToWallet: true,
      });
      if (res.bets.length > 0) appendLocalSimulationBets(res.bets);
      onTicketSimulated(
        `Dutching ${dutchResult.market === 'PLACE' ? 'Placé' : 'Gagnant'} simulé (${res.placedCount} tickets · ${fmtEur(res.totalStakePlaced)} engagés).`,
      );
    } catch (err) {
      onTicketSimulated(err instanceof Error ? err.message : 'Erreur lors de la simulation du Dutching.');
    } finally {
      setSimulatingKey(null);
    }
  };

  return (
    <div className="space-y-8">
      {/* Header & Controls */}
      <div className="flex flex-col gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Multi-Paris, Dutching &amp; Optimisation Quotidienne
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              {activeDate
                ? `Plan professionnel du ${activeDate.split('-').reverse().join('/')} · `
                : 'Plan professionnel du jour · '}
              Combinaison de scénarios à variance réduite (Dutching, Bouclier Placé, Champ Réduit Flexi, Kelly Multi-Issues)
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('lab')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Ajuster paramètres
            </button>
            <button
              type="button"
              onClick={() => onNavigate('simulator')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <Calculator className="w-3.5 h-3.5" />
              Portefeuille 200 €
            </button>
            <div className="flex flex-col items-end gap-0.5">
              <button
                type="button"
                disabled={isSyncingPmu}
                onClick={() => void onSyncPmu()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-md transition-colors cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncingPmu ? 'animate-spin' : ''}`} />
                {isSyncingPmu ? 'Synchronisation...' : 'Actualiser PMU'}
              </button>
              <span className="text-[10px] font-mono-num text-slate-500 dark:text-slate-400">
                Maj : {fmtLastSync(effectiveLastSyncedAt)}
              </span>
            </div>
          </div>
        </div>

        {/* Discipline + Search bar */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg border border-slate-200 dark:border-slate-700">
            {DISCIPLINE_TABS.map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => onFiltersChange({ ...filters, discipline: tab })}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  filters.discipline === tab
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {tab === 'ALL' ? 'Toutes' : DISCIPLINE_LABELS[tab]}
              </button>
            ))}
          </div>

          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={filters.search}
              onChange={(e) => onFiltersChange({ ...filters, search: e.target.value })}
              placeholder="Hippodrome, R1C1, cheval..."
              className="w-full pl-9 pr-3 py-1.5 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
          </div>
        </div>
      </div>

      {error && (
        <div className="border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 rounded-lg p-4 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {loading ? (
        <div className="space-y-4">
          <div className="h-24 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg animate-pulse" />
          <div className="h-64 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg animate-pulse" />
        </div>
      ) : (
        <>
          {/* Section 1: Daily Pro Plan KPI Strip */}
          {plan && (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800">
              <div className="p-5">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Probabilité journée gagnante (Monte-Carlo)
                </p>
                <p className="mt-2 text-3xl font-semibold font-mono-num tabular-nums text-emerald-700 dark:text-emerald-400">
                  {(plan.profitableDayProb * 100).toFixed(1)} %
                </p>
                <p className="mt-2 text-xs text-slate-600 dark:text-slate-400 font-mono-num">
                  Espérance nette : {fmtEur(plan.expectedNetProfit, true)} · {plan.plannedRacesCount} courses
                </p>
              </div>

              <div className="p-5">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Enveloppe engagée &amp; Stop-Loss quotidien
                </p>
                <p className="mt-2 text-3xl font-semibold font-mono-num tabular-nums text-slate-900 dark:text-slate-100">
                  {fmtEur(plan.plannedTotalStake)}
                </p>
                <p className="mt-2 text-xs text-slate-600 dark:text-slate-400 font-mono-num">
                  Plafond {fmtEur(plan.dailyBudgetLimit)} · Stop-Loss -{fmtEur(plan.dailyStopLossEur)}
                </p>
              </div>

              <div className="p-5">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  ROI espéré des scénarios combinés
                </p>
                <p
                  className={`mt-2 text-3xl font-semibold font-mono-num tabular-nums ${
                    plan.expectedRoiPct >= 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-rose-700 dark:text-rose-400'
                  }`}
                >
                  {fmtPct(plan.expectedRoiPct, true)}
                </p>
                <p className="mt-2 text-xs text-slate-600 dark:text-slate-400 font-mono-num">
                  Bankroll moteur : {fmtEur(plan.totalBankroll)} · Adaptation auto 200 € en simulation
                </p>
              </div>

              <div className="p-5">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Risque extrême quotidien (VaR 95 %)
                </p>
                <p className="mt-2 text-3xl font-semibold font-mono-num tabular-nums text-slate-900 dark:text-slate-100">
                  -{fmtEur(plan.p95DrawdownEur)}
                </p>
                <p className="mt-2 text-xs text-slate-600 dark:text-slate-400 font-mono-num">
                  95 % des journées restent au-dessus de -{fmtEur(plan.p95DrawdownEur)}
                </p>
              </div>
            </div>
          )}

          {/* Section 2: Daily Pro Plan + Report Sécurisé */}
          {plan && (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
              {/* Left 8 cols: Top Daily Multi-Bet Scenarios */}
              <section className="xl:col-span-8 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      Feuille de route du jour — Scénarios sélectionnés sous Stop-Loss
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Courses classées par lisibilité statistique, valeur Kelly Multi-Issues et probabilité de gain par course
                    </p>
                  </div>
                  {plan.selectedScenarios.length > 0 && (
                    <button
                      type="button"
                      disabled={simulatingKey === 'daily-plan'}
                      onClick={() => void handleSimulateDailyPlan()}
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" />
                      {simulatingKey === 'daily-plan'
                        ? 'Envoi au portefeuille...'
                        : `Simuler tout le plan (${plan.selectedScenarios.length} courses)`}
                    </button>
                  )}
                </div>

                {plan.selectedScenarios.length === 0 ? (
                  <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                    Aucun scénario ne franchit votre seuil minimal P(≥1 gain) sur les courses ouvertes. Ajustez vos seuils
                    dans Moteur Walk-Forward ou explorez les courses ci-dessous.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800">
                    {plan.selectedScenarios.map(({ race, scenario }) => {
                      const st = getRaceBettingStatus(race, nowMs);
                      const simKey = `plan-${scenario.id}`;
                      return (
                        <div
                          key={scenario.id}
                          className="px-6 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                        >
                          <div className="space-y-1.5 min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                              <button
                                type="button"
                                onClick={() => setSelectedRaceId(race.raceId)}
                                className="font-mono-num font-bold text-slate-900 dark:text-slate-100 hover:text-teal-700 dark:hover:text-teal-400 underline decoration-slate-300 underline-offset-2 cursor-pointer"
                              >
                                R{race.reunionNum}C{race.courseNum} {race.hippodrome}
                              </button>
                              <span className="text-slate-500 dark:text-slate-400">
                                {DISCIPLINE_LABELS[race.discipline]} · {race.runnersCount} part. · Lisibilité{' '}
                                <span className="font-mono-num font-medium text-slate-700 dark:text-slate-300">
                                  {race.readabilityScore ?? 55}/100
                                </span>
                              </span>
                            </div>

                            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                              {scenario.title}{' '}
                              <span className="text-xs font-normal text-slate-500 dark:text-slate-400">
                                · {RISK_GRADE_LABELS[scenario.riskGrade]} · {scenario.legs.length} ticket
                                {scenario.legs.length > 1 ? 's' : ''}
                              </span>
                            </div>

                            <div className="text-xs text-slate-600 dark:text-slate-400 font-mono-num">
                              {scenario.legs
                                .map(
                                  (l) =>
                                    `${FORMAT_LABELS[l.format] || l.format} (${l.selection.map((n) => `#${n}`).join('-')}) : ${fmtEur(l.stake)}`,
                                )
                                .join(' · ')}
                            </div>

                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono-num">
                              <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                                P(≥1 gain) {(scenario.hitAnyProb * 100).toFixed(1)} %
                              </span>
                              <span className="text-slate-700 dark:text-slate-300">
                                P(Net ≥ 0) {(scenario.breakEvenProb * 100).toFixed(1)} %
                              </span>
                              <span className="text-teal-700 dark:text-teal-400">
                                ROI {fmtPct(scenario.expectedRoiPct, true, 1)}
                              </span>
                              <span className="text-slate-500 dark:text-slate-400">
                                Gain max {fmtEur(scenario.maxPayout)}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-3 shrink-0">
                            <div className="text-right font-mono-num">
                              <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
                                {fmtEur(scenario.totalStake)}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                EV {fmtEur(scenario.expectedProfit, true)}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={!st.allowed || simulatingKey === simKey}
                              onClick={() => void handleSimulateScenario(scenario, simKey)}
                              className="px-3 py-2 text-xs font-semibold text-teal-800 dark:text-teal-300 border border-teal-300 dark:border-teal-700 rounded-md hover:bg-teal-50 dark:hover:bg-teal-950/60 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap cursor-pointer"
                            >
                              {simulatingKey === simKey
                                ? 'Envoi...'
                                : st.allowed
                                  ? 'Simuler'
                                  : 'Fermé'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Right 4 cols: Report Placé Sécurisé */}
              <section className="xl:col-span-4 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-6 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
                      Enchaînement de Bases (Report Placé)
                    </h2>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Sélection des 2–3 chevaux les plus fiables à la place sur des courses distinctes et lisibles
                    </p>
                  </div>
                </div>

                {!plan.reportChain ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400 py-4">
                    Pas assez de Bases Béton disponibles sur les courses ouvertes du jour pour construire un enchaînement.
                  </p>
                ) : (
                  <div className="space-y-4">
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md">
                      {plan.reportChain.legs.map((leg, idx) => (
                        <div key={`${leg.raceId}-${leg.numPmu}`} className="p-3 text-xs space-y-1">
                          <div className="flex items-center justify-between font-mono-num">
                            <button
                              type="button"
                              onClick={() => setSelectedRaceId(leg.raceId)}
                              className="font-semibold text-slate-900 dark:text-slate-100 hover:text-teal-700 dark:hover:text-teal-400 underline decoration-slate-300 cursor-pointer"
                            >
                              Étape {idx + 1} · {leg.raceKey} {leg.hippodrome}
                            </button>
                            <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                              {(leg.placeProb * 100).toFixed(0)} % Placé
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-slate-700 dark:text-slate-300">
                            <span className="font-medium truncate">
                              #{leg.numPmu} {leg.horseName}
                            </span>
                            <span className="font-mono-num text-slate-500 dark:text-slate-400 shrink-0">
                              Cote pl. est. {fmtOdds(leg.estPlaceOdds)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="grid grid-cols-2 gap-3 text-xs font-mono-num bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 rounded-md p-3">
                      <div>
                        <span className="text-slate-500 dark:text-slate-400 block">Réussite combinée</span>
                        <span className="text-sm font-bold text-emerald-700 dark:text-emerald-400">
                          {(plan.reportChain.combinedHitProb * 100).toFixed(1)} %
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 dark:text-slate-400 block">Multiplicateur est.</span>
                        <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                          ×{plan.reportChain.combinedMultiplier.toFixed(2)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 dark:text-slate-400 block">Mise suggérée</span>
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {fmtEur(plan.reportChain.suggestedStake)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 dark:text-slate-400 block">Gain cible report</span>
                        <span className="text-sm font-semibold text-teal-700 dark:text-teal-400">
                          {fmtEur(plan.reportChain.expectedPayout)}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={simulatingKey === 'report-chain'}
                      onClick={() => void handleSimulateReportChain()}
                      className="w-full py-2 px-3 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-md transition-colors cursor-pointer"
                    >
                      {simulatingKey === 'report-chain'
                        ? 'Envoi au portefeuille...'
                        : 'Simuler ces Bases en Simple Placé (200 €)'}
                    </button>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* Section 3: Race Scenario Comparator + Interactive Dutching / Multi-Kelly Calculator */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            {/* Left 4 cols: Race selector */}
            <aside className="xl:col-span-4 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Courses analysées ({bundles.length})
                </h2>
                <span className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
                  Tri R×C
                </span>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[820px] overflow-y-auto">
                {bundles.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                    Aucune course ne correspond aux filtres actifs.
                  </div>
                ) : (
                  bundles.map((b) => {
                    const isSelected = b.race.raceId === selectedRaceId;
                    const best = b.scenarios[0];
                    return (
                      <button
                        key={b.race.raceId}
                        type="button"
                        onClick={() => setSelectedRaceId(b.race.raceId)}
                        className={`w-full text-left px-4 py-3 transition-colors block cursor-pointer ${
                          isSelected
                            ? 'bg-teal-50/70 dark:bg-teal-950/40'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs font-mono-num">
                          <span className="text-slate-500 dark:text-slate-400">
                            R{b.race.reunionNum}C{b.race.courseNum} · {b.race.discipline} · {b.race.runnersCount} p.
                          </span>
                          <span
                            className={`font-semibold ${
                              b.readabilityLabel === 'TRES_LISIBLE'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : b.readabilityLabel === 'OUVERTE'
                                  ? 'text-teal-700 dark:text-teal-400'
                                  : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            Lis. {b.readabilityScore}/100
                          </span>
                        </div>
                        <p className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {b.race.hippodrome} — {b.race.title}
                        </p>
                        <div className="mt-1 flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 font-mono-num">
                          <span className="truncate">
                            {best ? best.title : 'Observation uniquement'}
                          </span>
                          {best && (
                            <span className="text-emerald-700 dark:text-emerald-400 font-semibold shrink-0">
                              {(best.hitAnyProb * 100).toFixed(0)}% gain
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </aside>

            {/* Right 8 cols: Scenarios + Interactive Dutching */}
            <div className="xl:col-span-8 space-y-6">
              {selectedBundle ? (
                <>
                  {/* Race Profile + Bases vs Outsiders */}
                  <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-5 space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div>
                        <div className="text-xs font-mono-num text-slate-500 dark:text-slate-400">
                          {selectedBundle.race.raceKey} · {DISCIPLINE_LABELS[selectedBundle.race.discipline]} ·{' '}
                          {selectedBundle.race.distance} m · {READABILITY_LABELS[selectedBundle.readabilityLabel]} (
                          {selectedBundle.readabilityScore}/100) · {RACE_PROFILE_LABELS[selectedBundle.raceProfile]}
                        </div>
                        <h2 className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">
                          {selectedBundle.race.hippodrome} — {selectedBundle.race.title}
                        </h2>
                      </div>
                      <button
                        type="button"
                        onClick={() => onNavigate('races')}
                        className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Voir fiche complète partants →
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs">
                      <div>
                        <p className="font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                          Bases &amp; Priorités IA
                        </p>
                        <div className="space-y-1">
                          {selectedBundle.bases.slice(0, 3).map((ba) => (
                            <div
                              key={ba.numPmu}
                              className="flex items-center justify-between gap-2 font-mono-num text-slate-700 dark:text-slate-300"
                            >
                              <span className="truncate font-sans">
                                <strong className="font-mono-num">#{ba.numPmu}</strong> {ba.horseName} ·{' '}
                                <span className="text-teal-700 dark:text-teal-400 font-medium">
                                  {TACTICAL_ROLE_LABELS[ba.role]}
                                </span>
                              </span>
                              <span className="shrink-0">
                                G {(ba.winProb * 100).toFixed(0)}% · P {(ba.placeProb * 100).toFixed(0)}% · Cote{' '}
                                {fmtOdds(ba.currentOdds)} (juste {fmtOdds(ba.fairWinOdds)})
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div>
                        <p className="font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                          Outsiders Value / Trouble-fête
                        </p>
                        {selectedBundle.outsiders.length === 0 ? (
                          <p className="text-slate-500 dark:text-slate-400">
                            Aucun outsider sous-coté détecté sur cette épreuve.
                          </p>
                        ) : (
                          <div className="space-y-1">
                            {selectedBundle.outsiders.slice(0, 3).map((out) => (
                              <div
                                key={out.numPmu}
                                className="flex items-center justify-between gap-2 font-mono-num text-slate-700 dark:text-slate-300"
                              >
                                <span className="truncate font-sans">
                                  <strong className="font-mono-num">#{out.numPmu}</strong> {out.horseName} ·{' '}
                                  <span className="text-amber-700 dark:text-amber-400 font-medium">
                                    {TACTICAL_ROLE_LABELS[out.role]}
                                  </span>
                                </span>
                                <span className="shrink-0">
                                  Cote {fmtOdds(out.currentOdds)} (juste {fmtOdds(out.fairWinOdds)}) · EV{' '}
                                  {fmtPct(out.winEv * 100, true, 0)}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Scenarios Grid */}
                  <section className="space-y-4">
                    <div className="flex items-center justify-between">
                      <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                        <Layers className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                        Scénarios Multi-Paris sur {selectedBundle.race.raceKey} ({selectedBundle.scenarios.length})
                      </h3>
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        Évaluation Monte-Carlo Plackett-Luce · Corrélation intra-course incluse
                      </span>
                    </div>

                    {selectedBundle.scenarios.length === 0 ? (
                      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-6 text-xs text-slate-500 dark:text-slate-400">
                        Aucun scénario combiné ne présente une espérance et une probabilité de réussite suffisantes sur cette
                        course. Utilisez le calculateur Dutching ci-dessous pour composer une répartition manuelle.
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {selectedBundle.scenarios.map((sc) => {
                          const raceBetting = getRaceBettingStatus(selectedBundle.race, nowMs);
                          const simKey = `sc-${sc.id}`;
                          return (
                            <div
                              key={sc.id}
                              className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden"
                            >
                              <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                <div>
                                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                                    <span className="font-semibold text-teal-700 dark:text-teal-400">
                                      {STRATEGY_LABELS[sc.strategyType]}
                                    </span>
                                    <span>·</span>
                                    <span>Profil {RISK_GRADE_LABELS[sc.riskGrade]}</span>
                                    <span>·</span>
                                    <span className="font-mono-num">Score {sc.qualityScore}/100</span>
                                  </div>
                                  <h4 className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                                    {sc.title} — {sc.subtitle}
                                  </h4>
                                </div>

                                <div className="flex items-center gap-3 shrink-0">
                                  <div className="text-right font-mono-num text-xs">
                                    <div className="font-bold text-slate-900 dark:text-slate-100 text-sm">
                                      Mise {fmtEur(sc.totalStake)}
                                    </div>
                                    <div className="text-emerald-700 dark:text-emerald-400 font-semibold">
                                      EV {fmtEur(sc.expectedProfit, true)} ({fmtPct(sc.expectedRoiPct, true, 1)})
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    disabled={!raceBetting.allowed || simulatingKey === simKey}
                                    title={raceBetting.reason}
                                    onClick={() => void handleSimulateScenario(sc, simKey)}
                                    className="px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 dark:disabled:bg-slate-700 disabled:text-slate-600 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                                  >
                                    {simulatingKey === simKey
                                      ? 'Envoi...'
                                      : raceBetting.allowed
                                        ? 'Simuler scénario (200 €)'
                                        : 'Fermé'}
                                  </button>
                                </div>
                              </div>

                              {/* Scenario Metrics Bar */}
                              <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-100 dark:divide-slate-800 bg-slate-50/70 dark:bg-slate-800/30 text-xs font-mono-num">
                                <div className="px-4 py-2.5">
                                  <span className="text-slate-500 dark:text-slate-400">P(≥1 ticket gagnant)</span>
                                  <p className="font-bold text-emerald-700 dark:text-emerald-400">
                                    {(sc.hitAnyProb * 100).toFixed(1)} %
                                  </p>
                                </div>
                                <div className="px-4 py-2.5">
                                  <span className="text-slate-500 dark:text-slate-400">P(Bilan ≥ 0 €)</span>
                                  <p className="font-bold text-slate-900 dark:text-slate-100">
                                    {(sc.breakEvenProb * 100).toFixed(1)} %
                                  </p>
                                </div>
                                <div className="px-4 py-2.5">
                                  <span className="text-slate-500 dark:text-slate-400">Retour espéré</span>
                                  <p className="font-bold text-slate-900 dark:text-slate-100">
                                    {fmtEur(sc.expectedReturn)}
                                  </p>
                                </div>
                                <div className="px-4 py-2.5">
                                  <span className="text-slate-500 dark:text-slate-400">Gain max scénario</span>
                                  <p className="font-bold text-teal-700 dark:text-teal-400">
                                    {fmtEur(sc.maxPayout)}
                                  </p>
                                </div>
                              </div>

                              {/* Legs Table */}
                              <div className="overflow-x-auto">
                                <table className="w-full text-left border-collapse text-xs">
                                  <thead>
                                    <tr className="border-y border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                                      <th className="py-2 px-4">Ticket / Format PMU</th>
                                      <th className="py-2 px-3">Sélection</th>
                                      <th className="py-2 px-3">Rôle</th>
                                      <th className="py-2 px-3 text-right">Cote est.</th>
                                      <th className="py-2 px-3 text-right">Prob.</th>
                                      <th className="py-2 px-3 text-right">Mise</th>
                                      <th className="py-2 px-4 text-right">Gain potentiel</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                    {sc.legs.map((leg, i) => (
                                      <tr key={`${sc.id}-leg-${i}`}>
                                        <td className="py-2 px-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                          {FORMAT_LABELS[leg.format] || leg.format}
                                          {leg.combinationsCount > 1 && (
                                            <span className="ml-1.5 text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
                                              {leg.combinationsCount} combis{leg.isFlexi ? ' Flexi' : ''}
                                            </span>
                                          )}
                                        </td>
                                        <td className="py-2 px-3 font-mono-num text-slate-800 dark:text-slate-200">
                                          {leg.selection.map((n) => `#${n}`).join(' · ')}{' '}
                                          <span className="font-sans text-slate-500 dark:text-slate-400">
                                            ({leg.selectionNames.join(', ')})
                                          </span>
                                        </td>
                                        <td className="py-2 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                                          {leg.roleTag}
                                        </td>
                                        <td className="py-2 px-3 text-right font-mono-num">
                                          {fmtOdds(leg.estOdds)}
                                        </td>
                                        <td className="py-2 px-3 text-right font-mono-num">
                                          {(leg.modelProb * 100).toFixed(1)} %
                                        </td>
                                        <td className="py-2 px-3 text-right font-mono-num font-semibold text-slate-900 dark:text-slate-100">
                                          {fmtEur(leg.stake)}
                                        </td>
                                        <td className="py-2 px-4 text-right font-mono-num font-semibold text-emerald-700 dark:text-emerald-400">
                                          {fmtEur(leg.potentialPayout)}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>

                              <div className="px-5 py-2.5 bg-slate-50/50 dark:bg-slate-800/20 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400">
                                {sc.rationale}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  {/* Interactive Dutching & Multi-Outcome Kelly Calculator */}
                  <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-6 space-y-5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
                      <div>
                        <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                          <TrendingUp className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                          Calculateur Dutching &amp; Kelly Multi-Issues ({selectedBundle.race.raceKey})
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          Répartissez un budget entre 2 et 6 chevaux : égalisation stricte des gains (Dutching) ou
                          optimisation logarithmique conjointe (Kelly Multi-Issues)
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                      <div>
                        <span className="block font-medium text-slate-700 dark:text-slate-300 mb-1.5">Marché</span>
                        <div className="grid grid-cols-2 gap-1.5">
                          {(['GAGNANT', 'PLACE'] as const).map((m) => (
                            <button
                              key={m}
                              type="button"
                              onClick={() => setDutchMarket(m)}
                              className={`py-2 px-3 rounded border font-medium cursor-pointer ${
                                dutchMarket === m
                                  ? 'bg-teal-700 text-white border-teal-700'
                                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                              }`}
                            >
                              {m === 'GAGNANT' ? 'Simple Gagnant' : 'Simple Placé'}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <span className="block font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          Algorithme de répartition
                        </span>
                        <div className="grid grid-cols-2 gap-1.5">
                          {(['EQUAL_RETURN', 'MULTI_KELLY'] as const).map((mode) => (
                            <button
                              key={mode}
                              type="button"
                              onClick={() => setDutchMode(mode)}
                              className={`py-2 px-2.5 rounded border font-medium cursor-pointer ${
                                dutchMode === mode
                                  ? 'bg-teal-700 text-white border-teal-700'
                                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                              }`}
                            >
                              {mode === 'EQUAL_RETURN' ? 'Dutching Égalisé' : 'Kelly Multi-Issues'}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          Budget total (€)
                        </label>
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            min={4}
                            max={1000}
                            step={2}
                            value={dutchBudget}
                            onChange={(e) => setDutchBudget(Math.max(4, Math.min(1000, Number(e.target.value) || 10)))}
                            className="w-24 px-3 py-1.5 text-sm font-mono-num bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded"
                          />
                          {[10, 20, 30, 50].map((amt) => (
                            <button
                              key={amt}
                              type="button"
                              onClick={() => setDutchBudget(amt)}
                              className={`px-2.5 py-1.5 rounded border font-mono-num cursor-pointer ${
                                dutchBudget === amt
                                  ? 'bg-slate-900 dark:bg-teal-700 text-white border-slate-900 dark:border-teal-700'
                                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                              }`}
                            >
                              {amt}€
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Runners checkboxes */}
                    {selectedRaceDetail && (
                      <div className="space-y-2">
                        <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                          Chevaux inclus ({dutchRunnerNums.length}/6 max · cliquez pour ajouter/retirer) :
                        </span>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                          {[...selectedRaceDetail.runners]
                            .sort((a, b) => b.winProb - a.winProb)
                            .slice(0, 9)
                            .map((ru) => {
                              const checked = dutchRunnerNums.includes(ru.numPmu);
                              const prob = dutchMarket === 'PLACE' ? ru.placeProb : ru.winProb;
                              const odds = dutchMarket === 'PLACE' ? ru.estPlaceOdds : ru.currentOdds;
                              const fair = dutchMarket === 'PLACE' ? ru.fairPlaceOdds : ru.fairWinOdds;
                              return (
                                <button
                                  key={ru.runnerId}
                                  type="button"
                                  onClick={() => toggleDutchRunner(ru.numPmu)}
                                  className={`p-2.5 rounded border text-left text-xs transition-colors cursor-pointer ${
                                    checked
                                      ? 'bg-emerald-50/70 dark:bg-emerald-950/40 border-emerald-500 dark:border-emerald-700 text-slate-900 dark:text-slate-100'
                                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:border-slate-400'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-1 font-semibold">
                                    <span className="truncate">
                                      <span className="font-mono-num">#{ru.numPmu}</span> {ru.horseName}
                                    </span>
                                    {checked && (
                                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
                                    )}
                                  </div>
                                  <div className="mt-1 flex items-center justify-between font-mono-num text-[11px]">
                                    <span>
                                      {(prob * 100).toFixed(1)}% · Cote {fmtOdds(odds)}
                                    </span>
                                    <span className="text-slate-500 dark:text-slate-400">
                                      Juste {fair ? fmtOdds(fair) : '—'}
                                    </span>
                                  </div>
                                </button>
                              );
                            })}
                        </div>
                      </div>
                    )}

                    {/* Dutching Result */}
                    {dutchLoading ? (
                      <div className="h-24 bg-slate-50 dark:bg-slate-800/50 rounded animate-pulse" />
                    ) : dutchResult && dutchResult.allocations.length > 0 ? (
                      <div className="space-y-4 pt-2 border-t border-slate-200 dark:border-slate-800">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono-num">
                          <div className="p-3 rounded bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800">
                            <span className="text-slate-500 dark:text-slate-400 block">Prob. combinée</span>
                            <span className="text-sm font-bold text-emerald-700 dark:text-emerald-400">
                              {(dutchResult.combinedHitProb * 100).toFixed(1)} %
                            </span>
                          </div>
                          <div className="p-3 rounded bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800">
                            <span className="text-slate-500 dark:text-slate-400 block">Mise totale réelle</span>
                            <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                              {fmtEur(dutchResult.actualTotalStake)}
                            </span>
                          </div>
                          <div className="p-3 rounded bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800">
                            <span className="text-slate-500 dark:text-slate-400 block">Gain cible / égalisé</span>
                            <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                              {fmtEur(dutchResult.equalizedReturn)}
                            </span>
                          </div>
                          <div className="p-3 rounded bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800">
                            <span className="text-slate-500 dark:text-slate-400 block">EV / ROI net</span>
                            <span
                              className={`text-sm font-bold ${
                                dutchResult.expectedRoiPct >= 0
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-rose-700 dark:text-rose-400'
                              }`}
                            >
                              {fmtEur(dutchResult.expectedProfit, true)} ({fmtPct(dutchResult.expectedRoiPct, true, 1)})
                            </span>
                          </div>
                        </div>

                        <div className="overflow-x-auto">
                          <table className="w-full text-left border-collapse text-xs">
                            <thead>
                              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                                <th className="py-2 px-3">Cheval</th>
                                <th className="py-2 px-3 text-right">Cote PMU</th>
                                <th className="py-2 px-3 text-right">Cote juste IA</th>
                                <th className="py-2 px-3 text-right">EV</th>
                                <th className="py-2 px-3 text-right">Mise calculée</th>
                                <th className="py-2 px-3 text-right">Retour brut</th>
                                <th className="py-2 px-3 text-right">Net si gagnant</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono-num">
                              {dutchResult.allocations.map((a) => (
                                <tr key={a.numPmu}>
                                  <td className="py-2 px-3 font-sans font-medium text-slate-900 dark:text-slate-100">
                                    <span className="font-mono-num font-bold">#{a.numPmu}</span> {a.horseName}
                                  </td>
                                  <td className="py-2 px-3 text-right">{fmtOdds(a.odds)}</td>
                                  <td className="py-2 px-3 text-right text-slate-500 dark:text-slate-400">
                                    {fmtOdds(a.fairOdds)}
                                  </td>
                                  <td
                                    className={`py-2 px-3 text-right ${
                                      a.ev >= 0
                                        ? 'text-emerald-700 dark:text-emerald-400'
                                        : 'text-slate-500 dark:text-slate-400'
                                    }`}
                                  >
                                    {fmtPct(a.ev * 100, true, 1)}
                                  </td>
                                  <td className="py-2 px-3 text-right font-bold text-slate-900 dark:text-slate-100">
                                    {fmtEur(a.stake)}
                                  </td>
                                  <td className="py-2 px-3 text-right">{fmtEur(a.potentialReturn)}</td>
                                  <td
                                    className={`py-2 px-3 text-right font-semibold ${
                                      a.potentialProfit >= 0
                                        ? 'text-emerald-700 dark:text-emerald-400'
                                        : 'text-rose-700 dark:text-rose-400'
                                    }`}
                                  >
                                    {fmtEur(a.potentialProfit, true)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>

                        <div className="flex justify-end">
                          <button
                            type="button"
                            disabled={
                              !getRaceBettingStatus(selectedBundle.race, nowMs).allowed ||
                              simulatingKey === 'custom-dutching'
                            }
                            onClick={() => void handleSimulateCustomDutching()}
                            className="px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 dark:disabled:bg-slate-700 disabled:text-slate-600 rounded-md transition-colors cursor-pointer"
                          >
                            {simulatingKey === 'custom-dutching'
                              ? 'Envoi au portefeuille...'
                              : getRaceBettingStatus(selectedBundle.race, nowMs).allowed
                                ? `Simuler ce Dutching (${fmtEur(dutchResult.actualTotalStake)})`
                                : 'Mises fermées sur cette course'}
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </section>
                </>
              ) : (
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                  Sélectionnez une course dans la liste de gauche pour inspecter les scénarios multi-paris.
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
