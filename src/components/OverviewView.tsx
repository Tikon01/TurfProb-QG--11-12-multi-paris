import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { TrackRecordSummary } from '../types/turf';
import { DISCIPLINE_LABELS, fmtBrier, fmtEur, fmtInt, fmtPct } from '../lib/api';

interface OverviewViewProps {
  summary: TrackRecordSummary;
  onNavigate: (tab: 'multibet' | 'races' | 'audit' | 'lab' | 'simulator') => void;
}

export function OverviewView({ summary, onNavigate }: OverviewViewProps) {
  const { headline, datasetStats, byDiscipline, byFormat, equityCurve } = summary;
  const roiDeltaVsLegacy = headline.v2CalRoiPct - headline.legacyRoiPct;
  const brierDeltaVsLegacy =
    headline.legacyBrier > 0
      ? ((headline.legacyBrier - headline.v2CalBrierWin) / headline.legacyBrier) * 100
      : 0;

  return (
    <div className="space-y-8">
      {/* Scope & Dataset Provenance */}
      <div className="flex flex-col gap-2 md:flex-row md:items-end md:justify-between border-b border-slate-200 dark:border-slate-800 pb-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Track-Record Walk-Forward hors-échantillon
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Entraînement strict jusqu’à J-1, évaluation sur J · {fmtInt(datasetStats.totalRaces)} courses ·{' '}
            {fmtInt(datasetStats.totalRunners)} partants · {datasetStats.dateStart} au {datasetStats.dateEnd} ·{' '}
            {datasetStats.frozenBeforeStartPct}% verrouillés avant départ
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('multibet')}
            className="px-3.5 py-2 text-xs font-medium text-teal-800 dark:text-teal-200 bg-teal-50 dark:bg-teal-950/60 border border-teal-300 dark:border-teal-700 rounded-md hover:bg-teal-100 dark:hover:bg-teal-900/60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Multi-Paris &amp; Scénarios
          </button>
          <button
            type="button"
            onClick={() => onNavigate('audit')}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Audit avant / après
          </button>
          <button
            type="button"
            onClick={() => onNavigate('races')}
            className="px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Explorer les courses
          </button>
        </div>
      </div>

      {/* 4 Primary Quantitative KPIs — single flat bordered strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">ROI Walk-Forward calibré</p>
          <p
            className={`mt-2 text-3xl font-semibold font-mono-num tracking-tight ${
              headline.v2CalRoiPct >= 0
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-rose-700 dark:text-rose-400'
            }`}
          >
            {fmtPct(headline.v2CalRoiPct, true)}
          </p>
          <p className="mt-2 text-xs text-slate-600 dark:text-slate-400 font-mono-num">
            {fmtPct(roiDeltaVsLegacy, true)} pts vs V1 ({fmtPct(headline.legacyRoiPct, true)}) · Brut{' '}
            {fmtPct(headline.v2RawRoiPct, true)}
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Score de Brier Gagnant</p>
          <p className="mt-2 text-3xl font-semibold font-mono-num tracking-tight text-slate-900 dark:text-slate-100">
            {fmtBrier(headline.v2CalBrierWin)}
          </p>
          <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-400 font-mono-num">
            -{brierDeltaVsLegacy.toFixed(2)} % d’erreur vs V1 ({fmtBrier(headline.legacyBrier)})
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Score de Brier Placé (modèle dédié)</p>
          <p className="mt-2 text-3xl font-semibold font-mono-num tracking-tight text-slate-900 dark:text-slate-100">
            {fmtBrier(headline.v2CalBrierPlace)}
          </p>
          <p className="mt-2 text-xs text-slate-600 dark:text-slate-400 font-mono-num">
            Brut {fmtBrier(headline.v2RawBrierPlace)} · Gain calibration {fmtPct(headline.brierPlaceGainPct, true)}
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Profit net Kelly & risque</p>
          <p
            className={`mt-2 text-3xl font-semibold font-mono-num tracking-tight ${
              headline.v2CalNetProfit >= 0
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-rose-700 dark:text-rose-400'
            }`}
          >
            {fmtEur(headline.v2CalNetProfit, true)}
          </p>
          <p className="mt-2 text-xs text-slate-600 dark:text-slate-400 font-mono-num">
            Sharpe {headline.sharpeRatio.toFixed(2)} · Max DD {headline.maxDrawdownPct.toFixed(1)} % ·{' '}
            {fmtInt(headline.v2BetsCount)} tickets
          </p>
        </div>
      </div>

      {/* Equity Curve Comparison Chart */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-6">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between mb-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Courbe de profit cumulé hors-échantillon (Walk-Forward)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Comparaison du profit net cumulé (€) entre V2 Calibré (Platt + Isotonique), V2 Brut (sans calibration) et
              historique V1
            </p>
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 font-mono-num">
            Mises V2 : {fmtEur(headline.v2CalStake)} · Retour : {fmtEur(headline.v2CalReturn)}
          </div>
        </div>
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={equityCurve} margin={{ top: 8, right: 16, left: 4, bottom: 0 }}>
              <defs>
                <linearGradient id="calProfitGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#0f766e" stopOpacity={0.22} />
                  <stop offset="95%" stopColor="#0f766e" stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" />
              <XAxis
                dataKey="period"
                tick={{ fontSize: 11, fill: '#64748b' }}
                tickLine={false}
                axisLine={{ stroke: '#cbd5e1' }}
              />
              <YAxis
                tick={{ fontSize: 11, fill: '#64748b' }}
                tickFormatter={(v) => `${Math.round(v / 1000)}k€`}
                tickLine={false}
                axisLine={false}
                width={52}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#0f172a',
                  border: '1px solid #334155',
                  borderRadius: '6px',
                  fontSize: '12px',
                  color: '#f8fafc',
                }}
                formatter={(value: unknown, name: unknown) => [fmtEur(Number(value), true), String(name)]}
              />
              <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
              <Area
                type="monotone"
                dataKey="calCumProfit"
                name="V2 Calibré (Platt+Iso)"
                stroke="#0f766e"
                strokeWidth={2.2}
                fill="url(#calProfitGrad)"
              />
              <Area
                type="monotone"
                dataKey="rawCumProfit"
                name="V2 Brut (avant calibration)"
                stroke="#d97706"
                strokeWidth={1.6}
                strokeDasharray="4 4"
                fill="none"
              />
              <Area
                type="monotone"
                dataKey="legacyCumProfit"
                name="Historique V1 (CSV)"
                stroke="#64748b"
                strokeWidth={1.5}
                fill="none"
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </section>

      {/* Performance by Discipline Table */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Modèles séparés Gagnant & Placé par discipline
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Chaque discipline dispose de vecteurs L2 distincts (winProb / placeProb) et de ses propres paramètres de
              Platt
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('lab')}
            className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline whitespace-nowrap shrink-0"
          >
            Ajuster les hyperparamètres →
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-5">Discipline</th>
                <th className="py-2.5 px-3 text-right">Courses</th>
                <th className="py-2.5 px-3 text-right">Brier V1</th>
                <th className="py-2.5 px-3 text-right">Brier Win V2</th>
                <th className="py-2.5 px-3 text-right">Brier Placé V2</th>
                <th className="py-2.5 px-3 text-right">Top-1 G / P</th>
                <th className="py-2.5 px-3 text-right">Platt G (a, b)</th>
                <th className="py-2.5 px-3 text-right">ROI Brut</th>
                <th className="py-2.5 px-5 text-right">ROI Calibré</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {byDiscipline.map((d) => (
                <tr key={d.discipline} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors">
                  <td className="py-3 px-5 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {DISCIPLINE_LABELS[d.discipline] || d.discipline}
                    <span className="ml-2 text-xs font-normal text-slate-400 font-mono-num">
                      {fmtInt(d.runnersCount)} part.
                    </span>
                  </td>
                  <td className="py-3 px-3 text-right font-mono-num text-slate-700 dark:text-slate-300">
                    {fmtInt(d.racesCount)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono-num text-slate-500 dark:text-slate-400">
                    {fmtBrier(d.legacyBrier)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono-num font-medium text-emerald-700 dark:text-emerald-400">
                    {fmtBrier(d.brierAfterWin)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono-num text-slate-800 dark:text-slate-200">
                    {fmtBrier(d.brierAfterPlace)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono-num text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {d.winHitRatePct.toFixed(1)}% / {d.placeHitRatePct.toFixed(1)}%
                  </td>
                  <td className="py-3 px-3 text-right font-mono-num text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {d.plattWin.a.toFixed(2)}, {d.plattWin.b.toFixed(2)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono-num text-slate-600 dark:text-slate-400">
                    {fmtPct(d.roiBeforePct, true)}
                  </td>
                  <td
                    className={`py-3 px-5 text-right font-mono-num font-semibold ${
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

      {/* Multi-Bet Formats Performance Table */}
      <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Sélecteur multi-paris PMU & dimensionnement Kelly fractionné
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Espérance nette nette de prélèvement PMU, mise plafonnée par la variance propre à chaque format
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('simulator')}
            className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline whitespace-nowrap shrink-0"
          >
            Ouvrir le simulateur Kelly →
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-5">Format PMU</th>
                <th className="py-2.5 px-3 text-right">Prélèvement</th>
                <th className="py-2.5 px-3 text-right">Plafond variance</th>
                <th className="py-2.5 px-3 text-right">Tickets</th>
                <th className="py-2.5 px-3 text-right">Réussite</th>
                <th className="py-2.5 px-3 text-right">Cote moy.</th>
                <th className="py-2.5 px-3 text-right">EV moy.</th>
                <th className="py-2.5 px-3 text-right">Mises</th>
                <th className="py-2.5 px-3 text-right">Profit net</th>
                <th className="py-2.5 px-5 text-right">ROI</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {byFormat.map((f) => (
                <tr key={f.format} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors">
                  <td className="py-2.5 px-5 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {f.label}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono-num text-slate-500 dark:text-slate-400">
                    {f.takeoutPct.toFixed(1)}%
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono-num text-slate-500 dark:text-slate-400">
                    {f.maxStakePct.toFixed(2)}% BK
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono-num text-slate-700 dark:text-slate-300">
                    {fmtInt(f.betsCount)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono-num text-slate-700 dark:text-slate-300">
                    {f.hitRatePct.toFixed(1)}%
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono-num text-slate-700 dark:text-slate-300">
                    {f.avgOdds > 0 ? f.avgOdds.toFixed(2) : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono-num text-teal-700 dark:text-teal-400">
                    {f.betsCount > 0 ? fmtPct(f.avgEvPct, true, 1) : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono-num text-slate-700 dark:text-slate-300">
                    {fmtEur(f.totalStake)}
                  </td>
                  <td
                    className={`py-2.5 px-3 text-right font-mono-num font-medium ${
                      f.netProfit >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-rose-700 dark:text-rose-400'
                    }`}
                  >
                    {fmtEur(f.netProfit, true)}
                  </td>
                  <td
                    className={`py-2.5 px-5 text-right font-mono-num font-semibold ${
                      f.roiPct >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-rose-700 dark:text-rose-400'
                    }`}
                  >
                    {f.betsCount > 0 ? fmtPct(f.roiPct, true) : '—'}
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
