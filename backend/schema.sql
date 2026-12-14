-- =====================================================================
--  Dichoptic Vision Therapy - database schema (SQLite / better-sqlite3)
--  Roles: admin | clinician | patient  (RBAC)
-- =====================================================================
PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------
-- Clinics (managed by admin)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS clinics (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL UNIQUE,
  city        TEXT,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ---------------------------------------------------------------------
-- Users: one table for all roles.
--   clinic_id is used by clinicians (the clinic they work in).
--   status = 'suspended' blocks login and every API call immediately.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  email          TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash  TEXT    NOT NULL,
  name           TEXT    NOT NULL,
  role           TEXT    NOT NULL CHECK (role IN ('admin', 'clinician', 'patient')),
  status         TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  clinic_id      INTEGER REFERENCES clinics(id) ON DELETE SET NULL,
  created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
  last_login_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_users_role   ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_clinic ON users(clinic_id);

-- ---------------------------------------------------------------------
-- Patients: the clinical record, always owned by a clinic.
--   user_id is NULL when the clinic creates the record and is filled
--   when the patient / guardian activates it with the DX-XXXX code.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS patients (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  clinic_id        INTEGER NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  user_id          INTEGER UNIQUE REFERENCES users(id) ON DELETE SET NULL,
  name             TEXT    NOT NULL,
  birth_year       INTEGER,
  amblyopic_eye    TEXT    NOT NULL DEFAULT 'left' CHECK (amblyopic_eye IN ('left', 'right')),
  diagnosis        TEXT,
  activation_code  TEXT    UNIQUE,                 -- first activation OR pending renewal code
  code_months      INTEGER NOT NULL DEFAULT 1 CHECK (code_months IN (1, 2, 3)),  -- months the code grants
  activated_at     TEXT,
  subscription_expires_at TEXT,                    -- access stops after this moment (UTC)
  created_by       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at       TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_patients_clinic ON patients(clinic_id);

-- ---------------------------------------------------------------------
-- Treatment plan (one per patient), set by the clinician.
--   current_level: the level (1..7) the patient is working on.
--   allowed_exercises: JSON array of exercise ids from the catalogue
--                      (70 = 7 levels x 10 exercises, ids like "L3-pong").
--   exercise_minutes:  length of ONE exercise for this patient (5..10 min).
--   min_contrast: lowest contrast (0.05 .. 1) the fellow (strong) eye
--   may be reduced to during the exercises.
--   red_contrast / green_contrast: brightness (contrast on black, 0.05..1)
--   of the red and the green picture, set separately by the clinician.
--   size_scale: multiplies the level's shape size (0.5 = half, 2 = double)
--   so shapes can be made smaller or bigger to fit the patient.
--   pass_accuracy: response rate (%) needed to PASS an exercise. When all
--   allowed exercises of the current level are passed, the next level
--   unlocks automatically (current_level + 1).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS plans (
  patient_id         INTEGER PRIMARY KEY REFERENCES patients(id) ON DELETE CASCADE,
  daily_minutes      INTEGER NOT NULL DEFAULT 30 CHECK (daily_minutes BETWEEN 5 AND 180),
  current_level      INTEGER NOT NULL DEFAULT 1  CHECK (current_level BETWEEN 1 AND 7),
  exercise_minutes   INTEGER NOT NULL DEFAULT 5  CHECK (exercise_minutes BETWEEN 5 AND 10),
  allowed_exercises  TEXT    NOT NULL DEFAULT '[]',
  min_contrast       REAL    NOT NULL DEFAULT 0.2 CHECK (min_contrast BETWEEN 0.05 AND 1),
  pass_accuracy      INTEGER NOT NULL DEFAULT 70  CHECK (pass_accuracy BETWEEN 30 AND 100),
  red_contrast       REAL    NOT NULL DEFAULT 1   CHECK (red_contrast   BETWEEN 0.05 AND 1),
  green_contrast     REAL    NOT NULL DEFAULT 1   CHECK (green_contrast BETWEEN 0.05 AND 1),
  size_scale         REAL    NOT NULL DEFAULT 1   CHECK (size_scale     BETWEEN 0.5 AND 2),
  notes              TEXT,
  updated_by         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at         TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ---------------------------------------------------------------------
-- Calibration (one per patient), saved by the patient.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS calibrations (
  patient_id       INTEGER PRIMARY KEY REFERENCES patients(id) ON DELETE CASCADE,
  glasses          TEXT    NOT NULL DEFAULT 'red-left' CHECK (glasses IN ('red-left', 'red-right')),
  fellow_contrast  REAL    NOT NULL DEFAULT 0.5 CHECK (fellow_contrast BETWEEN 0.05 AND 1),
  red_level        REAL    NOT NULL DEFAULT 1   CHECK (red_level  BETWEEN 0.2 AND 1),
  cyan_level       REAL    NOT NULL DEFAULT 1   CHECK (cyan_level BETWEEN 0.2 AND 1),
  updated_at       TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ---------------------------------------------------------------------
-- Exercise sessions, written only by the patient who played them.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sessions (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id       INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  exercise         TEXT    NOT NULL,               -- catalogue id, e.g. "L3-pong"
  level            INTEGER NOT NULL CHECK (level BETWEEN 1 AND 7),
  completed        INTEGER NOT NULL DEFAULT 0,     -- 1 = the full prescribed time was done
  duration_sec     INTEGER NOT NULL CHECK (duration_sec BETWEEN 1 AND 7200),
  score            INTEGER NOT NULL DEFAULT 0,
  attempts         INTEGER NOT NULL DEFAULT 0,     -- stimuli the patient had to respond to
  hits             INTEGER NOT NULL DEFAULT 0,     -- correct responses
  accuracy         REAL,                           -- response rate % = hits / attempts
  avg_reaction_ms  INTEGER,                        -- mean reaction time when measured
  passed           INTEGER NOT NULL DEFAULT 0,     -- completed AND accuracy >= plan.pass_accuracy
  fellow_contrast  REAL,
  started_at       TEXT,
  created_at       TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_patient ON sessions(patient_id, created_at);
