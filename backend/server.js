/* =====================================================================
 *  Dichoptic Vision Therapy - API server
 *  Node.js + Express + better-sqlite3 + JWT, role based access control
 *  Roles: admin | clinician | patient
 * ===================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const Database = require('better-sqlite3');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'dichoptic.db');
const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');
const TOKEN_TTL = process.env.TOKEN_TTL || '12h';

// 7 levels x 10 exercises. A plan may only contain ids from this catalogue.
const catalog = require('./catalog');
const { BY_ID, levelIds, MIN_EXERCISE_MINUTES, MAX_EXERCISE_MINUTES, SUBSCRIPTION_MONTHS } = catalog;
// All 70 exercises are allowed by default; the patient only reaches a level
// after passing the one before it.
const DEFAULT_EXERCISES = catalog.ALL_IDS;

/* ---------------------------------------------------------------------
 * JWT secret: env var, else a random secret kept next to the database
 * so tokens survive a restart. Never a hard-coded value.
 * ------------------------------------------------------------------- */
function loadSecret() {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 32) return process.env.JWT_SECRET;
  const file = path.join(path.dirname(DB_PATH), '.jwt_secret');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  const secret = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}
const JWT_SECRET = loadSecret();

/* ---------------------------------------------------------------------
 * Database
 * ------------------------------------------------------------------- */
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));

