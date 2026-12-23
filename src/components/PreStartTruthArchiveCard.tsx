import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Database,
  Download,
  FileSpreadsheet,
  RefreshCw,
  Upload,
} from 'lucide-react';
import type { PreStartTruthSummaryResponse } from '../types/turf';
import {
  downloadPreStartTruthArchive,
  fetchPreStartTruthArchive,
  fmtEur,
  fmtInt,
  fmtPct,
  importPreStartTruthArchive,
} from '../lib/api';

interface PreStartTruthArchiveCardProps {
  onNotify?: (message: string) => void;
}

export function PreStartTruthArchiveCard({ onNotify }: PreStartTruthArchiveCardProps) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<PreStartTruthSummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState<'json' | 'csv' | null>(null);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadArchive = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchPreStartTruthArchive();
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible de charger l’archive pré-départ.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadArchive();
  }, []);

  const handleExport = async (format: 'json' | 'csv') => {
    setExporting(format);
    setError(null);
    setFeedback(null);
    try {
      await downloadPreStartTruthArchive(format);
      const msg =
        format === 'json'
          ? 'Sauvegarde JSON de l’archive pré-départ téléchargée.'
          : 'Export CSV de l’archive pré-départ téléchargé.';
      setFeedback(msg);
      onNotify?.(msg);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Échec de l’export.');
    } finally {
      setExporting(null);
    }
  };

  const handleImportFile = async (file: File | null) => {
    if (!file) return;
    setImporting(true);
    setError(null);
    setFeedback(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const res = await importPreStartTruthArchive(parsed);
      setData(res.summary);
      const msg = `${fmtInt(res.importedCount)} course(s) importée(s) et fusionnée(s) (${fmtInt(res.summary.totalArchivedRaces)} au total).`;
      setFeedback(msg);
      onNotify?.(msg);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Fichier JSON invalide. Utilisez un fichier issu du bouton Exporter JSON.',
      );
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const perf = data?.performance;

  return (
    <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full px-5 py-4 flex items-center justify-between gap-4 text-left hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
      >
        <div className="space-y-0.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Database className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Archive Vérité Pré-Départ (T-5 min / T-1 min · Rapports PMU réels)
            </h3>
            {data && (
              <span className="px-2 py-0.5 text-[11px] font-mono-num font-semibold rounded bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-300 border border-teal-200 dark:border-teal-800">
                {fmtInt(data.totalArchivedRaces)} courses ({fmtInt(data.settledRacesCount)} réglées)
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Enregistre automatiquement les cotes et tickets avant départ sur toutes les courses françaises + rapports PMU officiels. Exportez en JSON avant une republication pour préserver votre historique 365 jours.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0 text-xs font-medium text-slate-600 dark:text-slate-300">
          <span>{open ? 'Masquer' : 'Ouvrir'}</span>
          {open ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </div>
      </button>

      {open && (
        <div className="px-5 pb-5 pt-4 border-t border-slate-100 dark:border-slate-800 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {data?.minDate && data?.maxDate
                ? `Période couverte : ${data.minDate} → ${data.maxDate} · Captures T-5 : ${fmtInt(data.withT5Count)} · Captures T-1 : ${fmtInt(data.withT1Count)} · Rapports réels : ${fmtInt(data.withRealPayoutsCount)}`
                : 'Les captures s’enrichissent automatiquement à chaque cycle PMU pré-départ.'}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void loadArchive()}
                disabled={loading}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                Actualiser
              </button>
              <button
                type="button"
                onClick={() => void handleExport('json')}
                disabled={exporting !== null || !data || data.totalArchivedRaces === 0}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded bg-teal-700 hover:bg-teal-800 text-white disabled:opacity-50 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                {exporting === 'json' ? 'Export...' : 'Exporter JSON (sauvegarde)'}
              </button>
              <button
                type="button"
                onClick={() => void handleExport('csv')}
                disabled={exporting !== null || !data || data.totalArchivedRaces === 0}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                {exporting === 'csv' ? 'Export...' : 'Exporter CSV'}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => void handleImportFile(e.target.files?.[0] ?? null)}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={importing}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                {importing ? 'Import...' : 'Importer JSON'}
              </button>
            </div>
          </div>

          {error && (
            <div className="px-3 py-2 text-xs rounded border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200">
              {error}
            </div>
          )}
          {feedback && (
            <div className="px-3 py-2 text-xs rounded border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200">
              {feedback}
            </div>
          )}

          {perf && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30">
                <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  ROI pré-départ réel
                </div>
                <div
                  className={`mt-1 text-lg font-mono-num font-bold ${
                    perf.roiPct > 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : perf.roiPct < 0
                        ? 'text-rose-700 dark:text-rose-400'
                        : 'text-slate-900 dark:text-slate-100'
                  }`}
                >
                  {perf.ticketsCount > 0 ? fmtPct(perf.roiPct, true, 1) : '—'}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
                  {perf.ticketsCount > 0
                    ? `${perf.netProfit >= 0 ? '+' : ''}${fmtEur(perf.netProfit)} (${fmtInt(perf.wonTicketsCount)}/${fmtInt(perf.ticketsCount)} tickets)`
                    : 'En attente de tickets réglés'}
                </div>
              </div>

              <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30">
                <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Taux de réussite pré-départ
                </div>
                <div className="mt-1 text-lg font-mono-num font-bold text-slate-900 dark:text-slate-100">
                  {perf.ticketsCount > 0 ? `${perf.hitRatePct.toFixed(1)} %` : '—'}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
                  Mises : {fmtEur(perf.totalStake)} · Retours : {fmtEur(perf.totalReturn)}
                </div>
              </div>

              <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30">
                <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  N°1 Modèle (Gagnant / Placé)
                </div>
                <div className="mt-1 text-lg font-mono-num font-bold text-slate-900 dark:text-slate-100">
                  {perf.top1ModelWinPct !== null
                    ? `${perf.top1ModelWinPct.toFixed(1)}% / ${perf.top1ModelPlacePct?.toFixed(1)}%`
                    : '—'}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Sur {fmtInt(data?.settledRacesCount ?? 0)} courses terminées
                </div>
              </div>

              <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30">
                <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Favori PMU (Gagnant / Placé)
                </div>
                <div className="mt-1 text-lg font-mono-num font-bold text-slate-900 dark:text-slate-100">
                  {perf.top1MarketWinPct !== null
                    ? `${perf.top1MarketWinPct.toFixed(1)}% / ${perf.top1MarketPlacePct?.toFixed(1)}%`
                    : '—'}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Référence marché au même instant pré-départ
                </div>
              </div>
            </div>
          )}

          {data && data.recentEntries.length > 0 ? (
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-3 py-2 text-left font-semibold">Course</th>
                    <th className="px-3 py-2 text-left font-semibold">Captures</th>
                    <th className="px-3 py-2 text-left font-semibold">N°1 Modèle</th>
                    <th className="px-3 py-2 text-left font-semibold">Arrivée</th>
                    <th className="px-3 py-2 text-right font-semibold">Tickets</th>
                    <th className="px-3 py-2 text-right font-semibold">Net réel</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.recentEntries.slice(0, 15).map((entry) => (
                    <tr key={entry.raceKey} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                      <td className="px-3 py-2">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {entry.hippodrome} · {entry.raceKey}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {entry.raceDate} · {entry.discipline} · {entry.runnersCount} partants
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-1">
                          {entry.hasT5 && (
                            <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-sky-100 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300">
                              T-5
                            </span>
                          )}
                          {entry.hasT1 && (
                            <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-teal-100 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300">
                              T-1
                            </span>
                          )}
                          {entry.hasRealPayouts && (
                            <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300">
                              Rapports réels
                            </span>
                          )}
                          {!entry.hasT5 && !entry.hasT1 && (
                            <span className="px-1.5 py-0.5 text-[10px] rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                              Pré-départ
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-slate-700 dark:text-slate-300">
                        {entry.top1ModelNum != null ? (
                          <span>
                            #{entry.top1ModelNum} {entry.top1ModelName || ''}
                            {entry.top1ModelWon === true && (
                              <span className="ml-1 text-emerald-700 dark:text-emerald-400 font-semibold">
                                (1er)
                              </span>
                            )}
                            {entry.top1ModelWon === false && entry.top1ModelPlaced === true && (
                              <span className="ml-1 text-teal-700 dark:text-teal-400 font-semibold">
                                (Placé)
                              </span>
                            )}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono-num text-slate-600 dark:text-slate-400">
                        {entry.isSettled ? entry.officialOrder.join('-') : 'En attente'}
                      </td>
                      <td className="px-3 py-2 text-right font-mono-num text-slate-700 dark:text-slate-300">
                        {entry.ticketsCount > 0
                          ? entry.isSettled
                            ? `${entry.wonTicketsCount}/${entry.ticketsCount}`
                            : `${entry.ticketsCount}`
                          : '0'}
                      </td>
                      <td
                        className={`px-3 py-2 text-right font-mono-num font-semibold ${
                          !entry.isSettled || entry.ticketsCount === 0
                            ? 'text-slate-400'
                            : entry.netProfit > 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : entry.netProfit < 0
                                ? 'text-rose-700 dark:text-rose-400'
                                : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {entry.isSettled && entry.ticketsCount > 0
                          ? `${entry.netProfit >= 0 ? '+' : ''}${fmtEur(entry.netProfit)}`
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="text-xs text-slate-500 dark:text-slate-400 py-2">
              Aucune course archivée pour le moment. L’archivage T-5 / T-1 se déclenche automatiquement sur chaque course française à venir.
            </div>
          )}
        </div>
      )}
    </section>
  );
}
