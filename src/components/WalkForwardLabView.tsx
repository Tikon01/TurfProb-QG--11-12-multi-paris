import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, RefreshCw, RotateCcw, Save } from 'lucide-react';
import type { BetFormat, EngineConfig, MultiBetRiskProfile, TrackRecordSummary } from '../types/turf';
import {
  fetchSimulationBets,
  FORMAT_LABELS,
  fmtBrier,
  fmtEur,
  fmtInt,
  fmtLastSync,
  fmtPct,
  loadLocalEngineConfig,
  recalibrateEngine,
  resetEngine,
  resetSimulationLossLimit,
  saveEngineConfig,
  saveLocalEngineConfig,
} from '../lib/api';

interface WalkForwardLabViewProps {
  summary: TrackRecordSummary;
  onConfigDraftSaved: (cfg: EngineConfig, nextSummary?: TrackRecordSummary | null) => void;
  onNotify?: (message: string) => void;
  onSummaryUpdated: (next: TrackRecordSummary, message: string) => void;
}

const ALL_FORMATS: BetFormat[] = [
  'SIMPLE_GAGNANT',
  'SIMPLE_PLACE',
  'COUPLE_GAGNANT',
  'COUPLE_PLACE',
  'DEUX_SUR_QUATRE',
  'TRIO',
  'MULTI',
  'PICK5',
  'QUINTE',
];

