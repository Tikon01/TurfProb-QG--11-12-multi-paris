import type { OddsBracket } from '../../src/types/turf.ts';

export const ODDS_BRACKETS: OddsBracket[] = [
  '< 3.0',
  '3.0 - 6.0',
  '6.0 - 12.0',
  '12.0 - 25.0',
  '25.0+',
];

export function getOddsBracket(odds: number): OddsBracket {
  if (odds < 3.0) return '< 3.0';
  if (odds < 6.0) return '3.0 - 6.0';
  if (odds < 12.0) return '6.0 - 12.0';
  if (odds < 25.0) return '12.0 - 25.0';
  return '25.0+';
}

export function clampProb(p: number): number {
  return Math.min(0.985, Math.max(0.002, p));
}

export function logit(p: number): number {
  const c = clampProb(p);
  return Math.log(c / (1 - c));
}

export function sigmoid(z: number): number {
  if (z >= 0) {
    const e = Math.exp(-z);
    return 1 / (1 + e);
  }
  const e = Math.exp(z);
  return e / (1 + e);
}

interface IsoBin {
  sumPred: number;
  sumY: number;
  count: number;
  isoVal: number;
}

const ISO_BIN_COUNT = 20;

export class WalkForwardCalibrator {
  // Platt scaling parameters (a, b): p_platt = sigmoid(a * logit(p_raw) + b)
  public plattA = 1.0;
  public plattB = 0.0;

  // Per-odds-bracket isotonic regression (PAVA) histograms over logit-spaced bins
  private bracketBins: Map<OddsBracket, IsoBin[]> = new Map();
  private bracketBias: Map<OddsBracket, { sumPred: number; sumY: number; count: number }> = new Map();
  private totalSamples = 0;

  constructor(private readonly minLogit: number = -5.5, private readonly maxLogit: number = 1.6) {
    for (const b of ODDS_BRACKETS) {
      const bins: IsoBin[] = [];
      for (let i = 0; i < ISO_BIN_COUNT; i++) {
        const zMid = minLogit + ((i + 0.5) / ISO_BIN_COUNT) * (maxLogit - minLogit);
        bins.push({ sumPred: 0, sumY: 0, count: 0, isoVal: sigmoid(zMid) });
      }
      this.bracketBins.set(b, bins);
      this.bracketBias.set(b, { sumPred: 0, sumY: 0, count: 0 });
    }
  }

  private getBinIndex(p: number): number {
    const z = logit(p);
    const norm = (z - this.minLogit) / (this.maxLogit - this.minLogit);
    const idx = Math.floor(norm * ISO_BIN_COUNT);
    return Math.min(ISO_BIN_COUNT - 1, Math.max(0, idx));
  }

  public calibrate(rawProb: number, odds: number, mode: 'NONE' | 'PLATT' | 'PLATT_ISOTONIC'): number {
    const pClamped = clampProb(rawProb);
    if (mode === 'NONE' || this.totalSamples < 150) {
      return pClamped;
    }

    // Step 1: Platt scaling on raw logit (gently regularized toward identity)
    const z = logit(pClamped);
    const pPlatt = clampProb(sigmoid(this.plattA * z + this.plattB));

    if (mode === 'PLATT') {
      return pPlatt;
    }

    // Step 2: Conservative PAVA Isotonic calibration per odds bracket (no indiscriminate bracket-ratio inflation)
    const bracket = getOddsBracket(odds);
    const bins = this.bracketBins.get(bracket)!;
    const idx = this.getBinIndex(pPlatt);
    const bin = bins[idx];

    // Smooth isotonic blend only when bin has substantial out-of-sample support
    const isoWeight = (bin.count / (bin.count + 750)) * 0.28;
    const blended = (1 - isoWeight) * pPlatt + isoWeight * bin.isoVal;
    return clampProb(blended);
  }

  /**
   * Online update strictly after race evaluation (Day J outcomes -> updates calibrator for Day J+1)
   */
  public observe(rawProb: number, outcome: number, odds: number): void {
    const pClamped = clampProb(rawProb);
    const z = logit(pClamped);
    const pPlatt = sigmoid(this.plattA * z + this.plattB);

    // L2-regularized online Platt gradient step (kept tight around market sharpness a=1, b=0)
    const lr = 0.006 / (1 + this.totalSamples * 0.00025);
    const err = pPlatt - outcome;
    const l2 = 0.09;
    this.plattA = Math.min(1.32, Math.max(0.84, this.plattA - lr * (err * z + l2 * (this.plattA - 1.0))));
    this.plattB = Math.min(0.45, Math.max(-0.45, this.plattB - lr * (err + l2 * this.plattB)));

    const bracket = getOddsBracket(odds);
    const bias = this.bracketBias.get(bracket)!;
    bias.sumPred += pPlatt;
    bias.sumY += outcome;
    bias.count += 1;

    const bins = this.bracketBins.get(bracket)!;
    const idx = this.getBinIndex(pPlatt);
    bins[idx].sumPred += pPlatt;
    bins[idx].sumY += outcome;
    bins[idx].count += 1;

    this.totalSamples++;
  }

  /**
   * Pool Adjacent Violators Algorithm (PAVA) enforcing strict monotonicity across logit-spaced bins per bracket.
   */
  public refitIsotonicPava(): void {
    for (const bracket of ODDS_BRACKETS) {
      const bins = this.bracketBins.get(bracket)!;
      const blocks: Array<{ indices: number[]; sumY: number; weight: number }> = [];
      for (let i = 0; i < bins.length; i++) {
        if (bins[i].count === 0) continue;
        const priorW = 90;
        const meanP = bins[i].sumPred / bins[i].count;
        blocks.push({
          indices: [i],
          sumY: bins[i].sumY + priorW * meanP,
          weight: bins[i].count + priorW,
        });
        while (blocks.length >= 2) {
          const last = blocks[blocks.length - 1];
          const prev = blocks[blocks.length - 2];
          if (prev.sumY / prev.weight > last.sumY / last.weight) {
            prev.indices.push(...last.indices);
            prev.sumY += last.sumY;
            prev.weight += last.weight;
            blocks.pop();
          } else {
            break;
          }
        }
      }
      for (const blk of blocks) {
        const val = clampProb(blk.sumY / blk.weight);
        for (const idx of blk.indices) {
          bins[idx].isoVal = val;
        }
      }
    }
  }
}
