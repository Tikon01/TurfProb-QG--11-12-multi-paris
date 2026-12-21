import type { BetFormat, RunnerPrediction } from '../types/turf.ts';

export interface PmuRuleSpec {
  format: BetFormat;
  label: string;
  shortHint: string;
  tooltip: string;
  eligibilityLabel: string;
  takeoutRate: number;
  minRunners: number;
  maxRunners?: number;
  requiresEventRace?: boolean;
  minCount: number;
  maxCount: number;
  selectionSize: number; // Default unit tuple size (1, 2, 3, 4, or 5)
  baseStakeEuro: number;
  minStakeEur: number;
  stakeStepEur: number;
  maxStakeEur: number;
  ordered: boolean;
  orderSensitivePayout: boolean;
  flexiAllowed: boolean;
  varianceFactor: number;
  maxBankrollPct: number;
  ruleSummary: string;
}

export const PMU_RULES: Record<BetFormat, PmuRuleSpec> = {
  SIMPLE_GAGNANT: {
    format: 'SIMPLE_GAGNANT',
    label: 'Simple Gagnant',
    shortHint: '1 cheval (1er) · Base 2 €',
    tooltip: 'Trouver le cheval qui termine 1er de la course. Mise de base PMU : 2 € (disponible dès 2 partants).',
    eligibilityLabel: '≥ 2 partants',
    takeoutRate: 0.155,
    minRunners: 2,
    minCount: 1,
    maxCount: 1,
    selectionSize: 1,
    baseStakeEuro: 2,
    minStakeEur: 2,
    stakeStepEur: 0.5,
    maxStakeEur: 5000,
    ordered: false,
    orderSensitivePayout: false,
    flexiAllowed: false,
    varianceFactor: 0.78,
    maxBankrollPct: 0.025,
    ruleSummary: '1 cheval · 1er à l’arrivée · Min. 2 partants · Base 2 €',
  },
  SIMPLE_PLACE: {
    format: 'SIMPLE_PLACE',
    label: 'Simple Placé',
    shortHint: '1 cheval (Top 2 ou 3) · Base 2 €',
    tooltip:
      'Trouver un cheval parmi les 3 premiers dès 8 partants, ou uniquement parmi les 2 premiers pour les courses de 4 à 7 partants. Mise de base : 2 €.',
    eligibilityLabel: '≥ 4 partants (Top 2 si ≤7)',
    takeoutRate: 0.165,
    minRunners: 4,
    minCount: 1,
    maxCount: 1,
    selectionSize: 1,
    baseStakeEuro: 2,
    minStakeEur: 2,
    stakeStepEur: 0.5,
    maxStakeEur: 5000,
    ordered: false,
    orderSensitivePayout: false,
    flexiAllowed: false,
    varianceFactor: 1.0,
    maxBankrollPct: 0.035,
    ruleSummary: '1 cheval · Top 2 (4–7 part.) ou Top 3 (8+ part.) · Min. 4 partants · Base 2 €',
  },
  COUPLE_GAGNANT: {
    format: 'COUPLE_GAGNANT',
    label: 'Couplé Gagnant',
    shortHint: '2 à 4 ch. (Top 2) · Base 2 €',
    tooltip:
      'Trouver les 2 premiers chevaux quel que soit l’ordre (courses de 8 partants et plus). En combiné (3-4 ch.), la mise couvre C(n,2) combinaisons. Mise de base : 2 €.',
    eligibilityLabel: '≥ 8 partants',
    takeoutRate: 0.24,
    minRunners: 8,
    minCount: 2,
    maxCount: 4,
    selectionSize: 2,
    baseStakeEuro: 2,
    minStakeEur: 2,
    stakeStepEur: 0.5,
    maxStakeEur: 5000,
    ordered: false,
    orderSensitivePayout: false,
    flexiAllowed: false,
    varianceFactor: 0.55,
    maxBankrollPct: 0.015,
    ruleSummary: '2 à 4 chevaux distincts · 1er et 2e (désordre) · Min. 8 partants · Base 2 €',
  },
  COUPLE_PLACE: {
    format: 'COUPLE_PLACE',
    label: 'Couplé Placé',
    shortHint: '2 à 4 ch. (Top 3) · Base 2 €',
    tooltip:
      'Trouver 2 des 3 premiers chevaux quel que soit l’ordre (courses de 8 partants et plus). En combiné (3-4 ch.), couvre C(n,2) paires. Mise de base : 2 €.',
    eligibilityLabel: '≥ 8 partants',
    takeoutRate: 0.24,
    minRunners: 8,
    minCount: 2,
    maxCount: 4,
    selectionSize: 2,
    baseStakeEuro: 2,
    minStakeEur: 2,
    stakeStepEur: 0.5,
    maxStakeEur: 5000,
    ordered: false,
    orderSensitivePayout: false,
    flexiAllowed: false,
    varianceFactor: 0.72,
    maxBankrollPct: 0.02,
    ruleSummary: '2 à 4 chevaux distincts · Dans les 3 premiers · Min. 8 partants · Base 2 €',
  },
  COUPLE_ORDRE: {
    format: 'COUPLE_ORDRE',
    label: 'Couplé Ordre',
    shortHint: '2 ch. (1er → 2e) · Base 2 €',
    tooltip:
      'Trouver les 2 premiers dans l’ordre exact d’arrivée (1er puis 2e). Proposé uniquement sur les courses de 4 à 7 partants à la place du Couplé Gagnant/Placé. Mise de base : 2 €.',
    eligibilityLabel: '4 à 7 partants',
    takeoutRate: 0.24,
    minRunners: 4,
    maxRunners: 7,
    minCount: 2,
    maxCount: 2,
    selectionSize: 2,
    baseStakeEuro: 2,
    minStakeEur: 2,
    stakeStepEur: 0.5,
    maxStakeEur: 5000,
    ordered: true,
    orderSensitivePayout: true,
    flexiAllowed: false,
    varianceFactor: 0.45,
    maxBankrollPct: 0.012,
    ruleSummary: '2 chevaux distincts dans l’ordre exact (1er → 2e) · 4 à 7 partants · Base 2 €',
  },
  DEUX_SUR_QUATRE: {
    format: 'DEUX_SUR_QUATRE',
    label: '2 sur 4',
    shortHint: '2 à 4 ch. (Top 4) · Base 3 €',
    tooltip:
      'Trouver 2 chevaux parmi les 4 premiers de l’arrivée sans ordre (courses d’au moins 10 partants). En combiné, plusieurs paires peuvent cumuler leurs gains. Mise de base : 3 €.',
    eligibilityLabel: '≥ 10 partants',
    takeoutRate: 0.27,
    minRunners: 10,
    minCount: 2,
    maxCount: 4,
    selectionSize: 2,
    baseStakeEuro: 3,
    minStakeEur: 3,
    stakeStepEur: 0.5,
    maxStakeEur: 5000,
    ordered: false,
    orderSensitivePayout: false,
    flexiAllowed: true,
    varianceFactor: 0.65,
    maxBankrollPct: 0.018,
    ruleSummary: '2 à 4 chevaux distincts · Dans les 4 premiers · Min. 10 partants · Base 3 €',
  },
  TRIO: {
    format: 'TRIO',
    label: 'Trio',
    shortHint: '3 à 5 ch. (Top 3) · Base 2 €',
    tooltip:
      'Trouver les 3 premiers chevaux de la course sans ordre (courses de 8 partants et plus). En combiné (4-5 ch.), couvre C(n,3) tickets. Mise de base : 2 €.',
    eligibilityLabel: '≥ 8 partants',
    takeoutRate: 0.28,
    minRunners: 8,
    minCount: 3,
    maxCount: 5,
    selectionSize: 3,
    baseStakeEuro: 2,
    minStakeEur: 2,
    stakeStepEur: 0.5,
    maxStakeEur: 5000,
    ordered: false,
    orderSensitivePayout: false,
    flexiAllowed: false,
    varianceFactor: 0.35,
    maxBankrollPct: 0.009,
    ruleSummary: '3 à 5 chevaux distincts · Top 3 (désordre) · Min. 8 partants · Base 2 €',
  },
  TRIO_ORDRE: {
    format: 'TRIO_ORDRE',
    label: 'Trio Ordre',
    shortHint: '3 ch. (1er → 3e) · Base 2 €',
    tooltip:
      'Trouver les 3 premiers dans l’ordre exact (1er, 2e puis 3e). Proposé uniquement sur les courses de 4 à 7 partants à la place du Trio désordre. Mise de base : 2 €.',
    eligibilityLabel: '4 à 7 partants',
    takeoutRate: 0.28,
    minRunners: 4,
    maxRunners: 7,
    minCount: 3,
    maxCount: 3,
    selectionSize: 3,
    baseStakeEuro: 2,
    minStakeEur: 2,
    stakeStepEur: 0.5,
    maxStakeEur: 5000,
    ordered: true,
    orderSensitivePayout: true,
    flexiAllowed: false,
    varianceFactor: 0.28,
    maxBankrollPct: 0.007,
    ruleSummary: '3 chevaux distincts dans l’ordre exact (1er → 2e → 3e) · 4 à 7 partants · Base 2 €',
  },
  TIERCE: {
    format: 'TIERCE',
    label: 'Tiercé',
    shortHint: '3 à 5 ch. (Ordre/Désordre) · Base 1 €',
    tooltip:
      'Course événement uniquement (≥ 14 partants) : rapport Ordre si les 3 premiers sont dans l’ordre exact, ou rapport Désordre sinon. Mise de base : 1 €.',
    eligibilityLabel: 'Course Événement (≥ 14 p.)',
    takeoutRate: 0.29,
    minRunners: 14,
    requiresEventRace: true,
    minCount: 3,
    maxCount: 5,
    selectionSize: 3,
    baseStakeEuro: 1,
    minStakeEur: 1,
    stakeStepEur: 0.5,
    maxStakeEur: 5000,
    ordered: true,
    orderSensitivePayout: true,
    flexiAllowed: true,
    varianceFactor: 0.28,
    maxBankrollPct: 0.007,
    ruleSummary: '3 à 5 chevaux · Course Événement (≥ 14 part.) · Ordre/Désordre · Base 1 €',
  },
  QUARTE_PLUS: {
    format: 'QUARTE_PLUS',
    label: 'Quarté+',
    shortHint: '4 à 6 ch. (Ordre/Dés./Bonus) · Base 1,50 €',
    tooltip:
      'Course événement uniquement (≥ 14 partants) : rapport Ordre (1er-4e exact), Désordre (4 premiers), ou Bonus 3 (3 premiers chevaux à l’arrivée). Mise de base : 1,50 €.',
    eligibilityLabel: 'Course Événement (≥ 14 p.)',
    takeoutRate: 0.3,
    minRunners: 14,
    requiresEventRace: true,
    minCount: 4,
    maxCount: 6,
    selectionSize: 4,
    baseStakeEuro: 1.5,
    minStakeEur: 1.5,
    stakeStepEur: 0.5,
    maxStakeEur: 5000,
    ordered: true,
    orderSensitivePayout: true,
    flexiAllowed: true,
    varianceFactor: 0.2,
    maxBankrollPct: 0.005,
    ruleSummary: '4 à 6 chevaux · Course Événement (≥ 14 part.) · Ordre/Dés./Bonus 3 · Base 1,50 €',
  },
  SUPER4: {
    format: 'SUPER4',
    label: 'Super 4',
    shortHint: '4 ch. (1er → 4e) · Base 1 €',
    tooltip:
      'Exclusivement sur les courses de 5 à 9 partants : trouver les 4 premiers dans l’ordre exact d’arrivée. Mise de base : 1 €.',
    eligibilityLabel: '5 à 9 partants',
    takeoutRate: 0.29,
    minRunners: 5,
    maxRunners: 9,
    minCount: 4,
    maxCount: 4,
    selectionSize: 4,
    baseStakeEuro: 1,
    minStakeEur: 1,
    stakeStepEur: 0.5,
    maxStakeEur: 5000,
    ordered: true,
    orderSensitivePayout: true,
    flexiAllowed: false,
    varianceFactor: 0.2,
    maxBankrollPct: 0.005,
    ruleSummary: '4 chevaux dans l’ordre exact (1er → 4e) · 5 à 9 partants · Base 1 €',
  },
  MULTI: {
    format: 'MULTI',
    label: 'Multi / Mini Multi',
    shortHint: '4 à 7 ch. (4-6 si ≤13 p.) · Base 3 €',
    tooltip:
      'Trouver les 4 premiers sans ordre : Mini Multi (4 à 6 ch.) sur les courses de 10 à 13 partants ; Multi (4 à 7 ch.) dès 14 partants. Mise de base : 3 €.',
    eligibilityLabel: '≥ 10 partants (Mini 10–13 / Multi ≥14)',
    takeoutRate: 0.28,
    minRunners: 10,
    minCount: 4,
    maxCount: 7,
    selectionSize: 5,
    baseStakeEuro: 3,
    minStakeEur: 3,
    stakeStepEur: 0.5,
    maxStakeEur: 5000,
    ordered: false,
    orderSensitivePayout: false,
    flexiAllowed: true,
    varianceFactor: 0.3,
    maxBankrollPct: 0.008,
    ruleSummary: '4–6 ch. (Mini Multi 10–13 p.) ou 4–7 ch. (Multi ≥ 14 p.) · Top 4 inclus · Base 3 €',
  },
  PICK5: {
    format: 'PICK5',
    label: 'Super Pick5 / Pick 5',
    shortHint: '5 à 7 ch. (Ordre/Super Dés./Dés.) · Base 2 €',
    tooltip:
      'Uniquement sur les courses d’au moins 12 partants : trouver les 5 premiers. Super Pick5 paie 3 rangs : Ordre exact, Super Désordre (3 placés exacts) et Désordre. Mise de base : 2 €.',
    eligibilityLabel: '≥ 12 partants',
    takeoutRate: 0.3,
    minRunners: 12,
    minCount: 5,
    maxCount: 7,
    selectionSize: 5,
    baseStakeEuro: 2,
    minStakeEur: 2,
    stakeStepEur: 0.5,
    maxStakeEur: 5000,
    ordered: true,
    orderSensitivePayout: true,
    flexiAllowed: true,
    varianceFactor: 0.22,
    maxBankrollPct: 0.005,
    ruleSummary: '5 à 7 chevaux · Top 5 · Min. 12 partants · Base 2 €',
  },
  QUINTE: {
    format: 'QUINTE',
    label: 'Quinté+',
    shortHint: '5 à 7 ch. (Ordre/Dés./Bonus) · Base 2 €',
    tooltip:
      'Course événement quotidienne (≥ 14 partants) : Ordre exact (1er-5e), Désordre (5 premiers), Bonus 4sur5 ou Bonus 3. En combiné (>5 ch.), couvre C(n,5) combinaisons. Mise de base : 2 €.',
    eligibilityLabel: 'Course Événement (≥ 14 p.)',
    takeoutRate: 0.315,
    minRunners: 14,
    requiresEventRace: true,
    minCount: 5,
    maxCount: 7,
    selectionSize: 5,
    baseStakeEuro: 2,
    minStakeEur: 2,
    stakeStepEur: 0.5,
    maxStakeEur: 5000,
    ordered: true,
    orderSensitivePayout: true,
    flexiAllowed: true,
    varianceFactor: 0.16,
    maxBankrollPct: 0.004,
    ruleSummary: '5 à 7 chevaux · Course Événement (≥ 14 part.) · Ordre/Dés./Bonus · Base 2 €',
  },
};