/* Migration for databases created by an earlier version: add new columns. */
function migrate() {
  const cols = (t) => new Set(db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));
  const add = (t, col, def) => { if (!cols(t).has(col)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${col} ${def}`); };
  add('patients', 'code_months', 'INTEGER NOT NULL DEFAULT 1');
  add('patients', 'subscription_expires_at', 'TEXT');
  add('plans', 'pass_accuracy', 'INTEGER NOT NULL DEFAULT 70');
  add('plans', 'red_contrast', 'REAL NOT NULL DEFAULT 1');
  add('plans', 'green_contrast', 'REAL NOT NULL DEFAULT 1');
  add('plans', 'size_scale', 'REAL NOT NULL DEFAULT 1');
  add('sessions', 'attempts', 'INTEGER NOT NULL DEFAULT 0');
  add('sessions', 'hits', 'INTEGER NOT NULL DEFAULT 0');
  add('sessions', 'accuracy', 'REAL');
  add('sessions', 'avg_reaction_ms', 'INTEGER');
  add('sessions', 'passed', 'INTEGER NOT NULL DEFAULT 0');
  // Patients activated before subscriptions existed get one month from now.
  db.exec("UPDATE patients SET subscription_expires_at = datetime('now', '+1 month') WHERE user_id IS NOT NULL AND subscription_expires_at IS NULL");
}
migrate();

/* ---------------------------------------------------------------------
 * Seed: create a default admin on first run if no admin exists.
 * ------------------------------------------------------------------- */
function seedAdmin() {
  const existing = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get().n;
  if (existing > 0) return;
  const email = (process.env.ADMIN_EMAIL || 'admin@dichoptic.local').toLowerCase();
  const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(6).toString('base64url');
  db.prepare("INSERT INTO users (email, password_hash, name, role) VALUES (?, ?, ?, 'admin')")
    .run(email, bcrypt.hashSync(password, 10), 'مدير المنصة');
  console.log('\n================ DEFAULT ADMIN CREATED ================');
  console.log('  Email   : ' + email);
  console.log('  Password: ' + password);
  console.log('  Change it after the first login (for testing only).');
  console.log('========================================================\n');
}
seedAdmin();

/* ---------------------------------------------------------------------
 * Helpers
 * ------------------------------------------------------------------- */
class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (msg) => new ApiError(400, msg);
const wrap = (fn) => (req, res, next) => { try { const r = fn(req, res, next); if (r && r.catch) r.catch(next); } catch (e) { next(e); } };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function str(v, field, { min = 1, max = 200, optional = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (optional) return null;
    throw bad(`الحقل "${field}" مطلوب`);
  }
  if (typeof v !== 'string') throw bad(`الحقل "${field}" يجب أن يكون نصاً`);
  const s = v.trim();
  if (s.length < min) throw bad(`الحقل "${field}" قصير جداً (الحد الأدنى ${min})`);
  if (s.length > max) throw bad(`الحقل "${field}" طويل جداً (الحد الأقصى ${max})`);
  return s;
}
function num(v, field, min, max, { int = false, optional = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (optional) return null;
    throw bad(`الحقل "${field}" مطلوب`);
  }
  const n = Number(v);
  if (!Number.isFinite(n) || (int && !Number.isInteger(n))) throw bad(`الحقل "${field}" يجب أن يكون رقماً${int ? ' صحيحاً' : ''}`);
  if (n < min || n > max) throw bad(`الحقل "${field}" يجب أن يكون بين ${min} و ${max}`);
  return n;
}
function email(v) {
  const e = str(v, 'البريد الإلكتروني', { max: 120 }).toLowerCase();
  if (!EMAIL_RE.test(e)) throw bad('صيغة البريد الإلكتروني غير صحيحة');
  return e;
}
function password(v) { return str(v, 'كلمة المرور', { min: 8, max: 100 }); }
function idParam(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw bad('المعرّف غير صالح');
  return n;
}

// Activation codes: DX-XXXX, no look-alike characters (0/O, 1/I/L).
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newActivationCode() {
  for (let i = 0; i < 50; i++) {
    let c = 'DX-';
    for (let j = 0; j < 4; j++) c += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    if (!db.prepare('SELECT 1 FROM patients WHERE activation_code = ?').get(c)) return c;
  }
  throw new ApiError(500, 'تعذّر توليد كود تفعيل فريد');
}
function normaliseCode(v) {
  const c = str(v, 'كود التفعيل', { max: 20 }).toUpperCase().replace(/\s+/g, '');
  const withPrefix = c.startsWith('DX-') ? c : (c.startsWith('DX') ? 'DX-' + c.slice(2) : 'DX-' + c);
  if (!/^DX-[A-Z0-9]{4}$/.test(withPrefix)) throw bad('صيغة كود التفعيل غير صحيحة (مثال: DX-7K3M)');
  return withPrefix;
}

function publicUser(u) {
  return { id: u.id, email: u.email, name: u.name, role: u.role, status: u.status, clinic_id: u.clinic_id };
}
function signToken(u) {
  return jwt.sign({ sub: u.id, role: u.role }, JWT_SECRET, { expiresIn: TOKEN_TTL });
}
function parsePlan(p) {
  if (!p) return null;
  let ex = [];
  try { ex = JSON.parse(p.allowed_exercises); } catch { ex = []; }
  return {
    daily_minutes: p.daily_minutes, current_level: p.current_level, exercise_minutes: p.exercise_minutes,
    allowed_exercises: ex, min_contrast: p.min_contrast, pass_accuracy: p.pass_accuracy,
    red_contrast: p.red_contrast ?? 1, green_contrast: p.green_contrast ?? 1, size_scale: p.size_scale ?? 1, notes: p.notes, updated_at: p.updated_at,
  };
}

/* ---------------------------------------------------------------------
 * Subscriptions: a code grants 1, 2 or 3 months from activation.
 * ------------------------------------------------------------------- */
const sqlNow = () => db.prepare("SELECT datetime('now') AS n").get().n;
function subscriptionOf(p) {
  if (!p || !p.subscription_expires_at) return { active: false, expires_at: null, days_left: 0 };
  const ms = Date.parse(p.subscription_expires_at.replace(' ', 'T') + 'Z') - Date.now();
  return { active: ms > 0, expires_at: p.subscription_expires_at, days_left: Math.max(0, Math.ceil(ms / 86400000)) };
}
/** Extend a subscription by N months, from its end if still running, otherwise from now. */
function extendSubscription(patientId, months) {
  const p = db.prepare('SELECT subscription_expires_at FROM patients WHERE id = ?').get(patientId);
  const base = p.subscription_expires_at && p.subscription_expires_at > sqlNow() ? p.subscription_expires_at : sqlNow();
  db.prepare(`UPDATE patients SET subscription_expires_at = datetime(?, '+${months} months') WHERE id = ?`).run(base, patientId);
}
function months(v) {
  const m = Number(v ?? 1);
  if (!SUBSCRIPTION_MONTHS.includes(m)) throw bad('مدة الاشتراك يجب أن تكون 1 أو 2 أو 3 أشهر');
  return m;
}

/* Phones are not supported (iPad / tablets and computers only). */
const PHONE_UA = /iPhone|iPod|Windows Phone|BlackBerry|Android(?=.*Mobile)|Mobile(?!.*(iPad|Tablet))/i;
const isPhone = (ua = '') => PHONE_UA.test(ua) && !/iPad|Tablet/i.test(ua);

/* ---------------------------------------------------------------------
 * App + middleware
 * ------------------------------------------------------------------- */
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // behind the hosting provider's HTTPS proxy (real client IP for rate limiting)
app.use(express.json({ limit: '50kb' }));

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
  // The API uses Bearer tokens only (no cookies), so it can be called from
  // the page opened as a local file during development.
  if (req.path.startsWith('/api/')) {
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Cache-Control': 'no-store',
    });
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    if (req.path !== '/api/health' && isPhone(req.get('User-Agent'))) {
      return res.status(403).json({ error: 'المنصة تعمل على الآيباد أو الحاسوب فقط، ولا تعمل على الهاتف', code: 'PHONE_BLOCKED' });
    }
  }
  next();
});

// Simple in-memory limit for login / register / activate attempts.
const attempts = new Map();
function rateLimit(max, windowMs) {
  return (req, res, next) => {
    const key = req.ip + '|' + req.path;
    const now = Date.now();
    const rec = attempts.get(key) || { n: 0, reset: now + windowMs };
    if (now > rec.reset) { rec.n = 0; rec.reset = now + windowMs; }
    rec.n++;
    attempts.set(key, rec);
    if (rec.n > max) return res.status(429).json({ error: 'محاولات كثيرة، حاول مرة أخرى بعد دقائق' });
    next();
  };
}
const authLimiter = rateLimit(Number(process.env.AUTH_RATE_LIMIT) || 30, 10 * 60 * 1000);

/**
 * authenticate: verifies the JWT and reloads the user from the database on
 * every request, so a suspended account or a changed role takes effect
 * immediately (the token's own role claim is never trusted on its own).
 */
function authenticate(req, res, next) {
  const h = req.get('Authorization') || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  if (!m) return res.status(401).json({ error: 'يجب تسجيل الدخول أولاً' });
  let payload;
  try {
    payload = jwt.verify(m[1], JWT_SECRET);
  } catch (e) {
    const msg = e.name === 'TokenExpiredError' ? 'انتهت الجلسة، سجّل الدخول مرة أخرى' : 'رمز الدخول غير صالح';
    return res.status(401).json({ error: msg });
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub);
  if (!user) return res.status(401).json({ error: 'الحساب غير موجود' });
  if (user.status !== 'active') return res.status(403).json({ error: 'هذا الحساب معلّق، تواصل مع إدارة المنصة' });
  req.user = user;
  next();
}

/** requireRole('admin', 'clinician', ...) - authenticates, then checks the role. */
function requireRole(...roles) {
  return [authenticate, (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'ليس لديك صلاحية للوصول إلى هذا المورد' });
    }
    next();
  }];
}

/** For clinicians: the clinician must belong to a clinic. */
function clinicOf(req) {
  if (!req.user.clinic_id) throw new ApiError(403, 'حسابك غير مرتبط بأي عيادة بعد، تواصل مع المدير');
  return req.user.clinic_id;
}

/** Ownership check: the patient must exist AND belong to the clinician's clinic. */
function ownedPatient(req, idRaw) {
  const clinicId = clinicOf(req);
  const id = idParam(idRaw);
  const p = db.prepare('SELECT * FROM patients WHERE id = ?').get(id);
  if (!p || p.clinic_id !== clinicId) {
    // Same answer whether it doesn't exist or belongs to another clinic,
    // so a clinician cannot probe other clinics' patient ids.
    throw new ApiError(403, 'هذا المريض غير موجود في عيادتك أو لا تملك صلاحية عليه');
  }
  return p;
}

/** For patients: the patient record linked to the logged-in account. */
function myPatient(req, { required = true } = {}) {
  const p = db.prepare('SELECT * FROM patients WHERE user_id = ?').get(req.user.id);
  if (!p && required) throw new ApiError(403, 'حسابك غير مفعّل بعد، أدخل كود التفعيل الذي أعطتك إياه العيادة');
  return p;
}
/** Patient record with a running subscription (needed to train). */
function myActivePatient(req) {
  const p = myPatient(req);
  if (!subscriptionOf(p).active) throw new ApiError(403, 'انتهى اشتراكك، اطلب من العيادة كود تجديد وأدخله لمتابعة التمارين');
  return p;
}

/* =====================================================================
 * AUTH
 * =================================================================== */
app.post('/api/auth/login', authLimiter, wrap((req, res) => {
  const e = email(req.body.email);
  const pw = str(req.body.password, 'كلمة المرور', { max: 100 });
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(e);
  if (!user || !bcrypt.compareSync(pw, user.password_hash)) {
    throw new ApiError(401, 'البريد الإلكتروني أو كلمة المرور غير صحيحة');
  }
  if (user.status !== 'active') throw new ApiError(403, 'هذا الحساب معلّق، تواصل مع إدارة المنصة');
  db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(user.id);
  res.json({ token: signToken(user), user: publicUser(user) });
}));

// Activation of a clinic record by code, inside a transaction.
// The same code field serves the first activation and later renewals:
//  - record not linked yet  -> link it to this account, start N months
//  - record linked to THIS account (renewal code) -> extend by N months
const linkPatient = db.transaction((userId, code) => {
  const p = db.prepare('SELECT * FROM patients WHERE activation_code = ?').get(code);
  if (!p) throw bad('كود التفعيل غير صحيح');
  if (p.user_id && p.user_id !== userId) throw bad('هذا الكود مستخدم مسبقاً');
  if (!p.user_id) {
    if (db.prepare('SELECT 1 FROM patients WHERE user_id = ?').get(userId)) throw bad('حسابك مرتبط بملف مريض مسبقاً');
    db.prepare("UPDATE patients SET user_id = ?, activated_at = datetime('now'), subscription_expires_at = NULL WHERE id = ?").run(userId, p.id);
  }
  extendSubscription(p.id, p.code_months);
  db.prepare('UPDATE patients SET activation_code = NULL WHERE id = ?').run(p.id); // a code works once
  return { ...p, renewed: !!p.user_id };
});

/**
 * Public registration creates PATIENT accounts only (patient / guardian).
 * Clinicians and admins are created by an admin.
 * An activation code is optional here and can be entered later.
 */
const registerTx = db.transaction((data) => {
  const info = db.prepare("INSERT INTO users (email, password_hash, name, role) VALUES (?, ?, ?, 'patient')")
    .run(data.email, bcrypt.hashSync(data.password, 10), data.name);
  const uid = info.lastInsertRowid;
  if (data.code) linkPatient(uid, data.code);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
});
function registerPatient(body) {
  const data = {
    name: str(body.name, 'الاسم', { min: 2, max: 80 }),
    email: email(body.email),
    password: password(body.password),
    code: body.activation_code ? normaliseCode(body.activation_code) : null,
  };
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(data.email)) throw bad('هذا البريد الإلكتروني مسجّل مسبقاً');
  return registerTx(data);
}

app.post('/api/auth/register', authLimiter, wrap((req, res) => {
  const user = registerPatient(req.body || {});
  res.status(201).json({ token: signToken(user), user: publicUser(user) });
}));

app.get('/api/auth/me', authenticate, (req, res) => res.json({ user: publicUser(req.user) }));

// Any role can change its own password (e.g. the seeded admin).
app.put('/api/auth/password', authLimiter, authenticate, wrap((req, res) => {
  const current = str(req.body && req.body.current_password, 'كلمة المرور الحالية', { max: 100 });
  const next = password(req.body && req.body.new_password);
  if (!bcrypt.compareSync(current, req.user.password_hash)) throw bad('كلمة المرور الحالية غير صحيحة');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(next, 10), req.user.id);
  res.json({ ok: true });
}));

// Exercise catalogue (any logged-in role).
app.get('/api/catalog', authenticate, (req, res) => res.json({
  levels: catalog.LEVELS, types: catalog.TYPES, exercises: catalog.EXERCISES,
  exercise_minutes: { min: MIN_EXERCISE_MINUTES, max: MAX_EXERCISE_MINUTES },
  subscription_months: SUBSCRIPTION_MONTHS,
}));

/* =====================================================================
 * PATIENT
 * =================================================================== */

/**
 * POST /api/patients/activate
 *  - logged-in patient: { activation_code }  -> links the clinic record
 *  - no token:          { activation_code, name, email, password } -> registers + links
 */
app.post('/api/patients/activate', authLimiter, wrap((req, res, next) => {
  const hasToken = /^Bearer\s+/i.test(req.get('Authorization') || '');
  if (!hasToken) {
    if (!req.body || !req.body.activation_code) throw bad('كود التفعيل مطلوب');
    const user = registerPatient(req.body);
    return res.status(201).json({ token: signToken(user), user: publicUser(user), linked: true });
  }
  next();
}), ...requireRole('patient'), wrap((req, res) => {
  const code = normaliseCode(req.body && req.body.activation_code);
  const p = linkPatient(req.user.id, code);
  const fresh = db.prepare('SELECT * FROM patients WHERE id = ?').get(p.id);
  res.json({ linked: true, renewed: p.renewed, patient_id: p.id, subscription: subscriptionOf(fresh) });
}));

/**
 * Progress per level. An exercise is PASSED when it was done for the full
 * prescribed time with a response rate >= the plan's pass_accuracy.
 * [{ level, passed, required, exercises: [passed ids], unlocked, cleared }]
 */
function levelProgress(patientId, plan) {
  const done = new Set(db.prepare('SELECT DISTINCT exercise FROM sessions WHERE patient_id = ? AND passed = 1').all(patientId).map((r) => r.exercise));
  const allowed = new Set(plan ? plan.allowed_exercises : []);
  const current = plan ? plan.current_level : 1;
  return catalog.LEVELS.map((L) => {
    const req = levelIds(L.level).filter((id) => allowed.has(id));
    const ids = levelIds(L.level).filter((id) => done.has(id));
    return {
      level: L.level, passed: ids.length, required: req.length, exercises: ids,
      unlocked: L.level <= current, cleared: req.length > 0 && req.every((id) => done.has(id)),
    };
  });
}

/** Unlock the next level(s) once every allowed exercise of the current one is passed. */
function advanceLevel(patientId) {
  let advanced = false;
  for (;;) {
    const plan = parsePlan(db.prepare('SELECT * FROM plans WHERE patient_id = ?').get(patientId));
    if (!plan || plan.current_level >= 7) break;
    // Nothing allowed above the current level: stay where we are.
    if (!plan.allowed_exercises.some((id) => BY_ID.get(id) && BY_ID.get(id).level > plan.current_level)) break;
    const lv = levelProgress(patientId, plan)[plan.current_level - 1];
    if (!(lv.cleared || lv.required === 0)) break;
    db.prepare("UPDATE plans SET current_level = current_level + 1, updated_at = datetime('now') WHERE patient_id = ?").run(patientId);
    advanced = true;
  }
  return advanced;
}

const me = express.Router();
me.use(...requireRole('patient'));

me.get('/profile', wrap((req, res) => {
  const p = myPatient(req, { required: false });
  if (!p) return res.json({ user: publicUser(req.user), linked: false });
  const clinic = db.prepare('SELECT id, name, city FROM clinics WHERE id = ?').get(p.clinic_id);
  const plan = parsePlan(db.prepare('SELECT * FROM plans WHERE patient_id = ?').get(p.id));
  const calibration = db.prepare('SELECT glasses, fellow_contrast, red_level, cyan_level, updated_at FROM calibrations WHERE patient_id = ?').get(p.id) || null;
  const today = db.prepare("SELECT COALESCE(SUM(duration_sec),0) AS s, COUNT(*) AS n FROM sessions WHERE patient_id = ? AND date(created_at,'localtime') = date('now','localtime')").get(p.id);
  const week = db.prepare("SELECT COALESCE(SUM(duration_sec),0) AS s, COUNT(*) AS n FROM sessions WHERE patient_id = ? AND created_at >= datetime('now','-7 days')").get(p.id);
  const total = db.prepare('SELECT COALESCE(SUM(duration_sec),0) AS s, COUNT(*) AS n FROM sessions WHERE patient_id = ?').get(p.id);
  res.json({
    user: publicUser(req.user),
    linked: true,
    patient: { id: p.id, name: p.name, birth_year: p.birth_year, amblyopic_eye: p.amblyopic_eye, activated_at: p.activated_at },
    clinic, plan, calibration,
    subscription: subscriptionOf(p),
    progress: levelProgress(p.id, plan),
    response: db.prepare(`SELECT ROUND(AVG(accuracy)) AS avg_accuracy, ROUND(AVG(avg_reaction_ms)) AS avg_reaction_ms
                          FROM sessions WHERE patient_id = ? AND accuracy IS NOT NULL AND created_at >= datetime('now','-7 days')`).get(p.id),
    summary: {
      today_minutes: Math.round(today.s / 60), today_sessions: today.n,
      week_minutes: Math.round(week.s / 60), week_sessions: week.n,
      total_minutes: Math.round(total.s / 60), total_sessions: total.n,
    },
  });
}));

me.put('/calibration', wrap((req, res) => {
  const p = myActivePatient(req);
  const b = req.body || {};
  const glasses = b.glasses;
  if (!['red-left', 'red-right'].includes(glasses)) throw bad('نوع النظارة يجب أن يكون red-left أو red-right');
  const plan = db.prepare('SELECT min_contrast FROM plans WHERE patient_id = ?').get(p.id);
  let fellow = num(b.fellow_contrast, 'تباين العين السليمة', 0.05, 1);
  if (plan && fellow < plan.min_contrast) fellow = plan.min_contrast; // never below the clinician's floor
  const red = num(b.red_level ?? 1, 'شدة اللون الأحمر', 0.2, 1);
  const cyan = num(b.cyan_level ?? 1, 'شدة اللون السماوي', 0.2, 1);
  db.prepare(`INSERT INTO calibrations (patient_id, glasses, fellow_contrast, red_level, cyan_level, updated_at)
              VALUES (?, ?, ?, ?, ?, datetime('now'))
              ON CONFLICT(patient_id) DO UPDATE SET glasses = excluded.glasses, fellow_contrast = excluded.fellow_contrast,
                red_level = excluded.red_level, cyan_level = excluded.cyan_level, updated_at = excluded.updated_at`)
    .run(p.id, glasses, fellow, red, cyan);
  res.json({ calibration: db.prepare('SELECT glasses, fellow_contrast, red_level, cyan_level, updated_at FROM calibrations WHERE patient_id = ?').get(p.id) });
}));

me.post('/sessions', wrap((req, res) => {
  const p = myActivePatient(req);
  const b = req.body || {};
  const plan = parsePlan(db.prepare('SELECT * FROM plans WHERE patient_id = ?').get(p.id));
  const exercise = str(b.exercise, 'التمرين', { max: 30 });
  const ex = BY_ID.get(exercise);
  if (!ex) throw bad('تمرين غير معروف');
  if (!plan || !plan.allowed_exercises.includes(exercise)) throw new ApiError(403, 'هذا التمرين غير مسموح في خطتك العلاجية');
  if (ex.level > plan.current_level) throw new ApiError(403, `المستوى ${catalog.LEVELS[ex.level - 1].letter} مقفل، اجتز المستوى ${catalog.LEVELS[plan.current_level - 1].letter} أولاً`);
  const prescribed = plan.exercise_minutes * 60;
  // An exercise can never be longer than the time the clinician prescribed.
  const duration = num(b.duration_sec, 'مدة الجلسة', 1, prescribed + 30, { int: true });
  const completed = duration >= prescribed - 5 ? 1 : 0;
  const score = num(b.score ?? 0, 'النتيجة', 0, 1e6, { int: true });
  // Response rate: hits out of attempts, measured by the exercise itself.
  const attempts = num(b.attempts ?? 0, 'عدد المحاولات', 0, 100000, { int: true });
  const hits = num(b.hits ?? 0, 'الاستجابات الصحيحة', 0, 100000, { int: true });
  if (hits > attempts) throw bad('عدد الاستجابات الصحيحة لا يمكن أن يتجاوز عدد المحاولات');
  const accuracy = attempts > 0 ? Math.round((hits / attempts) * 1000) / 10 : null;
  const rt = num(b.avg_reaction_ms, 'زمن الاستجابة', 50, 10000, { int: true, optional: true });
  const passed = completed && accuracy !== null && accuracy >= plan.pass_accuracy ? 1 : 0;
  const contrast = num(b.fellow_contrast, 'التباين', 0.05, 1, { optional: true });
  const started = typeof b.started_at === 'string' && !isNaN(Date.parse(b.started_at)) ? new Date(b.started_at).toISOString() : null;
  const info = db.prepare(`INSERT INTO sessions (patient_id, exercise, level, completed, duration_sec, score, attempts, hits, accuracy, avg_reaction_ms, passed, fellow_contrast, started_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(p.id, exercise, ex.level, completed, duration, score, attempts, hits, accuracy, rt, passed, contrast, started);
  const before = plan.current_level;
  advanceLevel(p.id);
  const after = db.prepare('SELECT current_level FROM plans WHERE patient_id = ?').get(p.id).current_level;
  res.status(201).json({
    session: db.prepare('SELECT * FROM sessions WHERE id = ?').get(info.lastInsertRowid),
    pass_accuracy: plan.pass_accuracy,
    level_up: after > before ? after : null,
  });
}));

