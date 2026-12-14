/* =====================================================================
 *  RBAC integration test: starts the real server on a temporary
 *  database and checks login, roles, ownership and errors for the
 *  three roles. Run: npm test
 * ===================================================================== */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 3999;
const BASE = `http://localhost:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dvt-test-'));
const ADMIN = { email: 'admin@test.local', password: 'AdminPass123' };

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('  \x1b[32m✓\x1b[0m ' + name); }
  else { fail++; console.log('  \x1b[31m✗ ' + name + '\x1b[0m ' + extra); }
}
async function call(method, url, token, body, ua) {
  const headers = { 'Content-Type': 'application/json' };
  if (ua) headers['User-Agent'] = ua;
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = {}; try { data = await res.json(); } catch { /* no body */ }
  return { status: res.status, data };
}
const expect = async (name, p, status) => { const r = await p; check(`${name} → ${status}`, r.status === status, `(got ${r.status} ${JSON.stringify(r.data).slice(0, 160)})`); return r; };

async function main() {
  const srv = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: { ...process.env, PORT, DB_PATH: path.join(tmp, 'test.db'), ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password, AUTH_RATE_LIMIT: '1000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '', errLog = '';
  srv.stdout.on('data', (d) => (log += d));
  srv.stderr.on('data', (d) => (errLog += d));
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/api/health'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

  try {
    console.log('\n[Seed]');
    check('default admin printed to console on first run', log.includes(ADMIN.email));

    console.log('\n[Auth]');
    await expect('no token on admin route', call('GET', '/api/admin/stats'), 401);
    await expect('bad token', call('GET', '/api/me/profile', 'abc.def.ghi'), 401);
    await expect('wrong password', call('POST', '/api/auth/login', null, { email: ADMIN.email, password: 'nope-nope' }), 401);
    await expect('missing fields', call('POST', '/api/auth/login', null, {}), 400);
    const a = await expect('admin login', call('POST', '/api/auth/login', null, ADMIN), 200);
    const AT = a.data.token;
    check('admin role in response', a.data.user.role === 'admin');
    await expect('public register cannot pick a role (always patient)', call('POST', '/api/auth/register', null, { name: 'Hacker', email: 'h@x.com', password: 'password123', role: 'admin' }), 201)
      .then((r) => check('registered role is patient', r.data.user.role === 'patient'));

    console.log('\n[Admin]');
    const c1 = await expect('create clinic A', call('POST', '/api/admin/clinics', AT, { name: 'عيادة النور', city: 'بغداد' }), 201);
    const c2 = await expect('create clinic B', call('POST', '/api/admin/clinics', AT, { name: 'عيادة الأمل', city: 'البصرة' }), 201);
    await expect('duplicate clinic name', call('POST', '/api/admin/clinics', AT, { name: 'عيادة النور' }), 400);
    const d1 = await expect('create clinician A', call('POST', '/api/admin/users', AT, { name: 'د. علي', email: 'ali@clinic.com', password: 'doctorPass1', clinic_id: c1.data.clinic.id }), 201);
    const d2 = await expect('create clinician B (no clinic yet)', call('POST', '/api/admin/users', AT, { name: 'د. سارة', email: 'sara@clinic.com', password: 'doctorPass2' }), 201);
    await expect('admin cannot create patient accounts directly', call('POST', '/api/admin/users', AT, { name: 'x', email: 'p@x.com', password: 'password123', role: 'patient' }), 400);
    const T2pre = (await call('POST', '/api/auth/login', null, { email: 'sara@clinic.com', password: 'doctorPass2' })).data.token;
    await expect('clinician without a clinic is blocked', call('GET', '/api/clinic/patients', T2pre), 403);
    await expect('link clinician B to clinic B', call('PATCH', `/api/admin/users/${d2.data.user.id}/clinic`, AT, { clinic_id: c2.data.clinic.id }), 200);
    const cl = await expect('list clinics', call('GET', '/api/admin/clinics', AT), 200);
    check('clinic A lists its clinician', cl.data.clinics.find((c) => c.id === c1.data.clinic.id).clinicians.some((d) => d.id === d1.data.user.id));
    await expect('list users', call('GET', '/api/admin/users', AT), 200);
    await expect('admin cannot suspend self', call('PATCH', `/api/admin/users/${a.data.user.id}/status`, AT, { status: 'suspended' }), 400);
    await expect('invalid status value', call('PATCH', `/api/admin/users/${d1.data.user.id}/status`, AT, { status: 'deleted' }), 400);

    console.log('\n[Clinician]');
    const T1 = (await expect('clinician A login', call('POST', '/api/auth/login', null, { email: 'ali@clinic.com', password: 'doctorPass1' }), 200)).data.token;
    const T2 = (await call('POST', '/api/auth/login', null, { email: 'sara@clinic.com', password: 'doctorPass2' })).data.token;
    await expect('clinician → admin stats forbidden', call('GET', '/api/admin/stats', T1), 403);
    await expect('clinician → admin users forbidden', call('GET', '/api/admin/users', T1), 403);
    await expect('clinician → /api/me forbidden', call('GET', '/api/me/profile', T1), 403);
    const p1 = await expect('clinician A adds patient', call('POST', '/api/clinic/patients', T1, { name: 'أحمد', birth_year: 2017, amblyopic_eye: 'left' }), 201);
    const P1 = p1.data.patient;
    check('activation code format DX-XXXX', /^DX-[A-Z0-9]{4}$/.test(P1.activation_code), P1.activation_code);
    check('default plan = all 70 exercises, level 1, 70% to pass', P1.allowed_exercises.length === 70 && P1.current_level === 1 && P1.pass_accuracy === 70);
    check('code grants 1 month by default', P1.code_months === 1);
    await expect('invalid subscription months', call('POST', '/api/clinic/patients', T1, { name: 'x y', months: 6 }), 400);
    const p2 = await expect('clinician B adds patient', call('POST', '/api/clinic/patients', T2, { name: 'زينب', amblyopic_eye: 'right' }), 201);
    const P2 = p2.data.patient;
    await expect('missing patient name', call('POST', '/api/clinic/patients', T1, {}), 400);
    const list1 = await call('GET', '/api/clinic/patients', T1);
    check('clinician A sees only own clinic patients', list1.data.patients.length === 1 && list1.data.patients[0].id === P1.id);
    // Ownership: clinician A on clinic B's patient
    await expect('A reads B patient', call('GET', `/api/clinic/patients/${P2.id}`, T1), 403);
    await expect('A edits B patient', call('PATCH', `/api/clinic/patients/${P2.id}`, T1, { name: 'x' }), 403);
    await expect('A changes B plan', call('PUT', `/api/plans/${P2.id}`, T1, { daily_minutes: 20, min_contrast: 0.3, allowed_exercises: ['L1-catch'] }), 403);
    await expect('A reads B sessions', call('GET', `/api/sessions/${P2.id}`, T1), 403);
    await expect('A new code for B patient', call('POST', `/api/clinic/patients/${P2.id}/code`, T1), 403);
    await expect('nonexistent patient id', call('GET', `/api/plans/99999`, T1), 403);
    await expect('invalid patient id', call('GET', `/api/plans/abc`, T1), 400);
    // Plan validation (7 levels x 10 exercises, 5..10 min)
    await expect('exercise_minutes 4 rejected', call('PUT', `/api/plans/${P1.id}`, T1, { daily_minutes: 30, exercise_minutes: 4, min_contrast: 0.3, allowed_exercises: ['L1-catch'] }), 400);
    await expect('exercise_minutes 11 rejected', call('PUT', `/api/plans/${P1.id}`, T1, { daily_minutes: 30, exercise_minutes: 11, min_contrast: 0.3, allowed_exercises: ['L1-catch'] }), 400);
    await expect('level 8 rejected', call('PUT', `/api/plans/${P1.id}`, T1, { daily_minutes: 30, current_level: 8, exercise_minutes: 5, min_contrast: 0.3, allowed_exercises: ['L1-catch'] }), 400);
    await expect('unknown exercise rejected', call('PUT', `/api/plans/${P1.id}`, T1, { daily_minutes: 30, exercise_minutes: 5, min_contrast: 0.3, allowed_exercises: ['L9-fly'] }), 400);
    await expect('empty exercise list rejected', call('PUT', `/api/plans/${P1.id}`, T1, { daily_minutes: 30, exercise_minutes: 5, min_contrast: 0.3, allowed_exercises: [] }), 400);
    const plan = await expect('valid plan update', call('PUT', `/api/plans/${P1.id}`, T1, { daily_minutes: 40, current_level: 1, exercise_minutes: 7, pass_accuracy: 70, min_contrast: 0.35, allowed_exercises: ['L1-catch', 'L2-pong', 'L2-catch', 'L7-reaction'], notes: 'مرتين يومياً' }), 200);
    check('plan saved with 7 min per exercise, level 1', plan.data.plan.exercise_minutes === 7 && plan.data.plan.current_level === 1);
    await expect('pass_accuracy 20 rejected', call('PUT', `/api/plans/${P1.id}`, T1, { daily_minutes: 40, exercise_minutes: 7, pass_accuracy: 20, min_contrast: 0.35, allowed_exercises: ['L1-catch'] }), 400);
    check('plan defaults: red/green contrast 100%, size 100%', plan.data.plan.red_contrast === 1 && plan.data.plan.green_contrast === 1 && plan.data.plan.size_scale === 1);
    const planArgs = { daily_minutes: 40, current_level: 1, exercise_minutes: 7, pass_accuracy: 70, allowed_exercises: ['L1-catch', 'L2-pong', 'L2-catch', 'L7-reaction'], notes: 'مرتين يومياً' };
    await expect('red_contrast 0.01 rejected', call('PUT', `/api/plans/${P1.id}`, T1, { ...planArgs, red_contrast: 0.01 }), 400);
    await expect('green_contrast 1.5 rejected', call('PUT', `/api/plans/${P1.id}`, T1, { ...planArgs, green_contrast: 1.5 }), 400);
    await expect('size_scale 3 rejected', call('PUT', `/api/plans/${P1.id}`, T1, { ...planArgs, size_scale: 3 }), 400);
    await expect('size_scale 0.3 rejected', call('PUT', `/api/plans/${P1.id}`, T1, { ...planArgs, size_scale: 0.3 }), 400);
    const pc = await expect('separate red/green contrast + size saved', call('PUT', `/api/plans/${P1.id}`, T1, { ...planArgs, red_contrast: 0.8, green_contrast: 0.45, size_scale: 1.5 }), 200);
    check('red 0.8, green 0.45, size 1.5, min_contrast kept', pc.data.plan.red_contrast === 0.8 && pc.data.plan.green_contrast === 0.45 && pc.data.plan.size_scale === 1.5 && pc.data.plan.min_contrast === 0.35, JSON.stringify(pc.data.plan));
    const pk = await expect('plan update without colour fields keeps them', call('PUT', `/api/plans/${P1.id}`, T1, planArgs), 200);
    check('colour/size values kept', pk.data.plan.green_contrast === 0.45 && pk.data.plan.size_scale === 1.5);
    const cat = await call('GET', '/api/catalog', T1);
    check('catalogue = 7 levels × 10 exercises = 70', cat.data.levels.length === 7 && cat.data.types.length === 10 && cat.data.exercises.length === 70);
    check('levels lettered A..G', cat.data.levels.map((l) => l.letter).join('') === 'ABCDEFG');
    check('all 70 exercises have different names', new Set(cat.data.exercises.map((e) => e.name)).size === 70);
    check('each level is harder (speed up, size down)', cat.data.levels.every((l, i, a) => i === 0 || (l.speed > a[i - 1].speed && l.size < a[i - 1].size)));

    console.log('\n[Patient]');
    await expect('register with wrong code', call('POST', '/api/patients/activate', null, { name: 'ولي أمر', email: 'parent@x.com', password: 'parentPass1', activation_code: 'DX-ZZZZ' }), 400);
    const reg = await expect('register + activate with clinic code', call('POST', '/api/patients/activate', null, { name: 'ولي أمر أحمد', email: 'parent@x.com', password: 'parentPass1', activation_code: P1.activation_code.toLowerCase() }), 201);
    const PT = reg.data.token;
    await expect('same code reused by another account', call('POST', '/api/patients/activate', null, { name: 'آخر', email: 'other@x.com', password: 'otherPass12', activation_code: P1.activation_code }), 400);
    const prof = await expect('patient reads own profile', call('GET', '/api/me/profile', PT), 200);
    check('profile has own plan only', prof.data.patient.id === P1.id && prof.data.plan.exercise_minutes === 7);
    check('profile has 7-level progress', prof.data.progress.length === 7);
    // Patient blocked from everything else
    for (const [m, u] of [['GET', '/api/admin/stats'], ['GET', '/api/admin/users'], ['GET', '/api/admin/clinics'], ['POST', '/api/admin/clinics'],
      ['PATCH', `/api/admin/users/${d1.data.user.id}/status`], ['GET', '/api/clinic/patients'], ['POST', '/api/clinic/patients'],
      ['GET', `/api/plans/${P1.id}`], ['PUT', `/api/plans/${P1.id}`], ['GET', `/api/sessions/${P1.id}`], ['GET', `/api/sessions/${P2.id}`]]) {
      await expect(`patient ${m} ${u}`, call(m, u, PT, m === 'GET' ? undefined : {}), 403);
    }
    // Forged token role claim does not help (role reloaded from DB)
    await expect('calibration below plan floor is clamped', call('PUT', '/api/me/calibration', PT, { glasses: 'red-left', fellow_contrast: 0.1 }), 200)
      .then((r) => check('fellow contrast clamped to 0.35', r.data.calibration.fellow_contrast === 0.35));
    await expect('invalid glasses', call('PUT', '/api/me/calibration', PT, { glasses: 'blue', fellow_contrast: 0.5 }), 400);
    check('subscription active for ~1 month', prof.data.subscription.active && prof.data.subscription.days_left >= 28 && prof.data.subscription.days_left <= 31, JSON.stringify(prof.data.subscription));
    await expect('level 2 locked while on level 1', call('POST', '/api/me/sessions', PT, { exercise: 'L2-pong', duration_sec: 420, attempts: 10, hits: 10 }), 403);
    await expect('full session, 50% response', call('POST', '/api/me/sessions', PT, { exercise: 'L1-catch', duration_sec: 420, score: 5, attempts: 10, hits: 5, fellow_contrast: 0.4 }), 201)
      .then((r) => check('completed but NOT passed (50% < 70%)', r.data.session.completed === 1 && r.data.session.passed === 0 && r.data.session.accuracy === 50 && !r.data.level_up));
    await expect('full session, 90% response', call('POST', '/api/me/sessions', PT, { exercise: 'L1-catch', duration_sec: 420, score: 9, attempts: 10, hits: 9, avg_reaction_ms: 640 }), 201)
      .then((r) => check('passed → level 2 unlocked automatically', r.data.session.passed === 1 && r.data.level_up === 2, JSON.stringify(r.data)));
    await expect('level 2 exercise now allowed', call('POST', '/api/me/sessions', PT, { exercise: 'L2-pong', duration_sec: 420, score: 15, attempts: 20, hits: 15 }), 201)
      .then((r) => check('passed L2-pong but level 2 not cleared yet (L2-catch left)', r.data.session.passed === 1 && !r.data.level_up));
    await expect('partial session', call('POST', '/api/me/sessions', PT, { exercise: 'L2-catch', duration_sec: 120, score: 5, attempts: 6, hits: 3 }), 201)
      .then((r) => check('session marked partial', r.data.session.completed === 0 && r.data.session.passed === 0));
    await expect('level 7 still locked', call('POST', '/api/me/sessions', PT, { exercise: 'L7-reaction', duration_sec: 60 }), 403);
    await expect('hits > attempts rejected', call('POST', '/api/me/sessions', PT, { exercise: 'L2-pong', duration_sec: 60, attempts: 3, hits: 5 }), 400);
    await expect('session longer than prescribed time', call('POST', '/api/me/sessions', PT, { exercise: 'L2-pong', duration_sec: 3000 }), 400);
    await expect('exercise not in plan', call('POST', '/api/me/sessions', PT, { exercise: 'L1-pong', duration_sec: 60 }), 403);
    const prof2 = await call('GET', '/api/me/profile', PT);
    check('profile shows level 2 and progress', prof2.data.plan.current_level === 2 && prof2.data.progress[0].cleared && prof2.data.progress[1].passed === 1 && prof2.data.progress[1].required === 2);
    await expect('unknown exercise', call('POST', '/api/me/sessions', PT, { exercise: 'hack', duration_sec: 60 }), 400);
    await expect('bad JSON body', fetch(BASE + '/api/me/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + PT }, body: '{bad' }).then(async (r) => ({ status: r.status, data: await r.json() })), 400);
    const unlinked = (await call('POST', '/api/auth/register', null, { name: 'بدون كود', email: 'nocode@x.com', password: 'nocodePass1' })).data.token;
    await expect('unlinked patient profile (linked:false)', call('GET', '/api/me/profile', unlinked), 200).then((r) => check('linked = false', r.data.linked === false));
    await expect('unlinked patient cannot save sessions', call('POST', '/api/me/sessions', unlinked, { exercise: 'L1-catch', duration_sec: 60 }), 403);
    await expect('unlinked patient activates with B code', call('POST', '/api/patients/activate', unlinked, { activation_code: P2.activation_code }), 200);

    console.log('\n[Clinician reports]');
    const h = await expect('A reads own patient sessions', call('GET', `/api/sessions/${P1.id}`, T1), 200);
    check('4 sessions recorded', h.data.sessions.length === 4);
    const catchRow = h.data.by_exercise.find((x) => x.exercise === 'L1-catch');
    check('response per exercise: L1-catch 50% → 90%, avg 70%', catchRow && catchRow.first_accuracy === 50 && catchRow.last_accuracy === 90 && catchRow.avg_accuracy === 70 && catchRow.avg_reaction_ms === 640, JSON.stringify(catchRow));
    check('session rows carry hits/attempts/accuracy', h.data.sessions.every((x) => 'accuracy' in x && 'hits' in x && 'attempts' in x));
    const l = await call('GET', '/api/clinic/patients', T1);
    check('adherence computed (23 of 280 min ≈ 8%)', l.data.patients[0].week_minutes === 23 && l.data.patients[0].adherence_pct === 8, JSON.stringify(l.data.patients[0]));
    check('weekly response rate in patient list (50,90,75,50 → 66%)', l.data.patients[0].week_accuracy === 66, String(l.data.patients[0].week_accuracy));
    check('code hidden after activation', l.data.patients[0].activation_code === null && l.data.patients[0].activated === true);
    console.log('\n[Subscription]');
    const Database = require('better-sqlite3');
    const tdb = new Database(path.join(tmp, 'test.db'));
    tdb.prepare("UPDATE patients SET subscription_expires_at = datetime('now', '-1 day') WHERE id = ?").run(P1.id);
    const exp = await call('GET', '/api/me/profile', PT);
    check('expired subscription reported to patient', exp.data.subscription.active === false);
    await expect('expired: cannot save sessions', call('POST', '/api/me/sessions', PT, { exercise: 'L2-pong', duration_sec: 60 }), 403);
    await expect('expired: cannot save calibration', call('PUT', '/api/me/calibration', PT, { glasses: 'red-left', fellow_contrast: 0.5 }), 403);
    const l2 = await call('GET', '/api/clinic/patients', T1);
    check('clinician sees expired subscription', l2.data.patients[0].subscription.active === false);
    const rc = await expect('clinician issues 2-month renewal code', call('POST', `/api/clinic/patients/${P1.id}/code`, T1, { months: 2 }), 200);
    check('code is a renewal code', rc.data.kind === 'renewal' && /^DX-[A-Z0-9]{4}$/.test(rc.data.activation_code));
    await expect('another account cannot use the renewal code', call('POST', '/api/patients/activate', null, { name: 'غريب', email: 'stranger@x.com', password: 'strangerPw1', activation_code: rc.data.activation_code }), 400);
    const rn = await expect('patient enters renewal code', call('POST', '/api/patients/activate', PT, { activation_code: rc.data.activation_code }), 200);
    check('renewed for ~2 months from today', rn.data.renewed && rn.data.subscription.active && rn.data.subscription.days_left >= 58 && rn.data.subscription.days_left <= 62, JSON.stringify(rn.data));
    await expect('renewal code works only once', call('POST', '/api/patients/activate', PT, { activation_code: rc.data.activation_code }), 400);
    await expect('training works again', call('POST', '/api/me/sessions', PT, { exercise: 'L2-pong', duration_sec: 30, attempts: 2, hits: 2 }), 201);
    const dr = await expect('clinician renews directly +3 months', call('POST', `/api/clinic/patients/${P1.id}/renew`, T1, { months: 3 }), 200);
    check('extended from the current end (~5 months)', dr.data.subscription.days_left >= 145 && dr.data.subscription.days_left <= 155, JSON.stringify(dr.data));
    await expect('clinician B cannot renew clinic A patient', call('POST', `/api/clinic/patients/${P1.id}/renew`, T2, { months: 1 }), 403);
    await expect('patient cannot renew himself', call('POST', `/api/clinic/patients/${P1.id}/renew`, PT, { months: 3 }), 403);
    tdb.close();

    console.log('\n[Devices]');
    const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
    const ANDROID_PHONE = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';
    const IPAD = 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
    const ANDROID_TAB = 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
    const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
    const login = (ua) => call('POST', '/api/auth/login', null, ADMIN, ua);
    await expect('iPhone blocked', login(IPHONE), 403).then((r) => check('phone block code', r.data.code === 'PHONE_BLOCKED'));
    await expect('Android phone blocked', login(ANDROID_PHONE), 403);
    await expect('iPad allowed', login(IPAD), 200);
    await expect('Android tablet allowed', login(ANDROID_TAB), 200);
    await expect('Mac / desktop allowed', login(MAC), 200);
    const list2 = await call('GET', '/api/clinic/patients', T2);
    check('clinician B sees only Zainab', list2.data.patients.length === 1 && list2.data.patients[0].id === P2.id);

    console.log('\n[Suspension]');
    const st = await expect('admin stats', call('GET', '/api/admin/stats', AT), 200);
    check('stats counts', st.data.clinics === 2 && st.data.clinicians === 2 && st.data.patients === 2 && st.data.sessions === 5 && st.data.active_subscriptions === 2, JSON.stringify(st.data));
    await expect('suspend clinician A', call('PATCH', `/api/admin/users/${d1.data.user.id}/status`, AT, { status: 'suspended' }), 200);
    await expect('suspended clinician existing token blocked', call('GET', '/api/clinic/patients', T1), 403);
    await expect('suspended clinician cannot log in', call('POST', '/api/auth/login', null, { email: 'ali@clinic.com', password: 'doctorPass1' }), 403);
    await expect('suspend patient', call('PATCH', `/api/admin/users/${reg.data.user.id}/status`, AT, { status: 'suspended' }), 200);
    await expect('suspended patient blocked', call('GET', '/api/me/profile', PT), 403);
    await expect('reactivate clinician A', call('PATCH', `/api/admin/users/${d1.data.user.id}/status`, AT, { status: 'active' }), 200);
    await expect('reactivated clinician works again', call('GET', '/api/clinic/patients', T1), 200);

    console.log('\n[Password]');
    await expect('wrong current password', call('PUT', '/api/auth/password', T2, { current_password: 'xxxxxxxx', new_password: 'newPass1234' }), 400);
    await expect('change own password', call('PUT', '/api/auth/password', T2, { current_password: 'doctorPass2', new_password: 'newPass1234' }), 200);
    await expect('login with new password', call('POST', '/api/auth/login', null, { email: 'sara@clinic.com', password: 'newPass1234' }), 200);

    console.log('\n[Misc]');
    await expect('unknown API route', call('GET', '/api/nope', AT), 404);
    const page = await fetch(BASE + '/');
    check('frontend served at /', page.status === 200 && (await page.text()).includes('منصة العلاج البصري'));
    check('no server errors logged', !/Error|error:/.test(errLog), errLog.slice(0, 300));
  } finally {
    srv.kill();
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* windows lock */ }
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
