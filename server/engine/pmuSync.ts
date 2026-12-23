import fs from 'fs';
import path from 'path';
import type { Discipline, PmuPool } from '../../src/types/turf.ts';
import type { LivePoolCombis, LoadedDataset, RawRace, RawRaceRealPayouts, RawRunner } from './csvLoader.ts';

const PMU_BASE = 'https://online.turfinfo.api.pmu.fr/rest/client/61/programme';
const CACHE_PATH = path.resolve(process.cwd(), 'data', 'pmu-live-cache.json');

function pmuUrl(subPath: string, pool: PmuPool = 'OFFLINE'): string {
  const clean = subPath.startsWith('/') ? subPath : `/${subPath}`;
  if (pool === 'INTERNET') return `${PMU_BASE}${clean}?specialisation=INTERNET`;
  return `${PMU_BASE}${clean}?specialisation=OFFLINE`;
}

export function getParisTodayDate(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Paris',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function getParisDateOffset(daysDelta: number): string {
  const d = new Date(Date.now() + daysDelta * 86_400_000);
  return getParisTodayDate(d);
}

function isoToPmuDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-');
  return `${d}${m}${y}`;
}

function normalizePmuDiscipline(raw: unknown): Discipline {
  const up = String(raw || '').trim().toUpperCase();
  if (up.startsWith('ATT')) return 'ATTELE';
  if (up.startsWith('MON')) return 'MONTE';
  if (up.startsWith('PLA')) return 'PLAT';
  return 'OBSTACLE';
}

function normalizeShoeing(raw: unknown): string {
  const up = String(raw || '').trim().toUpperCase();
  if (up.includes('QUATRE') || up === 'D4') return 'D4';
  if (up.includes('ANTERIEURS') || up === 'DA') return 'DA';
  if (up.includes('POSTERIEURS') || up === 'DP') return 'DP';
  return 'F';
}

function normalizeBlinkers(raw: unknown): string {
  const up = String(raw || '').trim().toUpperCase();
  if (!up || up.includes('SANS')) return 'SANS';
  if (up.includes('AUSTRALIENNE')) return 'AUSTRALIENNES';
  return 'OEILLERES';
}

function normalizeSex(raw: unknown): string {
  const up = String(raw || '').trim().toUpperCase();
  if (up.startsWith('F') || up.startsWith('J')) return 'F';
  if (up.startsWith('M') || up.startsWith('E')) return 'M';
  return 'H';
}

function flattenArrivee(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const out: number[] = [];
  for (const item of raw) {
    if (Array.isArray(item)) {
      for (const n of item) {
        const num = Number(n);
        if (Number.isFinite(num) && num > 0) out.push(num);
      }
    } else {
      const num = Number(item);
      if (Number.isFinite(num) && num > 0) out.push(num);
    }
  }
  return out;
}

function isDefinitiveArrivalStatus(rawStatus: unknown, officialOrder: number[] = []): boolean {
  const up = String(rawStatus || '').trim().toUpperCase();
  if (up.includes('ARRIVEE_DEFINITIVE')) return true;
  if ((up === 'FIN_COURSE' || up.includes('TERMINEE')) && officialOrder.length >= 2) return true;
  return false;
}

const CACHE_VERSION = 5;

function parsePmuOdds(rapportObj: any): number | null {
  const raw = Number(rapportObj?.rapport);
  if (!Number.isFinite(raw) || raw <= 1.01) return null;
  return Number(raw.toFixed(2));
}

function parseTrainerAdvice(raw: unknown): 'POSITIF' | 'NEUTRE' | 'NEGATIF' | undefined {
  const up = String(raw || '').trim().toUpperCase();
  if (up === 'POSITIF' || up === 'NEUTRE' || up === 'NEGATIF') return up;
  return undefined;
}

function parseOptionalTrend(rapportObj: any): number | undefined {
  const v = Number(rapportObj?.nombreIndicateurTendance);
  return Number.isFinite(v) ? Number(v.toFixed(2)) : undefined;
}

