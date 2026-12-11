import { useEffect, useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import { fetchSchemaSql } from '../lib/api';

export function SqlSchemaView() {
  const [schemas, setSchemas] = useState<{ v1: string; v2: string } | null>(null);
  const [activeVersion, setActiveVersion] = useState<'v2' | 'v1'>('v2');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetchSchemaSql().then(setSchemas).catch(() => {});
  }, []);

  const currentSql = schemas ? schemas[activeVersion] : '';

  const handleCopy = async () => {
    if (!currentSql) return;
    await navigator.clipboard.writeText(currentSql);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = () => {
    if (!currentSql) return;
    const blob = new Blob([currentSql], { type: 'text/sql;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeVersion === 'v2' ? 'turfprob-rv-supabase-v2.sql' : 'turfprob-supabase-v1.sql';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b border-slate-200 dark:border-slate-800 pb-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Schéma PostgreSQL / Supabase (V1 → V2)
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Extension du schéma d’origine pour stocker les poids séparés Gagnant/Placé, courbes isotoniques PAVA, vraie
            cote placée estimée, signaux J×E×H et empreintes de verrouillage
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <div className="inline-flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg border border-slate-200 dark:border-slate-700">
            <button
              type="button"
              onClick={() => setActiveVersion('v2')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                activeVersion === 'v2'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Schéma V2 (5 axes)
            </button>
            <button
              type="button"
              onClick={() => setActiveVersion('v1')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                activeVersion === 'v1'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Schéma V1 (Origine)
            </button>
          </div>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'Copié' : 'Copier'}
          </button>
          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md"
          >
            <Download className="w-3.5 h-3.5" />
            Télécharger .sql
          </button>
        </div>
      </div>

      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-slate-950 text-slate-200 p-5 overflow-x-auto">
        <pre className="text-xs font-mono-num leading-relaxed whitespace-pre">
          {currentSql || 'Chargement du schéma SQL...'}
        </pre>
      </div>
    </div>
  );
}
