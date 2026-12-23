import { useState } from 'react';
import { Check, Scale, RefreshCw } from 'lucide-react';
import type { EngineConfig, StrategyComparisonResponse, StrategyComparisonSide } from '../types/turf';
import { compareWalkForwardStrategies, fmtEur, fmtInt, fmtPct } from '../lib/api';

interface StrategyComparisonPanelProps {
  config: EngineConfig;
  busy?: boolean;
  onApplyStrategy: (focusTopModelHighHit: boolean) => void;
}

export function StrategyComparisonPanel({
  config,
  busy = false,
  onApplyStrategy,
}: StrategyComparisonPanelProps) {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<StrategyComparisonResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleCompare = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await compareWalkForwardStrategies(config);
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur lors de la comparaison des stratégies.');
    } finally {
      setLoading(false);
    }
  };

  const renderColumn = (side: StrategyComparisonSide, isActive: boolean, isBestRecent: boolean) => {
    const focusFlag = side.key === 'focusTopModelHighHit';
    return (
      <div
        className={`p-3.5 rounded-md border flex flex-col justify-between gap-3 ${
          isActive
            ? 'border-teal-600 dark:border-teal-500 bg-teal-50/40 dark:bg-teal-950/20'
            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
        }`}
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              {side.label}
            </div>
            <div className="flex items-center gap-1.5">
              {isBestRecent && (
                <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300">
                  Meilleur 30 j
                </span>
              )}
              {isActive && (
                <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-teal-700 text-white">
                  Active
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                30 derniers jours
              </div>
              <div
                className={`mt-1 text-base font-mono-num font-bold ${
                  side.recent30d.roiPct > 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : side.recent30d.roiPct < 0
                      ? 'text-rose-700 dark:text-rose-400'
                      : 'text-slate-900 dark:text-slate-100'
                }`}
              >
                {side.recent30d.betsCount > 0 ? fmtPct(side.recent30d.roiPct, true, 1) : '—'}
              </div>
              <div className="text-[11px] font-mono-num text-slate-600 dark:text-slate-300">
                {side.recent30d.netProfit >= 0 ? '+' : ''}
                {fmtEur(side.recent30d.netProfit)} · {side.recent30d.hitRatePct.toFixed(1)}%
              </div>
              <div className="text-[10px] font-mono-num text-slate-500 dark:text-slate-400">
                {fmtInt(side.recent30d.wonCount)}/{fmtInt(side.recent30d.betsCount)} tickets · ~{side.recent30d.racesPerDay}/j
              </div>
            </div>

            <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Historique OOS global
              </div>
              <div
                className={`mt-1 text-base font-mono-num font-bold ${
                  side.global.roiPct > 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : side.global.roiPct < 0
                      ? 'text-rose-700 dark:text-rose-400'
                      : 'text-slate-900 dark:text-slate-100'
                }`}
              >
                {fmtPct(side.global.roiPct, true, 1)}
              </div>
              <div className="text-[11px] font-mono-num text-slate-600 dark:text-slate-300">
                {side.global.netProfit >= 0 ? '+' : ''}
                {fmtEur(side.global.netProfit)} · {side.global.hitRatePct.toFixed(1)}%
              </div>
              <div className="text-[10px] font-mono-num text-slate-500 dark:text-slate-400">
                {fmtInt(side.global.betsCount)} tickets · DD {side.global.maxDrawdownPct?.toFixed(1) ?? '0.0'}%
              </div>
            </div>
          </div>

          {side.topFormats.length > 0 && (
            <div className="space-y-1">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Répartition par jeu (OOS)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {side.topFormats.map((f) => (
                  <span
                    key={f.format}
                    className="px-2 py-0.5 text-[10px] font-mono-num rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                  >
                    {f.label}: {fmtInt(f.betsCount)} ({f.hitRatePct.toFixed(0)}%, {fmtPct(f.roiPct, true, 1)})
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          disabled={busy || isActive}
          onClick={() => onApplyStrategy(focusFlag)}
          className={`w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded border transition-colors ${
            isActive
              ? 'bg-teal-700/10 text-teal-800 dark:text-teal-300 border-teal-300 dark:border-teal-800 cursor-default'
              : 'bg-white dark:bg-slate-950 hover:bg-teal-700 hover:text-white text-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-700 cursor-pointer'
          }`}
        >
          {isActive ? (
            <>
              <Check className="w-3.5 h-3.5" />
              Stratégie sélectionnée
            </>
          ) : (
            'Sélectionner cette stratégie'
          )}
        </button>
      </div>
    );
  };

  const bestRecentKey =
    result &&
    result.standard.recent30d.betsCount + result.focusTopModelHighHit.recent30d.betsCount > 0
      ? result.focusTopModelHighHit.recent30d.roiPct > result.standard.recent30d.roiPct
        ? 'focusTopModelHighHit'
        : 'standard'
      : null;

  return (
    <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="space-y-0.5">
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
            <Scale className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
            <span>Comparatif en 1 clic : Standard vs Simple Placé &amp; N°1 contre favori</span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            Simule simultanément les 2 stratégies avec vos réglages actuels sur les 30 derniers jours et sur l’historique OOS complet.
          </div>
        </div>
        <button
          type="button"
          disabled={loading || busy}
          onClick={() => void handleCompare()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded border border-teal-700 text-teal-800 dark:text-teal-300 bg-white dark:bg-slate-900 hover:bg-teal-50 dark:hover:bg-teal-950/40 disabled:opacity-50 shrink-0 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          {loading ? 'Comparaison...' : result ? 'Relancer la comparaison' : 'Comparer les 2 stratégies'}
        </button>
      </div>

      {error && (
        <div className="px-3 py-2 text-xs rounded border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200">
          {error}
        </div>
      )}

      {result && (
        <div className="space-y-2.5">
          <div className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
            Fenêtre récente : {result.recentWindowLabel} ({fmtInt(result.recentDaysCount)} journées) · Calculé en {fmtInt(result.computeTimeMs)} ms
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {renderColumn(
              result.standard,
              config.focusTopModelHighHit !== true,
              bestRecentKey === 'standard',
            )}
            {renderColumn(
              result.focusTopModelHighHit,
              config.focusTopModelHighHit === true,
              bestRecentKey === 'focusTopModelHighHit',
            )}
          </div>
        </div>
      )}
    </div>
  );
}