function parseFinitePositive(raw: unknown): number | undefined {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function parseFiniteNonNeg(raw: unknown): number | undefined {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

function parseCombiNums(raw: unknown): number[] {
  if (Array.isArray(raw)) {
    return raw.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0);
  }
  const str = String(raw || '').trim();
  if (!str) return [];
  const matches = str.match(/\d+/g);
  if (!matches) return [];
  return matches.map((m) => Number(m)).filter((n) => Number.isFinite(n) && n > 0);
}

function sortedComboKey(nums: number[]): string {
  return [...nums].sort((a, b) => a - b).join('-');
}

function orderedComboKey(nums: number[]): string {
  return nums.join('-');
}

function parseParticipantExtras(
  p: any,
  prev: RawRunner | undefined,
  isFinished: boolean,
): {
  reductionKm?: number;
  recordRedKm?: number;
  handicapValeur?: number;
  handicapWeightKg?: number;
  weightAllowanceKg?: number;
  placesSecond?: number;
  placesThird?: number;
} {
  const placesSecond = parseFiniteNonNeg(p?.nombrePlacesSecond) ?? prev?.placesSecond;
  const placesThird = parseFiniteNonNeg(p?.nombrePlacesTroisieme) ?? prev?.placesThird;
  const handicapValeur = parseFinitePositive(p?.handicapValeur) ?? prev?.handicapValeur;
  const rawWeight = parseFinitePositive(p?.handicapPoids);
  const handicapWeightKg = rawWeight !== undefined ? Number((rawWeight / 10).toFixed(1)) : prev?.handicapWeightKg;
  const rawCondWeight = parseFinitePositive(p?.poidsConditionMonte);
  const weightAllowanceKg =
    rawWeight !== undefined && rawCondWeight !== undefined && rawWeight > rawCondWeight
      ? Number(((rawWeight - rawCondWeight) / 10).toFixed(1))
      : prev?.weightAllowanceKg;
  const rawRedKm = isFinished ? parseFinitePositive(p?.reductionKilometrique) : undefined;
  const reductionKm =
    rawRedKm !== undefined ? Number((rawRedKm / 1000).toFixed(2)) : prev?.reductionKm;
  const rawRecord = parseFinitePositive(p?.recordAbsolu);
  const parsedRecord = rawRecord !== undefined ? Number((rawRecord / 1000).toFixed(2)) : undefined;
  const recordRedKm =
    parsedRecord !== undefined && parsedRecord > 60 && parsedRecord < 115
      ? parsedRecord
      : prev?.recordRedKm;

  return {
    reductionKm,
    recordRedKm,
    handicapValeur,
    handicapWeightKg,
    weightAllowanceKg,
    placesSecond,
    placesThird,
  };
}

interface ParsedCombinaisonsResult {
  placeByNum: Map<number, { odds: number; share: number }>;
  livePoolCombis: LivePoolCombis;
}

function parseCombinaisonsPayload(json: any, runnersCount: number): ParsedCombinaisonsResult | null {
  const blocks: any[] = Array.isArray(json?.combinaisons)
    ? json.combinaisons
    : Array.isArray(json)
      ? json
      : [];
  if (blocks.length === 0) return null;

  const placeByNum = new Map<number, { odds: number; share: number }>();
  const livePoolCombis: LivePoolCombis = { updatedAt: new Date().toISOString() };
  const kPlaces = runnersCount <= 7 ? 2 : 3;

  for (const blk of blocks) {
    const pariType = String(blk?.pariType || blk?.typePari || '').trim().toUpperCase();
    const liste: any[] = Array.isArray(blk?.listeCombinaisons) ? blk.listeCombinaisons : [];
    if (liste.length === 0) continue;

    let totalCentimes = Number(blk?.totalEnjeu);
    if (!Number.isFinite(totalCentimes) || totalCentimes <= 0) {
      totalCentimes = liste.reduce((s, item) => s + Math.max(0, Number(item?.totalEnjeu) || 0), 0);
    }
    const poolEur = totalCentimes / 100;
    if (poolEur < 120) continue;

    if (pariType === 'SIMPLE_PLACE') {
      livePoolCombis.simplePlaceTotalEur = Math.round(poolEur);
      const entries = liste
        .map((item) => ({
          nums: parseCombiNums(item?.combinaison),
          stake: Math.max(0, (Number(item?.totalEnjeu) || 0) / 100),
        }))
        .filter((e) => e.nums.length === 1 && e.stake > 0);
      if (entries.length < 2) continue;
      const sumEntries = entries.reduce((s, e) => s + e.stake, 0) || poolEur;
      const effPool = Math.max(poolEur, sumEntries);
      const netPool = effPool * (1 - 0.165);

      for (const e of entries) {
        const s_i = e.stake;
        const restPool = Math.max(1, effPool - s_i);
        let expectedOthers = 0;
        for (const o of entries) {
          if (o.nums[0] === e.nums[0]) continue;
          expectedOthers += o.stake * Math.min(0.88, ((kPlaces - 1) * o.stake) / restPool);
        }
        const profitPool = Math.max(0.05 * s_i * kPlaces, netPool - s_i - expectedOthers);
        const rawOdds = 1 + profitPool / (kPlaces * s_i);
        const clampedOdds = Number(Math.min(45, Math.max(1.1, rawOdds)).toFixed(2));
        placeByNum.set(e.nums[0], {
          odds: clampedOdds,
          share: Number((s_i / effPool).toFixed(4)),
        });
      }
      continue;
    }

    if (
      pariType === 'COUPLE_GAGNANT' ||
      pariType === 'COUPLE_PLACE' ||
      pariType === 'DEUX_SUR_QUATRE' ||
      pariType === 'TRIO'
    ) {
      const entries = liste
        .map((item) => ({
          nums: parseCombiNums(item?.combinaison),
          stake: Math.max(0, (Number(item?.totalEnjeu) || 0) / 100),
        }))
        .filter((e) => e.stake > 0 && (pariType === 'TRIO' ? e.nums.length === 3 : e.nums.length === 2));
      if (entries.length < 2) continue;

      entries.sort((a, b) => b.stake - a.stake);
      const topEntries = entries.slice(0, 48);
      const medianStake = entries[Math.min(entries.length - 1, Math.floor(entries.length * 0.25))]?.stake || entries[0].stake;
      const oddsMap: Record<string, number> = {};

      if (pariType === 'COUPLE_GAGNANT') {
        livePoolCombis.coupleGagnantTotalEur = Math.round(poolEur);
        for (const e of topEntries) {
          const raw = (poolEur * 0.76) / Math.max(1, e.stake);
          oddsMap[sortedComboKey(e.nums)] = Number(Math.min(140, Math.max(2.0, raw)).toFixed(2));
        }
        livePoolCombis.coupleGagnant = oddsMap;
      } else if (pariType === 'COUPLE_PLACE') {
        livePoolCombis.couplePlaceTotalEur = Math.round(poolEur);
        const estOther2 = Math.min(poolEur * 0.42, Math.max(2 * medianStake, poolEur * 0.08));
        for (const e of topEntries) {
          const profit = Math.max(0.25 * e.stake, poolEur * 0.76 - e.stake - estOther2);
          const raw = 1 + profit / (3 * Math.max(1, e.stake));
          oddsMap[sortedComboKey(e.nums)] = Number(Math.min(55, Math.max(1.6, raw)).toFixed(2));
        }
        livePoolCombis.couplePlace = oddsMap;
      } else if (pariType === 'DEUX_SUR_QUATRE') {
        livePoolCombis.deuxSurQuatreTotalEur = Math.round(poolEur);
        const estOther5 = Math.min(poolEur * 0.48, Math.max(4.5 * medianStake, poolEur * 0.14));
        for (const e of topEntries) {
          const raw = (poolEur * 0.73) / Math.max(1, e.stake + estOther5);
          oddsMap[sortedComboKey(e.nums)] = Number(Math.min(35, Math.max(1.5, raw)).toFixed(2));
        }
        livePoolCombis.deuxSurQuatre = oddsMap;
      } else if (pariType === 'TRIO') {
        livePoolCombis.trioTotalEur = Math.round(poolEur);
        for (const e of topEntries) {
          const raw = (poolEur * 0.72) / Math.max(0.5, e.stake);
          oddsMap[sortedComboKey(e.nums)] = Number(Math.min(320, Math.max(4.0, raw)).toFixed(2));
        }
        livePoolCombis.trio = oddsMap;
      }
    }
  }

  if (
    placeByNum.size === 0 &&
    !livePoolCombis.coupleGagnant &&
    !livePoolCombis.couplePlace &&
    !livePoolCombis.deuxSurQuatre &&
    !livePoolCombis.trio
  ) {
    return null;
  }
  return { placeByNum, livePoolCombis };
}

function parseDefinitivePayoutsPayload(json: any): RawRaceRealPayouts | undefined {
  const blocks: any[] = Array.isArray(json)
    ? json
    : Array.isArray(json?.rapportsDefinitifs)
      ? json.rapportsDefinitifs
      : Array.isArray(json?.rapports)
        ? json.rapports
        : [];
  if (blocks.length === 0) return undefined;

  const out: RawRaceRealPayouts = {};
  let hasAny = false;

  for (const blk of blocks) {
    const typePari = String(blk?.typePari || '').trim().toUpperCase();
    const rapports: any[] = Array.isArray(blk?.rapports) ? blk.rapports : [];
    for (const rp of rapports) {
      const divCents = Number(rp?.dividendePourUnEuro ?? rp?.dividende);
      if (!Number.isFinite(divCents) || divCents < 100) continue;
      const mult = Number((divCents / 100).toFixed(2));
      const nums = parseCombiNums(rp?.combinaison);
      const lib = String(rp?.libelle || '').toUpperCase();

      if (typePari === 'SIMPLE_GAGNANT' && nums.length === 1) {
        if (!out.simpleGagnant) out.simpleGagnant = {};
        out.simpleGagnant[String(nums[0])] = mult;
        hasAny = true;
      } else if (typePari === 'SIMPLE_PLACE' && nums.length === 1) {
        if (!out.simplePlace) out.simplePlace = {};
        out.simplePlace[String(nums[0])] = mult;
        hasAny = true;
      } else if (typePari === 'COUPLE_GAGNANT' && nums.length >= 2) {
        if (!out.coupleGagnant) out.coupleGagnant = {};
        out.coupleGagnant[sortedComboKey(nums)] = mult;
        hasAny = true;
      } else if (typePari === 'COUPLE_PLACE' && nums.length >= 2) {
        if (!out.couplePlace) out.couplePlace = {};
        out.couplePlace[sortedComboKey(nums)] = mult;
        hasAny = true;
      } else if (typePari === 'COUPLE_ORDRE' && nums.length >= 2) {
        if (!out.coupleOrdre) out.coupleOrdre = {};
        out.coupleOrdre[orderedComboKey(nums)] = mult;
        hasAny = true;
      } else if (typePari === 'DEUX_SUR_QUATRE') {
        if (!out.deuxSurQuatre || mult > 1) {
          out.deuxSurQuatre = mult;
          hasAny = true;
        }
      } else if (typePari === 'TRIO' && nums.length >= 3) {
        if (!out.trio) out.trio = {};
        out.trio[sortedComboKey(nums)] = mult;
        hasAny = true;
      } else if (typePari === 'TRIO_ORDRE' && nums.length >= 3) {
        if (!out.trioOrdre) out.trioOrdre = {};
        out.trioOrdre[orderedComboKey(nums)] = mult;
        hasAny = true;
      } else if (typePari.startsWith('MULTI') || typePari.startsWith('MINI_MULTI')) {
        const match = lib.match(/EN\s*([4567])/) || typePari.match(/([4567])/);
        const k = match?.[1];
        if (k) {
          if (!out.multi) out.multi = {};
          out.multi[k] = mult;
          hasAny = true;
        }
      } else if (typePari === 'PICK5') {
        if (!lib.includes('ORDRE') || lib.includes('DESORDRE')) {
          if (!out.pick5 || lib.includes('DESORDRE')) {
            out.pick5 = mult;
            hasAny = true;
          }
        }
      } else if (typePari === 'QUINTE_PLUS') {
        if (lib.includes('DESORDRE')) {
          out.quinteDesordre = mult;
          hasAny = true;
        }
      }
    }
  }

  return hasAny ? out : undefined;
}

async function fetchLivePoolCombis(
  ddmmyyyy: string,
  rNum: number,
  cNum: number,
  runnersCount: number,
): Promise<ParsedCombinaisonsResult | null> {
  const json = await fetchJsonSafe(pmuUrl(`/${ddmmyyyy}/R${rNum}/C${cNum}/combinaisons`, 'OFFLINE'));
  return json ? parseCombinaisonsPayload(json, runnersCount) : null;
}

async function fetchDefinitivePayouts(
  ddmmyyyy: string,
  rNum: number,
  cNum: number,
): Promise<RawRaceRealPayouts | undefined> {
  const json = await fetchJsonSafe(pmuUrl(`/${ddmmyyyy}/R${rNum}/C${cNum}/rapports-definitifs`, 'OFFLINE'));
  return json ? parseDefinitivePayoutsPayload(json) : undefined;
}

export function loadPmuCache(pool: PmuPool = 'OFFLINE'): RawRace[] {
  try {
    if (!fs.existsSync(CACHE_PATH)) return [];
    const parsed = JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8'));
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      parsed.version === CACHE_VERSION &&
      parsed.pool === pool &&
      Array.isArray(parsed.races)
    ) {
      return parsed.races as RawRace[];
    }
    return [];
  } catch {
    return [];
  }
}

