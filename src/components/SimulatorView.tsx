import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Info,
  Layers,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import type {
  BetFormat,
  EngineConfig,
  MultiBetScenario,
  RaceDetail,
  RaceFiltersState,
  RaceSummary,
  RecommendedTicket,
  RunnerPrediction,
  SimulationBet,
  SimulationEquityPoint,
  TrackRecordSummary,
} from '../types/turf';
import {
  appendLocalSimulationBet,
  appendLocalSimulationBets,
  clearLocalSimulationBets,
  clearPendingSimulationBets,
  deleteSimulationBet,
  DISCIPLINE_LABELS,
  fetchMultiScenarios,
  fetchRaceDetail,
  fetchRaces,
  fetchSimulationBets,
  fmtLastSync,
  fmtOdds,
  FORMAT_LABELS,
  loadLocalSimResetAt,
  loadLocalSimulationBets,
  placeAllRecommendedBets,
  placeRecommendedBetsForRace,
  placeScenarioInSimulation,
  placeSimulationBet,
  resetSimulationLossLimit,
  resetSimulationPortfolio,
  restoreSimulationBets,
  saveEngineConfig,
  saveLocalSimResetAt,
  saveLocalSimulationBets,
  sendTestPhoneNotification,
  type SimulationBetsResponse,
} from '../lib/api';
import {
  ALL_PMU_FORMATS,
  computePmuCombinations,
  estimateSelectionMetrics,
  getDisplayFormatLabel,
  getEligiblePmuFormats,
  getMaxSelectionCount,
  getMinAllowedStake,
  getRaceBettingStatus,
  getSimplePlaceCount,
  isPmuFormatEligible,
  PMU_RULES,
  validatePmuBet,
} from '../lib/pmuRules';

const QUICK_STAKES = [5, 10, 20];

type SortKey =
  | 'createdAt'
  | 'raceKey'
  | 'raceStartTime'
  | 'betFormat'
  | 'selectionLabel'
  | 'modelProb'
  | 'evExpected'
  | 'oddsAtBet'
  | 'stake'
  | 'payoutReturn'
  | 'netProfit'
  | 'status';

type RunnerSortKey =
  | 'selection'
  | 'numPmu'
  | 'horseName'
  | 'jockeyDriver'
  | 'winProb'
  | 'winProbChangePct'
  | 'currentOdds'
  | 'winEv';