me.get('/sessions', wrap((req, res) => {
  const p = myPatient(req);
  res.json({ sessions: db.prepare('SELECT id, exercise, level, completed, passed, duration_sec, score, attempts, hits, accuracy, avg_reaction_ms, fellow_contrast, created_at FROM sessions WHERE patient_id = ? ORDER BY id DESC LIMIT 100').all(p.id) });
}));

app.use('/api/me', me);

/* =====================================================================
 * CLINICIAN
 * =================================================================== */
const ADHERENCE_SQL = `
  SELECT p.id, p.name, p.birth_year, p.amblyopic_eye, p.diagnosis, p.activation_code, p.code_months, p.activated_at, p.subscription_expires_at,
         p.user_id IS NOT NULL AS activated, p.created_at,
         pl.daily_minutes, pl.allowed_exercises, pl.min_contrast, pl.current_level, pl.exercise_minutes, pl.pass_accuracy,
         (SELECT COUNT(DISTINCT exercise) FROM sessions s WHERE s.patient_id = p.id AND s.passed = 1) AS passed_exercises,
         (SELECT ROUND(AVG(accuracy)) FROM sessions s WHERE s.patient_id = p.id AND s.accuracy IS NOT NULL AND s.created_at >= datetime('now','-7 days')) AS week_accuracy,
         (SELECT ROUND(AVG(avg_reaction_ms)) FROM sessions s WHERE s.patient_id = p.id AND s.avg_reaction_ms IS NOT NULL AND s.created_at >= datetime('now','-7 days')) AS week_reaction_ms,
         c.fellow_contrast,
         (SELECT COALESCE(SUM(duration_sec),0) FROM sessions s WHERE s.patient_id = p.id AND s.created_at >= datetime('now','-7 days')) AS week_sec,
         (SELECT COUNT(*) FROM sessions s WHERE s.patient_id = p.id) AS total_sessions,
         (SELECT MAX(created_at) FROM sessions s WHERE s.patient_id = p.id) AS last_session_at
  FROM patients p
  LEFT JOIN plans pl ON pl.patient_id = p.id
  LEFT JOIN calibrations c ON c.patient_id = p.id`;