function savePmuCache(races: RawRace[], pool: PmuPool = 'OFFLINE'): void {
  try {
    const dir = path.dirname(CACHE_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${CACHE_PATH}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify({ version: CACHE_VERSION, pool, races }), 'utf8');
    fs.renameSync(tmpPath, CACHE_PATH);
  } catch (err) {
    console.error('[PMU Sync] Failed to persist live cache:', err);
  }
}

export function recomputeDatasetMeta(dataset: LoadedDataset): void {
  dataset.races.sort((a, b) => {
    if (a.raceDate !== b.raceDate) return a.raceDate < b.raceDate ? -1 : 1;
    if (a.startTime !== b.startTime) return a.startTime < b.startTime ? -1 : 1;
    return a.raceId - b.raceId;
  });

  // Ensure every date has at most 1 official Event Race (Quinté+)
  const datesWithEvent = new Set<string>();
  for (const r of dataset.races) {
    if (r.isEventRace) datesWithEvent.add(r.raceDate);
  }
  const missingEventDates = new Map<string, RawRace>();
  for (const r of dataset.races) {
    if (datesWithEvent.has(r.raceDate)) continue;
    if (r.country !== 'FRA' || r.runnersCount < 14) continue;
    const prev = missingEventDates.get(r.raceDate);
    if (!prev) {
      missingEventDates.set(r.raceDate, r);
    } else {
      const rR1 = r.reunionNum === 1 ? 1 : 0;
      const pR1 = prev.reunionNum === 1 ? 1 : 0;
      if (rR1 > pR1 || (rR1 === pR1 && r.allocation > prev.allocation)) {
        missingEventDates.set(r.raceDate, r);
      }
    }
  }
  for (const ev of missingEventDates.values()) ev.isEventRace = true;

  let totalRunners = 0;
  const datesSet = new Set<string>();
  const horseCounts = new Map<string, number>();
  for (const r of dataset.races) {
    datesSet.add(r.raceDate);
    totalRunners += r.runners.length;
    for (const ru of r.runners) {
      horseCounts.set(ru.horseName, (horseCounts.get(ru.horseName) || 0) + 1);
    }
  }
  let repeatHorses = 0;
  for (const c of horseCounts.values()) if (c > 1) repeatHorses++;

  const sortedDates = Array.from(datesSet).sort();
  dataset.totalRunners = totalRunners;
  dataset.uniqueHorses = horseCounts.size;
  dataset.repeatHorses = repeatHorses;
  dataset.dateStart = sortedDates[0] || '';
  dataset.dateEnd = sortedDates[sortedDates.length - 1] || '';
  dataset.raceDays = sortedDates.length;
}

