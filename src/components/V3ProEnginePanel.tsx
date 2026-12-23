import { useState } from 'react';
import {
  Award,
  ChevronDown,
  ChevronUp,
  Cpu,
  Filter,
  Layers,
  RefreshCw,
  Shield,
  Sliders,
  Target,
  TrendingUp,
} from 'lucide-react';
import type { EngineConfig, TrackRecordSummary } from '../types/turf';

interface V3ProEnginePanelProps {
  config: EngineConfig;
  summary: TrackRecordSummary;
  busy: boolean;
  onUpdateConfig: (updater: (prev: EngineConfig) => EngineConfig) => void;
  onRecalculate: () => void;
}

interface V3Preset {
  id: 'prudent' | 'balanced' | 'alpha' | 'high_hit';
  label: string;
  badge: string;
  description: string;
  metricsHint: string;
  icon: typeof Shield;
  patch: Partial<EngineConfig>;
  matches: (c: EngineConfig) => boolean;
}

const V3_PRESETS: V3Preset[] = [
  {
    id: 'prudent',
    label: 'Prudent / Régulier',
    badge: 'DD minimal',
    description: 'Sélection stricte + anti-dérive + plafond 5 % BK par course pour lisser la courbe.',
    metricsHint: 'Sharpe élevé · Drawdown réduit',
    icon: Shield,
    patch: {
      recommendationOpenness: 55,
      kellyFraction: 0.2,
      maxStakePct: 0.025,
      maxRaceExposurePct: 0.05,
      antiLateDriftFilter: true,
      focusTopModelHighHit: false,
      prioritizeHighHitFormats: true,
      excludeUnpredictableRaces: true,
      dynamicBankrollCompounding: true,
      enableEnsembleModel: true,
      ensembleWeight: 0.25,
      enablePariMutuelPoolModel: true,
      enablePortfolioKelly: true,
      enableRegimeFilter: true,
      enableClvCalibration: true,
    },
    matches: (c) =>
      c.focusTopModelHighHit !== true &&
      c.antiLateDriftFilter === true &&
      Math.round(c.recommendationOpenness ?? 75) <= 60 &&
      Math.abs((c.maxRaceExposurePct ?? 0.07) - 0.05) < 0.005,
  },
  {
    id: 'balanced',
    label: 'Équilibré Pro',
    badge: 'Recommandé',
    description: 'Toutes les règles pro actives (Elo, rythme, flux Placé, élagage & Kelly dynamique).',
    metricsHint: 'Meilleur compromis global',
    icon: Award,
    patch: {
      recommendationOpenness: 75,
      kellyFraction: 0.25,
      maxStakePct: 0.03,
      maxRaceExposurePct: 0.07,
      antiLateDriftFilter: false,
      focusTopModelHighHit: false,
      prioritizeHighHitFormats: true,
      excludeUnpredictableRaces: true,
      dynamicBankrollCompounding: true,
      enableEnsembleModel: true,
      ensembleWeight: 0.22,
      enablePariMutuelPoolModel: true,
      enablePortfolioKelly: true,
      enableRegimeFilter: true,
      enableClvCalibration: true,
    },
    matches: (c) =>
      c.focusTopModelHighHit !== true &&
      c.antiLateDriftFilter !== true &&
      Math.round(c.recommendationOpenness ?? 75) === 75 &&
      Math.abs(c.kellyFraction - 0.25) < 0.01 &&
      c.enableEnsembleModel !== false &&
      c.enablePariMutuelPoolModel !== false &&
      c.enablePortfolioKelly !== false &&
      c.enableRegimeFilter !== false &&
      c.enableClvCalibration !== false,
  },
  {
    id: 'alpha',
    label: 'Rendement Max',
    badge: 'Alpha+',
    description: 'Poids ensembliste renforcé (28 %), ouverture 80 % et exposition 9 % BK pour maximiser le profit net.',
    metricsHint: 'Volume & gain net max',
    icon: TrendingUp,
    patch: {
      recommendationOpenness: 80,
      kellyFraction: 0.3,
      maxStakePct: 0.035,
      maxRaceExposurePct: 0.09,
      antiLateDriftFilter: false,
      focusTopModelHighHit: false,
      prioritizeHighHitFormats: true,
      excludeUnpredictableRaces: true,
      dynamicBankrollCompounding: true,
      enableEnsembleModel: true,
      ensembleWeight: 0.28,
      enablePariMutuelPoolModel: true,
      enablePortfolioKelly: true,
      enableRegimeFilter: true,
      enableClvCalibration: true,
    },
    matches: (c) =>
      c.focusTopModelHighHit !== true &&
      Math.round(c.recommendationOpenness ?? 75) >= 80 &&
      c.kellyFraction >= 0.29 &&
      (c.maxRaceExposurePct ?? 0.07) >= 0.085,
  },
  {
    id: 'high_hit',
    label: 'Haute Précision',
    badge: 'Placé & N°1',
    description: 'Priorité au Simple Placé et au cheval N°1 du modèle contre favori marché pour toucher plus souvent.',
    metricsHint: 'Taux de réussite maximal',
    icon: Target,
    patch: {
      focusTopModelHighHit: true,
      prioritizeHighHitFormats: true,
      excludeUnpredictableRaces: true,
      dynamicBankrollCompounding: true,
      recommendationOpenness: 75,
      kellyFraction: 0.25,
      maxStakePct: 0.03,
      maxRaceExposurePct: 0.07,
      antiLateDriftFilter: false,
      enableEnsembleModel: true,
      ensembleWeight: 0.25,
      enablePariMutuelPoolModel: true,
      enablePortfolioKelly: true,
      enableRegimeFilter: true,
      enableClvCalibration: true,
    },
    matches: (c) => c.focusTopModelHighHit === true,
  },
];

