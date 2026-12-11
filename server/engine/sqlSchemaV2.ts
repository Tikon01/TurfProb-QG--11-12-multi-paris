export const SUPABASE_SCHEMA_V2_SQL = `-- TurfProb RV · Schéma PostgreSQL V2 compatible Supabase
-- Évolution du schéma V1 (turfprob-supabase-schema.sql) vers l'architecture Walk-Forward 5 axes :
-- 1. Modèles séparés Gagnant (win_weights_json) et Placé (place_weights_json) par discipline
-- 2. Calibration Platt + Isotonique (PAVA) par tranche de cotes (isotonic_bins_json)
-- 3. Signaux de dérive de marché, chrono normalisé, équipement et profil J×E×H
-- 4. Multi-paris & Kelly fractionné plafonné par variance
-- 5. Audit horodaté avant départ (freeze_hash, brier_win, brier_place)

CREATE TABLE IF NOT EXISTS public."users" (
  "id" SERIAL PRIMARY KEY,
  "uid" TEXT NOT NULL UNIQUE,
  "email" TEXT NOT NULL,
  "display_name" TEXT,
  "created_at" TIMESTAMP NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public."model_weights" (
  "id" SERIAL PRIMARY KEY,
  "discipline" TEXT NOT NULL UNIQUE,
  "weights_json" JSONB NOT NULL,                   -- Coefficients L2 Gagnant (winProb)
  "place_weights_json" JSONB NOT NULL DEFAULT '{}'::jsonb, -- Coefficients L2 Placé (placeProb)
  "place_bias" DOUBLE PRECISION NOT NULL DEFAULT -0.95,
  "l2_lambda" DOUBLE PRECISION NOT NULL DEFAULT 0.0045,
  "platt_a" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  "platt_b" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
  "place_platt_a" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  "place_platt_b" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
  "isotonic_bins_json" JSONB NOT NULL DEFAULT '{}'::jsonb, -- Courbes PAVA par tranche de cotes
  "avg_brier" DOUBLE PRECISION NOT NULL DEFAULT 0.064,
  "avg_brier_place" DOUBLE PRECISION NOT NULL DEFAULT 0.145,
  "races_trained" INTEGER NOT NULL DEFAULT 0,
  "walk_forward_cutoff_date" TEXT,
  "updated_at" TIMESTAMP NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public."races" (
  "id" SERIAL PRIMARY KEY,
  "race_key" TEXT NOT NULL UNIQUE,
  "race_date" TEXT NOT NULL,
  "pmu_date_str" TEXT NOT NULL,
  "reunion_num" INTEGER NOT NULL,
  "course_num" INTEGER NOT NULL,
  "hippodrome" TEXT NOT NULL,
  "country" TEXT NOT NULL DEFAULT 'FRA',
  "title" TEXT NOT NULL,
  "discipline" TEXT NOT NULL,
  "distance" INTEGER NOT NULL,
  "allocation" INTEGER NOT NULL DEFAULT 0,
  "corde" TEXT NOT NULL DEFAULT 'GAUCHE',
  "runners_count" INTEGER NOT NULL,
  "going" TEXT NOT NULL DEFAULT 'Bon',
  "weather" TEXT NOT NULL DEFAULT 'Temps clair',
  "conditions" TEXT NOT NULL DEFAULT '',
  "start_time" TIMESTAMP NOT NULL,
  "is_finished" BOOLEAN NOT NULL DEFAULT false,
  "official_order" JSONB DEFAULT '[]'::jsonb,
  "official_payouts" JSONB DEFAULT '{}'::jsonb,
  "available_bets" JSONB DEFAULT '[]'::jsonb,
  "source" TEXT NOT NULL DEFAULT 'PMU_API',
  "created_at" TIMESTAMP NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public."runners" (
  "id" SERIAL PRIMARY KEY,
  "race_id" INTEGER NOT NULL REFERENCES public."races"("id") ON DELETE CASCADE,
  "num_pmu" INTEGER NOT NULL,
  "horse_name" TEXT NOT NULL,
  "age" INTEGER NOT NULL DEFAULT 4,
  "sex" TEXT NOT NULL DEFAULT 'H',
  "musique" TEXT NOT NULL DEFAULT '',
  "earnings" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "races_count" INTEGER NOT NULL DEFAULT 0,
  "wins_count" INTEGER NOT NULL DEFAULT 0,
  "places_count" INTEGER NOT NULL DEFAULT 0,
  "shoeing" TEXT NOT NULL DEFAULT 'F',
  "blinkers" TEXT NOT NULL DEFAULT 'SANS',
  "jockey_driver" TEXT NOT NULL DEFAULT 'Inconnu',
  "trainer" TEXT NOT NULL DEFAULT 'Inconnu',
  "jockey_win_rate" DOUBLE PRECISION NOT NULL DEFAULT 0.1,
  "trainer_win_rate" DOUBLE PRECISION NOT NULL DEFAULT 0.1,
  "duo_synergy" DOUBLE PRECISION NOT NULL DEFAULT 0.12,
  "jth_win_rate" DOUBLE PRECISION NOT NULL DEFAULT 0.12,   -- Profil Jockey x Entraîneur x Hippodrome
  "chrono_red_km_z" DOUBLE PRECISION NOT NULL DEFAULT 0.0, -- Écart réduction km normalisé
  "shoeing_delta" TEXT NOT NULL DEFAULT 'INCHANGE',
  "blinkers_delta" TEXT NOT NULL DEFAULT 'INCHANGE',
  "stall_or_post" INTEGER NOT NULL DEFAULT 1,
  "handicap_distance" INTEGER NOT NULL DEFAULT 0,
  "is_debutant" BOOLEAN NOT NULL DEFAULT false,
  "morning_odds" DOUBLE PRECISION NOT NULL DEFAULT 10,
  "t30_odds" DOUBLE PRECISION NOT NULL DEFAULT 10,
  "t5_odds" DOUBLE PRECISION NOT NULL DEFAULT 10,
  "current_odds" DOUBLE PRECISION NOT NULL DEFAULT 10,
  "est_place_odds" DOUBLE PRECISION NOT NULL DEFAULT 2.5,  -- Vraie cote placée PMU estimée
  "late_steam_velocity" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "finish_position" INTEGER,
  "turf_profile_json" JSONB DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS public."odds_snapshots" (
  "id" SERIAL PRIMARY KEY,
  "race_id" INTEGER NOT NULL REFERENCES public."races"("id") ON DELETE CASCADE,
  "num_pmu" INTEGER NOT NULL,
  "tag" TEXT NOT NULL,
  "odds" DOUBLE PRECISION NOT NULL,
  "captured_at" TIMESTAMP NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public."predictions" (
  "id" SERIAL PRIMARY KEY,
  "race_id" INTEGER NOT NULL UNIQUE REFERENCES public."races"("id") ON DELETE CASCADE,
  "frozen_at" TIMESTAMP NOT NULL DEFAULT now(),
  "is_frozen_before_start" BOOLEAN NOT NULL DEFAULT true,
  "freeze_hash" TEXT NOT NULL DEFAULT '',
  "confidence_index" INTEGER NOT NULL,
  "confidence_raw" DOUBLE PRECISION NOT NULL,
  "confidence_signals" JSONB NOT NULL,
  "tickets_json" JSONB NOT NULL,
  "runner_probs_json" JSONB NOT NULL,
  "brier_score" DOUBLE PRECISION,
  "brier_score_raw" DOUBLE PRECISION,
  "brier_place_score" DOUBLE PRECISION,
  "brier_place_raw" DOUBLE PRECISION,
  "evaluated_at" TIMESTAMP,
  "simulated_stake" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "simulated_return" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "hit_simple_gagnant" BOOLEAN NOT NULL DEFAULT false,
  "hit_simple_place" BOOLEAN NOT NULL DEFAULT false,
  "hit_couple" BOOLEAN NOT NULL DEFAULT false,
  "hit_deux_sur_quatre" BOOLEAN NOT NULL DEFAULT false,
  "hit_trio" BOOLEAN NOT NULL DEFAULT false,
  "hit_quinte" BOOLEAN NOT NULL DEFAULT false,
  "bet_breakdown_json" JSONB DEFAULT '[]'::jsonb
);

CREATE TABLE IF NOT EXISTS public."calibration_logs" (
  "id" SERIAL PRIMARY KEY,
  "run_date" TEXT NOT NULL,
  "races_evaluated" INTEGER NOT NULL DEFAULT 0,
  "runners_evaluated" INTEGER NOT NULL DEFAULT 0,
  "calibration_mode" TEXT NOT NULL DEFAULT 'PLATT_ISOTONIC',
  "l2_lambda" DOUBLE PRECISION NOT NULL DEFAULT 0.0045,
  "kelly_fraction" DOUBLE PRECISION NOT NULL DEFAULT 0.25,
  "avg_brier" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "avg_brier_place" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "roi_pct" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "simple_hit_rate" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "couple_hit_rate" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "quinte_hit_rate" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "calibration_note" TEXT NOT NULL,
  "weights_delta_json" JSONB NOT NULL,
  "created_at" TIMESTAMP NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public."simulation_bets" (
  "id" SERIAL PRIMARY KEY,
  "user_uid" TEXT NOT NULL,
  "race_id" INTEGER NOT NULL REFERENCES public."races"("id") ON DELETE CASCADE,
  "bet_format" TEXT NOT NULL,
  "selection" JSONB NOT NULL,
  "selection_label" TEXT NOT NULL,
  "stake" DOUBLE PRECISION NOT NULL,
  "odds_at_bet" DOUBLE PRECISION NOT NULL,
  "model_prob" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "ev_expected" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "kelly_recommended" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "payout_return" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "net_profit" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP NOT NULL DEFAULT now(),
  "settled_at" TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "idx_races_date_finished" ON public."races" ("race_date", "is_finished");
CREATE INDEX IF NOT EXISTS "idx_runners_race_id" ON public."runners" ("race_id");
CREATE INDEX IF NOT EXISTS "idx_runners_horse_name" ON public."runners" ("horse_name");
CREATE INDEX IF NOT EXISTS "idx_odds_snapshots_race_id" ON public."odds_snapshots" ("race_id");
CREATE INDEX IF NOT EXISTS "idx_simulation_bets_user_uid" ON public."simulation_bets" ("user_uid");

ALTER TABLE public."users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."model_weights" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."races" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."runners" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."odds_snapshots" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."predictions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."calibration_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."simulation_bets" ENABLE ROW LEVEL SECURITY;
`;