export function mergeCachedPmuRacesIntoDataset(dataset: LoadedDataset): number {
  const cached = loadPmuCache();
  if (cached.length === 0) return 0;

  const byKey = new Map<string, number>();
  let maxRaceId = 0;
  dataset.races.forEach((r, idx) => {
    byKey.set(r.raceKey, idx);
    if (r.raceId > maxRaceId) maxRaceId = r.raceId;
  });

  let merged = 0;
  for (const cr of cached) {
    if (!cr || !cr.raceKey || !Array.isArray(cr.runners) || cr.runners.length < 2) continue;
    const idx = byKey.get(cr.raceKey);
    if (idx !== undefined) {
      const existing = dataset.races[idx];
      // Preserve finished outcomes; only backfill missing realPayouts / extended participant fields
      if (existing.isFinished) {
        let changedExisting = false;
        if (cr.realPayouts && !existing.realPayouts) {
          existing.realPayouts = cr.realPayouts;
          changedExisting = true;
        }
        for (const ru of existing.runners) {
          const cachedRu = cr.runners.find((o) => o.numPmu === ru.numPmu);
          if (!cachedRu) continue;
          if (cachedRu.reductionKm !== undefined && ru.reductionKm === undefined) {
            ru.reductionKm = cachedRu.reductionKm;
            changedExisting = true;
          }
          if (cachedRu.handicapValeur !== undefined && ru.handicapValeur === undefined) {
            ru.handicapValeur = cachedRu.handicapValeur;
            changedExisting = true;
          }
          if (cachedRu.handicapWeightKg !== undefined && ru.handicapWeightKg === undefined) {
            ru.handicapWeightKg = cachedRu.handicapWeightKg;
            changedExisting = true;
          }
          if (cachedRu.weightAllowanceKg !== undefined && ru.weightAllowanceKg === undefined) {
            ru.weightAllowanceKg = cachedRu.weightAllowanceKg;
            changedExisting = true;
          }
          if (cachedRu.placesSecond !== undefined && ru.placesSecond === undefined) {
            ru.placesSecond = cachedRu.placesSecond;
            changedExisting = true;
          }
          if (cachedRu.placesThird !== undefined && ru.placesThird === undefined) {
            ru.placesThird = cachedRu.placesThird;
            changedExisting = true;
          }
        }
        if (changedExisting) merged++;
        continue;
      }
      // Preserve CSV morning/t30 odds if existing had richer snapshots, while keeping live finishes & current odds
      if (cr.isFinished && !existing.isFinished) {
        dataset.races[idx] = {
          ...cr,
          raceId: existing.raceId,
          runners: cr.runners.map((ru) => {
            const old = existing.runners.find((o) => o.numPmu === ru.numPmu);
            return old
              ? {
                  ...ru,
                  runnerId: old.runnerId,
                  morningOdds: old.morningOdds || ru.morningOdds,
                  t30Odds: old.t30Odds || ru.t30Odds,
                  t5Odds: old.t5Odds || ru.t5Odds,
                }
              : ru;
          }),
        };
        merged++;
      } else if (cr.runners.length >= 2 && existing.raceDate >= getParisDateOffset(-2)) {
        dataset.races[idx] = {
          ...cr,
          raceId: existing.raceId,
        };
        merged++;
      }
    } else {
      maxRaceId++;
      dataset.races.push({
        ...cr,
        raceId: cr.raceId > maxRaceId ? cr.raceId : maxRaceId,
      });
      byKey.set(cr.raceKey, dataset.races.length - 1);
      merged++;
    }
  }

  if (merged > 0) recomputeDatasetMeta(dataset);
  return merged;
}

async function fetchJsonSafe(url: string): Promise<any | null> {
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5500),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

export interface PmuSyncResult {
  addedRaces: number;
  updatedRaces: number;
  updatedPastRaces: number;
  updatedTodayOddsRaces: number;
  newPastFinishes: number;
  newlyFinishedToday: number;
  syncedDates: string[];
  syncedAt: string;
}

function hasRawRaceChanged(prev: RawRace, next: RawRace): boolean {
  if (
    prev.isFinished !== next.isFinished ||
    prev.isEventRace !== next.isEventRace ||
    prev.startTime !== next.startTime ||
    prev.runnersCount !== next.runnersCount ||
    prev.runners.length !== next.runners.length ||
    prev.officialOrder.length !== next.officialOrder.length ||
    prev.officialOrder.some((n, idx) => next.officialOrder[idx] !== n)
  ) {
    return true;
  }
  const prevByNum = new Map<number, RawRunner>();
  for (const r of prev.runners) prevByNum.set(r.numPmu, r);
  for (const rn of next.runners) {
    const rp = prevByNum.get(rn.numPmu);
    if (!rp) return true;
    if (
      Math.abs(rn.currentOdds - rp.currentOdds) > 0.005 ||
      Math.abs(rn.morningOdds - rp.morningOdds) > 0.005 ||
      Math.abs(rn.t30Odds - rp.t30Odds) > 0.005 ||
      Math.abs(rn.t5Odds - rp.t5Odds) > 0.005 ||
      Math.abs((rn.internetOdds ?? 0) - (rp.internetOdds ?? 0)) > 0.005 ||
      Math.abs((rn.livePlaceOdds ?? 0) - (rp.livePlaceOdds ?? 0)) > 0.01 ||
      Boolean(rn.grossePrise) !== Boolean(rp.grossePrise) ||
      rn.finishPosition !== rp.finishPosition
    ) {
      return true;
    }
  }
  if (!prev.realPayouts && next.realPayouts) return true;
  return false;
}

