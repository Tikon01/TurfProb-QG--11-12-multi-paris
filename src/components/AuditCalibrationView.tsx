import { useState } from 'react';
import { Download, Lock } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { Discipline, TrackRecordSummary } from '../types/turf';
import {
  DISCIPLINE_LABELS,
  FEATURE_LABELS_FR,
  downloadAuditCsv,
  fmtBrier,
  fmtEur,
  fmtInt,
  fmtPct,
} from '../lib/api';

interface AuditCalibrationViewProps {
  summary: TrackRecordSummary;
}

const DISC_OPTIONS: Discipline[] = ['ATTELE', 'MONTE', 'PLAT', 'OBSTACLE'];

export function AuditCalibrationView({ summary }: AuditCalibrationViewProps) {
  const [selectedDisc, setSelectedDisc] = useState<Discipline>('ATTELE');
  const [downloadingCsv, setDownloadingCsv] = useState(false);
  const discRow = summary.byDiscipline.find((d) => d.discipline === selectedDisc) || summary.byDiscipline[0];

  const weightsData = Object.keys(discRow.winWeights).map((key) => ({
    feature: FEATURE_LABELS_FR[key] || key,
    winWeight: discRow.winWeights[key],
    placeWeight: discRow.placeWeights[key],
  }));

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b border-slate-200 dark:border-slate-800 pb-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Audit Calibration Avant / Après & Verrouillage Avant Départ
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Gains réels de Score de Brier et de ROI hors-échantillon par tranche de cotes et par discipline, fiabilité
            Platt + Isotonique (PAVA), coefficients L2 séparés et preuves d’horodatage pré-départ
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

      {/* Reliability Diagrams: Win & Place side by side */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-5">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Courbe de fiabilité — Probabilité Gagnant (winProb)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 mb-4">
            Proximité entre fréquence de victoire réelle (%) et probabilité prédite avant/après calibration
          </p>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={summary.reliabilityWin} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" />
                <XAxis dataKey="bin" tick={{ fontSize: 11, fill: '#64748b' }} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={(v) => `${v}%`} width={42} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    border: '1px solid #334155',
                    borderRadius: '6px',
                    fontSize: '12px',
                    color: '#f8fafc',
                  }}
                  formatter={(v: unknown) => `${Number(v).toFixed(2)} %`}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Line
                  type="monotone"
                  dataKey="actual"
                  name="Fréquence réelle"
                  stroke="#0f172a"
                  strokeWidth={2.2}
                  dot={{ r: 3 }}
                />
                <Line type="monotone" dataKey="calPred" name="Calibré (Platt+Iso)" stroke="#0f766e" strokeWidth={2} />
                <Line
                  type="monotone"
                  dataKey="rawPred"
                  name="Brut (avant cal.)"
                  stroke="#d97706"
                  strokeWidth={1.5}
                  strokeDasharray="4 4"
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-5">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Courbe de fiabilité — Probabilité Placé (placeProb dédié)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 mb-4">
            Alignement podium Top 3 (ou Top 2 si ≤ 7 partants) sur {fmtInt(summary.datasetStats.totalRunners)} partants ({fmtInt(summary.datasetStats.evaluatedRaces)} courses évaluées)
          </p>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={summary.reliabilityPlace} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" />
                <XAxis dataKey="bin" tick={{ fontSize: 11, fill: '#64748b' }} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={(v) => `${v}%`} width={42} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    border: '1px solid #334155',
                    borderRadius: '6px',
                    fontSize: '12px',
                    color: '#f8fafc',
                  }}
                  formatter={(v: unknown) => `${Number(v).toFixed(2)} %`}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Line
                  type="monotone"
                  dataKey="actual"
                  name="Fréquence réelle"
                  stroke="#0f172a"
                  strokeWidth={2.2}
                  dot={{ r: 3 }}
                />
                <Line type="monotone" dataKey="calPred" name="Calibré (Platt+Iso)" stroke="#0f766e" strokeWidth={2} />
                <Line
                  type="monotone"
                  dataKey="rawPred"
                  name="Brut (avant cal.)"
                  stroke="#d97706"
                  strokeWidth={1.5}
                  strokeDasharray="4 4"
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>
      </div>

      {/* Learned L2 Weights Comparison: Win vs Place per Discipline */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-6 space-y-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Coefficients régularisés L2 appris en Walk-Forward : Gagnant vs Placé
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              18 signaux distincts · Platt Gagnant (a={discRow.plattWin.a}, b={discRow.plattWin.b}) · Platt Placé (a=
              {discRow.plattPlace.a}, b={discRow.plattPlace.b})
            </p>
          </div>
          <div className="inline-flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg border border-slate-200 dark:border-slate-700 shrink-0">
            {DISC_OPTIONS.map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setSelectedDisc(d)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  selectedDisc === d
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {DISCIPLINE_LABELS[d]}
              </button>
            ))}
          </div>
        </div>

        <div className="h-[460px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={weightsData} layout="vertical" margin={{ top: 4, right: 20, left: 20, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
              <XAxis type="number" tick={{ fontSize: 11, fill: '#64748b' }} />
              <YAxis type="category" dataKey="feature" width={235} tick={{ fontSize: 11, fill: '#475569' }} />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#0f172a',
                  border: '1px solid #334155',
                  borderRadius: '6px',
                  fontSize: '12px',
                  color: '#f8fafc',
                }}
              />
              <Legend wrapperStyle={{ fontSize: '12px' }} />
              <Bar dataKey="winWeight" name="Poids L2 Gagnant (winProb)" fill="#0f766e" radius={[0, 3, 3, 0]} />
              <Bar dataKey="placeWeight" name="Poids L2 Placé (placeProb)" fill="#2563eb" radius={[0, 3, 3, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>

      {/* Pre-Start Cryptographic Freeze Audit Registry */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 inline-flex items-center gap-2">
              <Lock className="w-4 h-4 text-teal-700 dark:text-teal-400" />
              Registre de verrouillage horodaté avant départ (Audit d’intégrité)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              100 % des pronostics figés 5 min avant l’heure officielle de départ avec empreinte SHA-256 vérifiable
            </p>
          </div>
          <span className="text-xs font-mono-num text-teal-700 dark:text-teal-400 font-medium whitespace-nowrap">
            {fmtInt(summary.datasetStats.evaluatedRaces)} courses verrouillées
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-4">Course</th>
                <th className="py-2.5 px-3">Verrouillé (T-5m)</th>
                <th className="py-2.5 px-3">Empreinte SHA-256</th>
                <th className="py-2.5 px-3">Top Win / Top Placé</th>
                <th className="py-2.5 px-3">Arrivée Top 3</th>
                <th className="py-2.5 px-3 text-right">Brier G / P</th>
                <th className="py-2.5 px-4 text-right">Net Kelly</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {summary.recentFreezeAudit.map((row) => (
                <tr key={row.raceId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="py-2.5 px-4 whitespace-nowrap">
                    <div className="font-medium text-slate-900 dark:text-slate-100">{row.hippodrome}</div>
                    <div className="text-[11px] font-mono-num text-slate-500">
                      {row.raceDate} · {row.discipline}
                    </div>
                  </td>
                  <td className="py-2.5 px-3 font-mono-num text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {row.frozenAt.replace('T', ' ').slice(0, 16)}
                  </td>
                  <td className="py-2.5 px-3 font-mono-num text-teal-700 dark:text-teal-400">#{row.freezeHash}</td>
                  <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300 max-w-[200px] truncate">
                    <div>G: {row.topWinPick}</div>
                    <div className="text-[11px] text-slate-500">P: {row.topPlacePick}</div>
                  </td>
                  <td className="py-2.5 px-3 font-mono-num font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {row.officialTop3}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono-num text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {fmtBrier(row.brierWin)} / {fmtBrier(row.brierPlace)}
                  </td>
                  <td
                    className={`py-2.5 px-4 text-right font-mono-num font-semibold whitespace-nowrap ${
                      row.netProfit >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {fmtEur(row.netProfit, true)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Calibration Audit History Log */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Journal d’audit des calibrations Walk-Forward
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-4">Horodatage</th>
                <th className="py-2.5 px-3">Mode / L2 / Kelly</th>
                <th className="py-2.5 px-3 text-right">Courses</th>
                <th className="py-2.5 px-3 text-right">Brier Win</th>
                <th className="py-2.5 px-3 text-right">Brier Placé</th>
                <th className="py-2.5 px-3 text-right">ROI V2</th>
                <th className="py-2.5 px-4">Note d’audit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {summary.calibrationLogs.map((log) => (
                <tr key={log.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="py-2.5 px-4 font-mono-num text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {log.timestamp.replace('T', ' ').slice(0, 19)}
                  </td>
                  <td className="py-2.5 px-3 font-mono-num text-slate-800 dark:text-slate-200 whitespace-nowrap">
                    {log.calibrationMode} · λ={log.l2Lambda} · K={Math.round(log.kellyFraction * 100)}%
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono-num">{fmtInt(log.racesEvaluated)}</td>
                  <td className="py-2.5 px-3 text-right font-mono-num">{fmtBrier(log.v2BrierWin)}</td>
                  <td className="py-2.5 px-3 text-right font-mono-num">{fmtBrier(log.v2BrierPlace)}</td>
                  <td
                    className={`py-2.5 px-3 text-right font-mono-num font-semibold ${
                      log.v2RoiPct >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-rose-700 dark:text-rose-400'
                    }`}
                  >
                    {fmtPct(log.v2RoiPct, true)}
                  </td>
                  <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">{log.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
