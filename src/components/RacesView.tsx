import { useCallback, useEffect, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, CheckCircle2, ChevronLeft, ChevronRight, Layers, Lock, RefreshCw, Search, TrendingDown } from 'lucide-react';
import type { BetFormat, MultiBetScenario, RaceDetail, RaceFiltersState, RaceSummary } from '../types/turf';
import {
  appendLocalSimulationBet,
  appendLocalSimulationBets,
  DISCIPLINE_LABELS,
  fetchMultiScenarios,
  fetchRaceDetail,
  fetchRaces,
  fmtBrier,
  fmtEur,
  fmtLastSync,
  fmtOdds,
  fmtPct,
  FORMAT_LABELS,
  placeScenarioInSimulation,
  placeSimulationBet,
  READABILITY_LABELS,
  TACTICAL_ROLE_LABELS,
} from '../lib/api';
import { getRaceBettingStatus, PMU_RULES } from '../lib/pmuRules';

interface RacesViewProps {
  filters: RaceFiltersState;
  onFiltersChange: (next: RaceFiltersState) => void;
  onTicketSimulated: (message: string) => void;
  onSyncPmu: () => Promise<void>;
  lastSyncedAt: string | null;
  isSyncingPmu: boolean;
  syncVersion: number;
}

const DISCIPLINE_TABS = ['ALL', 'ATTELE', 'MONTE', 'PLAT', 'OBSTACLE'] as const;