export async function syncPmuWithDataset(
  dataset: LoadedDataset,
  options: { resetTodayOdds?: boolean } = {},
): Promise<PmuSyncResult> {
  const todayParis = getParisTodayDate();
  const yesterdayParis = getParisDateOffset(-1);
  const lookbackStart = getParisDateOffset(-14);

  const datesSetToSync = new Set<string>();
  // 1. Any past date within the last 14 days that still has unfinished races (waiting on ARRIVEE_DEFINITIVE / FIN_COURSE)
  for (const r of dataset.races) {
    if (r.raceDate >= lookbackStart && r.raceDate < todayParis && !r.isFinished) {
      datesSetToSync.add(r.raceDate);
    }
  }
  // 2. Any missing calendar day between recent dataset end (up to 7 days back) and today
  const gapFloor = getParisDateOffset(-7);
  for (let delta = -7; delta < 0; delta++) {
    const d = getParisDateOffset(delta);
    if (d >= gapFloor && (!dataset.dateEnd || d >= dataset.dateEnd) && !dataset.races.some((r) => r.raceDate === d)) {
      datesSetToSync.add(d);
    }
  }
  if (!dataset.races.some((r) => r.raceDate === yesterdayParis)) {
    datesSetToSync.add(yesterdayParis);
  }
  datesSetToSync.add(todayParis);

  const datesToSync = Array.from(datesSetToSync).sort();

  const raceIdxByKey = new Map<string, number>();
  let maxRaceId = 0;
  let maxRunnerId = 1_000_000;
  for (let i = 0; i < dataset.races.length; i++) {
    const r = dataset.races[i];
    raceIdxByKey.set(r.raceKey, i);
    if (r.raceId > maxRaceId) maxRaceId = r.raceId;
    for (const ru of r.runners) {
      if (ru.runnerId > maxRunnerId) maxRunnerId = ru.runnerId;
    }
  }

  let addedRaces = 0;
  let updatedRaces = 0;
  let updatedPastRaces = 0;
  let updatedTodayOddsRaces = 0;
  let newPastFinishes = 0;
  let newlyFinishedToday = 0;
  const touchedRacesForCache = new Map<string, RawRace>();
  for (const cr of loadPmuCache('OFFLINE')) touchedRacesForCache.set(cr.raceKey, cr);

  const syncedDates: string[] = [];

  for (const isoDate of datesToSync) {
    const ddmmyyyy = isoToPmuDate(isoDate);
    const prog = await fetchJsonSafe(pmuUrl(`/${ddmmyyyy}`, 'OFFLINE'));
    const reunions: any[] = prog?.programme?.reunions || [];
    if (reunions.length === 0) continue;
    syncedDates.push(isoDate);

    // Track exact set of PMU+ course keys for this date so non-PMU+ (exclusive e-PMU) races are excluded
    const pmuPlusKeysForDate = new Set<string>();
    for (const reunion of reunions) {
      const rNum = Number(reunion.numOfficiel) || 1;
      for (const course of reunion.courses || []) {
        if (course?.courseExclusiveInternet === true) continue;
        const cNum = Number(course.numOrdre) || 1;
        pmuPlusKeysForDate.add(`${ddmmyyyy}-R${rNum}-C${cNum}`);
      }
    }

    if (isoDate === todayParis && pmuPlusKeysForDate.size > 0) {
      let pruned = false;
      for (let i = dataset.races.length - 1; i >= 0; i--) {
        const r = dataset.races[i];
        if (r.raceDate === todayParis && !pmuPlusKeysForDate.has(r.raceKey)) {
          dataset.races.splice(i, 1);
          touchedRacesForCache.delete(r.raceKey);
          updatedRaces++;
          updatedPastRaces++;
          pruned = true;
        }
      }
      for (const ck of Array.from(touchedRacesForCache.keys())) {
        if (ck.startsWith(`${ddmmyyyy}-`) && !pmuPlusKeysForDate.has(ck)) {
          touchedRacesForCache.delete(ck);
          pruned = true;
        }
      }
      if (pruned) {
        raceIdxByKey.clear();
        dataset.races.forEach((r, idx) => raceIdxByKey.set(r.raceKey, idx));
      }
    }

    interface PendingCourseSync {
      raceKey: string;
      reunion: any;
      course: any;
      existingIdx: number | undefined;
      existingRace: RawRace | undefined;
      officialOrder: number[];
      isFinished: boolean;
      isEventRace: boolean;
    }

    const toFetchParticipants: PendingCourseSync[] = [];
    const toBackfillPayouts: RawRace[] = [];

    for (const reunion of reunions) {
      const rNum = Number(reunion.numOfficiel) || 1;
      for (const course of reunion.courses || []) {
        if (course?.courseExclusiveInternet === true) continue;
        const cNum = Number(course.numOrdre) || 1;
        const raceKey = `${ddmmyyyy}-R${rNum}-C${cNum}`;
        const existingIdx = raceIdxByKey.get(raceKey);
        const existingRace = existingIdx !== undefined ? dataset.races[existingIdx] : undefined;

        // Never alter results on a race that already reached ARRIVEE_DEFINITIVE,
        // except lightweight one-shot backfill of official settled PMU dividends when missing
        if (existingRace && existingRace.isFinished) {
          if (isoDate >= lookbackStart && !existingRace.realPayouts && toBackfillPayouts.length < 36) {
            toBackfillPayouts.push(existingRace);
          }
          continue;
        }

        const officialOrder = flattenArrivee(course.ordreArrivee);
        const statut = String(course.statut || '').trim().toUpperCase();
        const isFinished = isDefinitiveArrivalStatus(statut, officialOrder);
        const parisList: any[] = Array.isArray(course.paris) ? course.paris : [];
        const isEventRace = parisList.some((p) => String(p?.typePari || '').includes('QUINTE_PLUS'));

        const needsParticipantsFetch =
          !existingRace ||
          isFinished ||
          isoDate === todayParis;

        if (!needsParticipantsFetch && existingRace) {
          if (isEventRace !== existingRace.isEventRace) {
            existingRace.isEventRace = isEventRace;
            updatedRaces++;
            if (isoDate < todayParis) updatedPastRaces++;
            else updatedTodayOddsRaces++;
            touchedRacesForCache.set(raceKey, existingRace);
          }
          continue;
        }

        toFetchParticipants.push({
          raceKey,
          reunion,
          course,
          existingIdx,
          existingRace,
          officialOrder,
          isFinished,
          isEventRace,
        });
      }
    }

    if (toBackfillPayouts.length > 0) {
      await mapWithConcurrency(toBackfillPayouts, 6, async (finishedRace) => {
        const payouts = await fetchDefinitivePayouts(
          ddmmyyyy,
          finishedRace.reunionNum,
          finishedRace.courseNum,
        );
        if (payouts) {
          finishedRace.realPayouts = payouts;
          updatedRaces++;
          updatedPastRaces++;
          touchedRacesForCache.set(finishedRace.raceKey, finishedRace);
        }
      });
    }

    await mapWithConcurrency(toFetchParticipants, 6, async (item) => {
      const { raceKey, reunion, course, existingIdx, existingRace, officialOrder, isFinished, isEventRace } = item;
      const rNum = Number(reunion.numOfficiel) || 1;
      const cNum = Number(course.numOrdre) || 1;
      const estRunnersCount = Number(course.nombreDeclaresPartants) || existingRace?.runnersCount || 12;
      const [pJson, pInternetJson, poolCombis, settledPayouts] = await Promise.all([
        fetchJsonSafe(pmuUrl(`/${ddmmyyyy}/R${rNum}/C${cNum}/participants`, 'OFFLINE')),
        fetchJsonSafe(pmuUrl(`/${ddmmyyyy}/R${rNum}/C${cNum}/participants`, 'INTERNET')),
        isoDate === todayParis && !isFinished
          ? fetchLivePoolCombis(ddmmyyyy, rNum, cNum, estRunnersCount)
          : Promise.resolve(null),
        isFinished
          ? fetchDefinitivePayouts(ddmmyyyy, rNum, cNum)
          : Promise.resolve(undefined),
      ]);
      const rawParticipants: any[] = Array.isArray(pJson?.participants) ? pJson.participants : [];
      const internetByNum = new Map<number, any>();
      if (Array.isArray(pInternetJson?.participants)) {
        for (const np of pInternetJson.participants) {
          const num = Number(np?.numPmu);
          if (Number.isFinite(num) && num > 0) internetByNum.set(num, np);
        }
      }

      const activeParticipants = rawParticipants.filter(
        (p) => !String(p?.statut || '').toUpperCase().includes('NON_PARTANT'),
      );

      if (activeParticipants.length < 2 && !existingRace) return;

      const distance = Number(course.distance) || existingRace?.distance || 2100;
      const discipline = normalizePmuDiscipline(course.discipline || existingRace?.discipline);

      const startMs = Number(course.heureDepart);
      const nowMs = Date.now();
      const minsToStart = Number.isFinite(startMs) && startMs > 0 ? (startMs - nowMs) / 60_000 : null;
      const resetOdds = Boolean(options.resetTodayOdds && isoDate === todayParis);

      let nextRunnerId = maxRunnerId;
      const runners: RawRunner[] =
        activeParticipants.length >= 2
          ? activeParticipants.map((p) => {
              const numPmu = Number(p.numPmu) || 1;
              const prev = existingRace?.runners.find((o) => o.numPmu === numPmu);
              const pNet = internetByNum.get(numPmu);
              const directOdds = parsePmuOdds(p.dernierRapportDirect);
              const refOdds = parsePmuOdds(p.dernierRapportReference);
              const fallbackOdds = !resetOdds && prev?.currentOdds && prev.currentOdds > 1.01 ? prev.currentOdds : 15;
              const currentOdds = directOdds ?? refOdds ?? fallbackOdds;
              const morningOdds = resetOdds
                ? (refOdds ?? currentOdds)
                : (refOdds ?? prev?.morningOdds ?? currentOdds);
              const t30Odds = resetOdds
                ? currentOdds
                : minsToStart !== null && minsToStart > 30
                  ? currentOdds
                  : (prev?.t30Odds ?? refOdds ?? currentOdds);
              const t5Odds = resetOdds
                ? currentOdds
                : minsToStart !== null && minsToStart > 5
                  ? currentOdds
                  : (prev?.t5Odds ?? t30Odds);
              const posFromOrder = isFinished ? officialOrder.indexOf(numPmu) : -1;
              const pFinish = Number(p.ordreArrivee);
              const finishPosition = isFinished
                ? posFromOrder >= 0
                  ? posFromOrder + 1
                  : Number.isFinite(pFinish) && pFinish > 0
                    ? pFinish
                    : prev?.finishPosition ?? null
                : null;

              const rawGains = Number(p.gainsParticipant?.gainsCarriere);
              const earnings = Number.isFinite(rawGains) ? Math.round(rawGains / 100) : prev?.earnings ?? 0;
              const rawRecentGains = Number(p.gainsParticipant?.gainsAnneeEnCours);
              const recentYearEarnings = Number.isFinite(rawRecentGains)
                ? Math.round(rawRecentGains / 100)
                : prev?.recentYearEarnings;

              const internetDirect = parsePmuOdds(pNet?.dernierRapportDirect);
              const internetRef = parsePmuOdds(pNet?.dernierRapportReference);
              const internetOdds = internetDirect ?? internetRef ?? prev?.internetOdds;
              const internetRefOdds = internetRef ?? prev?.internetRefOdds;
              const internetTrend = parseOptionalTrend(pNet?.dernierRapportDirect) ?? prev?.internetTrend;
              const officialTrend = parseOptionalTrend(p.dernierRapportDirect) ?? prev?.officialTrend;
              const grossePrise = Boolean(
                p.dernierRapportDirect?.grossePrise ||
                  pNet?.dernierRapportDirect?.grossePrise ||
                  prev?.grossePrise,
              );
              const trainerAdvice = parseTrainerAdvice(p.avisEntraineur) ?? prev?.trainerAdvice;
              const driverChange =
                typeof p.driverChange === 'boolean' ? p.driverChange : Boolean(prev?.driverChange);
              const supplemented =
                Number(p.supplement) > 0 ? true : Boolean(prev?.supplemented);
              const extras = parseParticipantExtras(p, prev, isFinished);
              const poolPlace = poolCombis?.placeByNum.get(numPmu);

              return {
                runnerId: prev?.runnerId ?? ++nextRunnerId,
                numPmu,
                horseName: String(p.nom || prev?.horseName || `CHEVAL ${numPmu}`).trim(),
                age: Number(p.age) || prev?.age || 4,
                sex: normalizeSex(p.sexe || prev?.sex),
                musique: String(p.musique ?? prev?.musique ?? ''),
                earnings,
                racesCount: Number(p.nombreCourses) ?? prev?.racesCount ?? 0,
                winsCount: Number(p.nombreVictoires) ?? prev?.winsCount ?? 0,
                placesCount: Number(p.nombrePlaces) ?? prev?.placesCount ?? 0,
                shoeing: normalizeShoeing(p.deferre || prev?.shoeing),
                blinkers: normalizeBlinkers(p.oeilleres || prev?.blinkers),
                jockeyDriver: String(p.driver || p.jockey || prev?.jockeyDriver || 'Inconnu').trim(),
                trainer: String(p.entraineur || prev?.trainer || 'Inconnu').trim(),
                jockeyWinRate: prev?.jockeyWinRate ?? 0.1,
                trainerWinRate: prev?.trainerWinRate ?? 0.1,
                duoSynergy: prev?.duoSynergy ?? 0.12,
                stallOrPost: Number(p.placeCorde) || prev?.stallOrPost || numPmu,
                handicapDistance: Number(p.handicapDistance) || prev?.handicapDistance || distance,
                isDebutant: Boolean(p.indicateurInedit ?? prev?.isDebutant ?? false),
                morningOdds,
                t30Odds,
                t5Odds,
                currentOdds,
                finishPosition,
                internetOdds,
                internetRefOdds,
                internetTrend,
                officialTrend,
                grossePrise,
                trainerAdvice,
                driverChange,
                recentYearEarnings,
                supplemented,
                livePlaceOdds: poolPlace?.odds ?? prev?.livePlaceOdds,
                livePlacePoolShare: poolPlace?.share ?? prev?.livePlacePoolShare,
                ...extras,
              };
            })
          : existingRace!.runners;
      maxRunnerId = Math.max(maxRunnerId, nextRunnerId);

      runners.sort((a, b) => a.numPmu - b.numPmu);
      const effectiveOrder = isFinished
        ? officialOrder.length > 0
          ? officialOrder
          : runners
              .filter((ru) => ru.finishPosition !== null && ru.finishPosition > 0)
              .sort((a, b) => (a.finishPosition || 99) - (b.finishPosition || 99))
              .map((ru) => ru.numPmu)
        : [];

      const startTime =
        Number.isFinite(startMs) && startMs > 0
          ? new Date(startMs).toISOString()
          : existingRace?.startTime ?? `${isoDate}T13:00:00.000Z`;

      const cordeRaw = String(course.corde || existingRace?.corde || 'GAUCHE').toUpperCase();
      const corde = cordeRaw.includes('DROIT') ? 'DROITE' : 'GAUCHE';

      const newRace: RawRace = {
        raceId: existingRace?.raceId ?? ++maxRaceId,
        raceKey,
        raceDate: isoDate,
        reunionNum: rNum,
        courseNum: cNum,
        hippodrome: String(reunion.hippodrome?.libelleCourt || existingRace?.hippodrome || 'INCONNU').trim(),
        country: String(reunion.pays?.code || existingRace?.country || 'FRA').trim(),
        title: String(course.libelle || course.libelleCourt || existingRace?.title || `Course ${raceKey}`).trim(),
        discipline,
        distance,
        allocation: Number(course.montantPrix) || existingRace?.allocation || 0,
        corde,
        runnersCount: runners.length,
        going: String(course.etatTerrain || existingRace?.going || 'Bon'),
        weather: String(reunion.meteo?.nebulositeLibelleCourt || existingRace?.weather || 'Clair'),
        startTime,
        isFinished: Boolean(isFinished && effectiveOrder.length >= 2),
        isEventRace: Boolean(isEventRace || existingRace?.isEventRace),
        officialOrder: isFinished ? effectiveOrder : [],
        legacyConfidence: existingRace?.legacyConfidence ?? 55,
        legacyBrier: existingRace?.legacyBrier ?? 0,
        legacyStake: existingRace?.legacyStake ?? 0,
        legacyReturn: existingRace?.legacyReturn ?? 0,
        legacyHitSg: existingRace?.legacyHitSg ?? false,
        legacyHitSp: existingRace?.legacyHitSp ?? false,
        legacyHitCouple: existingRace?.legacyHitCouple ?? false,
        legacyHit2s4: existingRace?.legacyHit2s4 ?? false,
        legacyHitTrio: existingRace?.legacyHitTrio ?? false,
        legacyHitQuinte: existingRace?.legacyHitQuinte ?? false,
        runners,
        livePoolCombis: poolCombis?.livePoolCombis ?? existingRace?.livePoolCombis,
        realPayouts: settledPayouts ?? existingRace?.realPayouts,
      };

      if (existingIdx !== undefined && existingRace) {
        const becameFinished = !existingRace.isFinished && newRace.isFinished;
        if (becameFinished) {
          if (isoDate < todayParis) newPastFinishes++;
          else newlyFinishedToday++;
        }
        if (becameFinished || hasRawRaceChanged(existingRace, newRace)) {
          dataset.races[existingIdx] = newRace;
          updatedRaces++;
          if (isoDate < todayParis || becameFinished) updatedPastRaces++;
          else updatedTodayOddsRaces++;
          touchedRacesForCache.set(raceKey, newRace);
        }
      } else {
        dataset.races.push(newRace);
        raceIdxByKey.set(raceKey, dataset.races.length - 1);
        addedRaces++;
        if (isoDate < todayParis && newRace.isFinished) newPastFinishes++;
        touchedRacesForCache.set(raceKey, newRace);
      }
    });
  }

  if (addedRaces > 0 || updatedRaces > 0) {
    recomputeDatasetMeta(dataset);
    savePmuCache(Array.from(touchedRacesForCache.values()));
  }

  return {
    addedRaces,
    updatedRaces,
    updatedPastRaces,
    updatedTodayOddsRaces,
    newPastFinishes,
    newlyFinishedToday,
    syncedDates,
    syncedAt: new Date().toISOString(),
  };
}

