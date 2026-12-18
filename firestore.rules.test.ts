import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  sanitizeEngineSettingsForFirestore,
  sanitizeSimulationBetForFirestore,
  validateSimulationBetPayload,
} from './src/lib/firestoreValidation.ts';
import type { EngineConfig, SimulationBet } from './src/types/turf.ts';

const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');
const BLUEPRINT_PATH = path.resolve(process.cwd(), 'firebase-blueprint.json');

function makeValidBetPayload(ownerId = 'user_123', betId = '03622b8722') {
  const sampleBet: SimulationBet = {
    id: betId,
    raceId: 7348,
    raceKey: '14122026-R1-C5',
    raceTitle: 'PRIX DE LA PISTE DES LIONS',
    hippodrome: 'CHANTILLY',
    raceDate: '2026-12-14',
    raceStartTime: '2026-12-14T12:55:00.000Z',
    betFormat: 'SIMPLE_PLACE',
    selection: [5],
    selectionLabel: '#5 DUBALAA',
    stake: 15,
    oddsAtBet: 3.2,
    modelProb: 0.43,
    evExpected: 0.37,
    kellyRecommended: 15,
    isRecommended: true,
    autoPlaced: true,
    status: 'PENDING',
    winRank: null,
    payoutReturn: 0,
    netProfit: 0,
    frozenAt: '2026-12-14T12:50:00.000Z',
    createdAt: '2026-12-14T12:54:03.000Z',
    notifiedAt: '2026-12-14T12:54:04.000Z',
    outcomeReason: 'En attente de règlement officiel.',
    outcomeLesson: 'Suivi calibration temps réel.',
  };
  return {
    ...sanitizeSimulationBetForFirestore(ownerId, sampleBet),
    createdAt: { _serverTimestamp: true },
    updatedAt: { _serverTimestamp: true },
  };
}

test('firestore.rules enforces Eight Pillars security invariants', () => {
  const rules = fs.readFileSync(RULES_PATH, 'utf8');
  const blueprint = JSON.parse(fs.readFileSync(BLUEPRINT_PATH, 'utf8')) as {
    firestore: Record<string, unknown>;
  };

  assert.match(rules, /rules_version\s*=\s*'2'/);
  assert.match(rules, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
  assert.match(rules, /request\.auth\.token\.email_verified == true/);
  assert.match(rules, /function parentUserExists\(userId\)/);
  assert.match(rules, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rules, /incoming\(\)\.updatedAt == request\.time/);
  assert.match(rules, /existing\(\)\.status == 'PENDING'/);
  assert.match(rules, /incoming\(\)\.stake == existing\(\)\.stake/);
  assert.match(rules, /incoming\(\)\.selection == existing\(\)\.selection/);
  assert.match(rules, /'stakeScalePct'/);
  assert.match(rules, /'outcomeReason'/);
  assert.match(rules, /'outcomeLesson'/);
  assert.match(rules, /data\.bankroll >= 50/);
  assert.match(rules, /'oddsAtBet'/);
  assert.match(rules, /'modelProb'/);
  assert.match(rules, /'prioritizeHighHitFormats'/);
  assert.match(rules, /'antiLateDriftFilter'/);
  assert.match(rules, /allow list: if isOwner\(userId\) && existing\(\)\.ownerId == request\.auth\.uid;/);

  for (const colPath of Object.keys(blueprint.firestore)) {
    const segment = colPath.split('/')[colPath.split('/').length - 2];
    assert.ok(rules.includes(segment), `Rules must define match block for ${colPath}`);
  }
});

test('EngineSettings sanitization enforces 200€ default and 0-100% stakeScalePct', () => {
  const baseCfg = {
    l2Lambda: 12,
    learningRate: 0.06,
    calibrationMode: 'PLATT_ISOTONIC',
    kellyFraction: 0.25,
    minEvWin: 0.02,
    minEvPlace: 0.015,
    minEvExotic: 0.04,
    maxStakePct: 0.05,
    bankroll: Number.NaN,
    stakeScalePct: 140,
    enabledFormats: ['SIMPLE_GAGNANT', 'SIMPLE_PLACE'],
    pmuPool: 'INTERNET',
  } as unknown as EngineConfig;

  const sanitized = sanitizeEngineSettingsForFirestore('user_123', baseCfg, '2026-12-17T00:00:00.000Z', true);
  assert.equal(sanitized.bankroll, 200);
  assert.equal(sanitized.stakeScalePct, 100);
  assert.equal('pmuPool' in sanitized, false);

  const zeroScale = sanitizeEngineSettingsForFirestore(
    'user_123',
    {
      ...baseCfg,
      bankroll: 200,
      stakeScalePct: -15,
      prioritizeHighHitFormats: false,
      antiLateDriftFilter: true,
    },
    '2026-12-17T00:00:00.000Z',
    true,
  );
  assert.equal(zeroScale.stakeScalePct, 0);
  assert.equal(zeroScale.prioritizeHighHitFormats, false);
  assert.equal(zeroScale.antiLateDriftFilter, true);
});

test('Dirty Dozen payload validation rejects adversarial mutations', () => {
  const ownerId = 'user_123';
  const betId = '03622b8722';

  // Baseline valid payload succeeds
  assert.equal(validateSimulationBetPayload(makeValidBetPayload(ownerId, betId), ownerId, betId).valid, true);

  // Dirty 4: Identity spoofing on create
  assert.equal(
    validateSimulationBetPayload(makeValidBetPayload('other_uid', betId), ownerId, betId).valid,
    false,
  );

  // Dirty 5: Shadow / Ghost field injection
  assert.equal(
    validateSimulationBetPayload({ ...makeValidBetPayload(ownerId, betId), isAdmin: true }, ownerId, betId).valid,
    false,
  );

  // Dirty 6: ID Poisoning / path traversal chars
  assert.equal(
    validateSimulationBetPayload(makeValidBetPayload(ownerId, 'bad$id'), ownerId, 'bad$id').valid,
    false,
  );

  // Dirty 10: Negative stake / invalid raceKey
  assert.equal(
    validateSimulationBetPayload({ ...makeValidBetPayload(ownerId, betId), stake: -50 }, ownerId, betId).valid,
    false,
  );
  assert.equal(
    validateSimulationBetPayload({ ...makeValidBetPayload(ownerId, betId), raceKey: 'bad key!' }, ownerId, betId).valid,
    false,
  );

  // Dirty 11: Unbounded selection array (> 8 entries)
  assert.equal(
    validateSimulationBetPayload(
      { ...makeValidBetPayload(ownerId, betId), selection: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
      ownerId,
      betId,
    ).valid,
    false,
  );
});