export const ALL_PMU_FORMATS: BetFormat[] = Object.keys(PMU_RULES) as BetFormat[];

export const ENGINE_PMU_FORMATS: BetFormat[] = [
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

export function getSimplePlaceCount(runnersCount: number): number {
  if (runnersCount < PMU_RULES.SIMPLE_PLACE.minRunners) return 0;
  return runnersCount <= 7 ? 2 : 3;
}

export function getDisplayFormatLabel(format: BetFormat, runnersCount?: number): string {
  if (format === 'MULTI' && typeof runnersCount === 'number') {
    return runnersCount >= 10 && runnersCount <= 13 ? 'Mini Multi' : 'Multi';
  }
  return PMU_RULES[format]?.label ?? format;
}

export function getMaxSelectionCount(format: BetFormat, runnersCount: number): number {
  if (format === 'MULTI') {
    return runnersCount <= 13 ? 6 : 7;
  }
  const rule = PMU_RULES[format];
  return Math.min(rule.maxCount, Math.max(rule.minCount, runnersCount));
}

export function isPmuFormatEligible(format: BetFormat, runnersCount: number, isEventRace = false): boolean {
  const rule = PMU_RULES[format];
  if (!rule) return false;
  if (runnersCount < rule.minRunners) return false;
  if (rule.maxRunners !== undefined && runnersCount > rule.maxRunners) return false;
  if (rule.requiresEventRace && !isEventRace) return false;
  return true;
}

export function getEligiblePmuFormats(runnersCount: number, isEventRace = false): BetFormat[] {
  return ALL_PMU_FORMATS.filter((fmt) => isPmuFormatEligible(fmt, runnersCount, isEventRace));
}

function nChooseK(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  let res = 1;
  for (let i = 1; i <= k; i++) {
    res = (res * (n - k + i)) / i;
  }
  return Math.round(res);
}

export function computePmuCombinations(format: BetFormat, selectionCount: number): number {
  const rule = PMU_RULES[format];
  if (!rule) return 1;
  const effCount = Math.max(rule.minCount, selectionCount);
  if (format === 'MULTI') return 1;
  if (format === 'SIMPLE_GAGNANT' || format === 'SIMPLE_PLACE') return Math.max(1, effCount);
  if (format === 'COUPLE_ORDRE' || format === 'TRIO_ORDRE' || format === 'SUPER4') return 1;
  return effCount < rule.selectionSize ? 1 : Math.max(1, nChooseK(effCount, rule.selectionSize));
}

export function getMinAllowedStake(format: BetFormat, selectionCount: number): number {
  const rule = PMU_RULES[format];
  if (!rule) return 2;
  const combis = computePmuCombinations(format, selectionCount);
  const fullTariff = Number((combis * rule.baseStakeEuro).toFixed(2));
  if (combis <= 1) return rule.baseStakeEuro;
  if (rule.flexiAllowed) {
    return Math.max(rule.baseStakeEuro, Number((fullTariff * 0.5).toFixed(2)));
  }
  return fullTariff;
}

export interface PmuValidationResult {
  valid: boolean;
  reason: string | null;
}

export function validatePmuBet(params: {
  format: BetFormat;
  runnersCount: number;
  isEventRace?: boolean;
  runnerNumbers?: number[];
  selection: number[];
  stake: number;
}): PmuValidationResult {
  const { format, runnersCount, isEventRace = false, runnerNumbers, selection, stake } = params;
  const rule = PMU_RULES[format];
  if (!rule) {
    return { valid: false, reason: 'Format de pari PMU inconnu.' };
  }

  const effectiveRunners = runnerNumbers ? Math.min(runnersCount || runnerNumbers.length, runnerNumbers.length) : runnersCount;
  if (effectiveRunners < rule.minRunners) {
    return {
      valid: false,
      reason: `Règle PMU : le pari ${rule.label} exige au moins ${rule.minRunners} partants réels (${effectiveRunners} partant(s) dans cette course).`,
    };
  }
  if (rule.maxRunners !== undefined && effectiveRunners > rule.maxRunners) {
    return {
      valid: false,
      reason: `Règle PMU : le pari ${rule.label} est réservé aux courses de ${rule.minRunners} à ${rule.maxRunners} partants (${effectiveRunners} partants ici).`,
    };
  }
  if (rule.requiresEventRace && !isEventRace) {
    return {
      valid: false,
      reason: `Règle PMU : le ${rule.label} n’est ouvert que sur la course Événement (Quinté+) du jour.`,
    };
  }

  const maxSel = getMaxSelectionCount(format, effectiveRunners);
  if (!Array.isArray(selection) || selection.length < rule.minCount || selection.length > maxSel) {
    const countLabel =
      rule.minCount === maxSel ? `${rule.minCount}` : `${rule.minCount} à ${maxSel}`;
    return {
      valid: false,
      reason: `Règle PMU : le pari ${getDisplayFormatLabel(format, effectiveRunners)} exige ${countLabel} cheval/chevaux.`,
    };
  }

  const uniqueNums = new Set(selection);
  if (uniqueNums.size !== selection.length) {
    return {
      valid: false,
      reason: 'Règle PMU : tous les numéros sélectionnés sur le ticket doivent être distincts.',
    };
  }

  if (runnerNumbers && runnerNumbers.length > 0) {
    const validSet = new Set(runnerNumbers);
    const invalidNum = selection.find((n) => !validSet.has(n));
    if (invalidNum !== undefined) {
      return {
        valid: false,
        reason: `Règle PMU : le partant n°${invalidNum} n’est pas engagé dans cette course.`,
      };
    }
  }

  const minStake = getMinAllowedStake(format, selection.length);
  if (!Number.isFinite(stake) || stake < minStake || stake > rule.maxStakeEur) {
    const combis = computePmuCombinations(format, selection.length);
    const detailTxt =
      combis > 1
        ? ` (${combis} combinés · min. ${minStake.toFixed(2)} €${rule.flexiAllowed ? ' en Flexi 50%' : ''})`
        : '';
    return {
      valid: false,
      reason: `Règle PMU : la mise minimale autorisée pour ce ${getDisplayFormatLabel(format, effectiveRunners)} est de ${minStake.toFixed(2)} €${detailTxt}.`,
    };
  }

  return { valid: true, reason: null };
}

export interface PmuSettlementResult {
  won: boolean;
  winRank: string | null;
  payoutReturn: number;
}

export function settlePmuBet(
  format: BetFormat,
  selection: number[],
  stake: number,
  oddsAtBet: number,
  officialOrder: number[],
  runnersCount: number,
  isEventRace = false,
): PmuSettlementResult {
  const rule = PMU_RULES[format];
  if (!rule || officialOrder.length === 0) {
    return { won: false, winRank: null, payoutReturn: 0 };
  }
  if (!isPmuFormatEligible(format, runnersCount, isEventRace)) {
    return { won: false, winRank: null, payoutReturn: 0 };
  }
  const maxSel = getMaxSelectionCount(format, runnersCount);
  if (selection.length < rule.minCount || selection.length > maxSel || new Set(selection).size !== selection.length) {
    return { won: false, winRank: null, payoutReturn: 0 };
  }

  const combis = computePmuCombinations(format, selection.length);
  const unitStake = combis > 0 ? stake / combis : stake;

  const placeCutoff = getSimplePlaceCount(runnersCount);
  const top1 = officialOrder.slice(0, 1);
  const top2 = officialOrder.slice(0, 2);
  const topPlace = officialOrder.slice(0, placeCutoff);
  const top3 = officialOrder.slice(0, 3);
  const top4 = officialOrder.slice(0, 4);
  const top5 = officialOrder.slice(0, 5);

  switch (format) {
    case 'SIMPLE_GAGNANT': {
      const won = top1.length >= 1 && top1[0] === selection[0];
      return { won, winRank: won ? '1er' : null, payoutReturn: won ? Number((stake * oddsAtBet).toFixed(2)) : 0 };
    }
    case 'SIMPLE_PLACE': {
      const won = placeCutoff >= 2 && topPlace.includes(selection[0]);
      const pos = officialOrder.indexOf(selection[0]) + 1;
      return {
        won,
        winRank: won ? `${pos}e placé` : null,
        payoutReturn: won ? Number((stake * oddsAtBet).toFixed(2)) : 0,
      };
    }
    case 'COUPLE_GAGNANT': {
      const won = top2.length >= 2 && top2.every((n) => selection.includes(n));
      return {
        won,
        winRank: won ? 'Gagnant' : null,
        payoutReturn: won ? Number((unitStake * oddsAtBet).toFixed(2)) : 0,
      };
    }
    case 'COUPLE_PLACE': {
      const inTop3 = top3.filter((n) => selection.includes(n)).length;
      const winningPairs = nChooseK(inTop3, 2);
      const won = top3.length >= 3 && winningPairs > 0;
      return {
        won,
        winRank: won ? (winningPairs > 1 ? `${winningPairs} couples` : 'Placé') : null,
        payoutReturn: won ? Number((winningPairs * unitStake * oddsAtBet).toFixed(2)) : 0,
      };
    }
    case 'COUPLE_ORDRE': {
      const won = top2.length >= 2 && selection[0] === top2[0] && selection[1] === top2[1];
      return {
        won,
        winRank: won ? 'Ordre' : null,
        payoutReturn: won ? Number((stake * oddsAtBet).toFixed(2)) : 0,
      };
    }
    case 'DEUX_SUR_QUATRE': {
      const inTop4 = top4.filter((n) => selection.includes(n)).length;
      const winningPairs = nChooseK(inTop4, 2);
      const won = top4.length >= 4 && winningPairs > 0;
      return {
        won,
        winRank: won ? (winningPairs > 1 ? `${winningPairs}× 2sur4` : '2 sur 4') : null,
        payoutReturn: won ? Number((winningPairs * unitStake * oddsAtBet).toFixed(2)) : 0,
      };
    }
    case 'TRIO': {
      const won = top3.length >= 3 && top3.every((n) => selection.includes(n));
      return {
        won,
        winRank: won ? 'Trio' : null,
        payoutReturn: won ? Number((unitStake * oddsAtBet).toFixed(2)) : 0,
      };
    }
    case 'TRIO_ORDRE': {
      const won =
        top3.length >= 3 && selection[0] === top3[0] && selection[1] === top3[1] && selection[2] === top3[2];
      return {
        won,
        winRank: won ? 'Ordre' : null,
        payoutReturn: won ? Number((stake * oddsAtBet).toFixed(2)) : 0,
      };
    }
    case 'TIERCE': {
      if (top3.length < 3) return { won: false, winRank: null, payoutReturn: 0 };
      const all3 = top3.every((n) => selection.includes(n));
      if (!all3) return { won: false, winRank: null, payoutReturn: 0 };
      const isExact = selection[0] === top3[0] && selection[1] === top3[1] && selection[2] === top3[2];
      const payout = isExact ? unitStake * oddsAtBet * 3.5 : unitStake * oddsAtBet;
      return {
        won: true,
        winRank: isExact ? 'Ordre' : 'Désordre',
        payoutReturn: Number(payout.toFixed(2)),
      };
    }
    case 'QUARTE_PLUS': {
      if (top4.length < 4) return { won: false, winRank: null, payoutReturn: 0 };
      const isExact =
        selection[0] === top4[0] &&
        selection[1] === top4[1] &&
        selection[2] === top4[2] &&
        selection[3] === top4[3];
      if (isExact) {
        return { won: true, winRank: 'Ordre', payoutReturn: Number((unitStake * oddsAtBet * 6).toFixed(2)) };
      }
      const all4 = top4.every((n) => selection.includes(n));
      if (all4) {
        return { won: true, winRank: 'Désordre', payoutReturn: Number((unitStake * oddsAtBet).toFixed(2)) };
      }
      const bonus3 = top3.every((n) => selection.includes(n));
      if (bonus3) {
        const mult = Math.max(2.5, oddsAtBet * 0.25);
        return { won: true, winRank: 'Bonus 3', payoutReturn: Number((unitStake * mult).toFixed(2)) };
      }
      return { won: false, winRank: null, payoutReturn: 0 };
    }
    case 'SUPER4': {
      const won =
        top4.length >= 4 &&
        selection[0] === top4[0] &&
        selection[1] === top4[1] &&
        selection[2] === top4[2] &&
        selection[3] === top4[3];
      return {
        won,
        winRank: won ? 'Ordre' : null,
        payoutReturn: won ? Number((stake * oddsAtBet).toFixed(2)) : 0,
      };
    }
    case 'MULTI': {
      const won = top4.length >= 4 && top4.every((n) => selection.includes(n));
      const prefix = runnersCount <= 13 ? 'Mini Multi' : 'Multi';
      return {
        won,
        winRank: won ? `${prefix} en ${selection.length}` : null,
        payoutReturn: won ? Number((stake * oddsAtBet).toFixed(2)) : 0,
      };
    }
    case 'PICK5': {
      if (top5.length < 5) return { won: false, winRank: null, payoutReturn: 0 };
      const all5 = top5.every((n) => selection.includes(n));
      if (!all5) return { won: false, winRank: null, payoutReturn: 0 };
      const exactAll5 = top5.every((n, i) => selection[i] === n);
      if (exactAll5) {
        return { won: true, winRank: 'Ordre', payoutReturn: Number((unitStake * oddsAtBet * 4).toFixed(2)) };
      }
      const exactPositions = top5.filter((n, i) => selection[i] === n).length;
      if (exactPositions >= 3) {
        return { won: true, winRank: 'Super Désordre', payoutReturn: Number((unitStake * oddsAtBet * 1.6).toFixed(2)) };
      }
      return { won: true, winRank: 'Désordre', payoutReturn: Number((unitStake * oddsAtBet).toFixed(2)) };
    }
    case 'QUINTE': {
      if (top5.length < 5) return { won: false, winRank: null, payoutReturn: 0 };
      const exactAll5 = top5.every((n, i) => selection[i] === n);
      if (exactAll5) {
        return { won: true, winRank: 'Ordre', payoutReturn: Number((unitStake * oddsAtBet * 12).toFixed(2)) };
      }
      const all5 = top5.every((n) => selection.includes(n));
      if (all5) {
        return { won: true, winRank: 'Désordre', payoutReturn: Number((unitStake * oddsAtBet).toFixed(2)) };
      }
      const inTop5 = top5.filter((n) => selection.includes(n)).length;
      if (inTop5 >= 4) {
        const mult = Math.max(3.5, oddsAtBet * 0.25);
        return { won: true, winRank: 'Bonus 4/5', payoutReturn: Number((unitStake * mult).toFixed(2)) };
      }
      const bonus3 = top3.every((n) => selection.includes(n));
      if (bonus3) {
        const mult = Math.max(2.2, oddsAtBet * 0.12);
        return { won: true, winRank: 'Bonus 3', payoutReturn: Number((unitStake * mult).toFixed(2)) };
      }
      return { won: false, winRank: null, payoutReturn: 0 };
    }
    default:
      return { won: false, winRank: null, payoutReturn: 0 };
  }
}

export function checkPmuTicketHit(
  format: BetFormat,
  selection: number[],
  officialOrder: number[],
  runnersCount: number,
  isEventRace = false,
): boolean {
  return settlePmuBet(format, selection, 1, 1, officialOrder, runnersCount, isEventRace).won;
}

export function unorderedTopKProb(
  indices: number[],
  winProbs: number[],
  placeStrengths: number[],
  topK: number,
): number {
  const m = indices.length;
  const n = winProbs.length;

  // Helper: exact Harville-Stern ordered probability for a sequence [r0, r1, ...]
  const orderedProb = (seq: number[]): number => {
    let p = winProbs[seq[0]];
    if (p <= 1e-9) return 0;
    let rem = 1.0 - placeStrengths[seq[0]];
    for (let pos = 1; pos < seq.length; pos++) {
      const denom = Math.max(1e-5, rem);
      const q = placeStrengths[seq[pos]];
      p *= q / denom;
      rem -= q;
      if (p <= 1e-9) return 0;
    }
    return p;
  };

  // Exact Couplé Gagnant (m=2, topK=2)
  if (m === 2 && topK === 2) {
    const [a, b] = indices;
    const total = orderedProb([a, b]) + orderedProb([b, a]);
    return Math.min(0.88, Math.max(1e-5, total));
  }

  // Exact Couplé Placé (m=2, topK=3): P({a,b} in Top 3) = P(1,2) + sum_{c != a,b} P(a,c,b)+P(b,c,a)+P(c,a,b)+P(c,b,a)
  if (m === 2 && topK === 3) {
    const [a, b] = indices;
    let total = orderedProb([a, b]) + orderedProb([b, a]);
    const wA = winProbs[a];
    const wB = winProbs[b];
    const qA = placeStrengths[a];
    const qB = placeStrengths[b];
    const dA = Math.max(1e-5, 1 - qA);
    const dB = Math.max(1e-5, 1 - qB);

    for (let c = 0; c < n; c++) {
      if (c === a || c === b) continue;
      const wC = winProbs[c];
      const qC = placeStrengths[c];
      const dC = Math.max(1e-5, 1 - qC);
      const dAC = Math.max(1e-5, 1 - qA - qC);
      const dBC = Math.max(1e-5, 1 - qB - qC);
      total +=
        wA * (qC / dA) * (qB / dAC) +
        wB * (qC / dB) * (qA / dBC) +
        wC * (qA / dC) * (qB / dAC) +
        wC * (qB / dC) * (qA / dBC);
    }
    return Math.min(0.94, Math.max(1e-5, total));
  }

  // Exact 2 sur 4 (m=2, topK=4): P({a,b} in Top 3) + exact sum over ordered (c,d) where one of {a,b} is 4th
  // Uses Stern-flattened 4th-place weights q4 (gamma4 = 0.76) so heavy favorites are not over-predicted in 4th place.
  if (m === 2 && topK === 4) {
    const [a, b] = indices;
    let total = unorderedTopKProb(indices, winProbs, placeStrengths, 3);
    const wA = winProbs[a];
    const wB = winProbs[b];
    const qA = placeStrengths[a];
    const qB = placeStrengths[b];
    const dA = Math.max(1e-5, 1 - qA);
    const dB = Math.max(1e-5, 1 - qB);

    const q4Raw = placeStrengths.map((q) => Math.pow(Math.max(1e-6, q), 0.76));
    const sumQ4 = q4Raw.reduce((s, v) => s + v, 0) || 1;
    const q4 = q4Raw.map((v) => v / sumQ4);
    const q4A = q4[a];
    const q4B = q4[b];

    for (let c = 0; c < n; c++) {
      if (c === a || c === b) continue;
      const wC = winProbs[c];
      const qC = placeStrengths[c];
      const q4C = q4[c];
      const dC = Math.max(1e-5, 1 - qC);
      const dAC = Math.max(1e-5, 1 - qA - qC);
      const dBC = Math.max(1e-5, 1 - qB - qC);

      for (let d = 0; d < n; d++) {
        if (d === a || d === b || d === c) continue;
        const qD = placeStrengths[d];
        const q4D = q4[d];
        const dCD = Math.max(1e-5, 1 - qC - qD);
        const dACD4 = Math.max(1e-5, 1 - q4A - q4C - q4D);
        const dBCD4 = Math.max(1e-5, 1 - q4B - q4C - q4D);

        // b is 4th, {a, c, d} occupy 1..3 with c before d
        total +=
          (wA * (qC / dA) * (qD / dAC) +
            wC * (qA / dC) * (qD / dAC) +
            wC * (qD / dC) * (qA / dCD)) *
          (q4B / dACD4);
        // a is 4th, {b, c, d} occupy 1..3 with c before d
        total +=
          (wB * (qC / dB) * (qD / dBC) +
            wC * (qB / dC) * (qD / dBC) +
            wC * (qD / dC) * (qB / dCD)) *
          (q4A / dBCD4);
      }
    }
    return Math.min(0.96, Math.max(1e-5, total));
  }

  // Exact Trio (m=3, topK=3): all 6 permutations
  if (m === 3 && topK === 3) {
    const perms = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    let total = 0;
    for (const [i0, i1, i2] of perms) {
      total += orderedProb([indices[i0], indices[i1], indices[i2]]);
    }
    return Math.min(0.70, Math.max(1e-5, total));
  }

  // Exact Multi 4 (m=4, topK=4): all 24 permutations with Stern-flattened 4th-place weights
  if (m === 4 && topK === 4) {
    const q4Raw = placeStrengths.map((q) => Math.pow(Math.max(1e-6, q), 0.76));
    const sumQ4 = q4Raw.reduce((s, v) => s + v, 0) || 1;
    const q4 = q4Raw.map((v) => v / sumQ4);
    let total = 0;
    for (let i0 = 0; i0 < 4; i0++) {
      const r0 = indices[i0];
      const w0 = winProbs[r0];
      if (w0 <= 1e-9) continue;
      const q0 = placeStrengths[r0];
      const d1 = Math.max(1e-5, 1 - q0);
      for (let i1 = 0; i1 < 4; i1++) {
        if (i1 === i0) continue;
        const r1 = indices[i1];
        const q1 = placeStrengths[r1];
        const p2 = w0 * (q1 / d1);
        const d2 = Math.max(1e-5, 1 - q0 - q1);
        for (let i2 = 0; i2 < 4; i2++) {
          if (i2 === i0 || i2 === i1) continue;
          const r2 = indices[i2];
          const q2 = placeStrengths[r2];
          const i3 = 6 - i0 - i1 - i2;
          const r3 = indices[i3];
          const d3 = Math.max(1e-5, 1 - q4[r0] - q4[r1] - q4[r2]);
          total += p2 * (q2 / d2) * (q4[r3] / d3);
        }
      }
    }
    return Math.min(0.55, Math.max(1e-6, total));
  }

  // Exact Multi 5 (m=5, topK=4): sum of 5 disjoint 4-horse Top-4 subsets
  if (m === 5 && topK === 4) {
    let sumProb = 0;
    for (let omit = 0; omit < 5; omit++) {
      const sub4 = indices.filter((_, idx) => idx !== omit);
      sumProb += unorderedTopKProb(sub4, winProbs, placeStrengths, 4);
    }
    return Math.min(0.65, Math.max(1e-5, sumProb));
  }

  // Exact Pick5 / Quinté désordre (m=5, topK=5): all 120 permutations with Stern-flattened 4th & 5th weights
  if (m === 5 && topK === 5) {
    const q4Raw = placeStrengths.map((q) => Math.pow(Math.max(1e-6, q), 0.76));
    const sumQ4 = q4Raw.reduce((s, v) => s + v, 0) || 1;
    const q4 = q4Raw.map((v) => v / sumQ4);
    const q5Raw = placeStrengths.map((q) => Math.pow(Math.max(1e-6, q), 0.70));
    const sumQ5 = q5Raw.reduce((s, v) => s + v, 0) || 1;
    const q5 = q5Raw.map((v) => v / sumQ5);
    let total = 0;
    for (let i0 = 0; i0 < 5; i0++) {
      const a = indices[i0];
      const wA = winProbs[a];
      if (wA <= 1e-8) continue;
      const qA = placeStrengths[a];
      const d1 = Math.max(1e-5, 1 - qA);
      for (let i1 = 0; i1 < 5; i1++) {
        if (i1 === i0) continue;
        const b = indices[i1];
        const qB = placeStrengths[b];
        const p2 = wA * (qB / d1);
        const d2 = Math.max(1e-5, 1 - qA - qB);
        for (let i2 = 0; i2 < 5; i2++) {
          if (i2 === i0 || i2 === i1) continue;
          const c = indices[i2];
          const qC = placeStrengths[c];
          const p3 = p2 * (qC / d2);
          const d3 = Math.max(1e-5, 1 - q4[a] - q4[b] - q4[c]);
          for (let i3 = 0; i3 < 5; i3++) {
            if (i3 === i0 || i3 === i1 || i3 === i2) continue;
            const d = indices[i3];
            const i4 = 10 - i0 - i1 - i2 - i3;
            const e = indices[i4];
            const d4 = Math.max(1e-5, 1 - q5[a] - q5[b] - q5[c] - q5[d]);
            total += p3 * (q4[d] / d3) * (q5[e] / d4);
          }
        }
      }
    }
    return Math.min(0.45, Math.max(1e-6, total));
  }

  return 1e-4;
}

/**
 * Realistic PMU 2sur4 unique-dividend estimator:
 * Official PMU 2sur4 redistribution is 1 - takeoutRate (73.0% for 27% takeout).
 * Applies gentle flat-dividend pari-mutuel compression (~74% on favs, ~72% mid, ~67% outsiders)
 * modulated by field concentration without distorting global market payback.
 */
export function estimatePmuDeuxSurQuatreOdds(
  pairIndices: [number, number],
  mktWinProbs: number[],
  mktPlaceStrengths: number[],
  takeoutRate = 0.27,
): number {
  const n = mktWinProbs.length;
  const [a, b] = pairIndices;
  const pPair = unorderedTopKProb([a, b], mktWinProbs, mktPlaceStrengths, 4);
  const payback = Math.max(0.65, Math.min(0.80, 1 - takeoutRate));

  // Mild modulation by remaining-field Herfindahl concentration (flat fields pay slightly higher dividends)
  let sumSq = 0;
  let sumOther = 0;
  for (let i = 0; i < n; i++) {
    if (i !== a && i !== b) sumOther += mktPlaceStrengths[i];
  }
  const invOther = 1 / Math.max(1e-5, sumOther);
  for (let i = 0; i < n; i++) {
    if (i !== a && i !== b) {
      const q = mktPlaceStrengths[i] * invOther;
      sumSq += q * q;
    }
  }
  const concFactor = Math.min(1.03, Math.max(0.97, 1.035 - 0.35 * sumSq));
  const rawOdds = (payback * concFactor) / Math.max(0.015, pPair);
  const rawProfit = Math.max(0.15, rawOdds - 1);
  const compressed = 1 + 1.04 * Math.pow(rawProfit, 0.94);
  return Number(Math.min(26, Math.max(1.4, compressed)).toFixed(2));
}

/**
 * Realistic PMU Couplé Placé dividend estimator:
 * Official PMU Couplé Placé redistribution is 1 - takeoutRate (76.0% for 24% takeout).
 * Gentle 3-way pari-mutuel compression keeps implied payback uniformly around 72-76% across all brackets.
 */
export function estimatePmuCouplePlaceOdds(
  mktPairTop3Prob: number,
  takeoutRate = 0.24,
): number {
  const payback = Math.max(0.68, Math.min(0.82, 1 - takeoutRate));
  const rawOdds = payback / Math.max(0.005, mktPairTop3Prob);
  const rawProfit = Math.max(0.15, rawOdds - 1);
  const compressed = 1 + 1.02 * Math.pow(rawProfit, 0.97);
  return Number(Math.min(60, Math.max(1.4, compressed)).toFixed(2));
}

export function estimateSelectionMetrics(
  runners: RunnerPrediction[],
  format: BetFormat,
  selectionNums: number[],
): { modelProb: number; estOdds: number; ev: number } | null {
  const rule = PMU_RULES[format];
  if (!rule || selectionNums.length < rule.minCount) return null;
  const idxs = selectionNums.map((num) => runners.findIndex((r) => r.numPmu === num));
  if (idxs.some((i) => i < 0)) return null;

  if (format === 'SIMPLE_GAGNANT') {
    const r = runners[idxs[0]];
    const modelProb = r.winProb;
    const estOdds = r.currentOdds;
    return { modelProb, estOdds, ev: Number((modelProb * estOdds - 1).toFixed(4)) };
  }

  if (format === 'SIMPLE_PLACE') {
    const r = runners[idxs[0]];
    const modelProb = r.placeProb;
    const estOdds = r.estPlaceOdds;
    return { modelProb, estOdds, ev: Number((modelProb * estOdds - 1).toFixed(4)) };
  }

  const oddsList = idxs.map((i) => Math.max(1.1, runners[i].currentOdds));
  const avgOdds = oddsList.reduce((s, v) => s + v, 0) / Math.max(1, oddsList.length);

  // Ordered or multi-rank formulas use clean market-calibrated estimates
  if (format === 'COUPLE_ORDRE') {
    const estOdds = Number(Math.min(350, Math.max(4, Math.sqrt(oddsList[0] * oddsList[1]) * 3.1)).toFixed(2));
    const rA = runners[idxs[0]];
    const rB = runners[idxs[1]];
    const modelProb = Number(Math.min(0.45, Math.max(0.005, rA.winProb * (rB.placeProb * 0.48))).toFixed(4));
    return { modelProb, estOdds, ev: Number((modelProb * estOdds - 1).toFixed(4)) };
  }

  if (format === 'TRIO_ORDRE') {
    const estOdds = Number(
      Math.min(1800, Math.max(12, Math.cbrt(oddsList[0] * oddsList[1] * oddsList[2]) * 13.5)).toFixed(2),
    );
    const modelProb = Number(
      Math.min(0.25, Math.max(0.002, runners[idxs[0]].winProb * runners[idxs[1]].placeProb * runners[idxs[2]].placeProb * 0.25)).toFixed(4),
    );
    return { modelProb, estOdds, ev: Number((modelProb * estOdds - 1).toFixed(4)) };
  }

  if (format === 'TIERCE') {
    const estOdds = Number(
      Math.min(900, Math.max(6.5, Math.cbrt(oddsList[0] * oddsList[1] * oddsList[2]) * 5.8)).toFixed(2),
    );
    const modelProb = Number(
      Math.min(0.35, Math.max(0.005, runners[idxs[0]].winProb * runners[idxs[1]].placeProb * runners[idxs[2]].placeProb * 0.55)).toFixed(4),
    );
    return { modelProb, estOdds, ev: Number((modelProb * estOdds - 1).toFixed(4)) };
  }

  if (format === 'QUARTE_PLUS') {
    const estOdds = Number(Math.min(1600, Math.max(10, avgOdds * 6.4)).toFixed(2));
    const modelProb = Number(Math.min(0.2, Math.max(0.003, (1 - rule.takeoutRate) / estOdds)).toFixed(4));
    return { modelProb, estOdds, ev: Number((modelProb * estOdds - 1).toFixed(4)) };
  }

  if (format === 'SUPER4') {
    const estOdds = Number(Math.min(3500, Math.max(25, avgOdds * 18)).toFixed(2));
    const modelProb = Number(Math.min(0.12, Math.max(0.002, (1 - rule.takeoutRate) / estOdds)).toFixed(4));
    return { modelProb, estOdds, ev: Number((modelProb * estOdds - 1).toFixed(4)) };
  }

  const winProbs = runners.map((r) => r.winProb);
  const sumPlace = runners.reduce((s, r) => s + r.placeProb, 0) || 1;
  const placeStrengths = runners.map((r) => r.placeProb / sumPlace);

  const mktWin = runners.map((r) => r.marketWinProb);
  const mktPlaceSum = runners.reduce((s, r) => s + r.marketPlaceProb, 0) || 1;
  const mktPlaceStrengths = runners.map((r) => r.marketPlaceProb / mktPlaceSum);

  if (format === 'MULTI') {
    const mProb =
      idxs.length === 5
        ? unorderedTopKProb(idxs, winProbs, placeStrengths, 4)
        : idxs.length === 4
          ? unorderedTopKProb(idxs, winProbs, placeStrengths, 4)
          : Math.min(0.75, unorderedTopKProb(idxs.slice(0, 5), winProbs, placeStrengths, 4) * (idxs.length === 6 ? 1.55 : 2.1));
    const mktProb =
      idxs.length === 5
        ? unorderedTopKProb(idxs, mktWin, mktPlaceStrengths, 4)
        : idxs.length === 4
          ? unorderedTopKProb(idxs, mktWin, mktPlaceStrengths, 4)
          : Math.min(0.75, unorderedTopKProb(idxs.slice(0, 5), mktWin, mktPlaceStrengths, 4) * (idxs.length === 6 ? 1.55 : 2.1));
    const estOdds = Number(
      Math.min(500, Math.max(2.2, (1 - rule.takeoutRate) / Math.max(0.002, mktProb))).toFixed(2),
    );
    return {
      modelProb: Number(mProb.toFixed(4)),
      estOdds,
      ev: Number((mProb * estOdds - 1).toFixed(4)),
    };
  }

  let topK = 2;
  let minOdds = 2.0;
  let maxOdds = 180;
  let minMkt = 0.004;

  switch (format) {
    case 'COUPLE_GAGNANT':
      topK = 2;
      minOdds = 2.0;
      maxOdds = 180;
      minMkt = 0.004;
      break;
    case 'COUPLE_PLACE':
      topK = 3;
      minOdds = 1.4;
      maxOdds = 55;
      minMkt = 0.008;
      break;
    case 'DEUX_SUR_QUATRE':
      topK = 4;
      minOdds = 1.5;
      maxOdds = 28;
      minMkt = 0.015;
      break;
    case 'TRIO':
      topK = 3;
      minOdds = 4.0;
      maxOdds = 350;
      minMkt = 0.002;
      break;
    case 'PICK5':
      topK = 5;
      minOdds = 2.5;
      maxOdds = 1200;
      minMkt = 0.0005;
      break;
    case 'QUINTE':
      topK = 5;
      minOdds = 3.0;
      maxOdds = 1500;
      minMkt = 0.0004;
      break;
  }

  const computeComboEstOdds = (combo: number[], mktComboProb: number): number => {
    if (format === 'DEUX_SUR_QUATRE' && combo.length === 2) {
      return estimatePmuDeuxSurQuatreOdds([combo[0], combo[1]], mktWin, mktPlaceStrengths, rule.takeoutRate);
    }
    if (format === 'COUPLE_PLACE') {
      return estimatePmuCouplePlaceOdds(mktComboProb, rule.takeoutRate);
    }
    return Number(Math.min(maxOdds, Math.max(minOdds, (1 - rule.takeoutRate) / Math.max(minMkt, mktComboProb))).toFixed(2));
  };

  const kSize = Math.min(rule.selectionSize, idxs.length);
  if (idxs.length <= kSize) {
    const baseIdxs = idxs.slice(0, kSize);
    const modelProb = unorderedTopKProb(baseIdxs, winProbs, placeStrengths, topK);
    const mktProb = unorderedTopKProb(baseIdxs, mktWin, mktPlaceStrengths, topK);
    const estOdds = computeComboEstOdds(baseIdxs, mktProb);
    const ev = Number((modelProb * estOdds - 1).toFixed(4));
    return {
      modelProb: Number(modelProb.toFixed(4)),
      estOdds,
      ev,
    };
  }

  // Combined unordered ticket (e.g. 3+ horses in Couplé Placé / 2sur4 or 4+ in Trio): aggregate across all unit combos
  const subCombos: number[][] = [];
  const buildCombos = (start: number, cur: number[]) => {
    if (cur.length === kSize) {
      subCombos.push([...cur]);
      return;
    }
    for (let i = start; i <= idxs.length - (kSize - cur.length); i++) {
      cur.push(idxs[i]);
      buildCombos(i + 1, cur);
      cur.pop();
    }
  };
  buildCombos(0, []);

  let sumProb = 0;
  let sumExpectedMult = 0;
  let prodMiss = 1;
  for (const combo of subCombos) {
    const pCombo = unorderedTopKProb(combo, winProbs, placeStrengths, topK);
    const mktCombo = unorderedTopKProb(combo, mktWin, mktPlaceStrengths, topK);
    const oCombo = computeComboEstOdds(combo, mktCombo);
    sumProb += pCombo;
    sumExpectedMult += pCombo * oCombo;
    prodMiss *= 1 - Math.min(0.95, pCombo);
  }

  const combisCount = Math.max(1, subCombos.length);
  const avgUnitOdds = sumProb > 1e-6 ? sumExpectedMult / sumProb : minOdds;
  const estOdds = Number(Math.min(maxOdds, Math.max(minOdds, avgUnitOdds)).toFixed(2));
  const ev = Number((sumExpectedMult / combisCount - 1).toFixed(4));
  const canMultiHit = format === 'COUPLE_PLACE' || format === 'DEUX_SUR_QUATRE';
  const hitProb = canMultiHit
    ? Math.min(0.95, Math.max(0.005, 1 - prodMiss))
    : Math.min(0.95, Math.max(0.005, sumProb));

  return {
    modelProb: Number(hitProb.toFixed(4)),
    estOdds,
    ev,
  };
}

export const MIN_BET_LEAD_TIME_MS = 0;
export const WARNING_BET_LEAD_TIME_MS = 15 * 60 * 1000;

export function getRaceBettingStatus(
  race: { startTime?: string | null; isFinished?: boolean },
  nowMs = Date.now(),
): {
  allowed: boolean;
  warning: boolean;
  reason?: string;
  warningMessage?: string;
  minutesRemaining: number | null;
} {
  if (race.isFinished) {
    return {
      allowed: false,
      warning: false,
      reason: 'Course terminée · Mises fermées',
      minutesRemaining: 0,
    };
  }
  if (!race.startTime) {
    return { allowed: true, warning: false, minutesRemaining: null };
  }
  const startMs = Date.parse(race.startTime);
  if (!Number.isFinite(startMs)) {
    return { allowed: true, warning: false, minutesRemaining: null };
  }
  const diffMs = startMs - nowMs;
  if (diffMs <= MIN_BET_LEAD_TIME_MS) {
    return {
      allowed: false,
      warning: false,
      reason: 'Départ atteint · Mises fermées',
      minutesRemaining: 0,
    };
  }
  const minsRemaining = Math.ceil(diffMs / 60_000);
  if (diffMs <= WARNING_BET_LEAD_TIME_MS) {
    const displayMins = Math.max(1, Math.min(15, minsRemaining));
    return {
      allowed: true,
      warning: true,
      warningMessage: `Départ dans ${displayMins} min · Fermeture au départ exact`,
      minutesRemaining: minsRemaining,
    };
  }
  return {
    allowed: true,
    warning: false,
    minutesRemaining: minsRemaining,
  };
}

export const STARTING_SIM_BANKROLL = 200;

export function scaleStakeToSimBankroll(
  recommendedStake: number,
  format: BetFormat,
  selectionLength: number,
  configBankroll: number,
  simBankroll: number = STARTING_SIM_BANKROLL,
): number {
  const rule = PMU_RULES[format];
  if (!rule || !Number.isFinite(recommendedStake) || recommendedStake <= 0) return 0;
  const isMultiChoice = selectionLength > rule.selectionSize;
  const step = isMultiChoice && rule.flexiAllowed ? 0.5 : 1;
  const minAllowed = isMultiChoice && rule.flexiAllowed ? rule.minStakeEur : rule.baseStakeEuro;
  const refBk = Number.isFinite(configBankroll) && configBankroll > 0 ? configBankroll : STARTING_SIM_BANKROLL;
  const liveBk =
    Number.isFinite(simBankroll) && simBankroll > 0 ? Math.max(50, simBankroll) : STARTING_SIM_BANKROLL;
  const ratio = liveBk / refBk;
  if (Math.abs(ratio - 1) < 0.02) {
    return Number(Math.max(minAllowed, recommendedStake).toFixed(2));
  }
  const raw = recommendedStake * ratio;
  const rounded = Math.round(raw / step) * step;
  const maxSafeStake = Math.max(minAllowed, Math.min(recommendedStake * 3, liveBk * 0.15));
  return Number(Math.max(minAllowed, Math.min(maxSafeStake, rounded)).toFixed(2));
}

export function getTicketSignature(format: BetFormat, selection: number[]): string {
  const ordered = PMU_RULES[format]?.ordered ?? false;
  const arr = ordered ? [...selection] : [...selection].sort((a, b) => a - b);
  return `${format}:${arr.join('-')}`;
}

export function getBetSelectionSignature(
  raceKeyOrId: string | number | { raceKey?: string | null; raceId?: number | null },
  format: BetFormat | string,
  selection: number[],
): string {
  const ordered = PMU_RULES[format as BetFormat]?.ordered ?? false;
  const nums = ordered ? [...selection] : [...selection].sort((a, b) => a - b);
  let rk = '';
  if (typeof raceKeyOrId === 'object' && raceKeyOrId !== null) {
    rk = (raceKeyOrId.raceKey || '').trim().toUpperCase() || String(raceKeyOrId.raceId ?? '');
  } else {
    rk = String(raceKeyOrId ?? '').trim().toUpperCase();
  }
  return `${rk}|${format}|${nums.join('-')}`;
}