export interface LiveRaceSyncStatus {
  changed: boolean;
  newlyFinished: boolean;
  bettingOpenOnPmu?: boolean | null;
}

export async function syncLiveOddsForRace(race: RawRace, persistCache = true): Promise<LiveRaceSyncStatus> {
  // Never modify anything once definitive arrival is locked
  if (race.isFinished) {
    return { changed: false, newlyFinished: false, bettingOpenOnPmu: false };
  }
  const ddmmyyyy = isoToPmuDate(race.raceDate);
  const startMs = Date.parse(race.startTime);
  const nowMs = Date.now();
  const shouldCheckCourseStatus = Number.isFinite(startMs) && nowMs >= startMs - 5 * 60_000;
  const minsToStart = Number.isFinite(startMs) ? (startMs - nowMs) / 60_000 : null;
  const shouldFetchPoolCombis = !race.livePoolCombis || minsToStart === null || minsToStart <= 90;

  const [pJson, pInternetJson, cJson, poolCombis] = await Promise.all([
    fetchJsonSafe(pmuUrl(`/${ddmmyyyy}/R${race.reunionNum}/C${race.courseNum}/participants`, 'OFFLINE')),
    fetchJsonSafe(pmuUrl(`/${ddmmyyyy}/R${race.reunionNum}/C${race.courseNum}/participants`, 'INTERNET')),
    shouldCheckCourseStatus
      ? fetchJsonSafe(pmuUrl(`/${ddmmyyyy}/R${race.reunionNum}/C${race.courseNum}`, 'OFFLINE'))
      : Promise.resolve(null),
    shouldFetchPoolCombis
      ? fetchLivePoolCombis(ddmmyyyy, race.reunionNum, race.courseNum, race.runnersCount || race.runners.length)
      : Promise.resolve(null),
  ]);

  const rawParticipants: any[] = Array.isArray(pJson?.participants) ? pJson.participants : [];
  const internetByNum = new Map<number, any>();
  if (Array.isArray(pInternetJson?.participants)) {
    for (const np of pInternetJson.participants) {
      const num = Number(np?.numPmu);
      if (Number.isFinite(num) && num > 0) internetByNum.set(num, np);
    }
  }
  const activeParticipants = rawParticipants.filter(
    (p) => !String(p?.statut || '').toUpperCase().includes('NON_PARTANT'),
  );
  if (activeParticipants.length < 2) {
    return { changed: false, newlyFinished: false, bettingOpenOnPmu: null };
  }

  let oddsOrFieldsChanged = false;

  const activeByNum = new Map<number, any>();
  for (const p of activeParticipants) {
    const num = Number(p.numPmu);
    if (Number.isFinite(num) && num > 0) activeByNum.set(num, p);
  }

  const prevByNum = new Map<number, RawRunner>();
  for (const r of race.runners) prevByNum.set(r.numPmu, r);

  const courseOrder = cJson ? flattenArrivee(cJson.ordreArrivee) : [];
  const courseStatut = String(cJson?.statut || '').trim().toUpperCase();
  const categorieStatut = String(cJson?.categorieStatut || '').trim().toUpperCase();
  const courseFinished = isDefinitiveArrivalStatus(courseStatut, courseOrder);
  const bettingOpenOnPmu: boolean | null = cJson
    ? courseFinished ||
      categorieStatut === 'COURSE' ||
      categorieStatut === 'ARRIVEE' ||
      categorieStatut === 'FIN_COURSE' ||
      courseStatut.includes('COURSE') ||
      courseStatut.includes('ARRIVEE') ||
      courseStatut.includes('ANNUL') ||
      courseStatut.includes('ARRETE')
      ? false
      : categorieStatut === 'A_PARTIR' || courseStatut === 'PROGRAMMEE'
        ? true
        : null
    : null;

  const updatedRunners: RawRunner[] = [];
  if (activeByNum.size !== race.runners.length) oddsOrFieldsChanged = true;

  for (const [numPmu, p] of activeByNum.entries()) {
    const prev = prevByNum.get(numPmu);
    if (!prev) continue;
    const pNet = internetByNum.get(numPmu);
    const directOdds = parsePmuOdds(p.dernierRapportDirect);
    const refOdds = parsePmuOdds(p.dernierRapportReference);
    const currentOdds = directOdds ?? refOdds ?? prev.currentOdds;
    const morningOdds = refOdds ?? prev.morningOdds ?? currentOdds;
    const t30Odds =
      minsToStart !== null && minsToStart > 30
        ? currentOdds
        : (prev.t30Odds || refOdds || currentOdds);
    const t5Odds =
      minsToStart !== null && minsToStart > 5
        ? currentOdds
        : (prev.t5Odds || t30Odds);

    const internetDirect = parsePmuOdds(pNet?.dernierRapportDirect);
    const internetRef = parsePmuOdds(pNet?.dernierRapportReference);
    const internetOdds = internetDirect ?? internetRef ?? prev.internetOdds;
    const internetRefOdds = internetRef ?? prev.internetRefOdds;
    const internetTrend = parseOptionalTrend(pNet?.dernierRapportDirect) ?? prev.internetTrend;
    const officialTrend = parseOptionalTrend(p.dernierRapportDirect) ?? prev.officialTrend;
    const grossePrise = Boolean(
      p.dernierRapportDirect?.grossePrise ||
        pNet?.dernierRapportDirect?.grossePrise ||
        prev.grossePrise,
    );
    const trainerAdvice = parseTrainerAdvice(p.avisEntraineur) ?? prev.trainerAdvice;
    const driverChange = typeof p.driverChange === 'boolean' ? p.driverChange : prev.driverChange;
    const extras = parseParticipantExtras(p, prev, courseFinished);
    const poolPlace = poolCombis?.placeByNum.get(numPmu);
    const livePlaceOdds = poolPlace?.odds ?? prev.livePlaceOdds;
    const livePlacePoolShare = poolPlace?.share ?? prev.livePlacePoolShare;

    const posFromOrder = courseFinished ? courseOrder.indexOf(numPmu) : -1;
    const pFinish = Number(p.ordreArrivee);
    const finishPosition = courseFinished
      ? posFromOrder >= 0
        ? posFromOrder + 1
        : Number.isFinite(pFinish) && pFinish > 0
          ? pFinish
          : prev.finishPosition
      : null;

    if (
      Math.abs(currentOdds - prev.currentOdds) > 0.005 ||
      Math.abs(morningOdds - prev.morningOdds) > 0.005 ||
      Math.abs(t30Odds - prev.t30Odds) > 0.005 ||
      Math.abs(t5Odds - prev.t5Odds) > 0.005 ||
      Math.abs((internetOdds ?? 0) - (prev.internetOdds ?? 0)) > 0.005 ||
      Math.abs((livePlaceOdds ?? 0) - (prev.livePlaceOdds ?? 0)) > 0.01 ||
      grossePrise !== Boolean(prev.grossePrise) ||
      finishPosition !== prev.finishPosition
    ) {
      oddsOrFieldsChanged = true;
    }

    updatedRunners.push({
      ...prev,
      morningOdds,
      t30Odds,
      t5Odds,
      currentOdds,
      internetOdds,
      internetRefOdds,
      internetTrend,
      officialTrend,
      grossePrise,
      trainerAdvice,
      driverChange,
      livePlaceOdds,
      livePlacePoolShare,
      ...extras,
      finishPosition,
    });
  }

  if (updatedRunners.length < 2) {
    return { changed: false, newlyFinished: false, bettingOpenOnPmu };
  }

  updatedRunners.sort((a, b) => a.numPmu - b.numPmu);
  const derivedOrder = courseFinished
    ? courseOrder.length >= 2
      ? courseOrder
      : updatedRunners
          .filter((ru) => ru.finishPosition !== null && ru.finishPosition > 0)
          .sort((a, b) => (a.finishPosition || 99) - (b.finishPosition || 99))
          .map((ru) => ru.numPmu)
    : [];

  const wasFinished = race.isFinished;
  const nowFinished = Boolean(wasFinished || (courseFinished && derivedOrder.length >= 2));
  const newlyFinished = !wasFinished && nowFinished;
  const orderUpdated =
    nowFinished &&
    derivedOrder.length >= 2 &&
    (derivedOrder.length !== race.officialOrder.length ||
      derivedOrder.some((n, i) => race.officialOrder[i] !== n));

  const remoteStartMs = Number(cJson?.heureDepart);
  const updatedStartTime =
    Number.isFinite(remoteStartMs) && remoteStartMs > 0
      ? new Date(remoteStartMs).toISOString()
      : null;

  if (
    poolCombis?.livePoolCombis ||
    newlyFinished ||
    orderUpdated ||
    updatedRunners.length !== race.runnersCount ||
    (updatedStartTime && updatedStartTime !== race.startTime)
  ) {
    oddsOrFieldsChanged = true;
  }

  let settledPayouts: RawRaceRealPayouts | undefined;
  if (newlyFinished || (nowFinished && !race.realPayouts)) {
    settledPayouts = await fetchDefinitivePayouts(ddmmyyyy, race.reunionNum, race.courseNum);
    if (settledPayouts) oddsOrFieldsChanged = true;
  }

  if (oddsOrFieldsChanged) {
    race.runners = updatedRunners;
    race.runnersCount = updatedRunners.length;
    if (updatedStartTime) race.startTime = updatedStartTime;
    race.isFinished = nowFinished;
    if (poolCombis?.livePoolCombis) {
      race.livePoolCombis = poolCombis.livePoolCombis;
    }
    if (settledPayouts) {
      race.realPayouts = settledPayouts;
    }
    if (nowFinished && derivedOrder.length >= 2) {
      race.officialOrder = derivedOrder;
    }
    if (persistCache) {
      const cacheMap = new Map<string, RawRace>();
      for (const cr of loadPmuCache('OFFLINE')) cacheMap.set(cr.raceKey, cr);
      cacheMap.set(race.raceKey, race);
      savePmuCache(Array.from(cacheMap.values()), 'OFFLINE');
    }
  }

  return {
    changed: oddsOrFieldsChanged,
    newlyFinished: newlyFinished || orderUpdated,
    bettingOpenOnPmu: nowFinished ? false : bettingOpenOnPmu,
  };
}