export function RacesView({
  filters,
  onFiltersChange,
  onTicketSimulated,
  onSyncPmu,
  lastSyncedAt,
  isSyncingPmu,
  syncVersion,
}: RacesViewProps) {
  const { discipline, search, onlyWithTickets, onlySteamers } = filters;
  const [page, setPage] = useState(1);

  const [races, setRaces] = useState<Array<RaceSummary & { hasDetailCached: boolean }>>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [activeTodayDate, setActiveTodayDate] = useState<string>('');
  const [pastFinishedCount, setPastFinishedCount] = useState<number>(0);
  const [loadingList, setLoadingList] = useState(true);

  const [selectedRaceId, setSelectedRaceId] = useState<number | null>(null);
  const [detail, setDetail] = useState<RaceDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [raceScenarios, setRaceScenarios] = useState<MultiBetScenario[]>([]);
  const [simulatingKey, setSimulatingKey] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [serverLastSyncedAt, setServerLastSyncedAt] = useState<string | null>(null);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);

  const loadTodayRaces = useCallback(
    (silent = false) => {
      if (!silent) setLoadingList(true);
      return fetchRaces({
        discipline,
        search,
        onlyWithTickets,
        onlySteamers,
        onlyToday: true,
        page,
        limit: 200,
      })
        .then((res) => {
          setRaces(res.items);
          setTotal(res.total);
          setTotalPages(res.totalPages);
          if (res.activeTodayDate) setActiveTodayDate(res.activeTodayDate);
          if (typeof res.pastFinishedCount === 'number') setPastFinishedCount(res.pastFinishedCount);
          if (res.lastSyncedAt) setServerLastSyncedAt(res.lastSyncedAt);
          setLoadingList(false);
          setSelectedRaceId((prev) => {
            if (prev !== null && res.items.some((r) => r.raceId === prev)) return prev;
            if (res.items.length === 0) return null;
            const firstOpen = res.items.find((r) => !r.isFinished) || res.items[0];
            return firstOpen.raceId;
          });
        })
        .catch(() => {
          setLoadingList(false);
        });
    },
    [discipline, search, onlyWithTickets, onlySteamers, page],
  );

  useEffect(() => {
    void loadTodayRaces(false);
  }, [loadTodayRaces]);

  useEffect(() => {
    if (syncVersion > 0) void loadTodayRaces(true);
  }, [syncVersion, loadTodayRaces]);

  useEffect(() => {
    if (selectedRaceId === null) {
      setDetail(null);
      setRaceScenarios([]);
      return;
    }
    let active = true;
    const isSameRaceRefresh = detail?.raceId === selectedRaceId;
    if (!isSameRaceRefresh) {
      setLoadingDetail(true);
      setDetailError(null);
    }
    fetchRaceDetail(selectedRaceId, true)
      .then((d) => {
        if (!active) return;
        setDetail(d);
        setLoadingDetail(false);
      })
      .catch((err) => {
        if (!active) return;
        if (!isSameRaceRefresh) {
          setDetail(null);
          setDetailError(err instanceof Error ? err.message : 'Erreur chargement course');
        }
        setLoadingDetail(false);
      });
    fetchMultiScenarios({ raceId: selectedRaceId })
      .then((res) => {
        if (active) setRaceScenarios(res.bundle?.scenarios ?? []);
      })
      .catch(() => {
        if (active) setRaceScenarios([]);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRaceId, syncVersion]);

  useEffect(() => {
    const id = setInterval(() => {
      void loadTodayRaces(true);
      if (selectedRaceId !== null) {
        void fetchRaceDetail(selectedRaceId, true)
          .then((d) => setDetail((prev) => (prev && prev.raceId !== selectedRaceId ? prev : d)))
          .catch(() => null);
      }
    }, 30_000);
    return () => clearInterval(id);
  }, [loadTodayRaces, selectedRaceId]);

  const effectiveLastSyncedAt =
    serverLastSyncedAt && (!lastSyncedAt || serverLastSyncedAt > lastSyncedAt)
      ? serverLastSyncedAt
      : lastSyncedAt;

  const handleQuickSimulate = async (
    raceId: number,
    betFormat: BetFormat,
    selection: number[],
    stake: number,
    key: string,
  ) => {
    setSimulatingKey(key);
    try {
      const minStake = PMU_RULES[betFormat].minStakeEur;
      const created = await placeSimulationBet({
        raceId,
        betFormat,
        selection,
        stake: Math.max(minStake, stake || minStake),
      });
      appendLocalSimulationBet(created);
      onTicketSimulated(
        `Ticket simulé (${created.betFormat}) · ${created.selectionLabel} · Mise ${fmtEur(created.stake)} · Statut ${created.status}`,
      );
    } catch (err) {
      onTicketSimulated(err instanceof Error ? err.message : 'Erreur lors de la simulation');
    } finally {
      setSimulatingKey(null);
    }
  };

  const handleSimulateScenario = async (sc: MultiBetScenario, key: string) => {
    setSimulatingKey(key);
    try {
      const res = await placeScenarioInSimulation({
        items: [
          {
            raceId: sc.raceId,
            legs: sc.legs.map((l) => ({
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
        `Scénario "${sc.title}" simulé (${res.placedCount} ticket${res.placedCount > 1 ? 's' : ''} · ${fmtEur(res.totalStakePlaced)} sur 200 €).`,
      );
    } catch (err) {
      onTicketSimulated(err instanceof Error ? err.message : 'Erreur lors de la simulation du scénario');
    } finally {
      setSimulatingKey(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header + Toolbar */}
      <div className="flex flex-col gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Courses du Jour, Pronostics & Signaux de Marché
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              {activeTodayDate
                ? `Programme PMU+ du ${activeTodayDate.split('-').reverse().join('/')} · `
                : 'Programme PMU+ du jour · '}
              Modèle recalibré chaque jour sur {pastFinishedCount.toLocaleString('fr-FR')} courses passées
            </p>
          </div>
          <div className="flex flex-wrap items-start gap-3 shrink-0">
            <span className="text-xs font-mono-num text-slate-500 dark:text-slate-400 pt-2">
              {total.toLocaleString('fr-FR')} courses PMU+ · Cotes PMU Officiel
            </span>
            <div className="flex flex-col items-end gap-1">
              <button
                type="button"
                disabled={isSyncingPmu}
                onClick={() => void onSyncPmu()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/60 border border-teal-200 dark:border-teal-800 rounded-md hover:bg-teal-100 dark:hover:bg-teal-900/60 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncingPmu ? 'animate-spin' : ''}`} />
                {isSyncingPmu ? 'Synchronisation...' : 'Actualiser programme PMU'}
              </button>
              <span className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
                Dernière mise à jour : {fmtLastSync(effectiveLastSyncedAt)}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Discipline Segmented Tabs */}
          <div className="inline-flex items-center p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg border border-slate-200 dark:border-slate-700">
            {DISCIPLINE_TABS.map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => {
                  onFiltersChange({ ...filters, discipline: tab });
                  setPage(1);
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  discipline === tab
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {tab === 'ALL' ? 'Toutes' : DISCIPLINE_LABELS[tab]}
              </button>
            ))}
          </div>

          {/* Search */}
          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                onFiltersChange({ ...filters, search: e.target.value });
                setPage(1);
              }}
              placeholder="Hippodrome, R1C1, course, cheval..."
              className="w-full pl-9 pr-3 py-1.5 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={onlyWithTickets}
              onChange={(e) => {
                onFiltersChange({ ...filters, onlyWithTickets: e.target.checked });
                setPage(1);
              }}
              className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
            />
            Tickets Kelly EV+
          </label>

          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={onlySteamers}
              onChange={(e) => {
                onFiltersChange({ ...filters, onlySteamers: e.target.checked });
                setPage(1);
              }}
              className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
            />
            Appuis tardifs (Steamers)
          </label>
        </div>
      </div>

      {/* Two-Column Split: Race Selector (left) + Full Quantitative Sheet (right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left List */}
        <div className="xl:col-span-4 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[760px] overflow-y-auto">
            {loadingList ? (
              <div className="p-6 space-y-3">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="h-14 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
                ))}
              </div>
            ) : races.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                Aucune course ne correspond aux filtres sélectionnés.
              </div>
            ) : (
              races.map((r) => {
                const isSelected = r.raceId === selectedRaceId;
                return (
                  <button
                    key={r.raceId}
                    type="button"
                    onClick={() => setSelectedRaceId(r.raceId)}
                    className={`w-full text-left px-4 py-3 transition-colors block ${
                      isSelected
                        ? 'bg-teal-50/70 dark:bg-teal-950/40'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-mono-num text-slate-500 dark:text-slate-400">
                        {r.raceDate} · R{r.reunionNum}C{r.courseNum} · {r.discipline}
                      </span>
                      <span
                        className={`text-xs font-mono-num font-medium ${
                          r.netProfit > 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : r.netProfit < 0
                              ? 'text-rose-700 dark:text-rose-400'
                              : 'text-slate-400'
                        }`}
                      >
                        {r.totalStake > 0 ? fmtEur(r.netProfit, true) : `${r.runnersCount} part.`}
                      </span>
                    </div>
                    <p className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {r.hippodrome} — {r.title}
                    </p>
                    <div className="mt-1 flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="truncate">
                        G: #{r.topWinPick.numPmu} {r.topWinPick.horseName} ({(r.topWinPick.winProb * 100).toFixed(0)}%)
                      </span>
                      <span className="font-mono-num shrink-0">
                        {r.recommendedTicketsCount > 0 ? (
                          <span className="text-teal-700 dark:text-teal-400 font-semibold">
                            {r.recommendedTicketsCount} EV+
                          </span>
                        ) : (r.recordedBetsCount ?? 0) > 0 ? (
                          <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                            {r.recordedBetsCount} joué{(r.recordedBetsCount ?? 0) > 1 ? 's' : ''}
                          </span>
                        ) : (
                          'Pass'
                        )}
                        {r.hasLateSteamer ? ' · Steamer' : ''}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Pagination */}
          <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
            <span className="font-mono-num">
              Page {page} / {totalPages}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="p-1.5 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-50 dark:hover:bg-slate-800"
                aria-label="Page précédente"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="p-1.5 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-50 dark:hover:bg-slate-800"
                aria-label="Page suivante"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Right Detail Panel */}
        <div className="xl:col-span-8 space-y-5">
          {loadingDetail ? (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-8 space-y-4">
              <div className="h-6 w-2/3 bg-slate-100 dark:bg-slate-800 rounded animate-pulse" />
              <div className="h-40 bg-slate-100 dark:bg-slate-800 rounded animate-pulse" />
            </div>
          ) : detailError ? (
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-8 text-sm text-slate-600 dark:text-slate-400">
              {detailError}
            </div>
          ) : detail ? (
            <>
              {/* Race Header & Pre-Start Freeze Audit */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-5 space-y-4">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <div className="text-xs font-mono-num text-slate-500 dark:text-slate-400">
                      {detail.raceKey} · {detail.raceDate} · {DISCIPLINE_LABELS[detail.discipline]} · {detail.distance}m
                      · Corde {detail.corde} · {detail.allocation.toLocaleString('fr-FR')} €
                    </div>
                    <h2 className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">
                      {detail.hippodrome} — {detail.title}
                    </h2>
                  </div>
                  <div className="text-right font-mono-num text-xs text-slate-500 dark:text-slate-400 shrink-0">
                    <div className="inline-flex items-center gap-1.5 text-teal-700 dark:text-teal-400 font-medium">
                      <Lock className="w-3.5 h-3.5" />
                      Verrouillé avant départ
                    </div>
                    <div className="mt-0.5">
                      {detail.frozenAt.replace('T', ' ').slice(0, 16)} UTC · #{detail.freezeHash}
                    </div>
                  </div>
                </div>

                {/* Official Arrival + Brier Summary Strip */}
                <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs">
                  <div className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                    <span className="font-medium text-slate-500 dark:text-slate-400">Arrivée officielle :</span>
                    {detail.officialOrder.length > 0 ? (
                      <span className="font-mono-num font-semibold text-slate-900 dark:text-slate-100">
                        {detail.officialOrder.slice(0, 5).join(' - ')}
                      </span>
                    ) : (
                      <span>En attente</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-4 font-mono-num text-slate-600 dark:text-slate-400">
                    {detail.readabilityLabel && (
                      <span className="text-teal-700 dark:text-teal-400 font-medium">
                        {READABILITY_LABELS[detail.readabilityLabel]} ({detail.readabilityScore ?? 55}/100)
                      </span>
                    )}
                    <span>Confiance : {detail.confidenceIndex}/100</span>
                    <span>Brier Gagnant : {fmtBrier(detail.v2CalBrierWin)}</span>
                    <span>Brier Placé : {fmtBrier(detail.v2CalBrierPlace)}</span>
                    {detail.legacyBrier > 0 && <span>V1 : {fmtBrier(detail.legacyBrier)}</span>}
                  </div>
                </div>
              </div>

              {/* Recommended Multi-Bet Kelly Tickets */}
              {(() => {
                const raceBetting = getRaceBettingStatus(detail, nowMs);
                return (
                  <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
                    <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Tickets multi-paris sélectionnés (Kelly fractionné plafonné)
                      </h3>
                      <div className="flex flex-wrap items-center gap-3 text-xs font-mono-num">
                        {!raceBetting.allowed && (
                          <span className="px-2 py-0.5 rounded bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-400 font-semibold">
                            {detail.isFinished ? 'Course terminée · Mises fermées' : 'Départ atteint · Mises fermées'}
                          </span>
                        )}
                        {raceBetting.allowed && raceBetting.warning && raceBetting.warningMessage && (
                          <span className="px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 font-semibold">
                            {raceBetting.warningMessage}
                          </span>
                        )}
                        <span className="text-slate-500 dark:text-slate-400">
                          Mise totale : {fmtEur(detail.totalStake)} · Net : {fmtEur(detail.netProfit, true)}
                        </span>
                      </div>
                    </div>
                    {detail.tickets.length === 0 && (!detail.recordedBets || detail.recordedBets.length === 0) ? (
                      <div className="px-5 py-4 text-xs text-slate-500 dark:text-slate-400">
                        Aucun format PMU ne dépasse les seuils d’espérance mathématique (EV) après prélèvement sur cette
                        course. Discipline de non-jeu respectée.
                      </div>
                    ) : (
                      <>
                        {detail.tickets.length > 0 && (
                          <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse text-xs">
                              <thead>
                                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                                  <th className="py-2 px-4">Format</th>
                                  <th className="py-2 px-3">Sélection</th>
                                  <th className="py-2 px-3 text-right">Prob.</th>
                                  <th className="py-2 px-3 text-right">Cote est.</th>
                                  <th className="py-2 px-3 text-right">EV net</th>
                                  <th className="py-2 px-3 text-right">Mise Kelly</th>
                                  <th className="py-2 px-3 text-right">Résultat</th>
                                  <th className="py-2 px-4 text-right">Action</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                {detail.tickets.map((t, idx) => {
                                  const simKey = `${detail.raceId}-${t.format}-${idx}`;
                                  return (
                                    <tr key={simKey} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                                      <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                        {t.label}
                                        <span className="ml-1.5 text-slate-400 font-mono-num">
                                          (-{(t.takeoutRate * 100).toFixed(0)}%)
                                        </span>
                                      </td>
                                      <td className="py-2.5 px-3 font-mono-num text-slate-800 dark:text-slate-200">
                                        {t.selection.map((n) => `#${n}`).join(' · ')}
                                        <span className="block text-[11px] font-sans text-slate-500 dark:text-slate-400 truncate max-w-[200px]">
                                          {t.selectionNames.join(', ')}
                                        </span>
                                      </td>
                                      <td className="py-2.5 px-3 text-right font-mono-num">
                                        {(t.modelProb * 100).toFixed(1)}%
                                      </td>
                                      <td className="py-2.5 px-3 text-right font-mono-num">{fmtOdds(t.estOdds)}</td>
                                      <td className="py-2.5 px-3 text-right font-mono-num font-medium text-teal-700 dark:text-teal-400">
                                        {fmtPct(t.ev * 100, true, 1)}
                                      </td>
                                      <td className="py-2.5 px-3 text-right font-mono-num font-semibold text-slate-900 dark:text-slate-100">
                                        {fmtEur(t.recommendedStake)}
                                      </td>
                                      <td
                                        className={`py-2.5 px-3 text-right font-mono-num font-semibold whitespace-nowrap ${
                                          t.isHit === true
                                            ? 'text-emerald-700 dark:text-emerald-400'
                                            : t.isHit === false
                                              ? 'text-rose-600 dark:text-rose-400'
                                              : 'text-slate-500'
                                        }`}
                                      >
                                        {t.isHit === true
                                          ? `Gagné (${fmtEur(t.netProfit, true)})`
                                          : t.isHit === false
                                            ? `Perdu (${fmtEur(t.netProfit, true)})`
                                            : 'En attente'}
                                      </td>
                                      <td className="py-2.5 px-4 text-right">
                                        <button
                                          type="button"
                                          disabled={simulatingKey === simKey || !raceBetting.allowed}
                                          title={raceBetting.reason}
                                          onClick={() =>
                                            handleQuickSimulate(
                                              detail.raceId,
                                              t.format,
                                              t.selection,
                                              t.recommendedStake,
                                              simKey,
                                            )
                                          }
                                          className="px-2.5 py-1 text-[11px] font-medium text-teal-800 dark:text-teal-300 border border-teal-300 dark:border-teal-800 rounded hover:bg-teal-50 dark:hover:bg-teal-950/60 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
                                        >
                                          {simulatingKey === simKey
                                            ? 'Envoi...'
                                            : raceBetting.allowed
                                              ? 'Simuler'
                                              : 'Fermé'}
                                        </button>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                        {detail.recordedBets && detail.recordedBets.length > 0 && (
                          <div className={detail.tickets.length > 0 ? 'border-t border-slate-200 dark:border-slate-800' : ''}>
                            <div className="px-5 py-2.5 bg-emerald-50/60 dark:bg-emerald-950/25 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="font-semibold text-emerald-900 dark:text-emerald-300">
                                Paris enregistrés en simulation sur cette course ({detail.recordedBets.length})
                              </span>
                              {detail.tickets.length === 0 && (
                                <span className="text-[11px] text-slate-600 dark:text-slate-400">
                                  Validés avant départ aux cotes et réglages en vigueur au moment du pari
                                </span>
                              )}
                            </div>
                            <div className="overflow-x-auto">
                              <table className="w-full text-left border-collapse text-xs">
                                <thead>
                                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                                    <th className="py-2 px-4">Format</th>
                                    <th className="py-2 px-3">Sélection</th>
                                    <th className="py-2 px-3 text-right">Cote au pari</th>
                                    <th className="py-2 px-3 text-right">Mise jouée</th>
                                    <th className="py-2 px-3 text-right">Résultat</th>
                                    <th className="py-2 px-4 text-right">Origine</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                  {detail.recordedBets.map((b) => (
                                    <tr key={b.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                                      <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                        {FORMAT_LABELS[b.betFormat] ?? b.betFormat}
                                      </td>
                                      <td className="py-2.5 px-3 font-mono-num text-slate-800 dark:text-slate-200">
                                        {b.selectionLabel || b.selection.map((n) => `#${n}`).join(' · ')}
                                      </td>
                                      <td className="py-2.5 px-3 text-right font-mono-num">
                                        {fmtOdds(b.oddsAtBet)}
                                      </td>
                                      <td className="py-2.5 px-3 text-right font-mono-num font-semibold text-slate-900 dark:text-slate-100">
                                        {fmtEur(b.stake)}
                                      </td>
                                      <td
                                        className={`py-2.5 px-3 text-right font-mono-num font-semibold whitespace-nowrap ${
                                          b.status === 'WON'
                                            ? 'text-emerald-700 dark:text-emerald-400'
                                            : b.status === 'LOST'
                                              ? 'text-rose-600 dark:text-rose-400'
                                              : 'text-amber-700 dark:text-amber-400'
                                        }`}
                                      >
                                        {b.status === 'WON'
                                          ? `Gagné (${fmtEur(b.netProfit, true)})`
                                          : b.status === 'LOST'
                                            ? `Perdu (${fmtEur(b.netProfit, true)})`
                                            : 'En attente'}
                                      </td>
                                      <td className="py-2.5 px-4 text-right font-mono-num text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                                        {b.autoPlaced ? 'Auto avant départ' : 'Manuel'}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })()}

              {/* Multi-Bet Scenarios for this Race */}
              {raceScenarios.length > 0 && (
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                      <Layers className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                      Scénarios Multi-Paris &amp; Couvertures ({raceScenarios.length})
                    </h3>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      Dutching · Bouclier Placé · Champ Réduit Flexi
                    </span>
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {raceScenarios.map((sc) => {
                      const raceBetting = getRaceBettingStatus(detail, nowMs);
                      const simKey = `race-sc-${sc.id}`;
                      return (
                        <div
                          key={sc.id}
                          className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                        >
                          <div className="space-y-1 min-w-0">
                            <div className="font-semibold text-slate-900 dark:text-slate-100">
                              {sc.title}{' '}
                              <span className="font-normal text-slate-500 dark:text-slate-400">
                                · {sc.subtitle}
                              </span>
                            </div>
                            <div className="font-mono-num text-slate-600 dark:text-slate-400">
                              {sc.legs
                                .map(
                                  (l) =>
                                    `${FORMAT_LABELS[l.format] || l.format} (${l.selection.map((n) => `#${n}`).join('-')}) : ${fmtEur(l.stake)}`,
                                )
                                .join(' · ')}
                            </div>
                            <div className="flex flex-wrap items-center gap-3 font-mono-num">
                              <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                                P(≥1 gain) {(sc.hitAnyProb * 100).toFixed(1)} %
                              </span>
                              <span className="text-slate-700 dark:text-slate-300">
                                P(Net ≥ 0) {(sc.breakEvenProb * 100).toFixed(1)} %
                              </span>
                              <span className="text-teal-700 dark:text-teal-400">
                                ROI {fmtPct(sc.expectedRoiPct, true, 1)}
                              </span>
                              <span className="text-slate-500 dark:text-slate-400">
                                Mise {fmtEur(sc.totalStake)} · Max {fmtEur(sc.maxPayout)}
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={!raceBetting.allowed || simulatingKey === simKey}
                            onClick={() => void handleSimulateScenario(sc, simKey)}
                            className="px-3 py-1.5 text-[11px] font-semibold text-teal-800 dark:text-teal-300 border border-teal-300 dark:border-teal-800 rounded hover:bg-teal-50 dark:hover:bg-teal-950/60 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            {simulatingKey === simKey
                              ? 'Envoi...'
                              : raceBetting.allowed
                                ? 'Simuler scénario'
                                : 'Fermé'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Complete Runners Quantitative Grid */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Matrice des partants ({detail.runners.length}) — Modèles séparés & signaux avancés
                  </h3>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    Trié par probabilité de victoire calibrée
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                        <th className="py-2.5 px-3">N°</th>
                        <th className="py-2.5 px-3">Cheval / Musique / J×E×H</th>
                        <th className="py-2.5 px-2.5 text-right">Cotes M→T30→T5→Dir</th>
                        <th className="py-2.5 px-2.5 text-right">Cote Pl. est.</th>
                        <th className="py-2.5 px-2.5 text-right">P(Win) / EV</th>
                        <th className="py-2.5 px-2.5 text-right">P(Placé) / EV</th>
                        <th className="py-2.5 px-2.5 text-right">Chrono z / Équip.</th>
                        <th className="py-2.5 px-3 text-right">Arr.</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {[...detail.runners]
                        .sort((a, b) => b.winProb - a.winProb)
                        .map((ru) => {
                          const isTop3 =
                            ru.finishPosition !== null &&
                            ru.finishPosition <= (detail.runnersCount <= 7 ? 2 : 3);
                          const isWinner = ru.finishPosition === 1;
                          return (
                            <tr
                              key={ru.runnerId}
                              className={`hover:bg-slate-50/80 dark:hover:bg-slate-800/40 ${
                                isWinner ? 'bg-emerald-50/40 dark:bg-emerald-950/20' : ''
                              }`}
                            >
                              <td className="py-2.5 px-3 font-mono-num font-semibold text-slate-900 dark:text-slate-100">
                                {ru.numPmu}
                              </td>
                              <td className="py-2.5 px-3 min-w-[200px]">
                                <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                                  <span>{ru.horseName}</span>
                                  <span className="font-normal text-slate-400">
                                    {ru.age}a {ru.sex}
                                  </span>
                                  {ru.tacticalRole && (
                                    <span
                                      className={`text-[10px] font-medium ${
                                        ru.tacticalRole === 'BASE_BETON'
                                          ? 'text-emerald-700 dark:text-emerald-400'
                                          : ru.tacticalRole === 'PRIORITE_IA'
                                            ? 'text-teal-700 dark:text-teal-400'
                                            : ru.tacticalRole === 'VALUE_TROUBLE_FETE'
                                              ? 'text-amber-700 dark:text-amber-400'
                                              : 'text-slate-400'
                                      }`}
                                    >
                                      · {TACTICAL_ROLE_LABELS[ru.tacticalRole]}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 truncate max-w-[230px]">
                                  {ru.musique || 'Inédit'} · DAI {(ru.signals.daiRisk * 100).toFixed(0)}%
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[230px]">
                                  {ru.jockeyDriver} / {ru.trainer} ·{' '}
                                  <span className="font-mono-num text-slate-700 dark:text-slate-300">
                                    J×E×H {(ru.signals.jthWinRate * 100).toFixed(1)}%
                                    {ru.signals.jthStarts > 0 ? ` (${ru.signals.jthStarts})` : ''}
                                  </span>
                                </div>
                              </td>
                              <td className="py-2.5 px-2.5 text-right font-mono-num whitespace-nowrap">
                                <div className="font-semibold text-slate-900 dark:text-slate-100">
                                  {fmtOdds(ru.currentOdds)}
                                </div>
                                <div className="text-[10px] text-slate-400">
                                  {ru.morningOdds.toFixed(1)}→{ru.t30Odds.toFixed(1)}→{ru.t5Odds.toFixed(1)}
                                </div>
                                <div className="mt-0.5 flex items-center justify-end gap-1 text-[10px] font-medium">
                                  {ru.signals.marketTag === 'STEAMER_TARDIF' ? (
                                    <span className="text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-0.5">
                                      <TrendingDown className="w-3 h-3" /> Steamer tardif
                                    </span>
                                  ) : ru.signals.marketTag === 'STEAMER' ? (
                                    <span className="text-teal-700 dark:text-teal-400 inline-flex items-center gap-0.5">
                                      <ArrowDownRight className="w-3 h-3" /> Appuyé
                                    </span>
                                  ) : ru.signals.marketTag === 'DRIFTER' ? (
                                    <span className="text-amber-700 dark:text-amber-400 inline-flex items-center gap-0.5">
                                      <ArrowUpRight className="w-3 h-3" /> Délaissé
                                    </span>
                                  ) : (
                                    <span className="text-slate-400">Stable</span>
                                  )}
                                </div>
                              </td>
                              <td className="py-2.5 px-2.5 text-right font-mono-num font-medium text-slate-800 dark:text-slate-200">
                                {fmtOdds(ru.estPlaceOdds)}
                              </td>
                              <td className="py-2.5 px-2.5 text-right font-mono-num whitespace-nowrap">
                                <div className="font-semibold text-slate-900 dark:text-slate-100">
                                  {(ru.winProb * 100).toFixed(1)}%
                                </div>
                                <div
                                  className={`text-[11px] ${
                                    ru.winEv > 0.05
                                      ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                      : 'text-slate-400'
                                  }`}
                                >
                                  EV {fmtPct(ru.winEv * 100, true, 1)}
                                </div>
                                {ru.fairWinOdds && (
                                  <div className="text-[10px] text-slate-500 dark:text-slate-400">
                                    Juste {fmtOdds(ru.fairWinOdds)}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-2.5 text-right font-mono-num whitespace-nowrap">
                                <div className="font-semibold text-slate-900 dark:text-slate-100">
                                  {(ru.placeProb * 100).toFixed(1)}%
                                </div>
                                <div
                                  className={`text-[11px] ${
                                    ru.placeEv > 0.04
                                      ? 'text-teal-700 dark:text-teal-400 font-medium'
                                      : 'text-slate-400'
                                  }`}
                                >
                                  EV {fmtPct(ru.placeEv * 100, true, 1)}
                                </div>
                              </td>
                              <td className="py-2.5 px-2.5 text-right font-mono-num whitespace-nowrap">
                                <div
                                  className={
                                    ru.signals.chronoRedKmZ >= 0.6
                                      ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                      : 'text-slate-600 dark:text-slate-400'
                                  }
                                >
                                  z {ru.signals.chronoRedKmZ >= 0 ? '+' : ''}
                                  {ru.signals.chronoRedKmZ.toFixed(2)}
                                </div>
                                <div className="text-[10px] text-slate-500 dark:text-slate-400">
                                  {ru.signals.prevShoeing && ru.signals.prevShoeing !== ru.shoeing
                                    ? `${ru.signals.prevShoeing}→${ru.shoeing}`
                                    : ru.shoeing}
                                  {ru.blinkers !== 'SANS'
                                    ? ` · ${ru.signals.blinkersDelta === 'AJOUT_OEILLERES' ? '+' : ''}${ru.blinkers.slice(0, 4)}`
                                    : ''}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono-num">
                                {isWinner ? (
                                  <span className="inline-flex items-center gap-0.5 font-bold text-emerald-700 dark:text-emerald-400">
                                    <CheckCircle2 className="w-3.5 h-3.5" /> 1er
                                  </span>
                                ) : isTop3 ? (
                                  <span className="font-semibold text-teal-700 dark:text-teal-400">
                                    {ru.finishPosition}e
                                  </span>
                                ) : ru.finishPosition ? (
                                  <span className="text-slate-500">{ru.finishPosition}e</span>
                                ) : (
                                  <span className="text-slate-400">—</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