export function V3ProEnginePanel({
  config,
  summary,
  busy,
  onUpdateConfig,
  onRecalculate,
}: V3ProEnginePanelProps) {
  const [expertOpen, setExpertOpen] = useState(false);

  const enableEnsemble = config.enableEnsembleModel !== false;
  const ensembleWeight =
    typeof config.ensembleWeight === 'number' && Number.isFinite(config.ensembleWeight)
      ? config.ensembleWeight
      : 0.22;
  const enablePoolModel = config.enablePariMutuelPoolModel !== false;
  const enablePortfolioKelly = config.enablePortfolioKelly !== false;
  const maxRaceExposurePct =
    typeof config.maxRaceExposurePct === 'number' && Number.isFinite(config.maxRaceExposurePct)
      ? config.maxRaceExposurePct
      : 0.07;
  const enableRegimeFilter = config.enableRegimeFilter !== false;
  const enableClvCalibration = config.enableClvCalibration !== false;
  const excludeUnpredictable = config.excludeUnpredictableRaces !== false;
  const dynamicCompounding = config.dynamicBankrollCompounding !== false;

  const activeBlocks =
    (enableEnsemble ? 1 : 0) +
    (enablePoolModel ? 1 : 0) +
    (enablePortfolioKelly ? 1 : 0) +
    (enableRegimeFilter ? 1 : 0) +
    (enableClvCalibration ? 1 : 0);

  const qh = summary.v3QuantHealth;
  const hasUnrecalculatedV3Diff =
    (config.enableEnsembleModel !== false) !== (summary.config.enableEnsembleModel !== false) ||
    Math.abs((config.ensembleWeight ?? 0.22) - (summary.config.ensembleWeight ?? 0.22)) > 0.005 ||
    (config.enablePariMutuelPoolModel !== false) !== (summary.config.enablePariMutuelPoolModel !== false) ||
    (config.enablePortfolioKelly !== false) !== (summary.config.enablePortfolioKelly !== false) ||
    Math.abs((config.maxRaceExposurePct ?? 0.07) - (summary.config.maxRaceExposurePct ?? 0.07)) > 0.004 ||
    (config.enableRegimeFilter !== false) !== (summary.config.enableRegimeFilter !== false) ||
    (config.enableClvCalibration !== false) !== (summary.config.enableClvCalibration !== false) ||
    (config.excludeUnpredictableRaces !== false) !== (summary.config.excludeUnpredictableRaces !== false) ||
    (config.dynamicBankrollCompounding !== false) !== (summary.config.dynamicBankrollCompounding !== false) ||
    (config.focusTopModelHighHit === true) !== (summary.config.focusTopModelHighHit === true);

  const blocks: Array<{
    key: keyof EngineConfig;
    num: string;
    title: string;
    subtitle: string;
    enabled: boolean;
  }> = [
    {
      key: 'enableEnsembleModel',
      num: 'Bloc 1',
      title: 'Ensembliste 24× + Elo + Rythme + Plackett-Luce',
      subtitle:
        'Combine 24 interactions non-linéaires, Elo chronologique des adversaires, scénario d’allure et classement 1er→2e→3e.',
      enabled: enableEnsemble,
    },
    {
      key: 'enablePariMutuelPoolModel',
      num: 'Bloc 2',
      title: 'Pari-Mutuel Henery + Arbitrage Rapports Probables',
      subtitle:
        'Exposants Placé par discipline, détection du flux Placé/Gagnant, arbitrage des masses exotiques et garde slippage.',
      enabled: enablePoolModel,
    },
    {
      key: 'enablePortfolioKelly',
      num: 'Bloc 3',
      title: 'Portfolio Kelly Conjoint + Dutching Pro 2 Chevaux',
      subtitle:
        'Réduit automatiquement les mises corrélées, active le dutching pro 2 chevaux si pertinent et freine en drawdown.',
      enabled: enablePortfolioKelly,
    },
    {
      key: 'enableRegimeFilter',
      num: 'Bloc 4',
      title: 'Filtre de Convergence Multi-Modèles',
      subtitle:
        'Exige l’alignement entre Fondamental pur, Linéaire et V3 Pro : surclasse les signaux convergents et filtre les divergences.',
      enabled: enableRegimeFilter,
    },
    {
      key: 'enableClvCalibration',
      num: 'Bloc 5',
      title: 'Calibration Favourite-Longshot & Suivi CLV',
      subtitle:
        'Corrige en continu la surconfiance par (discipline × tranche de cotes) et suit la valeur battant la cote de clôture.',
      enabled: enableClvCalibration,
    },
  ];

  return (
    <section className="border border-teal-200 dark:border-teal-900/70 rounded-xl bg-white dark:bg-slate-900 overflow-hidden shadow-xs">
      {/* Header */}
      <div className="px-5 py-4 bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg bg-teal-700 text-white flex items-center justify-center shrink-0 mt-0.5">
            <Cpu className="w-4.5 h-4.5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Moteur Quantitatif V3 Pro — Pilotage Automatique
              </h2>
              <span className="px-2 py-0.5 text-[11px] font-mono-num font-semibold rounded bg-teal-100 dark:bg-teal-950 text-teal-800 dark:text-teal-300 border border-teal-300/70 dark:border-teal-800">
                {activeBlocks}/5 blocs actifs
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
              Toutes les règles professionnelles (Elo adversaires, flux Placé/Gagnant, rythme, arbitrage des masses, dutching 2 chevaux) tournent automatiquement en arrière-plan.
            </p>
          </div>
        </div>

        {hasUnrecalculatedV3Diff && (
          <button
            type="button"
            disabled={busy}
            onClick={onRecalculate}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md disabled:opacity-50 whitespace-nowrap cursor-pointer shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            Recalculer l’impact V3 Pro
          </button>
        )}
      </div>

      <div className="p-5 space-y-5">
        {/* Quant Health KPI Strip */}
        {qh && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs font-mono-num">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 px-3 py-2.5">
              <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">T-Stat ROI (OOS)</div>
              <div className="mt-0.5 flex items-baseline gap-1.5">
                <span
                  className={`text-sm font-semibold ${
                    qh.tStatRoi >= 2.0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : qh.tStatRoi >= 1.0
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-slate-700 dark:text-slate-300'
                  }`}
                >
                  t = {qh.tStatRoi.toFixed(2)}
                </span>
                <span className="text-[10px] font-sans text-slate-500 dark:text-slate-400">
                  {qh.tStatRoi >= 3.0 ? 'p < 0.001' : qh.tStatRoi >= 1.96 ? 'p < 0.05' : 'échantillon'}
                </span>
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 px-3 py-2.5">
              <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">CLV moyen (Beat SP)</div>
              <div className="mt-0.5 flex items-baseline gap-1.5">
                <span
                  className={`text-sm font-semibold ${
                    (qh.avgClvPct ?? 0) >= 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  {(qh.avgClvPct ?? 0) >= 0 ? '+' : ''}
                  {(qh.avgClvPct ?? 0).toFixed(1)} %
                </span>
                {(qh.clvSampleSize ?? 0) > 0 && (
                  <span className="text-[10px] font-sans text-slate-500 dark:text-slate-400">
                    {(qh.beatSpRatePct ?? 0).toFixed(0)} % SP
                  </span>
                )}
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 px-3 py-2.5">
              <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Brier Gagnant vs Marché</div>
              <div className="mt-0.5 flex items-baseline gap-1.5">
                <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {qh.v3BrierWin.toFixed(5)}
                </span>
                <span
                  className={`text-[10px] ${
                    qh.brierVsMarketGainPct >= 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  ({qh.brierVsMarketGainPct >= 0 ? '+' : ''}
                  {qh.brierVsMarketGainPct.toFixed(2)} %)
                </span>
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 px-3 py-2.5">
              <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Convergence Ensembliste</div>
              <div className="mt-0.5 text-sm font-semibold text-teal-700 dark:text-teal-400">
                {qh.avgEnsembleAgreementPct.toFixed(1)} %
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 px-3 py-2.5">
              <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Imprévisibles filtrées</div>
              <div className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                {qh.unpredictableRacesFiltered ?? 0}{' '}
                <span className="text-[10px] font-sans font-normal text-slate-500 dark:text-slate-400">
                  évitées
                </span>
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 px-3 py-2.5">
              <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">
                {dynamicCompounding && typeof qh.compoundedFinalBankroll === 'number'
                  ? 'Bankroll capitalisée'
                  : 'Courses protégées Kelly'}
              </div>
              <div className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                {dynamicCompounding && typeof qh.compoundedFinalBankroll === 'number' ? (
                  <>
                    {qh.compoundedFinalBankroll.toFixed(0)} €{' '}
                    <span className="text-[10px] font-sans font-normal text-slate-500 dark:text-slate-400">
                      ({qh.portfolioKellyCappedRaces} cap.)
                    </span>
                  </>
                ) : (
                  <>
                    {qh.portfolioKellyCappedRaces}{' '}
                    <span className="text-[10px] font-sans font-normal text-slate-500 dark:text-slate-400">
                      plafonnées
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {/* 4 One-Click Strategy Presets */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              Choisir un style de jeu (1 clic)
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Sauvegarde cloud automatique
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {V3_PRESETS.map((preset) => {
              const Icon = preset.icon;
              const isActive = preset.matches(config);
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={busy}
                  onClick={() => onUpdateConfig((prev) => ({ ...prev, ...preset.patch }))}
                  className={`text-left p-3.5 rounded-lg border transition-all cursor-pointer disabled:opacity-50 ${
                    isActive
                      ? 'border-teal-600 dark:border-teal-500 bg-teal-50/80 dark:bg-teal-950/40 ring-1 ring-teal-600/30'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-teal-400 dark:hover:border-teal-700 hover:bg-slate-50/60 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold text-xs text-slate-900 dark:text-slate-100">
                      <Icon
                        className={`w-3.5 h-3.5 shrink-0 ${
                          isActive ? 'text-teal-700 dark:text-teal-400' : 'text-slate-500 dark:text-slate-400'
                        }`}
                      />
                      <span>{preset.label}</span>
                    </div>
                    <span
                      className={`text-[10px] font-medium px-1.5 py-0.5 rounded ${
                        isActive
                          ? 'bg-teal-700 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {preset.badge}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-snug text-slate-600 dark:text-slate-400">
                    {preset.description}
                  </p>
                  <div className="mt-2 pt-1.5 border-t border-slate-200/70 dark:border-slate-800 text-[10px] font-mono-num font-medium text-teal-800 dark:text-teal-300">
                    {preset.metricsHint}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Simple 2-Button Pro Controls */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1 border-t border-slate-200 dark:border-slate-800">
          <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/30 flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <Filter className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                <span>Écarter les courses imprévisibles</span>
              </div>
              <p className="text-[11px] leading-snug text-slate-600 dark:text-slate-400">
                Filtre automatiquement les courses de 2 ans / inédits, les hippodromes à forte variance et les courses à gros prélèvement sans écart de cote.
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              aria-pressed={excludeUnpredictable}
              onClick={() =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  excludeUnpredictableRaces: !(prev.excludeUnpredictableRaces !== false),
                }))
              }
              className={`px-3 py-1.5 text-xs font-semibold rounded-md border shrink-0 cursor-pointer transition-colors disabled:opacity-50 ${
                excludeUnpredictable
                  ? 'bg-teal-700 hover:bg-teal-800 text-white border-teal-700'
                  : 'bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
              }`}
            >
              {excludeUnpredictable ? 'Activé' : 'Désactivé'}
            </button>
          </div>

          <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/30 flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <TrendingUp className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                <span>Capitalisation dynamique (Compounding)</span>
              </div>
              <p className="text-[11px] leading-snug text-slate-600 dark:text-slate-400">
                Recalcule les mises Kelly sur votre bankroll vivante (croissance composée en gains, frein automatique en baisse).
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              aria-pressed={dynamicCompounding}
              onClick={() =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  dynamicBankrollCompounding: !(prev.dynamicBankrollCompounding !== false),
                }))
              }
              className={`px-3 py-1.5 text-xs font-semibold rounded-md border shrink-0 cursor-pointer transition-colors disabled:opacity-50 ${
                dynamicCompounding
                  ? 'bg-teal-700 hover:bg-teal-800 text-white border-teal-700'
                  : 'bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
              }`}
            >
              {dynamicCompounding ? 'Activé' : 'Fixe'}
            </button>
          </div>
        </div>

        {/* Collapsible Expert Section: 5 Modular Block Toggles + 2 Precision Sliders */}
        <div className="pt-1 border-t border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setExpertOpen((v) => !v)}
            className="w-full flex items-center justify-between py-1.5 text-left cursor-pointer group"
          >
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400 group-hover:text-teal-700 dark:group-hover:text-teal-400 flex items-center gap-1.5 transition-colors">
              <Sliders className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              Réglages experts V3 Pro ({activeBlocks}/5 blocs · Ens {Math.round(ensembleWeight * 100)} % · Expo {(maxRaceExposurePct * 100).toFixed(1)} % BK)
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {expertOpen ? 'Masquer' : 'Afficher'}
              {expertOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </span>
          </button>

          {expertOpen && (
            <div className="mt-3 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {blocks.map((b) => (
                <div
                  key={b.key}
                  className={`p-3 rounded-lg border transition-colors ${
                    b.enabled
                      ? 'border-teal-300/80 dark:border-teal-800 bg-teal-50/40 dark:bg-teal-950/20'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 opacity-80'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-[10px] font-mono-num font-semibold uppercase tracking-wider text-teal-700 dark:text-teal-400">
                        {b.num}
                      </span>
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">{b.title}</div>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onUpdateConfig((prev) => ({ ...prev, [b.key]: !b.enabled }))}
                      className={`px-2 py-0.5 text-[11px] font-semibold rounded border transition-colors cursor-pointer shrink-0 ${
                        b.enabled
                          ? 'bg-teal-700 text-white border-teal-700 hover:bg-teal-800'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {b.enabled ? 'Actif' : 'OFF'}
                    </button>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-snug text-slate-600 dark:text-slate-400">{b.subtitle}</p>
                </div>
              ))}

              {/* Precision Sliders Card */}
              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/30 space-y-3">
                <div>
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">Poids Ensembliste (Bloc 1)</span>
                    <span className="font-mono-num font-semibold text-teal-700 dark:text-teal-400">
                      {Math.round(ensembleWeight * 100)} %
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={0.5}
                    step={0.02}
                    disabled={!enableEnsemble || busy}
                    value={ensembleWeight}
                    onChange={(e) =>
                      onUpdateConfig((prev) => ({ ...prev, ensembleWeight: Number(Number(e.target.value).toFixed(2)) }))
                    }
                    className="w-full accent-teal-700 disabled:opacity-40"
                  />
                  <div className="flex justify-between text-[10px] text-slate-500 dark:text-slate-400 font-mono-num">
                    <span>0 % (Linéaire)</span>
                    <span>22 % (Optimal)</span>
                    <span>50 % (Fort)</span>
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800">
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">Exposition max / course (Bloc 3)</span>
                    <span className="font-mono-num font-semibold text-teal-700 dark:text-teal-400">
                      {(maxRaceExposurePct * 100).toFixed(1)} % BK
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.02}
                    max={0.15}
                    step={0.005}
                    disabled={!enablePortfolioKelly || busy}
                    value={maxRaceExposurePct}
                    onChange={(e) =>
                      onUpdateConfig((prev) => ({
                        ...prev,
                        maxRaceExposurePct: Number(Number(e.target.value).toFixed(3)),
                      }))
                    }
                    className="w-full accent-teal-700 disabled:opacity-40"
                  />
                  <div className="flex justify-between text-[10px] text-slate-500 dark:text-slate-400 font-mono-num">
                    <span>2 % (Très prudent)</span>
                    <span>7 % (Défaut)</span>
                    <span>15 % (Large)</span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