const lastFarRaceLivePollMs = new Map<number, number>();

export async function syncLiveOddsForTodayOpenRaces(dataset: LoadedDataset): Promise<{
  updatedRaces: number;
  newlyFinished: number;
  changedRaces: RawRace[];
  syncedAt: string;
}> {
  const todayParis = getParisTodayDate();
  const nowMs = Date.now();
  const FAR_RACE_POLL_MS = 3 * 60_000;
  const PRIORITY_WINDOW_MS = 40 * 60_000;

  const activeToday = dataset.races
    .filter((r) => {
      if (r.raceDate !== todayParis) return false;
      const startMs = Date.parse(r.startTime);
      const msToStart = Number.isFinite(startMs) ? startMs - nowMs : null;

      if (!r.isFinished) {
        // Always poll races within T-40 min → T+∞ (running/imminent) on every 30s tick
        // so T-30, T-15, T-5 and T-1 odds curve snapshots are captured cleanly.
        if (msToStart === null || msToStart <= PRIORITY_WINDOW_MS) {
          return true;
        }
        // Throttle distant races (>40 min away) to every 3 minutes to avoid PMU rate limits
        const lastPoll = lastFarRaceLivePollMs.get(r.raceId) ?? 0;
        if (nowMs - lastPoll >= FAR_RACE_POLL_MS) {
          lastFarRaceLivePollMs.set(r.raceId, nowMs);
          return true;
        }
        return false;
      }

      const minExpectedOrder = Math.min(5, r.runnersCount || r.runners.length || 5);
      if (r.officialOrder.length < minExpectedOrder) {
        return !Number.isFinite(startMs) || nowMs - startMs < 2 * 3600_000;
      }
      return false;
    })
    .sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));

  if (activeToday.length === 0) {
    return {
      updatedRaces: 0,
      newlyFinished: 0,
      changedRaces: [],
      syncedAt: new Date().toISOString(),
    };
  }

  const changedRaces: RawRace[] = [];
  let newlyFinished = 0;

  await mapWithConcurrency(activeToday, 6, async (race) => {
    const status = await syncLiveOddsForRace(race, false);
    if (status.changed) {
      changedRaces.push(race);
      if (status.newlyFinished) newlyFinished++;
    }
  });

  if (changedRaces.length > 0) {
    const cacheMap = new Map<string, RawRace>();
    for (const cr of loadPmuCache('OFFLINE')) cacheMap.set(cr.raceKey, cr);
    for (const r of changedRaces) cacheMap.set(r.raceKey, r);
    savePmuCache(Array.from(cacheMap.values()), 'OFFLINE');
  }

  return {
    updatedRaces: changedRaces.length,
    newlyFinished,
    changedRaces,
    syncedAt: new Date().toISOString(),
  };
}