function withAdherence(r) {
  const target = (r.daily_minutes || 0) * 7;
  const weekMin = Math.round(r.week_sec / 60);
  let ex = [];
  try { ex = JSON.parse(r.allowed_exercises || '[]'); } catch { ex = []; }
  return {
    ...r, activated: !!r.activated, allowed_exercises: ex, week_minutes: weekMin,
    adherence_pct: target ? Math.min(100, Math.round((weekMin / target) * 100)) : 0,
    activation_code: r.activated ? null : r.activation_code,
    renewal_code: r.activated ? r.activation_code : null,
    subscription: subscriptionOf(r),
  };
}

const clinic = express.Router();
clinic.use(...requireRole('clinician'));

clinic.get('/info', wrap((req, res) => {
  const id = clinicOf(req);
  res.json({ clinic: db.prepare('SELECT id, name, city FROM clinics WHERE id = ?').get(id) });
}));

clinic.get('/patients', wrap((req, res) => {
  const id = clinicOf(req);
  const rows = db.prepare(ADHERENCE_SQL + ' WHERE p.clinic_id = ? ORDER BY p.id DESC').all(id);
  res.json({ patients: rows.map(withAdherence) });
}));

clinic.post('/patients', wrap((req, res) => {
  const clinicId = clinicOf(req);
  const b = req.body || {};
  const name = str(b.name, 'اسم المريض', { min: 2, max: 80 });
  const birth = num(b.birth_year, 'سنة الميلاد', 1920, new Date().getFullYear(), { int: true, optional: true });
  const eye = b.amblyopic_eye || 'left';
  if (!['left', 'right'].includes(eye)) throw bad('العين الكسولة يجب أن تكون left أو right');
  const diagnosis = str(b.diagnosis, 'التشخيص', { optional: true, max: 300 });
  const m = months(b.months);
  const tx = db.transaction(() => {
    const info = db.prepare('INSERT INTO patients (clinic_id, name, birth_year, amblyopic_eye, diagnosis, activation_code, code_months, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(clinicId, name, birth, eye, diagnosis, newActivationCode(), m, req.user.id);
    db.prepare('INSERT INTO plans (patient_id, daily_minutes, current_level, exercise_minutes, allowed_exercises, min_contrast, pass_accuracy, updated_by) VALUES (?, 30, 1, 5, ?, 0.2, 70, ?)')
      .run(info.lastInsertRowid, JSON.stringify(DEFAULT_EXERCISES), req.user.id);
    return info.lastInsertRowid;
  });
  const pid = tx();
  res.status(201).json({ patient: withAdherence(db.prepare(ADHERENCE_SQL + ' WHERE p.id = ?').get(pid)) });
}));

clinic.get('/patients/:id', wrap((req, res) => {
  const p = ownedPatient(req, req.params.id);
  res.json({ patient: withAdherence(db.prepare(ADHERENCE_SQL + ' WHERE p.id = ?').get(p.id)) });
}));

clinic.patch('/patients/:id', wrap((req, res) => {
  const p = ownedPatient(req, req.params.id);
  const b = req.body || {};
  const name = b.name !== undefined ? str(b.name, 'اسم المريض', { min: 2, max: 80 }) : p.name;
  const birth = b.birth_year !== undefined ? num(b.birth_year, 'سنة الميلاد', 1920, new Date().getFullYear(), { int: true, optional: true }) : p.birth_year;
  const eye = b.amblyopic_eye !== undefined ? b.amblyopic_eye : p.amblyopic_eye;
  if (!['left', 'right'].includes(eye)) throw bad('العين الكسولة يجب أن تكون left أو right');
  const diagnosis = b.diagnosis !== undefined ? str(b.diagnosis, 'التشخيص', { optional: true, max: 300 }) : p.diagnosis;
  db.prepare('UPDATE patients SET name = ?, birth_year = ?, amblyopic_eye = ?, diagnosis = ? WHERE id = ?').run(name, birth, eye, diagnosis, p.id);
  res.json({ patient: withAdherence(db.prepare(ADHERENCE_SQL + ' WHERE p.id = ?').get(p.id)) });
}));

// Issue a DX-XXXX code worth 1/2/3 months: the first activation code while the
// record is not activated, otherwise a renewal code the patient enters.
clinic.post('/patients/:id/code', wrap((req, res) => {
  const p = ownedPatient(req, req.params.id);
  const m = months(req.body && req.body.months);
  const code = newActivationCode();
  db.prepare('UPDATE patients SET activation_code = ?, code_months = ? WHERE id = ?').run(code, m, p.id);
  res.json({ activation_code: code, months: m, kind: p.user_id ? 'renewal' : 'activation' });
}));

// Renew directly from the clinic (no code needed).
clinic.post('/patients/:id/renew', wrap((req, res) => {
  const p = ownedPatient(req, req.params.id);
  if (!p.user_id) throw bad('المريض لم يفعّل حسابه بعد، أعطه كود التفعيل أولاً');
  const m = months(req.body && req.body.months);
  extendSubscription(p.id, m);
  res.json({ subscription: subscriptionOf(db.prepare('SELECT * FROM patients WHERE id = ?').get(p.id)) });
}));

app.use('/api/clinic', clinic);

// Plans
app.get('/api/plans/:patientId', ...requireRole('clinician'), wrap((req, res) => {
  const p = ownedPatient(req, req.params.patientId);
  const plan = parsePlan(db.prepare('SELECT * FROM plans WHERE patient_id = ?').get(p.id));
  res.json({ plan, progress: levelProgress(p.id, plan) });
}));

app.put('/api/plans/:patientId', ...requireRole('clinician'), wrap((req, res) => {
  const p = ownedPatient(req, req.params.patientId);
  const b = req.body || {};
  const minutes = num(b.daily_minutes, 'الدقائق اليومية', 5, 180, { int: true });
  const prev = db.prepare('SELECT min_contrast, red_contrast, green_contrast, size_scale FROM plans WHERE patient_id = ?').get(p.id) || {};
  const minContrast = num(b.min_contrast ?? prev.min_contrast ?? 0.2, 'الحد الأدنى للتباين', 0.05, 1);
  const redC = num(b.red_contrast ?? prev.red_contrast ?? 1, 'تباين اللون الأحمر', 0.05, 1);
  const greenC = num(b.green_contrast ?? prev.green_contrast ?? 1, 'تباين اللون الأخضر', 0.05, 1);
  const sizeScale = num(b.size_scale ?? prev.size_scale ?? 1, 'حجم الأشكال', 0.5, 2);
  const level = num(b.current_level ?? 1, 'المستوى الحالي', 1, 7, { int: true });
  const exMinutes = num(b.exercise_minutes ?? MIN_EXERCISE_MINUTES, 'مدة التمرين بالدقائق', MIN_EXERCISE_MINUTES, MAX_EXERCISE_MINUTES, { int: true });
  if (exMinutes > minutes) throw bad('مدة التمرين الواحد لا يمكن أن تتجاوز الدقائق اليومية');
  if (!Array.isArray(b.allowed_exercises) || b.allowed_exercises.length === 0) throw bad('اختر تمريناً واحداً على الأقل');
  const ex = [...new Set(b.allowed_exercises)];
  const unknown = ex.filter((e) => typeof e !== 'string' || !BY_ID.has(e));
  if (unknown.length) throw bad('تمارين غير معروفة: ' + unknown.slice(0, 5).join(', '));
  const notes = str(b.notes, 'الملاحظات', { optional: true, max: 500 });
  const passAcc = num(b.pass_accuracy ?? 70, 'نسبة الاجتياز', 30, 100, { int: true });
  db.prepare(`INSERT INTO plans (patient_id, daily_minutes, current_level, exercise_minutes, allowed_exercises, min_contrast, pass_accuracy, red_contrast, green_contrast, size_scale, notes, updated_by, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
              ON CONFLICT(patient_id) DO UPDATE SET daily_minutes = excluded.daily_minutes, current_level = excluded.current_level,
                exercise_minutes = excluded.exercise_minutes, allowed_exercises = excluded.allowed_exercises,
                min_contrast = excluded.min_contrast, pass_accuracy = excluded.pass_accuracy,
                red_contrast = excluded.red_contrast, green_contrast = excluded.green_contrast, size_scale = excluded.size_scale, notes = excluded.notes,
                updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(p.id, minutes, level, exMinutes, JSON.stringify(ex), minContrast, passAcc, redC, greenC, sizeScale, notes, req.user.id);
  // Keep the saved calibration within the new floor.
  db.prepare('UPDATE calibrations SET fellow_contrast = ? WHERE patient_id = ? AND fellow_contrast < ?').run(minContrast, p.id, minContrast);
  res.json({ plan: parsePlan(db.prepare('SELECT * FROM plans WHERE patient_id = ?').get(p.id)) });
}));

// Session history of one of the clinician's patients
app.get('/api/sessions/:patientId', ...requireRole('clinician'), wrap((req, res) => {
  const p = ownedPatient(req, req.params.patientId);
  const sessions = db.prepare('SELECT id, exercise, level, completed, passed, duration_sec, score, attempts, hits, accuracy, avg_reaction_ms, fellow_contrast, started_at, created_at FROM sessions WHERE patient_id = ? ORDER BY id DESC LIMIT 500').all(p.id);
  // Response per exercise: average, first and latest response rate (trend).
  const by_exercise = db.prepare(`
    SELECT exercise, level, COUNT(*) AS sessions, ROUND(AVG(accuracy), 1) AS avg_accuracy,
           ROUND(AVG(avg_reaction_ms)) AS avg_reaction_ms, MAX(passed) AS passed,
           (SELECT accuracy FROM sessions f WHERE f.patient_id = s.patient_id AND f.exercise = s.exercise AND f.accuracy IS NOT NULL ORDER BY f.id ASC LIMIT 1) AS first_accuracy,
           (SELECT accuracy FROM sessions l WHERE l.patient_id = s.patient_id AND l.exercise = s.exercise AND l.accuracy IS NOT NULL ORDER BY l.id DESC LIMIT 1) AS last_accuracy
    FROM sessions s WHERE patient_id = ? GROUP BY exercise ORDER BY level, exercise`).all(p.id);
  const daily = db.prepare(`SELECT date(created_at,'localtime') AS day, SUM(duration_sec) AS sec, COUNT(*) AS n, ROUND(AVG(accuracy)) AS accuracy
                            FROM sessions WHERE patient_id = ? AND created_at >= datetime('now','-14 days')
                            GROUP BY day ORDER BY day`).all(p.id);
  res.json({ patient_id: p.id, sessions, daily, by_exercise });
}));

/* =====================================================================
 * ADMIN
 * =================================================================== */
const admin = express.Router();
admin.use(...requireRole('admin'));

admin.get('/stats', wrap((req, res) => {
  const one = (sql) => db.prepare(sql).get().n;
  res.json({
    clinics: one('SELECT COUNT(*) AS n FROM clinics'),
    clinicians: one("SELECT COUNT(*) AS n FROM users WHERE role = 'clinician'"),
    patients: one('SELECT COUNT(*) AS n FROM patients'),
    activated_patients: one('SELECT COUNT(*) AS n FROM patients WHERE user_id IS NOT NULL'),
    patient_accounts: one("SELECT COUNT(*) AS n FROM users WHERE role = 'patient'"),
    suspended_users: one("SELECT COUNT(*) AS n FROM users WHERE status = 'suspended'"),
    sessions: one('SELECT COUNT(*) AS n FROM sessions'),
    total_minutes: Math.round(one('SELECT COALESCE(SUM(duration_sec),0) AS n FROM sessions') / 60),
    sessions_last_7_days: one("SELECT COUNT(*) AS n FROM sessions WHERE created_at >= datetime('now','-7 days')"),
    active_subscriptions: one("SELECT COUNT(*) AS n FROM patients WHERE subscription_expires_at > datetime('now')"),
    expired_subscriptions: one("SELECT COUNT(*) AS n FROM patients WHERE user_id IS NOT NULL AND (subscription_expires_at IS NULL OR subscription_expires_at <= datetime('now'))"),
    avg_accuracy: one("SELECT COALESCE(ROUND(AVG(accuracy)), 0) AS n FROM sessions WHERE accuracy IS NOT NULL"),
  });
}));

admin.get('/users', wrap((req, res) => {
  const role = req.query.role;
  if (role && !['admin', 'clinician', 'patient'].includes(role)) throw bad('دور غير معروف');
  const rows = db.prepare(`
    SELECT u.id, u.email, u.name, u.role, u.status, u.clinic_id, u.created_at, u.last_login_at,
           COALESCE(c.name, pc.name) AS clinic_name
    FROM users u
    LEFT JOIN clinics c ON c.id = u.clinic_id
    LEFT JOIN patients p ON p.user_id = u.id
    LEFT JOIN clinics pc ON pc.id = p.clinic_id
    ${role ? 'WHERE u.role = ?' : ''}
    ORDER BY u.id DESC`).all(...(role ? [role] : []));
  res.json({ users: rows });
}));

// Create clinician (or another admin) accounts.
admin.post('/users', wrap((req, res) => {
  const b = req.body || {};
  const role = b.role || 'clinician';
  if (!['clinician', 'admin'].includes(role)) throw bad('يمكن للمدير إنشاء حسابات أطباء أو مدراء فقط');
  const e = email(b.email);
  const name = str(b.name, 'الاسم', { min: 2, max: 80 });
  const pw = password(b.password);
  let clinicId = null;
  if (role === 'clinician' && b.clinic_id) {
    clinicId = idParam(b.clinic_id);
    if (!db.prepare('SELECT 1 FROM clinics WHERE id = ?').get(clinicId)) throw bad('العيادة غير موجودة');
  }
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(e)) throw bad('هذا البريد الإلكتروني مسجّل مسبقاً');
  const info = db.prepare('INSERT INTO users (email, password_hash, name, role, clinic_id) VALUES (?, ?, ?, ?, ?)')
    .run(e, bcrypt.hashSync(pw, 10), name, role, clinicId);
  res.status(201).json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid)) });
}));

admin.patch('/users/:id/status', wrap((req, res) => {
  const id = idParam(req.params.id);
  const status = req.body && req.body.status;
  if (!['active', 'suspended'].includes(status)) throw bad('الحالة يجب أن تكون active أو suspended');
  if (id === req.user.id) throw bad('لا يمكنك تعليق حسابك أنت');
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) throw new ApiError(404, 'المستخدم غير موجود');
  db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, id);
  res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)) });
}));

// Assign a clinician to a clinic (or unassign with clinic_id null).
admin.patch('/users/:id/clinic', wrap((req, res) => {
  const id = idParam(req.params.id);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) throw new ApiError(404, 'المستخدم غير موجود');
  if (u.role !== 'clinician') throw bad('يمكن ربط حسابات الأطباء فقط بالعيادات');
  let clinicId = null;
  if (req.body && req.body.clinic_id) {
    clinicId = idParam(req.body.clinic_id);
    if (!db.prepare('SELECT 1 FROM clinics WHERE id = ?').get(clinicId)) throw bad('العيادة غير موجودة');
  }
  db.prepare('UPDATE users SET clinic_id = ? WHERE id = ?').run(clinicId, id);
  res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)) });
}));

admin.get('/clinics', wrap((req, res) => {
  const clinics = db.prepare(`
    SELECT c.id, c.name, c.city, c.created_at,
      (SELECT COUNT(*) FROM patients p WHERE p.clinic_id = c.id) AS patients,
      (SELECT COUNT(*) FROM sessions s JOIN patients p ON p.id = s.patient_id WHERE p.clinic_id = c.id) AS sessions
    FROM clinics c ORDER BY c.id DESC`).all();
  const docs = db.prepare("SELECT id, name, email, status, clinic_id FROM users WHERE role = 'clinician' AND clinic_id IS NOT NULL").all();
  for (const c of clinics) c.clinicians = docs.filter((d) => d.clinic_id === c.id);
  res.json({ clinics });
}));

const assignClinicians = (clinicId, ids) => {
  if (!Array.isArray(ids)) return;
  for (const raw of ids) {
    const uid = idParam(raw);
    const u = db.prepare('SELECT role FROM users WHERE id = ?').get(uid);
    if (!u) throw bad(`المستخدم ${uid} غير موجود`);
    if (u.role !== 'clinician') throw bad(`المستخدم ${uid} ليس طبيباً`);
    db.prepare('UPDATE users SET clinic_id = ? WHERE id = ?').run(clinicId, uid);
  }
};

admin.post('/clinics', wrap((req, res) => {
  const b = req.body || {};
  const name = str(b.name, 'اسم العيادة', { min: 2, max: 100 });
  const city = str(b.city, 'المدينة', { optional: true, max: 60 });
  if (db.prepare('SELECT 1 FROM clinics WHERE name = ?').get(name)) throw bad('توجد عيادة بهذا الاسم مسبقاً');
  const id = db.transaction(() => {
    const info = db.prepare('INSERT INTO clinics (name, city) VALUES (?, ?)').run(name, city);
    assignClinicians(info.lastInsertRowid, b.clinician_ids);
    return info.lastInsertRowid;
  })();
  res.status(201).json({ clinic: db.prepare('SELECT * FROM clinics WHERE id = ?').get(id) });
}));

admin.patch('/clinics/:id', wrap((req, res) => {
  const id = idParam(req.params.id);
  const c = db.prepare('SELECT * FROM clinics WHERE id = ?').get(id);
  if (!c) throw new ApiError(404, 'العيادة غير موجودة');
  const b = req.body || {};
  const name = b.name !== undefined ? str(b.name, 'اسم العيادة', { min: 2, max: 100 }) : c.name;
  const city = b.city !== undefined ? str(b.city, 'المدينة', { optional: true, max: 60 }) : c.city;
  if (name !== c.name && db.prepare('SELECT 1 FROM clinics WHERE name = ? AND id <> ?').get(name, id)) throw bad('توجد عيادة بهذا الاسم مسبقاً');
  db.transaction(() => {
    db.prepare('UPDATE clinics SET name = ?, city = ? WHERE id = ?').run(name, city, id);
    assignClinicians(id, b.clinician_ids);
  })();
  res.json({ clinic: db.prepare('SELECT * FROM clinics WHERE id = ?').get(id) });
}));

app.use('/api/admin', admin);

/* =====================================================================
 * Frontend + errors
 * =================================================================== */
app.get('/api/health', (req, res) => res.json({ ok: true }));
app.use('/api', (req, res) => res.status(404).json({ error: 'المسار غير موجود' }));
app.use(express.static(FRONTEND_DIR));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof ApiError) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'صيغة البيانات المرسلة غير صحيحة (JSON)' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'البيانات المرسلة كبيرة جداً' });
  if (err.code && String(err.code).startsWith('SQLITE_CONSTRAINT')) return res.status(400).json({ error: 'البيانات تخالف قيود قاعدة البيانات' });
  console.error(err);
  res.status(500).json({ error: 'خطأ داخلي في الخادم' });
});

if (require.main === module) {
  app.listen(PORT, () => console.log(`Dichoptic Vision Therapy server: http://localhost:${PORT}`));
}

module.exports = { app, db, requireRole };