function fmtDateShort(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString('fr-FR', {
    timeZone: 'Europe/Paris',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function fmtTimeShort(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('fr-FR', {
    timeZone: 'Europe/Paris',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatLeadLabel(sec: number): string {
  const clamped = Math.max(60, Math.min(120, Math.round(sec)));
  const mins = Math.floor(clamped / 60);
  const rem = clamped % 60;
  return rem === 0 ? `${mins} min` : `${mins} min ${String(rem).padStart(2, '0')}`;
}

function fmtCountdown(iso: string, nowMs: number): { label: string; isSoon: boolean } {
  const startMs = Date.parse(iso);
  if (!Number.isFinite(startMs)) return { label: '—', isSoon: false };
  const diffMs = startMs - nowMs;
  if (diffMs <= 0) return { label: 'Départ atteint', isSoon: true };
  const totalMins = Math.ceil(diffMs / 60_000);
  if (totalMins < 60) {
    return { label: `Dans ${totalMins} min`, isSoon: totalMins <= 15 };
  }
  const h = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  return { label: m > 0 ? `Dans ${h}h ${String(m).padStart(2, '0')}m` : `Dans ${h}h`, isSoon: false };
}

function collectRunnerReasons(r: RunnerPrediction, discipline: RaceDetail['discipline']): string[] {
  const tags: string[] = [];
  if (r.signals.marketTag === 'STEAMER_TARDIF' || r.signals.lateSteam + r.signals.finalSteam >= 0.14) {
    tags.push('appui tardif des cotes');
  } else if (r.signals.marketTag === 'STEAMER' || r.signals.driftTotal >= 0.18) {
    tags.push('cote en baisse');
  }
  if (r.signals.grossePrise) tags.push('flux acheteur marqué');
  if (r.signals.trainerAdvice === 'POSITIF') tags.push('avis entraîneur positif');
  if (r.signals.shoeingDelta === 'DEFERRE_UP') {
    tags.push(`déferrage améliorant (${r.shoeing || 'D4'})`);
  } else if (r.signals.shoeingDelta === 'MAINTIEN_D4') {
    tags.push('maintien D4 optimal');
  }
  if (r.signals.blinkersDelta === 'AJOUT_OEILLERES') tags.push('ajout d’œillères');
  if (r.signals.chronoRedKmZ >= 0.55) tags.push('chrono rapide');
  if (r.signals.musiqueScore >= 0.68) tags.push('forme récente régulière');
  if (r.signals.jthWinRate >= 0.16 && r.signals.jthStarts >= 5) {
    tags.push('synergie jockey/piste');
  }
  if (r.signals.driverChange) tags.push('changement de pilote');
  if (r.signals.supplemented) tags.push('supplémenté');
  if ((discipline === 'ATTELE' || discipline === 'MONTE') && r.signals.daiRisk <= 0.12) {
    tags.push('faible risque DAI');
  }
  if (tags.length === 0 && (r.signals.signalConsensus ?? 50) >= 60) {
    tags.push(`consensus signaux ${Math.round(r.signals.signalConsensus ?? 50)}/100`);
  }
  return tags.slice(0, 3);
}

function buildRecommendationReason(ticket: RecommendedTicket, race: RaceDetail): string {
  const runnerByNum = new Map<number, RunnerPrediction>();
  for (const r of race.runners) runnerByNum.set(r.numPmu, r);
  const selectedRunners = ticket.selection
    .map((n) => runnerByNum.get(n))
    .filter((r): r is RunnerPrediction => Boolean(r));
  const evPct = Math.round(ticket.ev * 100);

  if (ticket.format === 'SIMPLE_GAGNANT' && selectedRunners[0]) {
    const r = selectedRunners[0];
    const reasons = collectRunnerReasons(r, race.discipline);
    const core = `${r.horseName} : prob. modèle ${(r.winProb * 100).toFixed(1)}% vs ${(r.marketWinProb * 100).toFixed(1)}% implicite à cote ${r.currentOdds.toFixed(1)} (EV +${evPct}%).`;
    return reasons.length > 0
      ? `${core} Facteurs : ${reasons.join(', ')}.`
      : `${core} Décote du marché détectée par la calibration Kelly.`;
  }

  if (ticket.format === 'SIMPLE_PLACE' && selectedRunners[0]) {
    const r = selectedRunners[0];
    const reasons = collectRunnerReasons(r, race.discipline);
    const core = `${r.horseName} : prob. placée ${(r.placeProb * 100).toFixed(1)}% vs ${(r.marketPlaceProb * 100).toFixed(1)}% marché à cote est. ${r.estPlaceOdds.toFixed(2)} (EV +${evPct}%).`;
    return reasons.length > 0
      ? `${core} Facteurs : ${reasons.join(', ')}.`
      : `${core} Régularité placée supérieure à la cote estimée.`;
  }

  const probPct = (ticket.modelProb * 100).toFixed(1);
  const core = `Prob. combinée ${probPct}% pour cote estimée ${ticket.estOdds.toFixed(1)} (EV +${evPct}% après prélèvement ${(ticket.takeoutRate * 100).toFixed(0)}%).`;
  const perHorse = selectedRunners
    .map((r) => {
      const reasons = collectRunnerReasons(r, race.discipline);
      if (reasons.length === 0) return null;
      return `N°${r.numPmu} (${reasons.slice(0, 2).join(', ')})`;
    })
    .filter((s): s is string => Boolean(s))
    .slice(0, 3);

  return perHorse.length > 0
    ? `${core} Appuis : ${perHorse.join(' · ')}.`
    : `${core} Top contenders calibrés présentant un sur-rendement sur le pool.`;
}

function betSignature(format: BetFormat, selection: number[]): string {
  const ordered = PMU_RULES[format]?.ordered ?? false;
  const arr = ordered ? [...selection] : [...selection].sort((a, b) => a - b);
  return `${format}:${arr.join('-')}`;
}

function compareUpcomingFirst(
  a: { isFinished: boolean; startTime: string; reunionNum: number; courseNum: number; raceId: number },
  b: { isFinished: boolean; startTime: string; reunionNum: number; courseNum: number; raceId: number },
): number {
  if (a.isFinished !== b.isFinished) return a.isFinished ? 1 : -1;
  const ta = Date.parse(a.startTime);
  const tb = Date.parse(b.startTime);
  const va = Number.isFinite(ta) ? ta : Number.MAX_SAFE_INTEGER;
  const vb = Number.isFinite(tb) ? tb : Number.MAX_SAFE_INTEGER;
  if (va !== vb) return va - vb;
  return a.reunionNum - b.reunionNum || a.courseNum - b.courseNum || a.raceId - b.raceId;
}

function isBetOutsideRecommendation(b: SimulationBet): boolean {
  if (typeof b.isRecommended === 'boolean') return !b.isRecommended;
  return b.kellyRecommended <= 0 || b.evExpected <= 0;
}

function PortfolioEquityChart({
  data,
  startingBankroll = 200,
}: {
  data: SimulationEquityPoint[];
  startingBankroll?: number;
}) {
  if (data.length === 0) {
    return (
      <div className="h-56 flex items-center justify-center text-sm text-slate-500 dark:text-slate-400 text-center px-4">
        Aucun pari simulé réglé pour le moment. Placez un pari fictif sur une course et actualisez pour tracer votre
        courbe.
      </div>
    );
  }

  const points = [
    { index: 0, bankroll: startingBankroll, cumulativeNet: 0, label: 'Départ', point: null as SimulationEquityPoint | null },
    ...data.map((d) => ({
      index: d.index,
      bankroll: d.bankroll,
      cumulativeNet: d.cumulativeNet,
      label: `#${d.index}`,
      point: d,
    })),
  ];

  const vals = points.map((p) => p.bankroll);
  const minVal = Math.min(...vals);
  const maxVal = Math.max(...vals);
  const span = Math.max(40, maxVal - minVal);
  const yLow = Math.max(0, minVal - span * 0.15);
  const yHigh = maxVal + span * 0.15;

  const getX = (idx: number) => 60 + (points.length === 1 ? 280 : (idx / (points.length - 1)) * 560);
  const getY = (val: number) => 24 + ((yHigh - val) / (yHigh - yLow)) * 166;
  const baseLineY = getY(startingBankroll);
  const polyPoints = points.map((p, idx) => `${getX(idx).toFixed(1)},${getY(p.bankroll).toFixed(1)}`).join(' ');
  const last = points[points.length - 1];
  const isPositive = last.bankroll >= startingBankroll;

  return (
    <div className="w-full overflow-x-auto">
      <svg
        viewBox="0 0 640 220"
        className="w-full h-56 select-none"
        role="img"
        aria-label="Courbe du portefeuille simulé démarrant à 200 euros"
      >
        <line x1={60} y1={baseLineY} x2={620} y2={baseLineY} stroke="#94a3b8" strokeDasharray="4 4" strokeWidth={1} />
        <text x={52} y={baseLineY + 4} textAnchor="end" className="fill-slate-600 dark:fill-slate-400 text-[10px] font-mono-num font-medium">
          {startingBankroll} €
        </text>
        <text x={52} y={28} textAnchor="end" className="fill-slate-500 dark:fill-slate-400 text-[10px] font-mono-num">
          {Math.round(yHigh)} €
        </text>
        <text x={52} y={190} textAnchor="end" className="fill-slate-500 dark:fill-slate-400 text-[10px] font-mono-num">
          {Math.round(yLow)} €
        </text>
        <polyline
          fill="none"
          stroke={isPositive ? '#047857' : '#dc2626'}
          strokeWidth={2.4}
          strokeLinejoin="round"
          strokeLinecap="round"
          points={polyPoints}
        />
        {points.map((pt, idx) => {
          const cx = getX(idx);
          const cy = getY(pt.bankroll);
          const isOutsideRec = Boolean(pt.point && pt.point.isRecommended === false);
          const isWon = pt.point ? (pt.point.status ? pt.point.status === 'WON' : pt.point.netProfit >= 0) : false;
          return (
            <g key={pt.point ? pt.point.betId : 'start'}>
              <circle
                cx={cx}
                cy={cy}
                r={pt.point ? 4 : 3}
                fill={pt.point ? (pt.point.netProfit >= 0 ? '#047857' : '#dc2626') : '#64748b'}
                stroke="#ffffff"
                strokeWidth={1.2}
              >
                <title>
                  {pt.point
                    ? `Pari #${pt.point.index} · ${pt.point.raceKey} (${pt.point.hippodrome}) · ${PMU_RULES[pt.point.betFormat]?.label ?? pt.point.betFormat} (${pt.point.selectionLabel}) · Mise ${pt.point.stake} € → Gain ${pt.point.payoutReturn.toFixed(2)} € (${pt.point.netProfit >= 0 ? '+' : ''}${pt.point.netProfit.toFixed(2)} €) · Portefeuille : ${pt.bankroll.toFixed(2)} €${isOutsideRec ? ' · Hors recommandation (M)' : ''}`
                    : `Portefeuille de départ : ${startingBankroll.toFixed(2)} €`}
                </title>
              </circle>
              {isOutsideRec && (
                <text
                  x={cx}
                  y={Math.max(12, cy - 9)}
                  textAnchor="middle"
                  fontSize={10}
                  fontWeight={700}
                  className={`font-mono-num pointer-events-none ${
                    isWon ? 'fill-emerald-700 dark:fill-emerald-400' : 'fill-rose-600 dark:fill-rose-400'
                  }`}
                >
                  M
                </text>
              )}
            </g>
          );
        })}
        <text x={60} y={212} className="fill-slate-500 dark:fill-slate-400 text-[10px] font-mono-num">
          Départ ({startingBankroll} €)
        </text>
        <text x={620} y={212} textAnchor="end" className="fill-slate-500 dark:fill-slate-400 text-[10px] font-mono-num">
          Pari #{data.length} ({last.bankroll.toFixed(2)} €)
        </text>
      </svg>
    </div>
  );
}

interface SimulatorViewProps {
  filters: RaceFiltersState;
  onFiltersChange: (next: RaceFiltersState) => void;
  onSyncPmu: () => Promise<void>;
  lastSyncedAt: string | null;
  isSyncingPmu: boolean;
  syncVersion: number;
  engineConfig?: EngineConfig;
  onEngineConfigUpdated?: (cfg: EngineConfig, nextSummary?: TrackRecordSummary | null) => void;
}

export function SimulatorView({
  filters,
  onFiltersChange,
  onSyncPmu,
  lastSyncedAt,
  isSyncingPmu,
  syncVersion,
  engineConfig,
  onEngineConfigUpdated,
}: SimulatorViewProps) {
  const [simData, setSimData] = useState<SimulationBetsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resettingWallet, setResettingWallet] = useState(false);
  const [confirmClearPending, setConfirmClearPending] = useState(false);
  const [clearingPending, setClearingPending] = useState(false);

  const [races, setRaces] = useState<RaceSummary[]>([]);
  const [todayAllRaces, setTodayAllRaces] = useState<RaceSummary[]>([]);
  const [raceFilter, setRaceFilter] = useState<'TODAY' | 'OPEN' | 'TICKETS' | 'HISTORY'>('TODAY');
  const [selectedRaceId, setSelectedRaceId] = useState<number | null>(null);
  const [pinnedRaceId, setPinnedRaceId] = useState<number | null>(null);
  const [raceDetail, setRaceDetail] = useState<RaceDetail | null>(null);
  const [recommendedRaceDetails, setRecommendedRaceDetails] = useState<RaceDetail[]>([]);

  const [betFormat, setBetFormat] = useState<BetFormat>('SIMPLE_GAGNANT');
  const [selectedNums, setSelectedNums] = useState<number[]>([]);
  const [stake, setStake] = useState<number>(10);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [recFeedback, setRecFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [placingRecRaceId, setPlacingRecRaceId] = useState<number | null>(null);
  const [placingAllRec, setPlacingAllRec] = useState(false);
  const [togglingAutoBet, setTogglingAutoBet] = useState(false);
  const [leadSecDraft, setLeadSecDraft] = useState<number>(() =>
    Math.max(60, Math.min(120, Math.round(engineConfig?.autoValidateLeadSeconds ?? 60))),
  );
  const [savingLeadSec, setSavingLeadSec] = useState(false);
  const leadSaveTimerRef = useRef<number | null>(null);
  const [raceScenarios, setRaceScenarios] = useState<MultiBetScenario[]>([]);
  const [loadingScenarios, setLoadingScenarios] = useState(false);
  const [placingScenarioId, setPlacingScenarioId] = useState<string | null>(null);
  const [scenariosExpanded, setScenariosExpanded] = useState(false);
  const [resettingLossLimit, setResettingLossLimit] = useState(false);
  const [ntfyPanelOpen, setNtfyPanelOpen] = useState(false);
  const [ntfyTopicDraft, setNtfyTopicDraft] = useState<string>(() => engineConfig?.notifyNtfyTopic ?? '');
  const [savingNtfy, setSavingNtfy] = useState(false);
  const [testingNtfy, setTestingNtfy] = useState(false);
  const [copiedNtfyTopic, setCopiedNtfyTopic] = useState(false);
  const scenariosSectionRef = useRef<HTMLDivElement | null>(null);

  const [sortKey, setSortKey] = useState<SortKey>('createdAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [runnerSortKey, setRunnerSortKey] = useState<RunnerSortKey>('numPmu');
  const [runnerSortDir, setRunnerSortDir] = useState<'asc' | 'desc'>('asc');
  const [expandedReasonKeys, setExpandedReasonKeys] = useState<Set<string>>(() => new Set());
  const toggleReasonKey = useCallback((key: string) => {
    setExpandedReasonKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [serverLastSyncedAt, setServerLastSyncedAt] = useState<string | null>(null);
  const prevSelectedRaceIdRef = useRef<number | null>(null);
  const betMutationSeqRef = useRef(0);
  const deletedBetIdsRef = useRef<Set<string>>(new Set());
  const clientProbTrackerRef = useRef<
    Map<string, { samples: number[]; prevMa: number; delta: number; pct: number }>
  >(new Map());

  const applyClientProbDelta = useCallback((d: RaceDetail): RaceDetail => {
    const tracker = clientProbTrackerRef.current;
    const rollingMean10000 = (arr: number[]) => {
      if (arr.length === 0) return 0;
      const recent = arr.slice(-10000);
      return recent.reduce((s, v) => s + v, 0) / recent.length;
    };
    const runners = d.runners.map((r) => {
      const key = `${d.raceId}:${r.numPmu}`;
      const prev = tracker.get(key);
      const hasSrvDelta = typeof r.winProbDelta === 'number' && typeof r.winProbChangePct === 'number';
      if (!prev) {
        const delta = hasSrvDelta ? r.winProbDelta! : 0;
        const pct = hasSrvDelta ? r.winProbChangePct! : 0;
        const prevWinProb = r.prevWinProb ?? r.winProb;
        tracker.set(key, { samples: [r.winProb], prevMa: prevWinProb, delta, pct });
        return { ...r, prevWinProb, winProbDelta: delta, winProbChangePct: pct };
      }
      const lastSample = prev.samples[prev.samples.length - 1] ?? r.winProb;
      if (Math.abs(r.winProb - lastSample) >= 0.0005) {
        const prevMaClient = rollingMean10000(prev.samples);
        const samples = [...prev.samples, r.winProb].slice(-10010);
        const clientDelta = Number((r.winProb - prevMaClient).toFixed(5));
        const clientPct =
          prevMaClient > 0.0001
            ? Number((((r.winProb - prevMaClient) / prevMaClient) * 100).toFixed(1))
            : 0;
        const delta = hasSrvDelta ? r.winProbDelta! : clientDelta;
        const pct = hasSrvDelta ? r.winProbChangePct! : clientPct;
        const prevWinProb = r.prevWinProb ?? Number(prevMaClient.toFixed(4));
        tracker.set(key, { samples, prevMa: prevWinProb, delta, pct });
        return { ...r, prevWinProb, winProbDelta: delta, winProbChangePct: pct };
      }
      const delta = hasSrvDelta ? r.winProbDelta! : prev.delta;
      const pct = hasSrvDelta ? r.winProbChangePct! : prev.pct;
      const prevWinProb = r.prevWinProb ?? Number(prev.prevMa.toFixed(4));
      tracker.set(key, { ...prev, prevMa: prevWinProb, delta, pct });
      return { ...r, prevWinProb, winProbDelta: delta, winProbChangePct: pct };
    });
    return { ...d, runners };
  }, []);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 5_000);
    return () => clearInterval(id);
  }, []);

  const hasActiveRaceFilters =
    filters.discipline !== 'ALL' ||
    filters.onlyWithTickets ||
    filters.onlySteamers ||
    filters.search.trim().length > 0;

  const loadAll = useCallback(
    async (scope: 'TODAY' | 'OPEN' | 'TICKETS' | 'HISTORY' = raceFilter) => {
      try {
        const onlyToday = scope !== 'HISTORY';
        const isAllTodayUnfiltered =
          onlyToday &&
          filters.discipline === 'ALL' &&
          !filters.search.trim() &&
          !filters.onlyWithTickets &&
          scope !== 'TICKETS' &&
          !filters.onlySteamers;

        const seqAtStart = betMutationSeqRef.current;
        const [simRes, allRes, recTodayRes, todayAllRes] = await Promise.all([
          fetchSimulationBets(),
          fetchRaces({
            page: 1,
            limit: 200,
            discipline: filters.discipline,
            search: filters.search,
            onlyWithTickets: filters.onlyWithTickets || scope === 'TICKETS',
            onlySteamers: filters.onlySteamers,
            onlyToday,
          }),
          fetchRaces({
            page: 1,
            limit: 200,
            discipline: filters.discipline,
            search: filters.search,
            onlyWithTickets: true,
            onlySteamers: filters.onlySteamers,
            onlyToday: true,
          }),
          isAllTodayUnfiltered
            ? Promise.resolve(null)
            : fetchRaces({
                page: 1,
                limit: 200,
                onlyToday: true,
              }),
        ]);

        if (seqAtStart === betMutationSeqRef.current) {
          let effectiveSimRes = simRes;
          const serverResetMs = effectiveSimRes.lastResetAt ? Date.parse(effectiveSimRes.lastResetAt) : 0;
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

          const validServerBets =
            resetMs > 0
              ? effectiveSimRes.bets.filter((b) => b.createdAt && Date.parse(b.createdAt) > resetMs)
              : effectiveSimRes.bets;
          const serverHasPreResetBets = validServerBets.length !== effectiveSimRes.bets.length;
          const serverNeedsResetTimestamp =
            resetMs > (Number.isFinite(serverResetMs) ? serverResetMs : 0);

          const localBets = loadLocalSimulationBets().filter(
            (b) => !deletedBetIdsRef.current.has(b.id),
          );
          const eligibleLocal =
            resetMs > 0
              ? localBets.filter((b) => b.createdAt && Date.parse(b.createdAt) > resetMs)
              : localBets;
          const serverIds = new Set(validServerBets.map((b) => b.id));
          const serverSigs = new Set(
            validServerBets.map((b) => {
              const rk = typeof b.raceKey === 'string' ? b.raceKey.trim().toUpperCase() : '';
              return `${rk || b.raceId}|${betSignature(b.betFormat, b.selection)}`;
            }),
          );
          const hasMissingLocal = eligibleLocal.some((b) => {
            if (serverIds.has(b.id)) return false;
            const rk = typeof b.raceKey === 'string' ? b.raceKey.trim().toUpperCase() : '';
            return !serverSigs.has(`${rk || b.raceId}|${betSignature(b.betFormat, b.selection)}`);
          });
          if (hasMissingLocal || serverHasPreResetBets || serverNeedsResetTimestamp) {
            const restored = await restoreSimulationBets(eligibleLocal, effectiveResetIso).catch(() => null);
            if (restored && seqAtStart === betMutationSeqRef.current) {
              effectiveSimRes = restored;
            }
          }
          if (seqAtStart === betMutationSeqRef.current) {
            saveLocalSimulationBets(
              effectiveSimRes.bets,
              effectiveSimRes.lastResetAt ?? effectiveResetIso,
            );
            setSimData(effectiveSimRes);
          }
        }

        const chronoSortedItems =
          scope === 'HISTORY'
            ? [...allRes.items].sort((a, b) => (Date.parse(b.startTime) || 0) - (Date.parse(a.startTime) || 0))
            : [...allRes.items].sort(compareUpcomingFirst);

        const todayPool = todayAllRes ? todayAllRes.items : allRes.items;
        setRaces(chronoSortedItems);
        setTodayAllRaces(todayPool);
        if (allRes.lastSyncedAt) setServerLastSyncedAt(allRes.lastSyncedAt);
        if (chronoSortedItems.length > 0 || (scope !== 'HISTORY' && todayPool.length > 0)) {
          const now = Date.now();
          setSelectedRaceId((prev) => {
            if (prev && (chronoSortedItems.some((r) => r.raceId === prev) || (scope !== 'HISTORY' && todayPool.some((r) => r.raceId === prev)))) {
              return prev;
            }
            const source = chronoSortedItems.length > 0 ? chronoSortedItems : todayPool;
            const bettableWithTicket = source.find(
              (r) => r.recommendedTicketsCount > 0 && getRaceBettingStatus(r, now).allowed,
            );
            const firstBettable = source.find((r) => getRaceBettingStatus(r, now).allowed);
            const openWithTicket = source.find((r) => !r.isFinished && r.recommendedTicketsCount > 0);
            const firstOpen = source.find((r) => !r.isFinished);
            const anyWithTicket = source.find((r) => r.recommendedTicketsCount > 0);
            return (bettableWithTicket || firstBettable || openWithTicket || firstOpen || anyWithTicket || source[0]).raceId;
          });
        } else {
          setSelectedRaceId(null);
          setRaceDetail(null);
        }

        const now = Date.now();
        const openRecommendedItems = recTodayRes.items.filter((r) => {
          if (r.isFinished) return false;
          const startMs = Date.parse(r.startTime);
          return !Number.isFinite(startMs) || startMs > now;
        });
        const details = await Promise.all(
          openRecommendedItems.map((r) => fetchRaceDetail(r.raceId, false).catch(() => null)),
        );
        const nowAfter = Date.now();
        setRecommendedRaceDetails(
          details.filter((d): d is RaceDetail => {
            if (d === null || d.isFinished) return false;
            const startMs = Date.parse(d.startTime);
            return !Number.isFinite(startMs) || startMs > nowAfter;
          }),
        );
      } catch {
        // ignore initial error
      } finally {
        setLoading(false);
      }
    },
    [raceFilter, filters.discipline, filters.search, filters.onlyWithTickets, filters.onlySteamers],
  );

  const handleManualSync = async () => {
    setRefreshing(true);
    try {
      await onSyncPmu();
      await loadAll(raceFilter);
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void loadAll(raceFilter);
  }, [loadAll, raceFilter, syncVersion]);

  useEffect(() => {
    if (!selectedRaceId) {
      prevSelectedRaceIdRef.current = null;
      setRaceDetail(null);
      setRaceScenarios([]);
      setLoadingScenarios(false);
      return;
    }
    let active = true;
    const isDifferentRace = prevSelectedRaceIdRef.current !== selectedRaceId;
    prevSelectedRaceIdRef.current = selectedRaceId;
    if (isDifferentRace) {
      setSelectedNums([]);
      setFeedback(null);
      setRaceScenarios([]);
    }
    setLoadingScenarios(true);
    fetchRaceDetail(selectedRaceId, true)
      .then((d) => {
        if (!active) return;
        setRaceDetail(applyClientProbDelta(d));
      })
      .catch(() => {
        if (active && isDifferentRace) setRaceDetail(null);
      });
    fetchMultiScenarios({ raceId: selectedRaceId })
      .then((res) => {
        if (active) setRaceScenarios(res.bundle?.scenarios ?? []);
      })
      .catch(() => {
        if (active) setRaceScenarios([]);
      })
      .finally(() => {
        if (active) setLoadingScenarios(false);
      });
    return () => {
      active = false;
    };
  }, [selectedRaceId, syncVersion, applyClientProbDelta]);

  useEffect(() => {
    const id = setInterval(() => {
      void (async () => {
        if (selectedRaceId) {
          await fetchRaceDetail(selectedRaceId, true)
            .then((d) =>
              setRaceDetail((prev) =>
                prev && prev.raceId !== selectedRaceId ? prev : applyClientProbDelta(d),
              ),
            )
            .catch(() => null);
        }
        await loadAll(raceFilter);
      })();
    }, 15_000);
    return () => clearInterval(id);
  }, [loadAll, raceFilter, selectedRaceId, applyClientProbDelta]);

  const effectiveLastSyncedAt =
    serverLastSyncedAt && (!lastSyncedAt || serverLastSyncedAt > lastSyncedAt)
      ? serverLastSyncedAt
      : lastSyncedAt;

  const filteredRaces = useMemo(() => {
    const base =
      raceFilter === 'OPEN'
        ? races.filter((r) => !r.isFinished)
        : raceFilter === 'TICKETS'
          ? races.filter((r) => r.recommendedTicketsCount > 0)
          : races;
    const withPinned = [...base];
    if (pinnedRaceId && raceFilter !== 'HISTORY' && !withPinned.some((r) => r.raceId === pinnedRaceId)) {
      const pinned = todayAllRaces.find((r) => r.raceId === pinnedRaceId);
      if (pinned) withPinned.push(pinned);
    }
    if (raceFilter === 'HISTORY') {
      return withPinned.sort((a, b) => (Date.parse(b.startTime) || 0) - (Date.parse(a.startTime) || 0));
    }
    return withPinned.sort(compareUpcomingFirst);
  }, [races, todayAllRaces, pinnedRaceId, raceFilter]);

  useEffect(() => {
    if (filteredRaces.length === 0) {
      setSelectedRaceId(null);
      setRaceDetail(null);
      return;
    }
    if (!selectedRaceId || !filteredRaces.some((r) => r.raceId === selectedRaceId)) {
      setSelectedRaceId(filteredRaces[0].raceId);
    }
  }, [filteredRaces, selectedRaceId]);

  const effectiveRunnersCount = raceDetail
    ? Math.min(raceDetail.runnersCount || raceDetail.runners.length, raceDetail.runners.length)
    : 0;
  const isEventRace = Boolean(raceDetail?.isEventRace);

  const formatStatuses = useMemo(
    () =>
      ALL_PMU_FORMATS.map((fmt) => {
        const meta = PMU_RULES[fmt];
        const eligible = !raceDetail || isPmuFormatEligible(fmt, effectiveRunnersCount, isEventRace);
        const displayLabel = raceDetail ? getDisplayFormatLabel(fmt, effectiveRunnersCount) : meta.label;
        return { meta, eligible, displayLabel };
      }),
    [raceDetail, effectiveRunnersCount, isEventRace],
  );

  useEffect(() => {
    if (!raceDetail) return;
    const currentStatus = formatStatuses.find((f) => f.meta.format === betFormat);
    if (currentStatus && !currentStatus.eligible) {
      const firstEligible = formatStatuses.find((f) => f.eligible);
      if (firstEligible) {
        setBetFormat(firstEligible.meta.format);
        setSelectedNums([]);
        const minS = getMinAllowedStake(firstEligible.meta.format, firstEligible.meta.minCount);
        setStake((prev) => Math.max(minS, prev || minS));
      }
    }
  }, [raceDetail, formatStatuses, betFormat]);

  const activeRule = PMU_RULES[betFormat];
  const formatEligible = raceDetail ? isPmuFormatEligible(betFormat, effectiveRunnersCount, isEventRace) : false;
  const maxSelCount = raceDetail ? getMaxSelectionCount(betFormat, effectiveRunnersCount) : activeRule.maxCount;
  const placeCount = getSimplePlaceCount(effectiveRunnersCount);

  const runnerPredMap = useMemo(() => {
    const map = new Map<
      number,
      {
        winProb: number;
        prevWinProb: number;
        winProbDelta: number;
        winProbChangePct: number;
        placeProb: number;
        winEv: number;
        currentOdds: number;
      }
    >();
    for (const r of raceDetail?.runners || []) {
      map.set(r.numPmu, {
        winProb: r.winProb,
        prevWinProb: r.prevWinProb ?? r.winProb,
        winProbDelta: r.winProbDelta ?? 0,
        winProbChangePct: r.winProbChangePct ?? 0,
        placeProb: r.placeProb,
        winEv: r.winEv,
        currentOdds: r.currentOdds,
      });
    }
    return map;
  }, [raceDetail]);

  const placedSignaturesByRace = useMemo(() => {
    const byId = new Map<number, Set<string>>();
    const byKey = new Map<string, Set<string>>();
    for (const b of simData?.bets || []) {
      const sig = betSignature(b.betFormat, b.selection);
      const idSet = byId.get(b.raceId) || new Set<string>();
      idSet.add(sig);
      byId.set(b.raceId, idSet);
      const rk = typeof b.raceKey === 'string' ? b.raceKey.trim().toUpperCase() : '';
      if (rk) {
        const keySet = byKey.get(rk) || new Set<string>();
        keySet.add(sig);
        byKey.set(rk, keySet);
      }
    }
    return { byId, byKey };
  }, [simData?.bets]);

  const raceBettingStatus = useMemo(
    () =>
      raceDetail
        ? getRaceBettingStatus(raceDetail, nowMs)
        : {
            allowed: false,
            warning: false,
            reason: 'Sélectionnez une course.',
            warningMessage: undefined,
            minutesRemaining: null,
          },
    [raceDetail, nowMs],
  );

  const recommendedRows = useMemo(() => {
    const rows: Array<{
      race: RaceDetail;
      bets: Array<{
        format: BetFormat;
        label: string;
        selection: number[];
        stake: number;
        ev: number;
        estOdds: number;
        modelProb: number;
        reason: string;
        alreadyPlaced: boolean;
      }>;
      remainingStake: number;
      remainingCount: number;
      bettingAllowed: boolean;
      bettingReason?: string;
      bettingWarning: boolean;
      bettingWarningMessage?: string;
    }> = [];

    for (const d of recommendedRaceDetails) {
      if (d.isFinished) continue;
      const startMs = Date.parse(d.startTime);
      if (Number.isFinite(startMs) && startMs <= nowMs) continue;
      const status = getRaceBettingStatus(d, nowMs);
      if (!status.allowed) continue;

      const eff = Math.min(d.runnersCount || d.runners.length, d.runners.length);
      const runnerNums = d.runners.map((r) => r.numPmu);
      const validTickets = d.tickets.filter(
        (t) =>
          validatePmuBet({
            format: t.format,
            runnersCount: eff,
            isEventRace: Boolean(d.isEventRace),
            runnerNumbers: runnerNums,
            selection: t.selection,
            stake: t.recommendedStake,
          }).valid,
      );
      if (validTickets.length === 0) continue;
      const rk = typeof d.raceKey === 'string' ? d.raceKey.trim().toUpperCase() : '';
      const placedSetByKey = rk ? placedSignaturesByRace.byKey.get(rk) : undefined;
      const placedSetById = placedSignaturesByRace.byId.get(d.raceId);
      const bets = validTickets.map((t) => {
        const sig = betSignature(t.format, t.selection);
        return {
          format: t.format,
          label: getDisplayFormatLabel(t.format, eff),
          selection: t.selection,
          stake: t.recommendedStake,
          ev: t.ev,
          estOdds: t.estOdds,
          modelProb: t.modelProb,
          reason: buildRecommendationReason(t, d),
          alreadyPlaced: Boolean(placedSetByKey?.has(sig) || placedSetById?.has(sig)),
        };
      });
      const remaining = bets.filter((b) => !b.alreadyPlaced);
      rows.push({
        race: d,
        bets,
        remainingStake: Number(remaining.reduce((s, b) => s + b.stake, 0).toFixed(2)),
        remainingCount: remaining.length,
        bettingAllowed: status.allowed,
        bettingReason: status.reason,
        bettingWarning: status.warning,
        bettingWarningMessage: status.warningMessage,
      });
    }
    rows.sort((a, b) => compareUpcomingFirst(a.race, b.race));
    return rows;
  }, [recommendedRaceDetails, placedSignaturesByRace, nowMs]);

  const selectedRaceRecRow = useMemo(
    () => recommendedRows.find((r) => r.race.raceId === raceDetail?.raceId) || null,
    [recommendedRows, raceDetail?.raceId],
  );

  const recTotals = useMemo(() => {
    let remainingCount = 0;
    let remainingStake = 0;
    let minStake = Infinity;
    for (const row of recommendedRows) {
      if (!row.bettingAllowed) continue;
      remainingCount += row.remainingCount;
      remainingStake += row.remainingStake;
      for (const b of row.bets) {
        if (!b.alreadyPlaced && b.stake < minStake) minStake = b.stake;
      }
    }
    return {
      remainingCount,
      remainingStake: Number(remainingStake.toFixed(2)),
      minStake: Number.isFinite(minStake) ? minStake : 0,
    };
  }, [recommendedRows]);

  const nextThreeRaces = useMemo(() => {
    return todayAllRaces
      .filter((r) => !r.isFinished && Date.parse(r.startTime) > nowMs)
      .sort(compareUpcomingFirst)
      .slice(0, 3);
  }, [todayAllRaces, nowMs]);

  const pendingBetsCount = useMemo(
    () => (simData?.bets || []).filter((b) => b.status === 'PENDING').length,
    [simData?.bets],
  );

  const combinationsCount = useMemo(
    () => computePmuCombinations(betFormat, selectedNums.length),
    [betFormat, selectedNums.length],
  );
  const fullTariffEur = useMemo(
    () => Number((combinationsCount * activeRule.baseStakeEuro).toFixed(2)),
    [combinationsCount, activeRule.baseStakeEuro],
  );
  const minAllowedStake = useMemo(
    () => getMinAllowedStake(betFormat, selectedNums.length),
    [betFormat, selectedNums.length],
  );
  const unitStakeEur = useMemo(
    () => (combinationsCount > 0 ? stake / combinationsCount : stake),
    [stake, combinationsCount],
  );

  const pmuValidation = useMemo(() => {
    if (!raceDetail) return { valid: false, reason: 'Sélectionnez une course.' };
    return validatePmuBet({
      format: betFormat,
      runnersCount: effectiveRunnersCount,
      isEventRace,
      runnerNumbers: raceDetail.runners.map((r) => r.numPmu),
      selection: selectedNums,
      stake,
    });
  }, [raceDetail, betFormat, effectiveRunnersCount, isEventRace, selectedNums, stake]);

  const ticketMetricsPreview = useMemo(() => {
    if (!raceDetail || !formatEligible || selectedNums.length < activeRule.minCount || selectedNums.length > maxSelCount) {
      return null;
    }
    const matched = raceDetail.tickets.find(
      (t) =>
        t.format === betFormat &&
        t.selection.length === selectedNums.length &&
        (activeRule.ordered
          ? t.selection.every((n, i) => n === selectedNums[i])
          : t.selection.every((n) => selectedNums.includes(n))),
    );
    if (matched) {
      return {
        estOdds: matched.estOdds,
        modelProb: matched.modelProb,
        ev: matched.ev,
      };
    }
    return estimateSelectionMetrics(raceDetail.runners, betFormat, selectedNums);
  }, [raceDetail, formatEligible, selectedNums, activeRule.minCount, activeRule.ordered, maxSelCount, betFormat]);

  const estOddsPreview = ticketMetricsPreview?.estOdds ?? null;

  const toggleRunnerNum = (numPmu: number) => {
    if (!raceDetail || !formatEligible) return;
    setFeedback(null);
    setSelectedNums((prev) => {
      if (prev.includes(numPmu)) return prev.filter((n) => n !== numPmu);
      if (maxSelCount === 1) return [numPmu];
      if (prev.length < maxSelCount) return [...prev, numPmu];
      return [...prev.slice(1), numPmu];
    });
  };

  const handleLoadTurfProbTicket = () => {
    if (!raceDetail) return;
    setFeedback(null);
    const matchingTicket = raceDetail.tickets.find(
      (t) =>
        t.format === betFormat &&
        validatePmuBet({
          format: t.format,
          runnersCount: effectiveRunnersCount,
          isEventRace,
          runnerNumbers: raceDetail.runners.map((r) => r.numPmu),
          selection: t.selection,
          stake: t.recommendedStake,
        }).valid,
    );
    if (matchingTicket) {
      setSelectedNums(matchingTicket.selection);
      setStake(matchingTicket.recommendedStake);
      return;
    }

    // Otherwise fill top calibrated horses for the active PMU format respecting strict PMU counts
    const sorted = [...raceDetail.runners].sort((a, b) => b.winProb - a.winProb).map((r) => r.numPmu);
    const targetCount = activeRule.minCount;
    if (sorted.length >= targetCount) {
      const sel = sorted.slice(0, targetCount);
      setSelectedNums(sel);
      setStake(Math.max(getMinAllowedStake(betFormat, sel.length), 5));
    }
  };

  const handlePlaceRecommendedRace = async (raceId: number, raceLabel: string) => {
    setRecFeedback(null);
    setPlacingRecRaceId(raceId);
    betMutationSeqRef.current++;
    try {
      const res = await placeRecommendedBetsForRace(raceId);
      if (res.bets && res.bets.length > 0) {
        appendLocalSimulationBets(res.bets);
      }
      if (res.placedCount > 0) {
        setRecFeedback({
          type: 'ok',
          text: `${raceLabel} : ${res.placedCount} pari${res.placedCount > 1 ? 's' : ''} recommandé${res.placedCount > 1 ? 's' : ''} validé${res.placedCount > 1 ? 's' : ''} (${res.totalStakePlaced.toFixed(0)} € engagés).`,
        });
      } else {
        setRecFeedback({
          type: 'ok',
          text: `${raceLabel} : les paris recommandés étaient déjà validés.`,
        });
      }
      await loadAll();
    } catch (err) {
      setRecFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Impossible de valider les paris recommandés.',
      });
    } finally {
      setPlacingRecRaceId(null);
    }
  };

  const handlePlaceAllRecommended = async () => {
    setRecFeedback(null);
    setPlacingAllRec(true);
    betMutationSeqRef.current++;
    try {
      const res = await placeAllRecommendedBets({
        discipline: filters.discipline,
        search: filters.search,
        onlyWithTickets: filters.onlyWithTickets,
        onlySteamers: filters.onlySteamers,
        onlyToday: true,
      });
      if (res.bets && res.bets.length > 0) {
        appendLocalSimulationBets(res.bets);
      }
      if (res.placedCount > 0) {
        const skippedNote =
          res.skippedForBalanceCount > 0
            ? ` (${res.skippedForBalanceCount} ignoré(s) faute de solde disponible sur 200 €)`
            : '';
        setRecFeedback({
          type: 'ok',
          text: `${res.placedCount} pari${res.placedCount > 1 ? 's' : ''} recommandé${res.placedCount > 1 ? 's' : ''} validé${res.placedCount > 1 ? 's' : ''} d’un coup (${res.totalStakePlaced.toFixed(2)} € engagés)${skippedNote}.`,
        });
      } else if ((res.skippedTooCloseCount || 0) > 0) {
        setRecFeedback({
          type: 'err',
          text: 'Les courses restantes ont déjà atteint l’heure de départ ou sont terminées (mises fermées).',
        });
      } else {
        setRecFeedback({
          type: 'ok',
          text: 'Tous les paris recommandés disponibles étaient déjà validés.',
        });
      }
      await loadAll();
    } catch (err) {
      setRecFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Impossible de valider tous les paris disponibles.',
      });
    } finally {
      setPlacingAllRec(false);
    }
  };

  const handleSimulateRaceScenario = async (sc: MultiBetScenario) => {
    setFeedback(null);
    setPlacingScenarioId(sc.id);
    betMutationSeqRef.current++;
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
      setFeedback(
        `Scénario "${sc.title}" validé : ${res.placedCount} ticket${res.placedCount > 1 ? 's' : ''} (${res.totalStakePlaced.toFixed(2)} € engagés sur le portefeuille 200 €).`,
      );
      await loadAll();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Impossible de simuler ce scénario multi-paris.');
    } finally {
      setPlacingScenarioId(null);
    }
  };

  const handlePlaceBet = async (e: FormEvent) => {
    e.preventDefault();
    if (!raceDetail || !pmuValidation.valid) return;
    if (!raceBettingStatus.allowed) {
      setFeedback(raceBettingStatus.reason || 'Mises fermées : le départ de la course est atteint.');
      return;
    }
    const sig = betSignature(betFormat, selectedNums);
    const rk = typeof raceDetail.raceKey === 'string' ? raceDetail.raceKey.trim().toUpperCase() : '';
    const alreadyPlaced = Boolean(
      (rk && placedSignaturesByRace.byKey.get(rk)?.has(sig)) ||
        placedSignaturesByRace.byId.get(raceDetail.raceId)?.has(sig),
    );
    if (alreadyPlaced) {
      setFeedback('Ce pari existe déjà sur cette course (doublon interdit, même si la mise ou la cote change).');
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    betMutationSeqRef.current++;
    try {
      const bet = await placeSimulationBet({
        raceId: raceDetail.raceId,
        betFormat,
        selection: selectedNums,
        stake,
      });
      appendLocalSimulationBet(bet);
      setSelectedNums([]);
      setFeedback(
        `Pari fictif enregistré (${PMU_RULES[bet.betFormat]?.label ?? bet.betFormat}) · ${bet.selectionLabel} · Statut ${bet.status === 'PENDING' ? 'En attente' : bet.status === 'WON' ? `Gagnant (+${bet.netProfit.toFixed(2)} €)` : `Perdant (${bet.netProfit.toFixed(2)} €)`}.`,
      );
      await loadAll();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Impossible de valider ce pari.');
    } finally {
      setSubmitting(false);
    }
  };

  const autoBetEnabled = simData?.autoBetting?.enabled ?? (engineConfig?.autoValidatePreStart !== false);
  const autoBetLeadSec = Math.max(
    60,
    Math.min(120, Math.round(simData?.autoBetting?.leadSeconds ?? engineConfig?.autoValidateLeadSeconds ?? 60)),
  );
  const autoPlacedTodayCount = simData?.autoBetting?.autoPlacedTodayCount ?? 0;

  useEffect(() => {
    setLeadSecDraft(autoBetLeadSec);
  }, [autoBetLeadSec]);

  useEffect(() => {
    return () => {
      if (leadSaveTimerRef.current !== null) {
        window.clearTimeout(leadSaveTimerRef.current);
      }
    };
  }, []);

  const persistLeadSeconds = useCallback(
    async (nextSeconds: number) => {
      if (!engineConfig) return;
      const clamped = Math.max(60, Math.min(120, Math.round(nextSeconds)));
      setSavingLeadSec(true);
      try {
        const res = await saveEngineConfig({
          ...engineConfig,
          autoValidateLeadSeconds: clamped,
        });
        onEngineConfigUpdated?.(res.config, res.summary ?? null);
        await loadAll();
      } catch (err) {
        setRecFeedback({
          type: 'err',
          text: err instanceof Error ? err.message : 'Impossible d’enregistrer le délai avant départ.',
        });
      } finally {
        setSavingLeadSec(false);
      }
    },
    [engineConfig, loadAll, onEngineConfigUpdated],
  );

  const handleLeadSecondsChange = (nextSeconds: number) => {
    const clamped = Math.max(60, Math.min(120, Math.round(nextSeconds)));
    setLeadSecDraft(clamped);
    if (leadSaveTimerRef.current !== null) {
      window.clearTimeout(leadSaveTimerRef.current);
    }
    leadSaveTimerRef.current = window.setTimeout(() => {
      leadSaveTimerRef.current = null;
      void persistLeadSeconds(clamped);
    }, 250);
  };

  const notifyNtfyEnabled =
    engineConfig?.notifyNtfyEnabled ?? simData?.autoBetting?.notifyNtfyEnabled ?? false;
  const persistedNtfyTopic =
    engineConfig?.notifyNtfyTopic ?? simData?.autoBetting?.notifyNtfyTopic ?? '';

  useEffect(() => {
    if (persistedNtfyTopic && !ntfyTopicDraft) {
      setNtfyTopicDraft(persistedNtfyTopic);
    }
  }, [persistedNtfyTopic, ntfyTopicDraft]);

  const generatePrivateNtfyTopic = () => {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `probqg-pmu-${hex}`;
  };

  const handleSaveNtfy = async (nextEnabled: boolean, rawTopic: string) => {
    if (!engineConfig) return;
    const cleanTopic = rawTopic.trim();
    if (nextEnabled && !/^[a-zA-Z0-9_-]{6,64}$/.test(cleanTopic)) {
      setRecFeedback({
        type: 'err',
        text: 'Le nom de canal ntfy doit contenir entre 6 et 64 caractères (lettres, chiffres, - ou _). Cliquez sur « Générer un canal » pour en créer un automatiquement.',
      });
      return;
    }
    setSavingNtfy(true);
    setRecFeedback(null);
    try {
      const res = await saveEngineConfig({
        ...engineConfig,
        notifyNtfyEnabled: nextEnabled,
        notifyNtfyTopic: cleanTopic,
      });
      onEngineConfigUpdated?.(res.config, res.summary ?? null);
      setNtfyTopicDraft(res.config.notifyNtfyTopic ?? cleanTopic);
      await loadAll();
      const leadLbl = formatLeadLabel(res.config.autoValidateLeadSeconds ?? leadSecDraft);
      setRecFeedback({
        type: 'ok',
        text: nextEnabled
          ? `Notification mobile activée (${leadLbl} avant départ) sur le canal « ${res.config.notifyNtfyTopic || cleanTopic} ».`
          : 'Notifications mobiles avant départ désactivées.',
      });
    } catch (err) {
      setRecFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Impossible d’enregistrer la configuration de notification.',
      });
    } finally {
      setSavingNtfy(false);
    }
  };

  const handleToggleNtfy = async (checked: boolean) => {
    let topicToUse = ntfyTopicDraft.trim();
    if (checked && !topicToUse) {
      topicToUse = generatePrivateNtfyTopic();
      setNtfyTopicDraft(topicToUse);
      setNtfyPanelOpen(true);
    }
    await handleSaveNtfy(checked, topicToUse);
  };

  const handleTestNtfy = async () => {
    let topicToTest = ntfyTopicDraft.trim();
    if (!topicToTest) {
      topicToTest = generatePrivateNtfyTopic();
      setNtfyTopicDraft(topicToTest);
    }
    if (!/^[a-zA-Z0-9_-]{6,64}$/.test(topicToTest)) {
      setRecFeedback({
        type: 'err',
        text: 'Nom de canal ntfy invalide (6 à 64 caractères : lettres, chiffres, - ou _).',
      });
      return;
    }
    setTestingNtfy(true);
    setRecFeedback(null);
    try {
      if (engineConfig && topicToTest !== persistedNtfyTopic) {
        const saved = await saveEngineConfig({
          ...engineConfig,
          notifyNtfyEnabled: notifyNtfyEnabled,
          notifyNtfyTopic: topicToTest,
        });
        onEngineConfigUpdated?.(saved.config, saved.summary ?? null);
      }
      const res = await sendTestPhoneNotification(topicToTest);
      setRecFeedback({
        type: 'ok',
        text: `Notification test envoyée sur votre canal « ${res.topic} ». Si l’app ntfy est abonnée à ce canal sur votre téléphone, vous venez de la recevoir.`,
      });
      await loadAll();
    } catch (err) {
      setRecFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Échec de l’envoi de la notification test.',
      });
    } finally {
      setTestingNtfy(false);
    }
  };

  const handleToggleAutoValidate = async (enabled: boolean) => {
    if (!engineConfig) return;
    setTogglingAutoBet(true);
    setRecFeedback(null);
    try {
      const res = await saveEngineConfig({
        ...engineConfig,
        autoValidatePreStart: enabled,
        autoValidateLeadSeconds: leadSecDraft,
      });
      onEngineConfigUpdated?.(res.config, res.summary ?? null);
      await loadAll();
      const effSec = res.config.autoValidateLeadSeconds ?? leadSecDraft;
      setRecFeedback({
        type: 'ok',
        text: enabled
          ? `Validation automatique activée : les paris recommandés sont validés côté serveur à ${effSec} s du départ (bloqués en dessous), même si la page est fermée.`
          : 'Validation automatique avant départ désactivée (validation manuelle uniquement).',
      });
    } catch (err) {
      setRecFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Impossible de modifier le mode de validation automatique.',
      });
    } finally {
      setTogglingAutoBet(false);
    }
  };

  const handleDeleteBet = async (id: string) => {
    betMutationSeqRef.current++;
    deletedBetIdsRef.current.add(id);
    const remaining = (simData?.bets || []).filter((b) => b.id !== id);
    if (remaining.length === 0) clearLocalSimulationBets();
    else saveLocalSimulationBets(remaining);
    await deleteSimulationBet(id);
    await loadAll();
  };

  const handleClearPendingBets = async () => {
    setClearingPending(true);
    betMutationSeqRef.current++;
    try {
      for (const b of simData?.bets || []) {
        if (b.status === 'PENDING') deletedBetIdsRef.current.add(b.id);
      }
      const remaining = (simData?.bets || []).filter((b) => b.status !== 'PENDING');
      if (remaining.length === 0) clearLocalSimulationBets();
      else saveLocalSimulationBets(remaining);
      await clearPendingSimulationBets();
      setConfirmClearPending(false);
      await loadAll();
    } finally {
      setClearingPending(false);
    }
  };

  const handleResetWallet = async () => {
    setResettingWallet(true);
    betMutationSeqRef.current++;
    for (const b of simData?.bets || []) {
      deletedBetIdsRef.current.add(b.id);
    }
    const resetAt = new Date().toISOString();
    clearLocalSimulationBets(resetAt);
    try {
      const resetPayload = await resetSimulationPortfolio(resetAt);
      setSimData(resetPayload);
      setConfirmReset(false);
      setConfirmClearPending(false);
      setFeedback(null);
      setRecFeedback({
        type: 'ok',
        text: 'Portefeuille réinitialisé à 200,0 € (historique effacé).',
      });
      await loadAll();
    } catch (err) {
      setRecFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Impossible de réinitialiser le portefeuille.',
      });
    } finally {
      setResettingWallet(false);
    }
  };

  const handleResetLossLimit = async () => {
    setResettingLossLimit(true);
    setRecFeedback(null);
    try {
      const updated = await resetSimulationLossLimit();
      setSimData(updated);
      setRecFeedback({
        type: 'ok',
        text: `Seuil de perte réinitialisé sur le portefeuille actuel (${updated.wallet.currentBankroll.toFixed(2)} €). Les mises automatiques sont de nouveau autorisées.`,
      });
    } catch (err) {
      setRecFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Impossible de réinitialiser le seuil de perte.',
      });
    } finally {
      setResettingLossLimit(false);
    }
  };

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(
        ['createdAt', 'raceStartTime', 'modelProb', 'evExpected', 'oddsAtBet', 'stake', 'payoutReturn', 'netProfit'].includes(key)
          ? 'desc'
          : 'asc',
      );
    }
  };

  const sortedBets = useMemo(() => {
    if (!simData) return [];
    const copy = [...simData.bets];
    const mult = sortDir === 'asc' ? 1 : -1;
    const valOf = (b: SimulationBet): number | string => {
      switch (sortKey) {
        case 'createdAt':
          return new Date(b.createdAt).getTime();
        case 'raceKey':
          return `${b.raceKey} ${b.hippodrome}`;
        case 'raceStartTime':
          return new Date(b.raceStartTime || b.createdAt).getTime();
        case 'betFormat':
          return PMU_RULES[b.betFormat]?.label ?? b.betFormat;
        case 'selectionLabel':
          return b.selectionLabel;
        case 'modelProb':
          return typeof b.modelProb === 'number' && Number.isFinite(b.modelProb) ? b.modelProb : -1;
        case 'evExpected':
          return typeof b.evExpected === 'number' && Number.isFinite(b.evExpected) ? b.evExpected : -999;
        case 'oddsAtBet':
          return b.oddsAtBet;
        case 'stake':
          return b.stake;
        case 'payoutReturn':
          return b.status === 'PENDING' ? -1 : b.payoutReturn;
        case 'netProfit':
          return b.status === 'PENDING' ? -999999 : b.netProfit;
        case 'status':
          return b.status === 'WON' ? 2 : b.status === 'PENDING' ? 1 : 0;
      }
    };
    copy.sort((a, b) => {
      const va = valOf(a);
      const vb = valOf(b);
      if (typeof va === 'number' && typeof vb === 'number') {
        if (va !== vb) return (va - vb) * mult;
      } else {
        const cmp = String(va).localeCompare(String(vb), 'fr');
        if (cmp !== 0) return cmp * mult;
      }
      return b.id.localeCompare(a.id);
    });
    return copy;
  }, [simData, sortKey, sortDir]);

  const SortIcon = ({ col }: { col: SortKey }) =>
    sortKey === col ? (
      sortDir === 'asc' ? (
        <ArrowUp className="w-3 h-3 text-emerald-700 dark:text-emerald-400 shrink-0" />
      ) : (
        <ArrowDown className="w-3 h-3 text-emerald-700 dark:text-emerald-400 shrink-0" />
      )
    ) : (
      <ArrowUpDown className="w-3 h-3 text-slate-400 shrink-0" />
    );

  const toggleRunnerSort = (key: RunnerSortKey) => {
    if (runnerSortKey === key) {
      setRunnerSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setRunnerSortKey(key);
      setRunnerSortDir(
        ['selection', 'winProb', 'winProbChangePct', 'winEv'].includes(key) ? 'desc' : 'asc',
      );
    }
  };

  const sortedRunners = useMemo(() => {
    if (!raceDetail) return [];
    const copy = [...raceDetail.runners];
    const mult = runnerSortDir === 'asc' ? 1 : -1;
    copy.sort((a, b) => {
      const pa = runnerPredMap.get(a.numPmu);
      const pb = runnerPredMap.get(b.numPmu);
      let va: number | string = a.numPmu;
      let vb: number | string = b.numPmu;
      switch (runnerSortKey) {
        case 'selection': {
          const sa = selectedNums.indexOf(a.numPmu);
          const sb = selectedNums.indexOf(b.numPmu);
          va = sa !== -1 ? 1000 - sa : 0;
          vb = sb !== -1 ? 1000 - sb : 0;
          break;
        }
        case 'numPmu':
          va = a.numPmu;
          vb = b.numPmu;
          break;
        case 'horseName':
          va = a.horseName;
          vb = b.horseName;
          break;
        case 'jockeyDriver':
          va = a.jockeyDriver;
          vb = b.jockeyDriver;
          break;
        case 'winProb':
          va = pa?.winProb ?? a.winProb;
          vb = pb?.winProb ?? b.winProb;
          break;
        case 'winProbChangePct':
          va = pa?.winProbChangePct ?? a.winProbChangePct ?? 0;
          vb = pb?.winProbChangePct ?? b.winProbChangePct ?? 0;
          break;
        case 'currentOdds':
          va = pa?.currentOdds ?? a.currentOdds;
          vb = pb?.currentOdds ?? b.currentOdds;
          break;
        case 'winEv':
          va = pa?.winEv ?? a.winEv;
          vb = pb?.winEv ?? b.winEv;
          break;
      }
      if (typeof va === 'number' && typeof vb === 'number') {
        if (va !== vb) return (va - vb) * mult;
      } else {
        const cmp = String(va).localeCompare(String(vb), 'fr');
        if (cmp !== 0) return cmp * mult;
      }
      return a.numPmu - b.numPmu;
    });
    return copy;
  }, [raceDetail, runnerPredMap, runnerSortKey, runnerSortDir, selectedNums]);

  const RunnerSortIcon = ({ col }: { col: RunnerSortKey }) =>
    runnerSortKey === col ? (
      runnerSortDir === 'asc' ? (
        <ArrowUp className="w-3 h-3 text-emerald-700 dark:text-emerald-400 shrink-0" />
      ) : (
        <ArrowDown className="w-3 h-3 text-emerald-700 dark:text-emerald-400 shrink-0" />
      )
    ) : (
      <ArrowUpDown className="w-3 h-3 text-slate-400 shrink-0" />
    );

  if (loading || !simData) {
    return (
      <div className="space-y-6">
        <div className="h-10 w-72 bg-slate-200 dark:bg-slate-800 rounded animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg animate-pulse" />
          ))}
        </div>
        <div className="h-64 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg animate-pulse" />
      </div>
    );
  }

  const { wallet, bets, equityCurve } = simData;
  const walletUp = wallet.currentBankroll >= wallet.startingBankroll;

  return (
    <div className="space-y-8">
      {/* Header matching turfprob.ai.studio */}
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-6 pb-6 border-b border-slate-200 dark:border-slate-800">
        <div className="space-y-2 max-w-2xl">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Simulation Portefeuille 200 € (Cotes PMU réelles)
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Testez vos mises fictives sur toutes les formules officielles du PMU aux cotes réelles, avec contrôle strict
            du règlement PMU. Les gains et pertes sont réglés automatiquement à partir d’un capital de 200 €.
          </p>
        </div>

        <div className="shrink-0 flex flex-wrap items-start gap-2.5">
          <div className="flex flex-col items-end gap-1">
            <button
              type="button"
              disabled={refreshing || isSyncingPmu}
              onClick={() => void handleManualSync()}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-emerald-700/60 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing || isSyncingPmu ? 'animate-spin' : ''}`} />
              {refreshing || isSyncingPmu ? 'Actualisation...' : 'Actualiser programme PMU'}
            </button>
            <span className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
              Dernière mise à jour : {fmtLastSync(effectiveLastSyncedAt)}
            </span>
          </div>

          {confirmReset ? (
            <div className="inline-flex items-center gap-2 bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 rounded-lg p-1.5">
              <span className="text-xs text-rose-700 dark:text-rose-400 px-2">Remettre à 200 € ?</span>
              <button
                type="button"
                disabled={resettingWallet}
                onClick={() => void handleResetWallet()}
                className="px-3 py-1 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-60 rounded cursor-pointer whitespace-nowrap"
              >
                {resettingWallet ? 'Réinitialisation...' : 'Confirmer'}
              </button>
              <button
                type="button"
                disabled={resettingWallet}
                onClick={() => setConfirmReset(false)}
                className="px-2.5 py-1 text-xs text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                Annuler
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-slate-400 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Réinitialiser à 200 €
              </button>
              <button
                type="button"
                disabled={resettingLossLimit}
                onClick={() => void handleResetLossLimit()}
                title="Réinitialise le verrouillage automatique lié au seuil de perte sur votre portefeuille actuel"
                className={`inline-flex items-center gap-2 px-4 py-2 text-xs rounded-lg transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 text-white border ${
                  simData.autoBetting?.lossLimitLocked
                    ? 'bg-rose-700 hover:bg-rose-800 border-rose-800 font-semibold ring-2 ring-rose-300 dark:ring-rose-800'
                    : 'bg-rose-600 hover:bg-rose-700 border-rose-600 font-medium'
                }`}
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                {resettingLossLimit ? 'Reset...' : 'Reset seuil perte'}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Dernier pari avant départ (60s–120s cutoff + notification lead time) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-5 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 flex-1 min-w-0">
          <label
            htmlFor="sim-lead-seconds-slider"
            className="text-xs font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap shrink-0"
          >
            Dernier pari avant départ :
          </label>
          <div className="flex items-center gap-3 flex-1 max-w-md min-w-[220px]">
            <span className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 shrink-0">60 s</span>
            <input
              id="sim-lead-seconds-slider"
              type="range"
              min={60}
              max={120}
              step={1}
              disabled={!engineConfig}
              value={leadSecDraft}
              onChange={(e) => handleLeadSecondsChange(Number(e.target.value))}
              className="w-full accent-emerald-700 cursor-pointer disabled:opacity-50"
            />
            <span className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 shrink-0">120 s</span>
            <span className="font-mono-num text-xs font-bold text-emerald-700 dark:text-emerald-400 whitespace-nowrap shrink-0 min-w-[105px] text-right">
              {leadSecDraft} s ({formatLeadLabel(leadSecDraft)})
            </span>
          </div>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Bloque l’enregistrement automatique des paris et envoie la notification mobile à {leadSecDraft} s du départ
            {savingLeadSec ? ' · Enregistrement...' : ''}.
          </span>
        </div>

        {(filters.discipline !== 'ALL' || filters.search.trim() || hasActiveRaceFilters) && (
          <div className="flex flex-wrap items-center gap-3 text-xs shrink-0">
            {filters.discipline !== 'ALL' && (
              <span className="font-mono-num text-emerald-700 dark:text-emerald-400 font-medium">
                Discipline : {DISCIPLINE_LABELS[filters.discipline] || filters.discipline}
              </span>
            )}
            {filters.search.trim() && (
              <span className="font-mono-num text-emerald-700 dark:text-emerald-400 font-medium">
                Recherche : &ldquo;{filters.search.trim()}&rdquo;
              </span>
            )}
            {hasActiveRaceFilters && (
              <button
                type="button"
                onClick={() =>
                  onFiltersChange({
                    discipline: 'ALL',
                    search: '',
                    onlyWithTickets: false,
                    onlySteamers: false,
                  })
                }
                className="text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 underline cursor-pointer"
              >
                Réinitialiser les filtres
              </button>
            )}
          </div>
        )}
      </div>

      {/* 4 Wallet KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Portefeuille actuel (départ 200 €)</div>
          <div
            className={`mt-1 text-2xl font-bold font-mono-num tabular-nums ${
              walletUp ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'
            }`}
          >
            {wallet.currentBankroll.toFixed(2)} €
          </div>
          <div className="mt-1 text-xs font-mono-num tabular-nums text-slate-500 dark:text-slate-400">
            Écart : {wallet.realizedNet >= 0 ? `+${wallet.realizedNet.toFixed(2)}` : wallet.realizedNet.toFixed(2)} €
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Solde disponible pour miser</div>
          <div className="mt-1 text-2xl font-bold font-mono-num tabular-nums text-slate-900 dark:text-slate-100">
            {wallet.availableBalance.toFixed(2)} €
          </div>
          <div className="mt-1 text-xs font-mono-num tabular-nums text-slate-500 dark:text-slate-400">
            En cours : {wallet.pendingStake.toFixed(2)} € engagés
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">ROI sur paris réglés</div>
          <div
            className={`mt-1 text-2xl font-bold font-mono-num tabular-nums ${
              wallet.roiPct >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'
            }`}
          >
            {wallet.roiPct >= 0 ? `+${wallet.roiPct}%` : `${wallet.roiPct}%`}
          </div>
          <div className="mt-1 text-xs font-mono-num tabular-nums text-slate-500 dark:text-slate-400">
            {wallet.settledStake.toFixed(2)} € misés → {wallet.settledReturn.toFixed(2)} € reçus
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Taux de réussite simulation</div>
          <div className="mt-1 text-2xl font-bold font-mono-num tabular-nums text-slate-900 dark:text-slate-100">
            {wallet.winRatePct}%
          </div>
          <div className="mt-1 text-xs font-mono-num tabular-nums text-slate-500 dark:text-slate-400">
            {wallet.wonBets} gagnants / {wallet.settledBets} réglés ({wallet.totalBets} total)
          </div>
        </div>
      </div>

      {/* Portfolio 200 EUR Equity Curve */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Courbe des gains et pertes cumulés (Simulation portefeuille 200 €)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Évolution du capital uniquement liée à vos paris fictifs réglés aux rapports PMU réels ·{' '}
              <span className="font-mono-num">
                <strong className="text-emerald-700 dark:text-emerald-400">M</strong> /{' '}
                <strong className="text-rose-600 dark:text-rose-400">M</strong>
              </span>{' '}
              = pari hors recommandation (gagnant / perdant).
            </p>
          </div>
          <span className="text-xs font-mono-num tabular-nums text-slate-600 dark:text-slate-300">
            Capital initial 200,00 € · Actuel {wallet.currentBankroll.toFixed(2)} €
          </span>
        </div>
        <PortfolioEquityChart data={equityCurve} startingBankroll={wallet.startingBankroll} />
      </div>

      {/* Next 3 Upcoming PMU+ Races (Info only) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Prochaines courses à venir (3 prochains départs PMU+)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Informations indicatives sur les 3 prochaines courses du programme · Cliquez pour ouvrir dans le ticket et les scénarios multi-paris.
            </p>
          </div>
          <span className="text-xs font-mono-num text-slate-500 dark:text-slate-400 shrink-0">
            {nextThreeRaces.length} course{nextThreeRaces.length > 1 ? 's' : ''} à venir
          </span>
        </div>

        {nextThreeRaces.length === 0 ? (
          <div className="px-6 py-4 text-xs text-slate-500 dark:text-slate-400">
            Toutes les courses PMU+ du jour sont désormais parties ou terminées.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800">
            {nextThreeRaces.map((r, idx) => {
              const countdown = fmtCountdown(r.startTime, nowMs);
              const isSelected = selectedRaceId === r.raceId;
              return (
                <button
                  key={r.raceId}
                  type="button"
                  onClick={() => {
                    setRaceFilter('TODAY');
                    setPinnedRaceId(r.raceId);
                    setSelectedRaceId(r.raceId);
                    setSelectedNums([]);
                    setFeedback(null);
                  }}
                  className={`text-left p-5 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer flex flex-col justify-between gap-3 ${
                    isSelected ? 'bg-emerald-50/50 dark:bg-emerald-950/30 ring-1 ring-inset ring-emerald-600/50 dark:ring-emerald-500/50' : ''
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-num text-xs font-bold text-slate-900 dark:text-slate-100">
                        #{idx + 1} · R{r.reunionNum}C{r.courseNum} {r.hippodrome}
                        {r.isEventRace ? ' · Q+' : ''}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-mono-num font-semibold shrink-0 ${
                          countdown.isSoon
                            ? 'bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {fmtTimeShort(r.startTime)} · {countdown.label}
                      </span>
                    </div>

                    <div className="text-xs font-medium text-slate-800 dark:text-slate-200 line-clamp-1">
                      {r.title}
                    </div>

                    <div className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
                      {DISCIPLINE_LABELS[r.discipline] || r.discipline} · {r.distance} m · {r.runnersCount} partants ·{' '}
                      {r.allocation.toLocaleString('fr-FR')} €
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1 text-[11px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400">Top Gagnant :</span>
                      <span className="font-mono-num font-semibold text-slate-800 dark:text-slate-200 truncate">
                        N°{r.topWinPick.numPmu} {r.topWinPick.horseName} ({(r.topWinPick.winProb * 100).toFixed(0)}% ·{' '}
                        {fmtOdds(r.topWinPick.odds)})
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400">Top Placé :</span>
                      <span className="font-mono-num text-slate-700 dark:text-slate-300 truncate">
                        N°{r.topPlacePick.numPmu} {r.topPlacePick.horseName} ({(r.topPlacePick.placeProb * 100).toFixed(0)}%)
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span
                        className={`font-semibold ${
                          r.recommendedTicketsCount > 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {r.recommendedTicketsCount > 0
                          ? `${r.recommendedTicketsCount} pari${r.recommendedTicketsCount > 1 ? 's' : ''} EV+ recommandé${r.recommendedTicketsCount > 1 ? 's' : ''}`
                          : 'Observation (aucun ticket EV+)'}
                      </span>
                      {r.hasLateSteamer && (
                        <span className="font-mono-num text-teal-700 dark:text-teal-400 font-medium">
                          Appui tardif
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Recommended Bets by Race */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Paris recommandés par Prob QG (Validation directe par course)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Sélections du jour filtrées à espérance positive (EV +) et strictement conformes aux règles PMU.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <span className="text-xs font-mono-num tabular-nums text-slate-600 dark:text-slate-400">
              {recommendedRows.length} course{recommendedRows.length > 1 ? 's' : ''} éligible
              {recommendedRows.length > 1 ? 's' : ''}
            </span>
            {recTotals.remainingCount > 0 && (
              <button
                type="button"
                disabled={
                  placingAllRec ||
                  submitting ||
                  placingRecRaceId !== null ||
                  wallet.availableBalance + 0.001 < recTotals.minStake
                }
                onClick={() => void handlePlaceAllRecommended()}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 dark:disabled:bg-slate-700 disabled:text-slate-600 dark:disabled:text-slate-400 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                {placingAllRec
                  ? 'Validation globale...'
                  : wallet.availableBalance + 0.001 < recTotals.minStake
                    ? 'Solde disponible épuisé'
                    : `Valider tous les paris disponibles (${recTotals.remainingCount} · ${recTotals.remainingStake.toFixed(0)} €)`}
              </button>
            )}
          </div>
        </div>

        <div className="px-6 py-2.5 bg-slate-50/70 dark:bg-slate-800/40 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
          <label className="inline-flex items-center gap-2.5 font-medium text-slate-800 dark:text-slate-200 cursor-pointer select-none">
            <input
              type="checkbox"
              disabled={togglingAutoBet || !engineConfig}
              checked={autoBetEnabled}
              onChange={(e) => void handleToggleAutoValidate(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
            />
            <span>Validation auto des paris recommandés à {leadSecDraft} s du départ (bloqué en dessous)</span>
          </label>
          <div className="flex flex-wrap items-center gap-3 font-mono-num text-[11px]">
            {simData.autoBetting?.lossLimitLocked ? (
              <span className="text-rose-700 dark:text-rose-400 font-semibold">
                Mises auto bloquées (seuil perte {Math.round((simData.autoBetting.autoLossLimitPct ?? 0) * 100)} % atteint · cliquez « Reset seuil perte »)
              </span>
            ) : simData.autoBetting?.dailyLimitReached ? (
              <span className="text-amber-700 dark:text-amber-400 font-semibold">
                Plafond quotidien atteint ({simData.autoBetting.todayTotalStake?.toFixed(2)} € / {simData.autoBetting.maxDailyAutoStakeEur?.toFixed(0)} €)
              </span>
            ) : (
              <span className="text-slate-600 dark:text-slate-400">
                {autoBetEnabled
                  ? `Actif côté serveur (T-${leadSecDraft}s, bloqué en dessous, même page fermée)${autoPlacedTodayCount > 0 ? ` · ${autoPlacedTodayCount} validé${autoPlacedTodayCount > 1 ? 's' : ''} auto aujourd’hui` : ''}${(simData.autoBetting?.maxDailyAutoStakeEur ?? 0) > 0 ? ` · Jour ${(simData.autoBetting?.todayTotalStake ?? 0).toFixed(0)}/${simData.autoBetting?.maxDailyAutoStakeEur?.toFixed(0)} €` : ''}`
                  : 'Désactivé · Validation manuelle uniquement'}
              </span>
            )}
          </div>
        </div>

        {/* Free Mobile Notification (ntfy.sh) configured before start */}
        <div className="bg-slate-50/40 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800">
          <div className="px-6 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <label className="inline-flex items-center gap-2.5 font-medium text-slate-800 dark:text-slate-200 cursor-pointer select-none">
              <input
                type="checkbox"
                disabled={savingNtfy || !engineConfig}
                checked={notifyNtfyEnabled}
                onChange={(e) => void handleToggleNtfy(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
              />
              <Bell className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
              <span>Notification téléphone gratuite à {formatLeadLabel(leadSecDraft)} ({leadSecDraft} s) du départ (via app ntfy)</span>
            </label>
            <div className="flex flex-wrap items-center gap-3">
              {notifyNtfyEnabled && persistedNtfyTopic ? (
                <span className="font-mono-num text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">
                  Actif · canal {persistedNtfyTopic}
                </span>
              ) : (
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Gratuit, sans compte · iPhone &amp; Android
                </span>
              )}
              <button
                type="button"
                onClick={() => setNtfyPanelOpen((o) => !o)}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-slate-400 rounded cursor-pointer whitespace-nowrap"
              >
                {ntfyPanelOpen ? 'Masquer config tél' : 'Configurer sur mon tél'}
                {ntfyPanelOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              </button>
            </div>
          </div>

          {ntfyPanelOpen && (
            <div className="px-6 py-4 border-t border-slate-200/80 dark:border-slate-800 space-y-3 text-xs bg-white/70 dark:bg-slate-900/80">
              <ol className="list-decimal list-inside space-y-1 text-slate-600 dark:text-slate-300">
                <li>
                  Installez l’application gratuite <strong>ntfy</strong> sur votre téléphone (App Store iPhone ou Google Play Android — aucun compte à créer).
                </li>
                <li>
                  Créez ou choisissez un nom de canal privé ci-dessous, puis dans l’app <strong>ntfy</strong> appuyez sur <strong>+</strong> (S’abonner) et saisissez exactement ce nom.
                </li>
                <li>
                  Cliquez sur <strong>Tester sur mon tél</strong> : vous recevez aussitôt la notification <strong>Pari PMU</strong> ({formatLeadLabel(leadSecDraft)} avant chaque course éligible, même PC éteint).
                </li>
              </ol>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <input
                  type="text"
                  value={ntfyTopicDraft}
                  onChange={(e) => setNtfyTopicDraft(e.target.value)}
                  placeholder="ex: probqg-pmu-a1b2c3d4"
                  className="flex-1 min-w-[220px] max-w-sm px-3 py-1.5 text-xs font-mono-num bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
                />
                <button
                  type="button"
                  onClick={() => setNtfyTopicDraft(generatePrivateNtfyTopic())}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-md cursor-pointer whitespace-nowrap"
                >
                  Générer un canal
                </button>
                <button
                  type="button"
                  disabled={!ntfyTopicDraft.trim()}
                  onClick={() => {
                    void navigator.clipboard?.writeText(ntfyTopicDraft.trim()).then(() => {
                      setCopiedNtfyTopic(true);
                      setTimeout(() => setCopiedNtfyTopic(false), 1800);
                    });
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-md cursor-pointer whitespace-nowrap"
                >
                  <Copy className="w-3 h-3" />
                  {copiedNtfyTopic ? 'Copié' : 'Copier'}
                </button>
                <button
                  type="button"
                  disabled={savingNtfy || !engineConfig}
                  onClick={() => void handleSaveNtfy(true, ntfyTopicDraft)}
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-md cursor-pointer whitespace-nowrap"
                >
                  {savingNtfy ? 'Enregistrement...' : 'Enregistrer & Activer'}
                </button>
                <button
                  type="button"
                  disabled={testingNtfy || !ntfyTopicDraft.trim()}
                  onClick={() => void handleTestNtfy()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-teal-800 dark:text-teal-200 bg-teal-50 dark:bg-teal-950/60 border border-teal-300 dark:border-teal-700 hover:bg-teal-100 dark:hover:bg-teal-900/60 disabled:opacity-50 rounded-md cursor-pointer whitespace-nowrap"
                >
                  <Send className="w-3 h-3" />
                  {testingNtfy ? 'Envoi...' : 'Tester sur mon tél'}
                </button>
              </div>
            </div>
          )}
        </div>

        {recFeedback && (
          <div
            className={`px-6 py-2.5 text-xs border-b ${
              recFeedback.type === 'ok'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
            }`}
          >
            {recFeedback.text}
          </div>
        )}

        {recommendedRows.length === 0 ? (
          <div className="px-6 py-6 text-xs text-slate-500 dark:text-slate-400">
            Aucune course à venir ne réunit actuellement les seuils stricts d’espérance positive (EV +) conformes aux
            règles PMU. Composez un ticket personnalisé ci-dessous.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {recommendedRows.map(({ race, bets: recBets, remainingStake, remainingCount, bettingAllowed, bettingReason, bettingWarning, bettingWarningMessage }) => {
              const raceLabel = `R${race.reunionNum}C${race.courseNum} ${race.hippodrome}`;
              const busy = placingRecRaceId === race.raceId || submitting;
              const insufficient = remainingStake > wallet.availableBalance + 0.001;
              return (
                <div
                  key={race.raceId}
                  className="px-6 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                >
                  <div className="space-y-2 flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          setRaceFilter('TODAY');
                          setPinnedRaceId(race.raceId);
                          setSelectedRaceId(race.raceId);
                          setSelectedNums([]);
                          setFeedback(null);
                        }}
                        className="font-mono-num font-bold text-slate-900 dark:text-slate-100 hover:text-emerald-700 dark:hover:text-emerald-400 underline decoration-slate-300 underline-offset-2 cursor-pointer"
                      >
                        R{race.reunionNum}C{race.courseNum} · {fmtDateShort(race.startTime).slice(0, 5)}{' '}
                        {fmtTimeShort(race.startTime)} · {race.hippodrome}
                      </button>
                      <span className="text-slate-500 dark:text-slate-400">
                        {race.discipline} · {race.runnersCount} partants · {race.distance} m
                        {race.isEventRace ? ' · Course Événement Quinté+' : ''}
                      </span>
                      {bettingAllowed && bettingWarning && bettingWarningMessage && (
                        <span className="px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 font-semibold">
                          {bettingWarningMessage}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-start gap-2">
                      {recBets.map((rb, idx) => {
                        const reasonKey = `${race.raceId}:${rb.format}:${rb.selection.join('-')}`;
                        const isExpanded = expandedReasonKeys.has(reasonKey);
                        return (
                          <div
                            key={`${reasonKey}-${idx}`}
                            className={`px-2.5 py-1.5 rounded-md border text-xs transition-all ${
                              isExpanded ? 'w-full space-y-1.5' : 'inline-flex items-center'
                            } ${
                              rb.alreadyPlaced
                                ? 'bg-slate-50 dark:bg-slate-800/40 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                                : 'bg-emerald-50/70 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800/80 text-slate-900 dark:text-slate-100'
                            }`}
                          >
                            <div className={`flex flex-wrap items-center gap-2 ${isExpanded ? 'justify-between w-full' : ''}`}>
                              <div className="inline-flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-emerald-800 dark:text-emerald-300">{rb.label}</span>
                                <span className="font-mono-num font-semibold">
                                  {rb.selection.map((n) => `N°${n}`).join(PMU_RULES[rb.format].ordered ? ' → ' : ' - ')}
                                </span>
                                <span className="font-mono-num text-[11px] text-emerald-700 dark:text-emerald-400 font-semibold">
                                  EV +{Math.round(rb.ev * 100)}%
                                </span>
                                <span className="font-mono-num text-slate-600 dark:text-slate-300 font-medium">
                                  {rb.stake.toFixed(0)} €
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => toggleReasonKey(reasonKey)}
                                aria-expanded={isExpanded}
                                aria-label={
                                  isExpanded
                                    ? 'Masquer la raison de la recommandation'
                                    : 'Afficher la raison de la recommandation'
                                }
                                title={isExpanded ? 'Masquer la raison' : 'Afficher la raison'}
                                className="inline-flex items-center justify-center w-5 h-5 rounded border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition-colors cursor-pointer shrink-0"
                              >
                                {isExpanded ? <Minus className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                              </button>
                            </div>
                            {isExpanded && (
                              <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-300 pt-1 border-t border-emerald-200/70 dark:border-emerald-800/60">
                                <span className="font-medium text-slate-700 dark:text-slate-200">Raison :</span> {rb.reason}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="shrink-0">
                    {remainingCount === 0 ? (
                      <span className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-lg">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Déjà validés
                      </span>
                    ) : !bettingAllowed ? (
                      <span
                        title={bettingReason}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-lg whitespace-nowrap"
                      >
                        {race.isFinished ? 'Course terminée · Mises fermées' : 'Départ atteint · Mises fermées'}
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={busy || insufficient}
                        onClick={() => void handlePlaceRecommendedRace(race.raceId, raceLabel)}
                        className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 dark:disabled:bg-slate-700 disabled:text-slate-600 dark:disabled:text-slate-400 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                      >
                        {placingRecRaceId === race.raceId
                          ? 'Validation...'
                          : insufficient
                            ? `Solde insuffisant (${remainingStake} €)`
                            : `Valider recommandés (${remainingStake} €)`}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 2-Column Composer: Left (1. Race & Runners) + Right (2. Official PMU Ticket) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Left: 1. Choisir une course et vos chevaux */}
        <div className="xl:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                1. Choisir une course et vos chevaux
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Cotes PMU comparées aux probabilités calibrées Prob QG. Cliquez sur un en-tête pour trier les colonnes.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-md border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-800/60 text-[11px]">
                {(
                  [
                    ['TODAY', 'Aujourd’hui'],
                    ['OPEN', 'À courir'],
                    ['TICKETS', 'EV+'],
                    ['HISTORY', 'Historique'],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => {
                      if (k === 'HISTORY') setPinnedRaceId(null);
                      setRaceFilter(k);
                    }}
                    className={`px-2 py-1 rounded font-medium transition-colors cursor-pointer ${
                      raceFilter === k
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              {filteredRaces.length > 0 && (
                <select
                  aria-label="Course pour la simulation"
                  value={selectedRaceId ?? ''}
                  onChange={(e) => {
                    const nextId = Number(e.target.value);
                    setPinnedRaceId(nextId);
                    setSelectedRaceId(nextId);
                    setSelectedNums([]);
                    setFeedback(null);
                  }}
                  className="text-xs font-mono-num bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 max-w-xs focus:outline-none focus:border-emerald-700"
                >
                  {filteredRaces.map((r) => {
                    const st = getRaceBettingStatus(r, nowMs);
                    const tag = r.isFinished
                      ? ' [Terminée]'
                      : !st.allowed
                        ? ' [Départ atteint · Fermé]'
                        : st.warning
                          ? ` [Départ ${st.minutesRemaining} min]`
                          : '';
                    return (
                      <option key={r.raceId} value={r.raceId}>
                        {fmtDateShort(r.startTime).slice(0, 5)} {fmtTimeShort(r.startTime)} · R{r.reunionNum}C
                        {r.courseNum} {r.hippodrome} ({r.runnersCount} p.){r.isEventRace ? ' [Q+]' : ''}
                        {tag}
                      </option>
                    );
                  })}
                </select>
              )}
            </div>
          </div>

          {raceDetail ? (
            <div>
              <div className="px-6 py-3 bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
                <span>
                  <strong className="text-slate-900 dark:text-slate-100">{raceDetail.title}</strong> ·{' '}
                  {fmtDateShort(raceDetail.startTime)} à{' '}
                  <strong className="font-mono-num text-slate-900 dark:text-slate-100">
                    {fmtTimeShort(raceDetail.startTime)}
                  </strong>{' '}
                  · {effectiveRunnersCount} partants · {raceDetail.distance} m · {raceDetail.discipline} · Terrain{' '}
                  {raceDetail.going}
                </span>

                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono-num text-emerald-700 dark:text-emerald-400 font-medium">
                    {formatStatuses.filter((f) => f.eligible).length} formules PMU ouvertes
                    {isEventRace ? ' · Course Événement' : ''}
                  </span>
                  {raceDetail.isFinished && raceDetail.officialOrder.length > 0 && (
                    <span className="font-mono-num text-slate-700 dark:text-slate-300 font-medium">
                      · Arrivée : {raceDetail.officialOrder.slice(0, 5).join(' - ')}
                    </span>
                  )}
                  {!raceBettingStatus.allowed && (
                    <span className="px-2 py-0.5 rounded bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 font-semibold">
                      {raceDetail.isFinished ? 'Course terminée · Mises fermées' : 'Départ atteint · Mises fermées'}
                    </span>
                  )}
                  {raceBettingStatus.allowed && raceBettingStatus.warning && raceBettingStatus.warningMessage && (
                    <span className="px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 font-semibold">
                      {raceBettingStatus.warningMessage}
                    </span>
                  )}
                  {selectedRaceRecRow && selectedRaceRecRow.remainingCount > 0 && (
                    <button
                      type="button"
                      disabled={
                        !raceBettingStatus.allowed ||
                        placingRecRaceId === raceDetail.raceId ||
                        submitting ||
                        selectedRaceRecRow.remainingStake > wallet.availableBalance + 0.001
                      }
                      title={raceBettingStatus.reason}
                      onClick={() =>
                        void handlePlaceRecommendedRace(
                          raceDetail.raceId,
                          `R${raceDetail.reunionNum}C${raceDetail.courseNum} ${raceDetail.hippodrome}`,
                        )
                      }
                      className="px-2.5 py-1 text-[11px] font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 dark:disabled:bg-slate-700 disabled:text-slate-600 rounded cursor-pointer"
                    >
                      {raceBettingStatus.allowed
                        ? `Valider recommandés (${selectedRaceRecRow.remainingStake} €)`
                        : raceDetail.isFinished
                          ? 'Course terminée · Mises fermées'
                          : 'Départ atteint · Mises fermées'}
                    </button>
                  )}
                </div>
              </div>

              <div className="w-full">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-slate-50 dark:bg-slate-800">
                    <tr className="border-b border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 pl-3 pr-1.5">
                        <button
                          type="button"
                          onClick={() => toggleRunnerSort('selection')}
                          className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap"
                        >
                          <span>Sél.</span>
                          <RunnerSortIcon col="selection" />
                        </button>
                      </th>
                      <th className="py-2.5 px-1.5">
                        <button
                          type="button"
                          onClick={() => toggleRunnerSort('numPmu')}
                          className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap"
                        >
                          <span>N°</span>
                          <RunnerSortIcon col="numPmu" />
                        </button>
                      </th>
                      <th className="py-2.5 px-2">
                        <button
                          type="button"
                          onClick={() => toggleRunnerSort('horseName')}
                          className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap"
                        >
                          <span>Cheval</span>
                          <RunnerSortIcon col="horseName" />
                        </button>
                      </th>
                      <th className="py-2.5 px-2">
                        <button
                          type="button"
                          onClick={() => toggleRunnerSort('jockeyDriver')}
                          className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap"
                        >
                          <span>Jockey / Driver</span>
                          <RunnerSortIcon col="jockeyDriver" />
                        </button>
                      </th>
                      <th className="py-2.5 px-2 text-right">
                        <button
                          type="button"
                          onClick={() => toggleRunnerSort('winProb')}
                          className="inline-flex items-center justify-end gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap ml-auto"
                        >
                          <span>Prob. mod.</span>
                          <RunnerSortIcon col="winProb" />
                        </button>
                      </th>
                      <th
                        className="py-2.5 px-2 text-center whitespace-nowrap"
                        title="Variation (%) de la probabilité modèle (↑ hausse, → stable, ↓ baisse)"
                      >
                        <button
                          type="button"
                          onClick={() => toggleRunnerSort('winProbChangePct')}
                          className="inline-flex items-center justify-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap"
                        >
                          <span>Evo. prob</span>
                          <RunnerSortIcon col="winProbChangePct" />
                        </button>
                      </th>
                      <th className="py-2.5 px-2 text-right">
                        <button
                          type="button"
                          onClick={() => toggleRunnerSort('currentOdds')}
                          className="inline-flex items-center justify-end gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap ml-auto"
                        >
                          <span>Cote PMU</span>
                          <RunnerSortIcon col="currentOdds" />
                        </button>
                      </th>
                      <th className="py-2.5 pl-2 pr-3 text-right">
                        <button
                          type="button"
                          onClick={() => toggleRunnerSort('winEv')}
                          className="inline-flex items-center justify-end gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap ml-auto"
                        >
                          <span>Valeur (EV)</span>
                          <RunnerSortIcon col="winEv" />
                        </button>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                    {sortedRunners.map((ru) => {
                      const pred = runnerPredMap.get(ru.numPmu);
                      const selIdx = selectedNums.indexOf(ru.numPmu);
                      const checked = selIdx !== -1;
                      const evPct = pred ? Math.round(pred.winEv * 100) : 0;
                      const probDelta = pred?.winProbDelta ?? 0;
                      const changePct = pred?.winProbChangePct ?? 0;
                      const probTrend =
                        Math.abs(probDelta) >= 0.003 && changePct >= 2.0
                          ? 'UP'
                          : Math.abs(probDelta) >= 0.003 && changePct <= -2.0
                            ? 'DOWN'
                            : 'FLAT';
                      const pctLabel = `${changePct > 0 ? '+' : ''}${changePct.toFixed(1)}%`;
                      const trendTitle = pred
                        ? `${(pred.prevWinProb * 100).toFixed(1)}% → ${(pred.winProb * 100).toFixed(1)}% (${pctLabel})`
                        : undefined;
                      return (
                        <tr
                          key={ru.runnerId}
                          onClick={() => formatEligible && toggleRunnerNum(ru.numPmu)}
                          className={`transition-colors ${
                            formatEligible
                              ? 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40'
                              : 'opacity-60'
                          } ${checked ? 'bg-emerald-50/70 dark:bg-emerald-950/40' : ''}`}
                        >
                          <td className="py-2 pl-3 pr-1.5">
                            <div className="inline-flex items-center gap-1">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={!formatEligible}
                                onChange={() => {}}
                                aria-label={`Sélectionner N°${ru.numPmu} ${ru.horseName}`}
                                className="accent-emerald-700 cursor-pointer"
                              />
                              {checked && activeRule.ordered && (
                                <span className="font-mono-num text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
                                  {selIdx + 1}e
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2 px-1.5 font-mono-num font-bold text-slate-900 dark:text-slate-100">
                            {ru.numPmu}
                          </td>
                          <td className="py-2 px-2 font-medium text-slate-900 dark:text-slate-100">
                            <span className="truncate inline-block max-w-[140px] align-bottom">{ru.horseName}</span>
                            {ru.shoeing && (
                              <span className="ml-1.5 font-mono-num text-[10px] text-slate-400">{ru.shoeing}</span>
                            )}
                          </td>
                          <td className="py-2 px-2 text-slate-600 dark:text-slate-400 truncate max-w-[115px]">
                            {ru.jockeyDriver}
                          </td>
                          <td className="py-2 px-2 text-right font-mono-num tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                            {pred ? `${(pred.winProb * 100).toFixed(1)}%` : '—'}
                          </td>
                          <td className="py-2 px-2 text-center whitespace-nowrap" title={trendTitle}>
                            {pred ? (
                              <span
                                className={`inline-flex items-center justify-center gap-1 font-mono-num tabular-nums text-[11px] font-semibold ${
                                  probTrend === 'UP'
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : probTrend === 'DOWN'
                                      ? 'text-rose-600 dark:text-rose-400'
                                      : 'text-amber-600 dark:text-amber-400'
                                }`}
                              >
                                {probTrend === 'UP' ? (
                                  <ArrowUp className="w-3.5 h-3.5 shrink-0" aria-label="Probabilité en hausse" />
                                ) : probTrend === 'DOWN' ? (
                                  <ArrowDown className="w-3.5 h-3.5 shrink-0" aria-label="Probabilité en baisse" />
                                ) : (
                                  <ArrowRight className="w-3.5 h-3.5 shrink-0" aria-label="Probabilité stable" />
                                )}
                                <span>{pctLabel}</span>
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="py-2 px-2 text-right font-mono-num tabular-nums font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            {fmtOdds(ru.currentOdds)}
                          </td>
                          <td
                            className={`py-2 pl-2 pr-3 text-right font-mono-num tabular-nums whitespace-nowrap ${
                              evPct > 0
                                ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {pred ? `${evPct > 0 ? '+' : ''}${evPct}%` : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
              Aucune course disponible pour ce filtre.
            </div>
          )}
        </div>

        {/* Right: 2. Valider votre ticket */}
        <form
          onSubmit={handlePlaceBet}
          className="xl:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-5 self-start"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">2. Valider votre ticket</h2>
            {raceDetail && formatEligible && (
              <button
                type="button"
                onClick={handleLoadTurfProbTicket}
                className="text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:text-emerald-800 underline cursor-pointer"
              >
                {raceBettingStatus.allowed ? 'Ticket Prob QG' : 'Ticket Prob QG (info)'}
              </button>
            )}
          </div>

          {/* Official PMU Formulas 2-column grid */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                Formules officielles PMU ({formatStatuses.filter((f) => f.eligible).length}/{ALL_PMU_FORMATS.length}{' '}
                ouvertes)
              </label>
              <span className="text-[11px] text-slate-400">Survoler pour la règle</span>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              {formatStatuses.map(({ meta, eligible, displayLabel }) => (
                <button
                  key={meta.format}
                  type="button"
                  disabled={!eligible}
                  title={meta.tooltip}
                  onClick={() => {
                    if (!eligible) return;
                    const nextMax = raceDetail ? getMaxSelectionCount(meta.format, effectiveRunnersCount) : meta.maxCount;
                    const sliced = selectedNums.slice(0, nextMax);
                    setBetFormat(meta.format);
                    setSelectedNums(sliced);
                    const minReq = getMinAllowedStake(meta.format, sliced.length);
                    setStake((prev) => Math.max(minReq, Number.isFinite(prev) ? prev : minReq));
                    setFeedback(null);
                  }}
                  className={`px-2.5 py-2 text-left rounded-lg border text-xs transition-colors ${
                    eligible
                      ? betFormat === meta.format
                        ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-700 dark:border-emerald-500 text-emerald-900 dark:text-emerald-200 font-semibold cursor-pointer'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-slate-300 cursor-pointer'
                      : 'bg-slate-50 dark:bg-slate-800/40 border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500 opacity-55 cursor-not-allowed'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate font-semibold">{displayLabel}</span>
                    <Info className="w-3 h-3 shrink-0 opacity-60" />
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 font-normal truncate mt-0.5">
                    {eligible ? meta.shortHint : `Fermé · ${meta.eligibilityLabel}`}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* Selection & Tariff breakdown */}
          <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between text-xs gap-2">
              <span className="text-slate-600 dark:text-slate-400 shrink-0">
                Sélection (
                {activeRule.minCount === maxSelCount
                  ? `${selectedNums.length}/${maxSelCount}`
                  : `${selectedNums.length} · ${activeRule.minCount} à ${maxSelCount}`}
                ){activeRule.ordered ? ' · Ordre' : ''}
              </span>
              <span className="font-mono-num font-semibold text-slate-900 dark:text-slate-100 text-right">
                {selectedNums.length > 0
                  ? selectedNums.map((n) => `N°${n}`).join(activeRule.ordered ? ' → ' : ' - ')
                  : 'Aucun cheval'}
              </span>
            </div>

            {raceDetail && betFormat === 'SIMPLE_PLACE' && (
              <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                <span>Règle Simple Placé ({effectiveRunnersCount} partants)</span>
                <span className="font-mono-num font-medium text-slate-700 dark:text-slate-300">
                  {placeCount === 0
                    ? 'Fermé (< 4 p.)'
                    : `Top ${placeCount} ${effectiveRunnersCount <= 7 ? '(4–7 p.)' : '(≥8 p.)'}`}
                </span>
              </div>
            )}

            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-600 dark:text-slate-400">
                Combinaisons & tarif PMU (base {activeRule.baseStakeEuro.toFixed(2).replace('.00', '')} €)
              </span>
              <span className="font-mono-num tabular-nums font-medium text-slate-800 dark:text-slate-200">
                {combinationsCount} combi{combinationsCount > 1 ? 's' : ''} · Plein tarif {fullTariffEur.toFixed(2)} €
              </span>
            </div>

            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-600 dark:text-slate-400">Cote / rapport unitaire estimé (pour 1 €)</span>
              <span className="font-mono-num tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                {estOddsPreview ? estOddsPreview.toFixed(2) : '—'}
              </span>
            </div>
          </div>

          {/* Stake Selector */}
          <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="sim-stake-input" className="font-medium text-slate-600 dark:text-slate-400">
                Mise fictive (€) · unitaire {unitStakeEur.toFixed(2)} €/combi
              </label>
              <span className="font-mono-num tabular-nums text-slate-500 dark:text-slate-400">
                Max {wallet.availableBalance.toFixed(2)} €
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {QUICK_STAKES.map((amt) => {
                const disabled =
                  amt < minAllowedStake || (raceBettingStatus.allowed && amt > wallet.availableBalance + 0.001);
                return (
                  <button
                    key={amt}
                    type="button"
                    disabled={disabled}
                    onClick={() => setStake(amt)}
                    className={`py-1.5 text-xs font-mono-num rounded border transition-colors ${
                      disabled
                        ? 'opacity-45 cursor-not-allowed bg-slate-50 dark:bg-slate-800/40 text-slate-400 border-slate-200 dark:border-slate-800'
                        : stake === amt
                          ? 'bg-slate-900 dark:bg-emerald-700 text-white border-slate-900 dark:border-emerald-700 cursor-pointer'
                          : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-400 cursor-pointer'
                    }`}
                  >
                    {amt} €
                  </button>
                );
              })}
            </div>

            {!QUICK_STAKES.includes(fullTariffEur) &&
              (!raceBettingStatus.allowed || fullTariffEur <= wallet.availableBalance) && (
              <button
                type="button"
                onClick={() => setStake(fullTariffEur)}
                className={`w-full py-1.5 text-xs font-mono-num rounded border cursor-pointer ${
                  Math.abs(stake - fullTariffEur) < 0.01
                    ? 'bg-emerald-700 text-white border-emerald-700'
                    : 'bg-slate-50 dark:bg-slate-800/60 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-400'
                }`}
              >
                Plein tarif PMU ({combinationsCount} combi{combinationsCount > 1 ? 's' : ''} ×{' '}
                {activeRule.baseStakeEuro.toFixed(2).replace('.00', '')} €) : {fullTariffEur.toFixed(2)} €
              </button>
            )}

            <div className="space-y-1">
              <label htmlFor="sim-stake-input" className="block text-[11px] text-slate-500 dark:text-slate-400">
                Ou saisir une mise personnalisée (€ · min. PMU {minAllowedStake.toFixed(2)} €)
                {combinationsCount > 1 && stake < fullTariffEur && activeRule.flexiAllowed
                  ? ` · Flexi ~${Math.max(50, Math.round((stake / fullTariffEur) * 100))}%`
                  : ''}
              </label>
              <input
                id="sim-stake-input"
                type="number"
                min={minAllowedStake}
                max={
                  raceBettingStatus.allowed
                    ? Math.max(minAllowedStake, Math.floor(wallet.availableBalance))
                    : 10000
                }
                step={activeRule.stakeStepEur}
                value={stake}
                onChange={(e) => setStake(Number(e.target.value))}
                placeholder="Montant personnalisé..."
                className="w-full px-3 py-2 text-sm font-mono-num bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-700"
              />
            </div>

            {ticketMetricsPreview && (
              <div className="bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 rounded-md p-2.5 space-y-1 text-xs">
                {pmuValidation.valid && (
                  <div className="flex items-center justify-between gap-2 text-slate-700 dark:text-slate-300">
                    <span>
                      {activeRule.orderSensitivePayout
                        ? 'Gain estimé selon rang d’arrivée (par combi)'
                        : 'Gain potentiel estimé'}
                      {!raceBettingStatus.allowed ? ' (à titre indicatif · mises fermées)' : ''}
                    </span>
                    <span className="font-mono-num tabular-nums font-semibold text-emerald-700 dark:text-emerald-400 shrink-0">
                      {(unitStakeEur * ticketMetricsPreview.estOdds).toFixed(2)} €
                    </span>
                  </div>
                )}
                <div
                  className={`flex items-center justify-between gap-2 text-slate-600 dark:text-slate-300 ${
                    pmuValidation.valid ? 'pt-1 border-t border-slate-200/70 dark:border-slate-700/70' : ''
                  }`}
                >
                  <span>Probabilité de la combinaison</span>
                  <span className="font-mono-num tabular-nums font-semibold text-slate-900 dark:text-slate-100 shrink-0">
                    {(ticketMetricsPreview.modelProb * 100).toFixed(1)}%
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-slate-600 dark:text-slate-300">
                  <span>Valeur EV</span>
                  <span
                    className={`font-mono-num tabular-nums font-semibold shrink-0 ${
                      ticketMetricsPreview.ev >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-rose-700 dark:text-rose-400'
                    }`}
                  >
                    {ticketMetricsPreview.ev >= 0 ? '+' : ''}
                    {(ticketMetricsPreview.ev * 100).toFixed(1)}%
                  </span>
                </div>
                {pmuValidation.valid && betFormat === 'QUINTE' && (
                  <div className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 pt-1">
                    Ordre ~{(unitStakeEur * ticketMetricsPreview.estOdds * 12).toFixed(0)} € · Désordre ~
                    {(unitStakeEur * ticketMetricsPreview.estOdds).toFixed(1)} € · Bonus 4/5 ~
                    {(unitStakeEur * Math.max(3.5, ticketMetricsPreview.estOdds * 0.25)).toFixed(1)} € · Bonus 3 ~
                    {(unitStakeEur * Math.max(2.2, ticketMetricsPreview.estOdds * 0.12)).toFixed(1)} €
                  </div>
                )}
                {pmuValidation.valid && betFormat === 'QUARTE_PLUS' && (
                  <div className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 pt-1">
                    Ordre ~{(unitStakeEur * ticketMetricsPreview.estOdds * 6).toFixed(0)} € · Désordre ~
                    {(unitStakeEur * ticketMetricsPreview.estOdds).toFixed(1)} € · Bonus 3 ~
                    {(unitStakeEur * Math.max(2.5, ticketMetricsPreview.estOdds * 0.25)).toFixed(1)} €
                  </div>
                )}
                {pmuValidation.valid && betFormat === 'TIERCE' && (
                  <div className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 pt-1">
                    Ordre ~{(unitStakeEur * ticketMetricsPreview.estOdds * 3.5).toFixed(0)} € · Désordre ~
                    {(unitStakeEur * ticketMetricsPreview.estOdds).toFixed(1)} €
                  </div>
                )}
                {pmuValidation.valid && betFormat === 'PICK5' && (
                  <div className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 pt-1">
                    Super Pick5 : Ordre &gt; Super Désordre (3 placés exacts) &gt; Désordre
                  </div>
                )}
              </div>
            )}
          </div>

          {raceDetail && !raceBettingStatus.allowed && raceBettingStatus.reason && (
            <div className="text-xs text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-lg px-3 py-2 font-semibold">
              {raceBettingStatus.reason}
            </div>
          )}

          {raceDetail && raceBettingStatus.allowed && raceBettingStatus.warning && raceBettingStatus.warningMessage && (
            <div className="text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 rounded-lg px-3 py-2 font-semibold">
              {raceBettingStatus.warningMessage}
            </div>
          )}

          {(!raceDetail || raceBettingStatus.allowed) && !pmuValidation.valid && pmuValidation.reason && (
            <div className="text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-lg px-3 py-2">
              {pmuValidation.reason}
            </div>
          )}

          {feedback && (
            <div className="text-xs text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2">
              {feedback}
            </div>
          )}

          <button
            type="submit"
            disabled={
              submitting ||
              !raceDetail ||
              !raceBettingStatus.allowed ||
              !formatEligible ||
              !pmuValidation.valid ||
              stake > wallet.availableBalance + 0.001
            }
            className="w-full py-2.5 px-4 text-sm font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 dark:disabled:bg-slate-700 disabled:text-slate-600 dark:disabled:text-slate-400 rounded-lg transition-colors cursor-pointer"
          >
            {submitting
              ? 'Validation...'
              : raceDetail && !raceBettingStatus.allowed
                ? raceDetail.isFinished
                  ? 'Course terminée · Mises fermées'
                  : 'Départ atteint · Mises fermées'
                : stake > wallet.availableBalance + 0.001
                  ? 'Solde portefeuille insuffisant'
                  : formatEligible
                    ? 'Valider le ticket fictif'
                    : 'Formule fermée sur cette course'}
          </button>
        </form>
      </div>

      {/* 1-Click Multi-Bet Scenarios for Selected Race (Collapsed by default) */}
      {raceDetail && (
        <div
          ref={scenariosSectionRef}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden"
        >
          <button
            type="button"
            onClick={() => setScenariosExpanded((prev) => !prev)}
            className="w-full px-6 py-4 text-left flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
            aria-expanded={scenariosExpanded}
          >
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Layers className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                Scénarios Multi-Paris &amp; Dutching sur R{raceDetail.reunionNum}C{raceDetail.courseNum}{' '}
                {raceDetail.hippodrome} (1 clic)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {raceDetail.title} · Départ {fmtTimeShort(raceDetail.startTime)} · Mises proportionnées à votre solde disponible ({wallet.availableBalance.toFixed(2)} €).
              </p>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <span className="text-xs font-mono-num text-slate-500 dark:text-slate-400">
                {loadingScenarios
                  ? 'Calcul des scénarios...'
                  : `${raceScenarios.length} scénario${raceScenarios.length > 1 ? 's' : ''} optimisé${raceScenarios.length > 1 ? 's' : ''}`}
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md whitespace-nowrap">
                {scenariosExpanded ? (
                  <>
                    Réduire <ChevronUp className="w-3.5 h-3.5" />
                  </>
                ) : (
                  <>
                    Déployer <ChevronDown className="w-3.5 h-3.5" />
                  </>
                )}
              </span>
            </div>
          </button>

          {scenariosExpanded && (
            <div className="border-t border-slate-200 dark:border-slate-800">
              {loadingScenarios ? (
                <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
                  Calcul Monte-Carlo Plackett-Luce des scénarios multi-paris pour R{raceDetail.reunionNum}C
                  {raceDetail.courseNum} {raceDetail.hippodrome}...
                </div>
              ) : raceScenarios.length === 0 ? (
                <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
                  Aucun scénario combiné ne dépasse le seuil de probabilité configuré pour R{raceDetail.reunionNum}C
                  {raceDetail.courseNum} {raceDetail.hippodrome} ({effectiveRunnersCount} partants).
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
                  {raceScenarios.map((sc) => {
                    const busy = placingScenarioId === sc.id || submitting;
                    return (
                      <div key={sc.id} className="p-5 flex flex-col justify-between gap-3 border-b lg:border-b-0 border-slate-100 dark:border-slate-800">
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                              {sc.title}
                            </span>
                            <span className="text-xs font-mono-num font-semibold text-emerald-700 dark:text-emerald-400 shrink-0">
                              P(≥1 gain) {(sc.hitAnyProb * 100).toFixed(1)} % · ROI {sc.expectedRoiPct >= 0 ? '+' : ''}
                              {sc.expectedRoiPct.toFixed(1)} %
                            </span>
                          </div>
                          <p className="text-xs text-slate-500 dark:text-slate-400">{sc.subtitle}</p>
                          <div className="text-xs font-mono-num text-slate-700 dark:text-slate-300 space-y-0.5 pt-1">
                            {sc.legs.map((l, idx) => (
                              <div key={`${sc.id}-${idx}`} className="flex items-center justify-between gap-2">
                                <span className="truncate">
                                  {FORMAT_LABELS[l.format] || l.format} ({l.selection.map((n) => `#${n}`).join('-')})
                                </span>
                                <span className="shrink-0 text-slate-600 dark:text-slate-400">
                                  {l.stake.toFixed(2)} € → {l.potentialPayout.toFixed(1)} €
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                          <span className="text-xs font-mono-num text-slate-500 dark:text-slate-400">
                            P(Net ≥ 0) {(sc.breakEvenProb * 100).toFixed(0)} % · Total {sc.totalStake.toFixed(0)} €
                          </span>
                          <button
                            type="button"
                            disabled={!raceBettingStatus.allowed || busy || wallet.availableBalance < 2}
                            onClick={() => void handleSimulateRaceScenario(sc)}
                            className="px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 dark:disabled:bg-slate-700 disabled:text-slate-600 rounded-md transition-colors cursor-pointer whitespace-nowrap"
                          >
                            {placingScenarioId === sc.id
                              ? 'Envoi...'
                              : raceBettingStatus.allowed
                                ? 'Simuler ce scénario'
                                : 'Mises fermées'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Historique de vos paris simulés (Sortable 9-column table) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Historique de vos paris simulés
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Cliquez sur un en-tête de colonne pour trier vos paris. Les paris sont réglés automatiquement sur
              l’arrivée officielle PMU.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <span className="text-xs font-mono-num tabular-nums text-slate-500 dark:text-slate-400">
              {bets.length} paris
            </span>
            {pendingBetsCount > 0 &&
              (confirmClearPending ? (
                <div className="inline-flex items-center gap-2 bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 rounded-lg p-1">
                  <span className="text-xs text-rose-700 dark:text-rose-400 px-1.5">
                    Effacer {pendingBetsCount} en attente ?
                  </span>
                  <button
                    type="button"
                    disabled={clearingPending}
                    onClick={() => void handleClearPendingBets()}
                    className="px-2.5 py-1 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 rounded cursor-pointer"
                  >
                    {clearingPending ? 'Suppression...' : 'Confirmer'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearPending(false)}
                    className="px-2 py-1 text-xs text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                  >
                    Annuler
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearPending(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 hover:bg-rose-100 dark:hover:bg-rose-900/50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Effacer tous les paris en attente ({pendingBetsCount})
                </button>
              ))}
          </div>
        </div>

        {bets.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
            Aucun pari simulé enregistré. Sélectionnez une course ci-dessus pour engager votre premier pari fictif sur le
            portefeuille de 200 €.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-4">
                    <button
                      type="button"
                      onClick={() => toggleSort('raceKey')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap"
                    >
                      <span>Course</span>
                      <SortIcon col="raceKey" />
                    </button>
                  </th>
                  <th className="py-2.5 px-3">
                    <button
                      type="button"
                      onClick={() => toggleSort('raceStartTime')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap"
                    >
                      <span>Départ prévu</span>
                      <SortIcon col="raceStartTime" />
                    </button>
                  </th>
                  <th className="py-2.5 px-3">
                    <button
                      type="button"
                      onClick={() => toggleSort('betFormat')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap"
                    >
                      <span>Format</span>
                      <SortIcon col="betFormat" />
                    </button>
                  </th>
                  <th className="py-2.5 px-3">
                    <button
                      type="button"
                      onClick={() => toggleSort('selectionLabel')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap"
                    >
                      <span>Sélection</span>
                      <SortIcon col="selectionLabel" />
                    </button>
                  </th>
                  <th className="py-2.5 px-3 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('modelProb')}
                      className="inline-flex items-center justify-end gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap ml-auto"
                    >
                      <span>Proba</span>
                      <SortIcon col="modelProb" />
                    </button>
                  </th>
                  <th className="py-2.5 px-3 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('evExpected')}
                      className="inline-flex items-center justify-end gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap ml-auto"
                    >
                      <span>EV</span>
                      <SortIcon col="evExpected" />
                    </button>
                  </th>
                  <th className="py-2.5 px-3 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('oddsAtBet')}
                      className="inline-flex items-center justify-end gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap ml-auto"
                    >
                      <span>Cote PMU</span>
                      <SortIcon col="oddsAtBet" />
                    </button>
                  </th>
                  <th className="py-2.5 px-3 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('stake')}
                      className="inline-flex items-center justify-end gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap ml-auto"
                    >
                      <span>Mise</span>
                      <SortIcon col="stake" />
                    </button>
                  </th>
                  <th className="py-2.5 px-3 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('payoutReturn')}
                      className="inline-flex items-center justify-end gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap ml-auto"
                    >
                      <span>Rapport</span>
                      <SortIcon col="payoutReturn" />
                    </button>
                  </th>
                  <th className="py-2.5 px-3 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('netProfit')}
                      className="inline-flex items-center justify-end gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap ml-auto"
                    >
                      <span>Bilan net</span>
                      <SortIcon col="netProfit" />
                    </button>
                  </th>
                  <th className="py-2.5 px-3 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('status')}
                      className="inline-flex items-center justify-end gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap ml-auto"
                    >
                      <span>Statut</span>
                      <SortIcon col="status" />
                    </button>
                  </th>
                  <th
                    className="py-2.5 px-2.5 text-center whitespace-nowrap"
                    title="M = pari placé hors recommandation Prob QG (vert si gagnant, rouge si perdant)"
                  >
                    Hors rec.
                  </th>
                  <th className="py-2.5 pr-4 pl-1 w-8" aria-label="Actions" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                {sortedBets.map((b) => {
                  const rule = PMU_RULES[b.betFormat];
                  const dt = b.raceStartTime || b.createdAt;
                  const outsideRec = isBetOutsideRecommendation(b);
                  return (
                    <tr key={b.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors">
                      <td className="py-3 px-4">
                        <div className="font-mono-num font-semibold text-slate-900 dark:text-slate-100">
                          {b.raceKey}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[160px]">
                          {b.hippodrome}
                        </div>
                      </td>
                      <td className="py-3 px-3 font-mono-num tabular-nums whitespace-nowrap">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{fmtDateShort(dt)}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">{fmtTimeShort(dt)}</div>
                      </td>
                      <td className="py-3 px-3 font-medium text-slate-800 dark:text-slate-200 whitespace-nowrap">
                        <span title={rule?.tooltip} className="cursor-help">
                          {rule?.label ?? b.betFormat}
                        </span>
                        {b.autoPlaced && (
                          <div className="text-[10px] font-mono-num text-teal-700 dark:text-teal-400 font-medium">
                            Auto T-1m
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 font-mono-num text-slate-900 dark:text-slate-100">
                        {b.selectionLabel}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {typeof b.modelProb === 'number' && Number.isFinite(b.modelProb)
                          ? `${(b.modelProb * 100).toFixed(1)}%`
                          : '—'}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num tabular-nums whitespace-nowrap">
                        {typeof b.evExpected === 'number' && Number.isFinite(b.evExpected) ? (
                          <span
                            className={
                              b.evExpected >= 0
                                ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                : 'text-rose-700 dark:text-rose-400'
                            }
                          >
                            {b.evExpected >= 0 ? '+' : ''}
                            {(b.evExpected * 100).toFixed(1)}%
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num tabular-nums text-slate-700 dark:text-slate-300">
                        {b.oddsAtBet.toFixed(2)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num tabular-nums text-slate-900 dark:text-slate-100">
                        {b.stake.toFixed(2)} €
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num tabular-nums text-slate-900 dark:text-slate-100">
                        {b.status === 'PENDING' ? '—' : `${b.payoutReturn.toFixed(2)} €`}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-num tabular-nums">
                        {b.status === 'PENDING' ? (
                          <span className="text-slate-400">—</span>
                        ) : (
                          <span
                            className={
                              b.netProfit >= 0
                                ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                                : 'text-rose-700 dark:text-rose-400'
                            }
                          >
                            {b.netProfit >= 0 ? `+${b.netProfit.toFixed(2)}` : b.netProfit.toFixed(2)} €
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap">
                        {b.status === 'PENDING' ? (
                          <span className="text-amber-700 dark:text-amber-400 font-medium">En attente</span>
                        ) : b.status === 'WON' ? (
                          <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                            Gagnant{b.winRank ? ` · ${b.winRank}` : ''}
                          </span>
                        ) : (
                          <span className="text-rose-700 dark:text-rose-400">Perdant</span>
                        )}
                      </td>
                      <td className="py-3 px-2.5 text-center whitespace-nowrap">
                        {outsideRec ? (
                          <span
                            title={
                              b.status === 'WON'
                                ? 'Pari hors recommandation Prob QG (gagnant)'
                                : b.status === 'LOST'
                                  ? 'Pari hors recommandation Prob QG (perdant)'
                                  : 'Pari hors recommandation Prob QG (en attente)'
                            }
                            className={`font-mono-num font-bold ${
                              b.status === 'WON'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : b.status === 'LOST'
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            M
                          </span>
                        ) : (
                          <span className="text-slate-300 dark:text-slate-600">—</span>
                        )}
                      </td>
                      <td className="py-3 pr-4 pl-1 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => void handleDeleteBet(b.id)}
                          title={b.status === 'PENDING' ? 'Annuler ce pari en attente' : 'Supprimer ce pari'}
                          className="text-slate-400 hover:text-rose-700 dark:hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
