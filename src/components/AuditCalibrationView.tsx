import { useState } from 'react';
import { Download } from 'lucide-react';
import type { TrackRecordSummary } from '../types/turf';
import {
  DISCIPLINE_LABELS,
  downloadAuditCsv,
  fmtBrier,
  fmtEur,
  fmtInt,
  fmtPct,
} from '../lib/api';

interface AuditCalibrationViewProps {
  summary: TrackRecordSummary;
}

export function AuditCalibrationView({ summary }: AuditCalibrationViewProps) {
  const [downloadingCsv, setDownloadingCsv] = useState(false);

  const formatTotals = summary.byFormat.reduce(
    (acc, f) => {
      acc.betsCount += f.betsCount;
      acc.hitsCount += f.hitsCount;
      acc.totalStake += f.totalStake;
      acc.totalReturn += f.totalReturn;
      acc.netProfit += f.netProfit;
      return acc;
    },
    { betsCount: 0, hitsCount: 0, totalStake: 0, totalReturn: 0, netProfit: 0 },
  );
  const totalHitRatePct =
    formatTotals.betsCount > 0 ? (formatTotals.hitsCount / formatTotals.betsCount) * 100 : 0;
  const totalRoiPct =
    formatTotals.totalStake > 0 ? (formatTotals.netProfit / formatTotals.totalStake) * 100 : 0;

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b border-slate-200 dark:border-slate-800 pb-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Audit Calibration Avant / Après & Statistiques par Jeu
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Gains réels de Score de Brier et de ROI hors-échantillon par tranche de cotes, par discipline et bilan
            détaillé par format de jeu PMU
          </p>
        </div>
        <button
          type="button"
          disabled={downloadingCsv}
          onClick={async () => {
            setDownloadingCsv(true);
            try {
              await downloadAuditCsv();
            } finally {
              setDownloadingCsv(false);
            }
          }}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          {downloadingCsv ? 'Export en cours…' : 'Exporter l’audit CSV'}
        </button>
      </div>

      {/* Per-Game (PMU Format) Statistics Table */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Statistiques détaillées par jeu (format PMU)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Performance hors-échantillon calibrée par type de pari · prélèvement PMU, réussite, cote moyenne, EV et ROI
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs sm:text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-4">Jeu PMU</th>
                <th className="py-2.5 px-2.5 text-right">Prélèvement</th>
                <th className="py-2.5 px-2.5 text-right">Paris (Gagn.)</th>
                <th className="py-2.5 px-2.5 text-right">Réussite</th>
                <th className="py-2.5 px-2.5 text-right">Cote moy.</th>
                <th className="py-2.5 px-2.5 text-right">EV moy.</th>
                <th className="py-2.5 px-2.5 text-right">Mises</th>
                <th className="py-2.5 px-2.5 text-right">Gains</th>
                <th className="py-2.5 px-2.5 text-right">Profit net</th>
                <th className="py-2.5 px-4 text-right">ROI</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {summary.byFormat.map((f) => (
                <tr key={f.format} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                  <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {f.label}
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num text-slate-500 dark:text-slate-400">
                    {f.takeoutPct.toFixed(1)}%
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {fmtInt(f.betsCount)}{' '}
                    <span className="text-slate-400 dark:text-slate-500">({fmtInt(f.hitsCount)})</span>
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num text-slate-700 dark:text-slate-300">
                    {f.betsCount > 0 ? `${f.hitRatePct.toFixed(1)}%` : '—'}
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num text-slate-700 dark:text-slate-300">
                    {f.avgOdds > 0 ? f.avgOdds.toFixed(2) : '—'}
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num text-teal-700 dark:text-teal-400">
                    {f.betsCount > 0 ? fmtPct(f.avgEvPct, true, 1) : '—'}
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {fmtEur(f.totalStake)}
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {fmtEur(f.totalReturn)}
                  </td>
                  <td
                    className={`py-3 px-2.5 text-right font-mono-num font-medium whitespace-nowrap ${
                      f.betsCount === 0
                        ? 'text-slate-400 dark:text-slate-500'
                        : f.netProfit >= 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-700 dark:text-rose-400'
                    }`}
                  >
                    {f.betsCount > 0 ? fmtEur(f.netProfit, true) : '—'}
                  </td>
                  <td
                    className={`py-3 px-4 text-right font-mono-num font-semibold whitespace-nowrap ${
                      f.betsCount === 0
                        ? 'text-slate-400 dark:text-slate-500'
                        : f.roiPct >= 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-700 dark:text-rose-400'
                    }`}
                  >
                    {f.betsCount > 0 ? fmtPct(f.roiPct, true) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/60 font-semibold">
                <td className="py-3 px-4 text-slate-900 dark:text-slate-100 whitespace-nowrap">Total tous jeux</td>
                <td className="py-3 px-2.5 text-right font-mono-num text-slate-400">—</td>
                <td className="py-3 px-2.5 text-right font-mono-num text-slate-900 dark:text-slate-100 whitespace-nowrap">
                  {fmtInt(formatTotals.betsCount)}{' '}
                  <span className="text-slate-500 dark:text-slate-400">({fmtInt(formatTotals.hitsCount)})</span>
                </td>
                <td className="py-3 px-2.5 text-right font-mono-num text-slate-900 dark:text-slate-100">
                  {formatTotals.betsCount > 0 ? `${totalHitRatePct.toFixed(1)}%` : '—'}
                </td>
                <td className="py-3 px-2.5 text-right font-mono-num text-slate-400">—</td>
                <td className="py-3 px-2.5 text-right font-mono-num text-slate-400">—</td>
                <td className="py-3 px-2.5 text-right font-mono-num text-slate-900 dark:text-slate-100 whitespace-nowrap">
                  {fmtEur(formatTotals.totalStake)}
                </td>
                <td className="py-3 px-2.5 text-right font-mono-num text-slate-900 dark:text-slate-100 whitespace-nowrap">
                  {fmtEur(formatTotals.totalReturn)}
                </td>
                <td
                  className={`py-3 px-2.5 text-right font-mono-num whitespace-nowrap ${
                    formatTotals.netProfit >= 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-rose-700 dark:text-rose-400'
                  }`}
                >
                  {fmtEur(formatTotals.netProfit, true)}
                </td>
                <td
                  className={`py-3 px-4 text-right font-mono-num whitespace-nowrap ${
                    totalRoiPct >= 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-rose-700 dark:text-rose-400'
                  }`}
                >
                  {formatTotals.betsCount > 0 ? fmtPct(totalRoiPct, true) : '—'}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      {/* Odds Bracket Before/After Calibration Table */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Gains de Brier & ROI avant / après calibration par tranche de cotes
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Évaluation Walk-Forward stricte sur {fmtInt(summary.datasetStats.totalRunners)} partants · comparaison
            modèle brut vs calibration Platt + Isotonique PAVA
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs sm:text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-4">Tranche de cote</th>
                <th className="py-2.5 px-2.5 text-right">Partants</th>
                <th className="py-2.5 px-2.5 text-right">Win Réel / Cal.</th>
                <th className="py-2.5 px-2.5 text-right">Brier Win Av→Ap</th>
                <th className="py-2.5 px-2.5 text-right">Placé Réel / Cal.</th>
                <th className="py-2.5 px-2.5 text-right">Brier Pl. Av→Ap</th>
                <th className="py-2.5 px-2.5 text-right">Gain Brier Pl.</th>
                <th className="py-2.5 px-2.5 text-right">ROI Av→Ap</th>
                <th className="py-2.5 px-4 text-right">Δ ROI</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {summary.byOddsBracket.map((b) => (
                <tr key={b.bracket} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                  <td className="py-3 px-4 font-mono-num font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {b.bracket}
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num text-slate-600 dark:text-slate-400">
                    {fmtInt(b.runnersCount)}
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {b.actualWinRate.toFixed(2)}% / {b.calMeanWinProb.toFixed(2)}%
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {fmtBrier(b.brierBeforeWin)} →{' '}
                    <span className="font-medium text-slate-900 dark:text-slate-100">
                      {fmtBrier(b.brierAfterWin)}
                    </span>
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {b.actualPlaceRate.toFixed(2)}% / {b.calMeanPlaceProb.toFixed(2)}%
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {fmtBrier(b.brierBeforePlace)} →{' '}
                    <span className="font-medium text-slate-900 dark:text-slate-100">
                      {fmtBrier(b.brierAfterPlace)}
                    </span>
                  </td>
                  <td
                    className={`py-3 px-2.5 text-right font-mono-num font-medium ${
                      b.brierGainPctPlace >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {fmtPct(b.brierGainPctPlace, true)}
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {fmtPct(b.roiBeforePct, true, 1)} →{' '}
                    <span
                      className={`font-semibold ${
                        b.roiAfterPct >= 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-700 dark:text-rose-400'
                      }`}
                    >
                      {fmtPct(b.roiAfterPct, true, 1)}
                    </span>
                  </td>
                  <td
                    className={`py-3 px-4 text-right font-mono-num font-semibold whitespace-nowrap ${
                      b.roiGainPts >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {b.roiGainPts > 0 ? '+' : ''}
                    {b.roiGainPts.toFixed(1)} pts
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Discipline Before/After Calibration Table */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Gains de Brier, Log-Loss & ROI avant / après calibration par discipline
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs sm:text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-4">Discipline</th>
                <th className="py-2.5 px-2.5 text-right">Brier V1</th>
                <th className="py-2.5 px-2.5 text-right">Brier Win Av→Ap</th>
                <th className="py-2.5 px-2.5 text-right">Brier Pl. Av→Ap</th>
                <th className="py-2.5 px-2.5 text-right">Gain Brier Pl.</th>
                <th className="py-2.5 px-2.5 text-right">Log-Loss Av→Ap</th>
                <th className="py-2.5 px-2.5 text-right">Tickets</th>
                <th className="py-2.5 px-4 text-right">ROI Calibré</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {summary.byDiscipline.map((d) => (
                <tr key={d.discipline} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                  <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {DISCIPLINE_LABELS[d.discipline]}
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num text-slate-500 dark:text-slate-400">
                    {fmtBrier(d.legacyBrier)}
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {fmtBrier(d.brierBeforeWin)} →{' '}
                    <span className="font-medium text-slate-900 dark:text-slate-100">{fmtBrier(d.brierAfterWin)}</span>
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {fmtBrier(d.brierBeforePlace)} →{' '}
                    <span className="font-medium text-slate-900 dark:text-slate-100">
                      {fmtBrier(d.brierAfterPlace)}
                    </span>
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num font-medium text-emerald-700 dark:text-emerald-400">
                    {fmtPct(d.brierGainPctPlace, true)}
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {d.logLossBeforeWin.toFixed(4)} → {d.logLossAfterWin.toFixed(4)}
                  </td>
                  <td className="py-3 px-2.5 text-right font-mono-num text-slate-700 dark:text-slate-300">
                    {fmtInt(d.betsCount)}
                  </td>
                  <td
                    className={`py-3 px-4 text-right font-mono-num font-semibold ${
                      d.roiAfterPct >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-rose-700 dark:text-rose-400'
                    }`}
                  >
                    {fmtPct(d.roiAfterPct, true)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