export function WalkForwardLabView({
  summary,
  onConfigDraftSaved,
  onNotify,
  onSummaryUpdated,
}: WalkForwardLabViewProps) {
  const [config, setConfig] = useState<EngineConfig>(() => {
    const local = loadLocalEngineConfig();
    if (local && local.userCustomized && !summary.configUserCustomized) {
      return { ...local.config };
    }
    return { ...summary.config };
  });
  const [note, setNote] = useState('');
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(
    () => summary.configSavedAt ?? loadLocalEngineConfig()?.savedAt ?? null,
  );
  const [error, setError] = useState<string | null>(null);
  const [simWalletBankroll, setSimWalletBankroll] = useState<number>(200);
  const [simLossLocked, setSimLossLocked] = useState<boolean>(false);
  const [simLossBaseline, setSimLossBaseline] = useState<number>(200);
  const [simLossCurrent, setSimLossCurrent] = useState<number>(0);
  const [simLossTriggerFloor, setSimLossTriggerFloor] = useState<number | null>(null);
  const [resettingLossLimit, setResettingLossLimit] = useState<boolean>(false);
  const [multiBetExpanded, setMultiBetExpanded] = useState<boolean>(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveSeqRef = useRef(0);
  const pendingSaveRef = useRef(false);
  const latestDraftRef = useRef<EngineConfig>(config);
  const onConfigDraftSavedRef = useRef(onConfigDraftSaved);

  const applySimSnapshot = (res: Awaited<ReturnType<typeof fetchSimulationBets>> | null | undefined) => {
    if (!res) return;
    const bk = res.wallet?.currentBankroll;
    if (typeof bk === 'number' && Number.isFinite(bk) && bk > 0) {
      setSimWalletBankroll(bk);
    }
    const ab = res.autoBetting;
    setSimLossLocked(Boolean(ab?.lossLimitLocked));
    if (typeof ab?.lossLimitBaselineBankroll === 'number' && Number.isFinite(ab.lossLimitBaselineBankroll)) {
      setSimLossBaseline(ab.lossLimitBaselineBankroll);
    } else if (typeof bk === 'number' && Number.isFinite(bk)) {
      setSimLossBaseline(bk);
    }
    if (typeof ab?.lossLimitCurrentLossEur === 'number' && Number.isFinite(ab.lossLimitCurrentLossEur)) {
      setSimLossCurrent(ab.lossLimitCurrentLossEur);
    }
    setSimLossTriggerFloor(
      typeof ab?.lossLimitTriggerFloorEur === 'number' && Number.isFinite(ab.lossLimitTriggerFloorEur)
        ? ab.lossLimitTriggerFloorEur
        : null,
    );
  };

  useEffect(() => {
    let active = true;
    void fetchSimulationBets(false)
      .then((res) => {
        if (!active) return;
        applySimSnapshot(res);
      })
      .catch(() => null);
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    onConfigDraftSavedRef.current = onConfigDraftSaved;
  }, [onConfigDraftSaved]);

  useEffect(() => {
    if (pendingSaveRef.current) return;
    const local = loadLocalEngineConfig();
    if (local?.userCustomized && !summary.configUserCustomized) {
      return;
    }
    setConfig({ ...summary.config });
    latestDraftRef.current = { ...summary.config };
    if (summary.configSavedAt) setSavedAt(summary.configSavedAt);
  }, [summary.config, summary.configSavedAt, summary.configUserCustomized]);

  const updateConfig = (updater: (prev: EngineConfig) => EngineConfig) => {
    const seq = ++saveSeqRef.current;
    pendingSaveRef.current = true;
    setConfig((prev) => {
      const next = updater(prev);
      latestDraftRef.current = next;
      if ((next.autoLossLimitPct ?? 0) <= 0) {
        setSimLossLocked(false);
      }
      const localTs = saveLocalEngineConfig(next, new Date().toISOString(), true);
      setSavedAt(localTs);
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        void saveEngineConfig(next)
          .then((res) => {
            if (saveSeqRef.current === seq) {
              pendingSaveRef.current = false;
              const ts = res.configSavedAt ?? localTs;
              saveLocalEngineConfig(res.config, ts, true);
              setSavedAt(ts);
              onConfigDraftSavedRef.current(res.config, res.summary);
              void fetchSimulationBets(false).then(applySimSnapshot).catch(() => null);
            }
          })
          .catch(() => {
            if (saveSeqRef.current === seq) {
              pendingSaveRef.current = false;
            }
          });
      }, 200);
      return next;
    });
  };

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        const draft = latestDraftRef.current;
        saveLocalEngineConfig(draft, new Date().toISOString(), true);
        void saveEngineConfig(draft)
          .then((res) => {
            saveLocalEngineConfig(res.config, res.configSavedAt ?? new Date().toISOString(), true);
            onConfigDraftSavedRef.current(res.config, res.summary);
          })
          .catch(() => {
            onConfigDraftSavedRef.current(draft);
          });
      }
    };
  }, []);

  const toggleFormat = (format: BetFormat) => {
    updateConfig((prev) => {
      const exists = prev.enabledFormats.includes(format);
      if (exists && prev.enabledFormats.length === 1) return prev;
      return {
        ...prev,
        enabledFormats: exists
          ? prev.enabledFormats.filter((f) => f !== format)
          : [...prev.enabledFormats, format],
      };
    });
  };

  const handleSaveConfig = async () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    saveSeqRef.current++;
    pendingSaveRef.current = false;
    setSaving(true);
    setError(null);
    try {
      const localTs = saveLocalEngineConfig(config, new Date().toISOString(), true);
      const configChanged = JSON.stringify(config) !== JSON.stringify(summary.config);
      if (configChanged) {
        const next = await recalibrateEngine(
          config,
          note || 'Sauvegarde manuelle des réglages Walk-Forward',
        );
        const ts = next.configSavedAt ?? localTs;
        saveLocalEngineConfig(next.config, ts, true);
        setConfig({ ...next.config });
        latestDraftRef.current = { ...next.config };
        if ((next.config.autoLossLimitPct ?? 0) <= 0) {
          setSimLossLocked(false);
        }
        setSavedAt(ts);
        onSummaryUpdated(next, 'Réglages du moteur Walk-Forward sauvegardés et appliqués.');
        void fetchSimulationBets(false).then(applySimSnapshot).catch(() => null);
      } else {
        const res = await saveEngineConfig(config);
        const ts = res.configSavedAt ?? localTs;
        saveLocalEngineConfig(res.config, ts, true);
        if ((res.config.autoLossLimitPct ?? 0) <= 0) {
          setSimLossLocked(false);
        }
        setSavedAt(ts);
        onConfigDraftSaved(res.config, res.summary);
        onNotify?.('Réglages du moteur Walk-Forward sauvegardés et appliqués aux courses du jour.');
        void fetchSimulationBets(false).then(applySimSnapshot).catch(() => null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Échec de la sauvegarde des réglages');
    } finally {
      setSaving(false);
    }
  };

  const handleRecalculate = async () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    saveSeqRef.current++;
    pendingSaveRef.current = false;
    setRunning(true);
    setError(null);
    try {
      const next = await recalibrateEngine(config, note || undefined);
      const ts = next.configSavedAt ?? new Date().toISOString();
      saveLocalEngineConfig(next.config, ts, true);
      setConfig({ ...next.config });
      latestDraftRef.current = { ...next.config };
      if ((next.config.autoLossLimitPct ?? 0) <= 0) {
        setSimLossLocked(false);
      }
      setSavedAt(ts);
      setNote('');
      onSummaryUpdated(
        next,
        `Walk-Forward recalculé et enregistré (${fmtInt(next.datasetStats.totalRunners)} partants · ${fmtInt(next.datasetStats.finishedRaces)} courses intégrées) · ROI ${fmtPct(next.headline.v2CalRoiPct, true)}`,
      );
      void fetchSimulationBets(false).then(applySimSnapshot).catch(() => null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Échec du recalcul Walk-Forward');
    } finally {
      setRunning(false);
    }
  };

  const handleReset = async () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    saveSeqRef.current++;
    pendingSaveRef.current = false;
    setRunning(true);
    setError(null);
    try {
      const next = await resetEngine();
      const ts = next.configSavedAt ?? new Date().toISOString();
      saveLocalEngineConfig(next.config, ts, false);
      setConfig({ ...next.config });
      latestDraftRef.current = { ...next.config };
      setSimLossLocked(false);
      setSavedAt(ts);
      onSummaryUpdated(next, 'Paramètres optimaux Walk-Forward V2 restaurés.');
      void fetchSimulationBets(false).then(applySimSnapshot).catch(() => null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Échec de la réinitialisation');
    } finally {
      setRunning(false);
    }
  };

  const handleResetLossLimitFromLab = async () => {
    setResettingLossLimit(true);
    try {
      const updated = await resetSimulationLossLimit();
      applySimSnapshot(updated);
      onNotify?.(
        `Seuil de perte réinitialisé sur le portefeuille actuel (${updated.wallet.currentBankroll.toFixed(2)} €).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible de réinitialiser le seuil de perte.');
    } finally {
      setResettingLossLimit(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b border-slate-200 dark:border-slate-800 pb-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Moteur Walk-Forward & Hyperparamètres L2 / Kelly
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Chaque recalcul réentraîne les 8 modèles séparés (4 disciplines × Gagnant/Placé) jour après jour (J-1 → J)
            sur l’intégralité des {fmtInt(summary.datasetStats.totalRunners)} partants ({fmtInt(summary.datasetStats.finishedRaces)} courses terminées / {fmtInt(summary.datasetStats.totalRaces)} au total)
          </p>
        </div>
        <div className="flex flex-col items-end gap-1.5 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={running || saving}
              onClick={handleReset}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Réinitialiser
            </button>
            <button
              type="button"
              disabled={running || saving}
              onClick={handleSaveConfig}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-teal-800 dark:text-teal-200 bg-teal-50 dark:bg-teal-950/60 border border-teal-300 dark:border-teal-700 rounded-md hover:bg-teal-100 dark:hover:bg-teal-900/60 disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? 'Sauvegarde...' : 'Sauvegarder'}
            </button>
            <button
              type="button"
              disabled={running || saving}
              onClick={handleRecalculate}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${running ? 'animate-spin' : ''}`} />
              {running
                ? `Recalcul sur ${fmtInt(summary.datasetStats.totalRunners)} partants...`
                : 'Recalculer le Track-Record'}
            </button>
          </div>
          {savedAt && (
            <span className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
              Réglages sauvegardés : {fmtLastSync(savedAt)}
            </span>
          )}
        </div>
      </div>

      {error && (
        <div className="p-4 border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 rounded-md text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Current Live Result Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800 text-xs">
        <div className="p-4">
          <span className="text-slate-500 dark:text-slate-400">Dernier calcul</span>
          <p className="mt-1 text-base font-semibold font-mono-num text-slate-900 dark:text-slate-100">
            {summary.datasetStats.computeTimeMs} ms
          </p>
        </div>
        <div className="p-4">
          <span className="text-slate-500 dark:text-slate-400">Brier Gagnant</span>
          <p className="mt-1 text-base font-semibold font-mono-num text-slate-900 dark:text-slate-100">
            {fmtBrier(summary.headline.v2CalBrierWin)}
          </p>
        </div>
        <div className="p-4">
          <span className="text-slate-500 dark:text-slate-400">Brier Placé</span>
          <p className="mt-1 text-base font-semibold font-mono-num text-slate-900 dark:text-slate-100">
            {fmtBrier(summary.headline.v2CalBrierPlace)}
          </p>
        </div>
        <div className="p-4">
          <span className="text-slate-500 dark:text-slate-400">ROI Walk-Forward</span>
          <p className="mt-1 text-base font-semibold font-mono-num text-emerald-700 dark:text-emerald-400">
            {fmtPct(summary.headline.v2CalRoiPct, true)}
          </p>
        </div>
        <div className="p-4">
          <span className="text-slate-500 dark:text-slate-400">Profit net</span>
          <p className="mt-1 text-base font-semibold font-mono-num text-emerald-700 dark:text-emerald-400">
            {fmtEur(summary.headline.v2CalNetProfit, true)}
          </p>
        </div>
      </div>

      {/* Controls Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Optimization & Calibration */}
        <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-6 space-y-5">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Apprentissage supervisé L2 & calibration
          </h2>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
              Méthode de calibration hors-échantillon (tranches de cotes)
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(['NONE', 'PLATT', 'PLATT_ISOTONIC'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => updateConfig((prev) => ({ ...prev, calibrationMode: mode }))}
                  className={`px-3 py-2 text-xs font-medium rounded-md border transition-colors ${
                    config.calibrationMode === mode
                      ? 'bg-teal-700 text-white border-teal-700'
                      : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  {mode === 'NONE'
                    ? 'Brut (Sans)'
                    : mode === 'PLATT'
                      ? 'Platt seul'
                      : 'Platt + Isotonique'}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-4">
            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Régularisation L2 (λ)</span>
                <span className="font-mono-num text-slate-900 dark:text-slate-100">{config.l2Lambda.toFixed(4)}</span>
              </div>
              <input
                type="range"
                min={0.0005}
                max={0.03}
                step={0.0005}
                value={config.l2Lambda}
                onChange={(e) => updateConfig((p) => ({ ...p, l2Lambda: Number(e.target.value) }))}
                className="w-full accent-teal-700"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Taux d’apprentissage (η)</span>
                <span className="font-mono-num text-slate-900 dark:text-slate-100">
                  {config.learningRate.toFixed(3)}
                </span>
              </div>
              <input
                type="range"
                min={0.004}
                max={0.05}
                step={0.002}
                value={config.learningRate}
                onChange={(e) => updateConfig((p) => ({ ...p, learningRate: Number(e.target.value) }))}
                className="w-full accent-teal-700"
              />
            </div>

            <div className="p-3 rounded-md border border-teal-200 dark:border-teal-800/70 bg-teal-50/70 dark:bg-teal-950/30 text-xs space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-teal-900 dark:text-teal-200">
                  Réglage optimal recommandé : L2 = 0.0200 · η = 0.016
                </span>
                <button
                  type="button"
                  disabled={running || saving}
                  onClick={() =>
                    updateConfig((p) => ({
                      ...p,
                      l2Lambda: 0.02,
                      learningRate: 0.016,
                      calibrationMode: 'PLATT_ISOTONIC',
                    }))
                  }
                  className="px-2.5 py-1 text-[11px] font-medium rounded bg-teal-700 hover:bg-teal-800 text-white disabled:opacity-50 cursor-pointer"
                >
                  Appliquer optimal
                </button>
              </div>
              <p className="text-[11px] leading-relaxed text-teal-800/90 dark:text-teal-300/90">
                Une L2 renforcée (0.015–0.025) filtre le bruit quotidien et évite de sur-surpondérer des cotes instables,
                tandis qu’un taux η modéré (0.014–0.018) permet au modèle d’apprendre vite des erreurs récentes sans
                osciller.
              </p>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Note d’audit (enregistrée dans calibration_logs)
              </label>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Ex: Test régularisation L2 renforcée sur Trot Attelé..."
                className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>
          </div>
        </section>

        {/* Kelly Sizing & EV Thresholds */}
        <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-6 space-y-5">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Seuils EV séparés &amp; gestion de mise Kelly fractionné
          </h2>

          <div className="space-y-4">
            <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  Ouverture des paris recommandés Prob QG
                </span>
                <span className="font-mono-num font-semibold text-teal-800 dark:text-teal-300">
                  {config.recommendationOpenness ?? 50} % ·{' '}
                  {(config.recommendationOpenness ?? 50) <= 25
                    ? 'Strict (Historique)'
                    : (config.recommendationOpenness ?? 50) <= 65
                      ? 'Équilibré Pro'
                      : 'Ouvert (Haut Volume)'}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={config.recommendationOpenness ?? 50}
                onChange={(e) =>
                  updateConfig((p) => ({ ...p, recommendationOpenness: Number(e.target.value) }))
                }
                className="w-full accent-teal-700 cursor-pointer"
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Pilote l’élasticité des seuils EV, la zone 2.1–3.2, l’arrondi mise base PMU et les tickets combinés.
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {(
                    [
                      [0, 'Strict'],
                      [50, 'Équilibré'],
                      [100, 'Ouvert'],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => updateConfig((p) => ({ ...p, recommendationOpenness: val }))}
                      className={`px-2 py-0.5 text-[11px] font-medium rounded border cursor-pointer transition-colors ${
                        (config.recommendationOpenness ?? 50) === val
                          ? 'bg-teal-700 text-white border-teal-700'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Priorité automatique aux formats à fort taux (courses ouvertes)
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Sur courses ouvertes ou ≥ 13 partants : privilégie Simple Placé, Couplé Placé et 2sur4 et resserre le Simple Gagnant. Activez ou désactivez puis recalculez pour mesurer l’impact réel sur le Track-Record.
                </div>
              </div>
              <button
                type="button"
                aria-pressed={config.prioritizeHighHitFormats !== false}
                onClick={() =>
                  updateConfig((p) => ({
                    ...p,
                    prioritizeHighHitFormats: !(p.prioritizeHighHitFormats !== false),
                  }))
                }
                className={`px-3.5 py-1.5 text-xs font-semibold rounded border shrink-0 cursor-pointer transition-colors ${
                  config.prioritizeHighHitFormats !== false
                    ? 'bg-teal-700 hover:bg-teal-800 text-white border-teal-700'
                    : 'bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                }`}
              >
                {config.prioritizeHighHitFormats !== false ? 'Activé' : 'Désactivé'}
              </button>
            </div>

            <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Filtre anti-dérive tardive
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Écarte les chevaux en dérive marquée entre T-30, T-5 et le départ afin d’éviter les faux signaux d’EV gonflés par la hausse tardive des cotes. Activez ou désactivez puis recalculez pour vérifier l’efficacité.
                </div>
              </div>
              <button
                type="button"
                aria-pressed={config.antiLateDriftFilter === true}
                onClick={() =>
                  updateConfig((p) => ({
                    ...p,
                    antiLateDriftFilter: !(p.antiLateDriftFilter === true),
                  }))
                }
                className={`px-3.5 py-1.5 text-xs font-semibold rounded border shrink-0 cursor-pointer transition-colors ${
                  config.antiLateDriftFilter === true
                    ? 'bg-teal-700 hover:bg-teal-800 text-white border-teal-700'
                    : 'bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                }`}
              >
                {config.antiLateDriftFilter === true ? 'Activé' : 'Désactivé'}
              </button>
            </div>

            <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  Seuil min de probabilité de victoire du pari
                </span>
                <span className="font-mono-num font-semibold text-teal-800 dark:text-teal-300">
                  {Math.round((config.minBetWinProb ?? 0) * 100)} % ·{' '}
                  {(config.minBetWinProb ?? 0) <= 0.001
                    ? 'Filtre off'
                    : (config.minBetWinProb ?? 0) < 0.15
                      ? 'Souple'
                      : (config.minBetWinProb ?? 0) <= 0.25
                        ? 'Recommandé (Équilibre)'
                        : 'Sélectif (Haute réussite)'}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={0.75}
                step={0.01}
                value={config.minBetWinProb ?? 0}
                onChange={(e) =>
                  updateConfig((p) => ({
                    ...p,
                    minBetWinProb: Number(Number(e.target.value).toFixed(2)),
                  }))
                }
                className="w-full accent-teal-700 cursor-pointer"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Exige une probabilité modèle minimale sur chaque ticket avant sélection (Simple, Couplé, 2sur4, Trio, Multi…).
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {(
                    [
                      [0, '0% (Off)'],
                      [0.15, '15%'],
                      [0.25, '25%'],
                      [0.35, '35%'],
                      [0.5, '50%'],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => updateConfig((p) => ({ ...p, minBetWinProb: val }))}
                      className={`px-2 py-0.5 text-[11px] font-medium rounded border cursor-pointer transition-colors whitespace-nowrap ${
                        Math.abs((config.minBetWinProb ?? 0) - val) < 0.005
                          ? 'bg-teal-700 text-white border-teal-700'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Fraction de Kelly (α)</span>
                <span className="font-mono-num text-slate-900 dark:text-slate-100">
                  {Math.round(config.kellyFraction * 100)} % Kelly
                </span>
              </div>
              <input
                type="range"
                min={0.05}
                max={0.6}
                step={0.05}
                value={config.kellyFraction}
                onChange={(e) => updateConfig((p) => ({ ...p, kellyFraction: Number(e.target.value) }))}
                className="w-full accent-teal-700"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  EV min Gagnant (%)
                </label>
                <input
                  type="number"
                  min={1}
                  max={35}
                  step={1}
                  value={Math.round(config.minEvWin * 100)}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) updateConfig((p) => ({ ...p, minEvWin: Math.max(0.01, Math.min(0.35, v / 100)) }));
                  }}
                  className="w-full px-3 py-1.5 text-sm font-mono-num bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  EV min Placé (%)
                </label>
                <input
                  type="number"
                  min={1}
                  max={30}
                  step={1}
                  value={Math.round(config.minEvPlace * 100)}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) updateConfig((p) => ({ ...p, minEvPlace: Math.max(0.01, Math.min(0.3, v / 100)) }));
                  }}
                  className="w-full px-3 py-1.5 text-sm font-mono-num bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  EV min Exotiques (%)
                </label>
                <input
                  type="number"
                  min={2}
                  max={45}
                  step={1}
                  value={Math.round(config.minEvExotic * 100)}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) updateConfig((p) => ({ ...p, minEvExotic: Math.max(0.02, Math.min(0.45, v / 100)) }));
                  }}
                  className="w-full px-3 py-1.5 text-sm font-mono-num bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Bankroll de référence (€)
                </label>
                <input
                  type="number"
                  min={50}
                  max={50000}
                  step={50}
                  value={config.bankroll}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) updateConfig((p) => ({ ...p, bankroll: Math.max(50, Math.min(50000, v)) }));
                  }}
                  className="w-full px-3 py-1.5 text-sm font-mono-num bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md"
                />
                <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                  {([100, 200, 500, 1000] as const).map((bk) => (
                    <button
                      key={bk}
                      type="button"
                      onClick={() => updateConfig((p) => ({ ...p, bankroll: bk }))}
                      className={`px-2 py-0.5 text-[11px] font-mono-num rounded border cursor-pointer transition-colors ${
                        Math.abs(config.bankroll - bk) < 1
                          ? 'bg-teal-700 text-white border-teal-700'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {bk} €
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Plafond mise global (% BK)
                </label>
                <input
                  type="number"
                  min={0.5}
                  max={6}
                  step={0.5}
                  value={Number((config.maxStakePct * 100).toFixed(1))}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) updateConfig((p) => ({ ...p, maxStakePct: Math.max(0.005, Math.min(0.06, v / 100)) }));
                  }}
                  className="w-full px-3 py-1.5 text-sm font-mono-num bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md"
                />
              </div>
            </div>

            <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  Ajustement global des mises souhaitées
                </span>
                <span className="font-mono-num font-semibold text-teal-800 dark:text-teal-300">
                  {Math.round(config.stakeScalePct ?? 100)} % ·{' '}
                  {(config.stakeScalePct ?? 100) <= 0
                    ? '0 € (Aucun ticket)'
                    : `${((config.bankroll * (config.maxStakePct ?? 0.03) * (config.stakeScalePct ?? 100)) / 100).toFixed(1)} € max/ticket`}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={Math.max(0, Math.min(100, Math.round(config.stakeScalePct ?? 100)))}
                onChange={(e) =>
                  updateConfig((p) => ({
                    ...p,
                    stakeScalePct: Math.max(0, Math.min(100, Math.round(Number(e.target.value)))),
                  }))
                }
                className="w-full accent-teal-700 cursor-pointer"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Modifie proportionnellement les mises recommandées (Kelly &amp; Scénarios Multi-Paris) de 0 % à 100 %.
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {(
                    [
                      [0, '0% (Off)'],
                      [25, '25%'],
                      [50, '50%'],
                      [75, '75%'],
                      [100, '100%'],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => updateConfig((p) => ({ ...p, stakeScalePct: val }))}
                      className={`px-2 py-0.5 text-[11px] font-medium rounded border cursor-pointer transition-colors whitespace-nowrap ${
                        Math.round(config.stakeScalePct ?? 100) === val
                          ? 'bg-teal-700 text-white border-teal-700'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Active PMU Formats */}
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
            <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
              Formats PMU actifs dans le sélecteur
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {ALL_FORMATS.map((fmt) => {
                const active = config.enabledFormats.includes(fmt);
                return (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => toggleFormat(fmt)}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded border text-left transition-colors ${
                      active
                        ? 'bg-teal-50 dark:bg-teal-950/60 text-teal-900 dark:text-teal-200 border-teal-400 dark:border-teal-700'
                        : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    {FORMAT_LABELS[fmt]}
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      </div>

      {/* Section: Limites de mise automatique */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Limites de mise
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Garde-fous stricts appliqués aux validations automatiques (selon le délai « Dernier pari avant départ » du simulateur) sur le portefeuille de simulation (actuellement {fmtEur(simWalletBankroll)}).
            </p>
          </div>
          {(config.autoLossLimitPct ?? 0) > 0 && simLossLocked && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-rose-700 dark:text-rose-400 whitespace-nowrap">
                Seuil atteint ({fmtEur(simLossCurrent)} perdu · mises auto bloquées)
              </span>
              <button
                type="button"
                disabled={resettingLossLimit}
                onClick={() => void handleResetLossLimitFromLab()}
                className="px-2.5 py-1 text-[11px] font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-60 rounded border border-rose-700 cursor-pointer whitespace-nowrap"
              >
                {resettingLossLimit ? 'Reset...' : 'Reset seuil perte'}
              </button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Mise max quotidienne (€) */}
          <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/40 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                Mise max quotidienne
              </span>
              <span className="font-mono-num font-bold text-slate-900 dark:text-slate-100">
                {(config.maxDailyAutoStakeEur ?? 0) <= 0
                  ? 'Illimitée (0 €)'
                  : `${Math.round(config.maxDailyAutoStakeEur ?? 0)} € / jour`}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={200}
              step={5}
              value={Math.min(200, Math.max(0, Math.round(config.maxDailyAutoStakeEur ?? 0)))}
              onChange={(e) =>
                updateConfig((p) => ({
                  ...p,
                  maxDailyAutoStakeEur: Math.max(0, Math.round(Number(e.target.value))),
                }))
              }
              className="w-full accent-teal-700 cursor-pointer"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Plafond journalier en € empêchant les mises automatiques de dépasser ce montant cumulé sur la journée.
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                {(
                  [
                    [0, 'Illimitée'],
                    [20, '20 €'],
                    [40, '40 €'],
                    [60, '60 €'],
                    [100, '100 €'],
                  ] as const
                ).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => updateConfig((p) => ({ ...p, maxDailyAutoStakeEur: val }))}
                    className={`px-2 py-0.5 text-[11px] font-medium rounded border cursor-pointer transition-colors whitespace-nowrap ${
                      Math.abs((config.maxDailyAutoStakeEur ?? 0) - val) < 0.5
                        ? 'bg-teal-700 text-white border-teal-700'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Limite perte (% portefeuille actuel de simulation) */}
          <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/40 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                Limite perte (% portefeuille simulation)
              </span>
              <span className="font-mono-num font-bold text-slate-900 dark:text-slate-100">
                {(config.autoLossLimitPct ?? 0) <= 0
                  ? 'Désactivée (0 %)'
                  : `${Math.round((config.autoLossLimitPct ?? 0) * 100)} % (-${fmtEur(simLossBaseline * (config.autoLossLimitPct ?? 0))})`}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={0.6}
              step={0.01}
              value={Math.min(0.6, Math.max(0, Number((config.autoLossLimitPct ?? 0).toFixed(2))))}
              onChange={(e) =>
                updateConfig((p) => ({
                  ...p,
                  autoLossLimitPct: Number(Number(e.target.value).toFixed(2)),
                }))
              }
              className="w-full accent-teal-700 cursor-pointer"
            />
            {(config.autoLossLimitPct ?? 0) > 0 && (
              <div className="text-[11px] font-mono-num text-slate-600 dark:text-slate-300 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Base : {fmtEur(simLossBaseline)} · Plancher blocage :{' '}
                  {fmtEur(
                    simLossTriggerFloor ??
                      Math.max(0, simLossBaseline - simLossBaseline * (config.autoLossLimitPct ?? 0)),
                  )}
                </span>
                <span
                  className={
                    simLossLocked
                      ? 'font-semibold text-rose-700 dark:text-rose-400'
                      : 'text-slate-600 dark:text-slate-400'
                  }
                >
                  Perte actuelle : {fmtEur(simLossCurrent)}
                  {simLossLocked ? ' (bloqué)' : ''}
                </span>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Si les pertes réelles atteignent ce % du portefeuille de référence, toute mise auto est bloquée jusqu’au clic sur « Reset seuil perte ».
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                {(
                  [
                    [0, 'Off'],
                    [0.1, '10 %'],
                    [0.15, '15 %'],
                    [0.2, '20 %'],
                    [0.3, '30 %'],
                  ] as const
                ).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => updateConfig((p) => ({ ...p, autoLossLimitPct: val }))}
                    className={`px-2 py-0.5 text-[11px] font-medium rounded border cursor-pointer transition-colors whitespace-nowrap ${
                      Math.abs((config.autoLossLimitPct ?? 0) - val) < 0.005
                        ? 'bg-teal-700 text-white border-teal-700'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Section 3: Multi-Paris, Dutching & Gestion de Risque Quotidien (Réduit par défaut) */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
        <button
          type="button"
          onClick={() => setMultiBetExpanded((prev) => !prev)}
          aria-expanded={multiBetExpanded}
          className="w-full p-6 text-left flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
        >
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Optimisation Multi-Paris, Dutching &amp; Risque Quotidien
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Paramètre directement l’optimiseur de scénarios quotidiens (Dutching Multi-Bases, Bouclier Placé, Champ
              Réduit Flexi, Kelly Multi-Issues et Stop-Loss journalier).
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md whitespace-nowrap shrink-0 self-start sm:self-center">
            {multiBetExpanded ? (
              <>
                Réduire <ChevronUp className="w-3.5 h-3.5" />
              </>
            ) : (
              <>
                Déployer <ChevronDown className="w-3.5 h-3.5" />
              </>
            )}
          </span>
        </button>

        {multiBetExpanded && (
          <div className="px-6 pb-6 pt-5 border-t border-slate-100 dark:border-slate-800">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                Profil de construction des scénarios
              </label>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    ['CONSERVATIVE', 'Prudent (Régularité)'],
                    ['BALANCED', 'Équilibré (Pro)'],
                    ['AGGRESSIVE', 'Dynamique (Rapports)'],
                  ] as Array<[MultiBetRiskProfile, string]>
                ).map(([mode, lbl]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => updateConfig((p) => ({ ...p, multiBetMode: mode }))}
                    className={`px-3 py-2 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                      (config.multiBetMode ?? 'BALANCED') === mode
                        ? 'bg-teal-700 text-white border-teal-700'
                        : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Chevaux max en Dutching
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {([2, 3] as const).map((cnt) => (
                    <button
                      key={cnt}
                      type="button"
                      onClick={() => updateConfig((p) => ({ ...p, dutchingMaxRunners: cnt }))}
                      className={`py-1.5 text-xs font-mono-num font-medium rounded border cursor-pointer ${
                        (config.dutchingMaxRunners ?? 3) === cnt
                          ? 'bg-teal-700 text-white border-teal-700'
                          : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      {cnt} chevaux
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Associés Champ Réduit (X)
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  {([2, 3, 4] as const).map((cnt) => (
                    <button
                      key={cnt}
                      type="button"
                      onClick={() => updateConfig((p) => ({ ...p, champReduitMaxAssoc: cnt }))}
                      className={`py-1.5 text-xs font-mono-num font-medium rounded border cursor-pointer ${
                        (config.champReduitMaxAssoc ?? 3) === cnt
                          ? 'bg-teal-700 text-white border-teal-700'
                          : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      +{cnt}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <label className="flex items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 cursor-pointer">
              <div>
                <span className="block text-xs font-medium text-slate-800 dark:text-slate-200">
                  Flexi 50 % automatique sur combinés multi-chevaux
                </span>
                <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                  Divise le coût du Champ Réduit (Couplé, Trio, Multi) tout en couvrant plus d’associés
                </span>
              </div>
              <input
                type="checkbox"
                checked={config.preferFlexi !== false}
                onChange={(e) => updateConfig((p) => ({ ...p, preferFlexi: e.target.checked }))}
                className="w-4 h-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
              />
            </label>
          </div>

          <div className="space-y-4">
            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Probabilité minimale de gain par scénario
                </span>
                <span className="font-mono-num text-slate-900 dark:text-slate-100">
                  {Math.round((config.minScenarioHitProb ?? 0.48) * 100)} %
                </span>
              </div>
              <input
                type="range"
                min={0.25}
                max={0.75}
                step={0.01}
                value={config.minScenarioHitProb ?? 0.48}
                onChange={(e) => updateConfig((p) => ({ ...p, minScenarioHitProb: Number(e.target.value) }))}
                className="w-full accent-teal-700"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Enveloppe quotidienne maximale (% Bankroll / jour)
                </span>
                <span className="font-mono-num text-slate-900 dark:text-slate-100">
                  {Math.round((config.dailyBudgetPct ?? 0.16) * 100)} % BK ({fmtEur(config.bankroll * (config.dailyBudgetPct ?? 0.16))})
                </span>
              </div>
              <input
                type="range"
                min={0.05}
                max={0.35}
                step={0.01}
                value={config.dailyBudgetPct ?? 0.16}
                onChange={(e) => updateConfig((p) => ({ ...p, dailyBudgetPct: Number(e.target.value) }))}
                className="w-full accent-teal-700"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Stop-Loss quotidien (% Bankroll / jour)
                </span>
                <span className="font-mono-num text-slate-900 dark:text-slate-100">
                  {Math.round((config.dailyStopLossPct ?? 0.1) * 100)} % BK (-{fmtEur(config.bankroll * (config.dailyStopLossPct ?? 0.1))})
                </span>
              </div>
              <input
                type="range"
                min={0.03}
                max={0.25}
                step={0.01}
                value={config.dailyStopLossPct ?? 0.1}
                onChange={(e) => updateConfig((p) => ({ ...p, dailyStopLossPct: Number(e.target.value) }))}
                className="w-full accent-teal-700"
              />
            </div>
          </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
