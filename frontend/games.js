/* =====================================================================
 *  GAME ENGINE — 70 different exercises (7 levels x 10 families).
 *  Each family has one engine; each exercise switches on its own rule
 *  set ("v" in the catalogue). Level params make every level harder:
 *  speed (faster), size (smaller), density (more items).
 *
 *  Colours: the amblyopic eye sees "amb" at full strength; the fellow eye
 *  sees "fel" at the calibrated (reduced) contrast; "both" = both eyes.
 *
 *  Response measurement (sent to the server with every session):
 *    attempts = stimuli the patient had to respond to
 *    hits     = correct responses   -> response rate = hits / attempts
 *    rts      = reaction times (ms) where a reaction can be timed
 * ===================================================================== */
'use strict';
const W = 960, H = 580;
const rnd = (a, b) => a + Math.random() * (b - a);
const rint = (a, b) => Math.floor(rnd(a, b + 1));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const dist = (a, b, c, d) => Math.hypot(a - c, b - d);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const Game = (() => {
  const cv = $('#game'), g = cv.getContext('2d');
  let run = null;
  const input = { x: W / 2, y: H / 2, down: false, keys: {}, clicks: [] };

  /* ---------------- input (mouse, touch on iPad, keyboard) ---------------- */
  function toCanvas(ev) {
    const r = cv.getBoundingClientRect();
    return { x: (ev.clientX - r.left) * (W / r.width), y: (ev.clientY - r.top) * (H / r.height) };
  }
  cv.addEventListener('pointermove', (ev) => { const p = toCanvas(ev); input.x = p.x; input.y = p.y; });
  cv.addEventListener('pointerdown', (ev) => { const p = toCanvas(ev); input.x = p.x; input.y = p.y; input.down = true; input.clicks.push(p); });
  window.addEventListener('pointerup', () => { input.down = false; });
  window.addEventListener('keydown', (ev) => {
    if (!run) return;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' '].includes(ev.key)) ev.preventDefault();
    if (!input.keys[ev.key]) input.keys['press:' + ev.key] = true;
    input.keys[ev.key] = true;
  });
  window.addEventListener('keyup', (ev) => { input.keys[ev.key] = false; });
  document.addEventListener('visibilitychange', () => { if (document.hidden && run && !run.paused && !run.over) togglePause(); });
  const pressed = (k) => { const v = input.keys['press:' + k]; input.keys['press:' + k] = false; return !!v; };
  const keyAxis = () => (input.keys.ArrowLeft ? -1 : 0) + (input.keys.ArrowRight ? 1 : 0);
  const keyAxisY = () => (input.keys.ArrowUp ? -1 : 0) + (input.keys.ArrowDown ? 1 : 0);
  function steerX(dt, speed = 520) { if (keyAxis()) input.x = clamp(input.x + keyAxis() * speed * dt, 0, W); return input.x; }

  /* ---------------- drawing helpers ---------------- */
  function shape(kind, x, y, r, color, fill = true, rot = 0) {
    g.save(); g.translate(x, y); g.rotate(rot);
    g.fillStyle = color; g.strokeStyle = color; g.lineWidth = 4;
    g.beginPath();
    if (kind === 'circle') g.arc(0, 0, r, 0, Math.PI * 2);
    else if (kind === 'square') g.rect(-r, -r, r * 2, r * 2);
    else if (kind === 'triangle') { g.moveTo(0, -r); g.lineTo(r, r); g.lineTo(-r, r); g.closePath(); }
    else if (kind === 'diamond') { g.moveTo(0, -r); g.lineTo(r, 0); g.lineTo(0, r); g.lineTo(-r, 0); g.closePath(); }
    else if (kind === 'cross') { g.rect(-r, -r / 3, r * 2, r * 2 / 3); g.rect(-r / 3, -r, r * 2 / 3, r * 2); }
    else if (kind === 'star') { for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * 0.45 : r; g.lineTo(rr * Math.cos(a), rr * Math.sin(a)); } g.closePath(); }
    else if (kind === 'arrow') { g.moveTo(r, 0); g.lineTo(-r * 0.2, -r * 0.8); g.lineTo(-r * 0.2, -r * 0.3); g.lineTo(-r, -r * 0.3); g.lineTo(-r, r * 0.3); g.lineTo(-r * 0.2, r * 0.3); g.lineTo(-r * 0.2, r * 0.8); g.closePath(); }
    else if (kind === 'bomb') { g.arc(0, 0, r * 0.8, 0, Math.PI * 2); g.rect(-r * 0.15, -r * 1.2, r * 0.3, r * 0.45); }
    fill ? g.fill() : g.stroke();
    g.restore();
  }
  const SHAPES = ['circle', 'square', 'triangle', 'diamond', 'cross', 'star'];
  const SHAPE_AR = { circle: 'الدائرة', square: 'المربع', triangle: 'المثلث', diamond: 'المعيّن', cross: 'الصليب', star: 'النجمة' };
  function frame(c) { g.strokeStyle = c.both; g.lineWidth = 3; g.strokeRect(8, 8, W - 16, H - 16); }
  function text(t, x, y, color, size = 22) { g.fillStyle = color; g.font = `bold ${size}px Tahoma`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t, x, y); }
  function hint(t, c) { text(t, W / 2, 30, c.both, 16); }

  /* ---------------- response bookkeeping ---------------- */
  const hit = (s, rtMs, pts = 1) => { s.attempts++; s.hits++; s.score += pts; if (rtMs) s.rts.push(rtMs); };
  const miss = (s, penalty = 0) => { s.attempts++; s.score = Math.max(0, s.score - penalty); };
  const now = () => performance.now();

  /* =====================================================================
   *  1) CATCH family
   * =================================================================== */
  function catchGame(P, v) {
    const SEQ = ['circle', 'square', 'triangle'];
    const st = { bx: W / 2, items: [], spawn: 0, t: 0, seq: 0, target: pick(SHAPES.slice(0, 4)), wind: 1, windT: 0 };
    const bw = 75 * P.size + 20;
    function spawn() {
      const it = { x: rnd(50, W - 50), y: -20, vy: rnd(110, 150) * P.speed, vx: 0, kind: 'circle', eye: 'amb', good: true, ph: rnd(0, 6) };
      if (v === 'bombs') { if (Math.random() < 0.3) { it.kind = 'bomb'; it.eye = 'fel'; it.good = false; } else it.kind = 'star'; }
      if (v === 'shape') { it.kind = Math.random() < 0.45 ? st.target : pick(SHAPES.slice(0, 4).filter((k) => k !== st.target)); it.good = it.kind === st.target; }
      if (v === 'sequence') { it.kind = Math.random() < 0.5 ? SEQ[st.seq % 3] : pick(SEQ); }
      if (v === 'wind') it.vx = st.wind * rnd(50, 90) * P.speed;
      st.items.push(it);
    }
    return {
      update(dt, s) {
        st.t += dt;
        const x = steerX(dt);
        st.bx = clamp(v === 'mirror' ? W - x : x, bw, W - bw);
        if (v === 'wind' && (st.windT -= dt) <= 0) { st.wind = -st.wind; st.windT = rnd(5, 9); }
        if (v === 'shape' && Math.floor(st.t / 20) !== st.tShape) { st.tShape = Math.floor(st.t / 20); st.target = pick(SHAPES.slice(0, 4)); }
        if ((st.spawn -= dt) <= 0 && st.items.length < P.density + 1) { spawn(); st.spawn = 1.3 / P.speed; }
        for (const it of st.items) {
          it.y += it.vy * dt; it.x += it.vx * dt;
          if (v === 'zigzag') it.x += Math.sin(st.t * 3 * P.speed + it.ph) * 140 * dt * P.speed;
          if (it.x < 20 || it.x > W - 20) { it.vx = -it.vx; it.x = clamp(it.x, 20, W - 20); }
        }
        st.items = st.items.filter((it) => {
          const good = v === 'sequence' ? it.kind === SEQ[st.seq % 3] : it.good;
          if (it.y > H - 52 && it.y < H - 22 && Math.abs(it.x - st.bx) < bw) {
            if (good) { hit(s); if (v === 'sequence') st.seq++; } else miss(s, 1);
            return false;
          }
          if (it.y > H + 25) { if (good) miss(s); else s.attempts++, s.hits++; return false; } // letting a wrong item go = correct
          return true;
        });
      },
      draw(c) {
        frame(c);
        for (const it of st.items) shape(it.kind, it.x, it.y, 18 * P.size + 4, c[it.eye]);
        g.fillStyle = c.both; g.fillRect(st.bx - bw, H - 40, bw * 2, 16);
        if (v === 'shape') { hint('التقط فقط:', c); shape(st.target, W / 2 + 70, 30, 12, c.both); }
        else if (v === 'sequence') { hint('التقط التالي بالترتيب:', c); shape(SEQ[st.seq % 3], W / 2 + 110, 30, 12, c.both); }
        else if (v === 'bombs') hint('التقط النجوم وتجنّب القنابل', c);
        else if (v === 'mirror') hint('السلة تتحرك عكس يدك', c);
        else if (v === 'wind') hint(st.wind > 0 ? 'الريح نحو اليمين ⟶' : '⟵ الريح نحو اليسار', c);
      },
    };
  }

  /* =====================================================================
   *  2) TARGETS family
   * =================================================================== */
  function targetsGame(P, v) {
    const st = { items: [], spawn: 0, next: 1, target: pick(SHAPES.slice(0, 4)), t: 0 };
    const R = 30 * P.size + 8;
    function spawnOne(extra = {}) {
      const life = (v === 'shrink' ? 2.2 : 3) / P.speed;
      const it = { x: rnd(60, W - 60), y: rnd(80, H - 60), life, max: life, born: now(), vx: 0, vy: 0, kind: 'circle', eye: 'amb', good: true, ...extra };
      if (v === 'drift') { it.vx = rnd(-60, 60) * P.speed; it.vy = rnd(-40, 40) * P.speed; }
      if (v === 'select') { it.kind = Math.random() < 0.45 ? st.target : pick(SHAPES.slice(0, 4).filter((k) => k !== st.target)); it.good = it.kind === st.target; it.eye = it.good ? 'amb' : pick(['amb', 'fel']); }
      if (v === 'real') { it.good = Math.random() < 0.55; it.eye = it.good ? 'amb' : 'fel'; }
      st.items.push(it);
    }
    function batch() { st.items = []; st.next = 1; const n = 2 + P.density; for (let i = 1; i <= n; i++) spawnOne({ num: i, life: 99, max: 99 }); }
    if (v === 'order') batch();
    return {
      update(dt, s) {
        st.t += dt;
        if (v !== 'order' && (st.spawn -= dt) <= 0 && st.items.length < P.density + 1) { spawnOne(); st.spawn = 0.9 / P.speed; }
        for (const it of st.items) {
          it.life -= dt; it.x += it.vx * dt; it.y += it.vy * dt;
          if (it.x < 40 || it.x > W - 40) it.vx = -it.vx;
          if (it.y < 60 || it.y > H - 40) it.vy = -it.vy;
        }
        for (const k of input.clicks) {
          const i = st.items.findIndex((it) => dist(k.x, k.y, it.x, it.y) < R + 6 && (v !== 'blink' || it.vis !== false));
          if (i < 0) { miss(s); continue; }
          const it = st.items[i];
          if (v === 'order') {
            if (it.num === st.next) { hit(s, now() - it.born); st.items.splice(i, 1); st.next++; if (!st.items.length) batch(); }
            else miss(s);
          } else if (it.good) { hit(s, now() - it.born); st.items.splice(i, 1); } else { miss(s, 1); st.items.splice(i, 1); }
        }
        st.items = st.items.filter((it) => { if (it.life > 0) return true; if (it.good) miss(s); return false; });
      },
      draw(c) {
        frame(c);
        g.strokeStyle = c.fel; g.lineWidth = 1; for (let x = 120; x < W; x += 120) { g.beginPath(); g.moveTo(x, 20); g.lineTo(x, H - 20); g.stroke(); }
        for (const it of st.items) {
          if (v === 'blink') { it.vis = Math.floor((now() - it.born) / 450) % 2 === 0; if (!it.vis) continue; }
          let r = R;
          if (v === 'shrink' || v === 'basic') r = R * (v === 'shrink' ? Math.max(0.15, it.life / it.max) : 0.6 + 0.4 * it.life / it.max);
          shape(it.kind, it.x, it.y, r, c[it.eye]);
          if (it.num) text(String(it.num), it.x, it.y, '#000', Math.max(14, r));
        }
        g.strokeStyle = c.both; g.lineWidth = 2; g.beginPath(); g.arc(input.x, input.y, 8, 0, 7); g.stroke();
        if (v === 'select') { hint('انقر فقط:', c); shape(st.target, W / 2 + 60, 30, 12, c.both); }
        else if (v === 'order') hint(`انقر الرقم ${st.next}`, c);
        else if (v === 'real') hint('انقر الأهداف بلون العين الكسولة فقط', c);
      },
    };
  }

  /* =====================================================================
   *  3) PONG family
   * =================================================================== */
  function pongGame(P, v) {
    const base = 190 * P.speed;
    const st = { pw: 95 * P.size + 30, balls: [], bricks: [], walls: [] };
    const newBall = () => ({ x: rnd(200, W - 200), y: v === 'double' ? H / 2 : 120, vx: rnd(-1, 1) * base * 0.8, vy: base * (v === 'double' && Math.random() < 0.5 ? -1 : 1) });
    st.balls.push(newBall());
    if (v === 'twoballs') st.balls.push(newBall());
    function buildBricks() { st.bricks = []; for (let r = 0; r < 2 + Math.min(2, P.density); r++) for (let i = 0; i < 10; i++) st.bricks.push({ x: 60 + i * 84, y: 50 + r * 32, w: 76, h: 22 }); }
    if (v === 'bricks') buildBricks();
    if (v === 'walls') st.walls = [{ x: W / 2 - 230, y: 240, w: 150, h: 18 }, { x: W / 2 + 80, y: 300, w: 150, h: 18 }];
    const R = 13 * P.size + 4;
    function rectBounce(b, r) {
      if (b.x > r.x - R && b.x < r.x + r.w + R && b.y > r.y - R && b.y < r.y + r.h + R) {
        const fromSide = b.x < r.x || b.x > r.x + r.w; if (fromSide) b.vx = -b.vx; else b.vy = -b.vy;
        b.x += b.vx * 0.02; b.y += b.vy * 0.02; return true;
      }
      return false;
    }
    return {
      update(dt, s) {
        const px = steerX(dt, 650);
        for (const b of st.balls) {
          b.x += b.vx * dt; b.y += b.vy * dt;
          if (b.x < 20 + R || b.x > W - 20 - R) { b.vx = -b.vx; b.x = clamp(b.x, 20 + R, W - 20 - R); }
          if (v !== 'double' && b.y < 20 + R) b.vy = Math.abs(b.vy);
          for (const w of st.walls) rectBounce(b, w);
          if (v === 'bricks') { const i = st.bricks.findIndex((br) => rectBounce(b, br)); if (i >= 0) { st.bricks.splice(i, 1); s.score++; if (!st.bricks.length) buildBricks(); } }
          // bottom paddle
          if (b.vy > 0 && b.y > H - 50 - R && b.y < H - 30) {
            if (Math.abs(b.x - px) < st.pw) {
              b.vy = -Math.abs(b.vy); b.vx += (b.x - px) * 3; hit(s);
              if (v === 'accel') { b.vx *= 1.1; b.vy *= 1.1; }
              if (v === 'shrink') st.pw = Math.max(28, st.pw * 0.9);
            }
          }
          // top paddle
          if (v === 'double' && b.vy < 0 && b.y < 50 + R && b.y > 30) {
            if (Math.abs(b.x - px) < st.pw) { b.vy = Math.abs(b.vy); b.vx += (b.x - px) * 3; hit(s); }
          }
          if (b.y > H + 20 || (v === 'double' && b.y < -20)) { miss(s); Object.assign(b, newBall()); if (v === 'shrink') st.pw = 95 * P.size + 30; }
          b.vx = clamp(b.vx, -base * 2.5, base * 2.5);
        }
      },
      draw(c) {
        frame(c);
        g.setLineDash([12, 12]); g.strokeStyle = c.fel; g.beginPath(); g.moveTo(20, H / 2); g.lineTo(W - 20, H / 2); g.stroke(); g.setLineDash([]);
        for (const br of st.bricks) { g.fillStyle = c.amb; g.fillRect(br.x, br.y, br.w, br.h); }
        for (const w of st.walls) { g.fillStyle = c.fel; g.fillRect(w.x, w.y, w.w, w.h); }
        for (const b of st.balls) shape('circle', b.x, b.y, R, c.amb);
        g.fillStyle = c.both; g.fillRect(input.x - st.pw, H - 46, st.pw * 2, 14);
        if (v === 'double') g.fillRect(input.x - st.pw, 32, st.pw * 2, 14);
      },
    };
  }

  /* =====================================================================
   *  4) MATCH family
   * =================================================================== */
  function matchGame(P, v) {
    const st = {};
    const n = Math.min(6, 3 + Math.floor(P.density / 2));
    const R = 40 * P.size + 10;
    function round() {
      st.fb = 0; st.t0 = now(); st.hideAt = v === 'memory' ? now() + 1800 / P.speed : Infinity;
      const xs = (i) => (W / (n + 1)) * (i + 1);
      const y = H - 140;
      if (v === 'basic') {
        const pool = [...SHAPES].sort(() => Math.random() - 0.5).slice(0, n);
        st.target = { kind: pick(pool), r: R }; st.opts = pool.map((k, i) => ({ kind: k, r: R, x: xs(i), y, ok: k === st.target.kind }));
      } else if (v === 'size' || v === 'combo') {
        const sizes = [0.5, 0.7, 0.9, 1.1, 1.3, 1.5].sort(() => Math.random() - 0.5).slice(0, n);
        const kind = pick(SHAPES), ts = pick(sizes);
        st.target = { kind, r: R * ts };
        st.opts = sizes.map((sz, i) => {
          const k = v === 'combo' && i % 2 && sz !== ts ? pick(SHAPES.filter((x) => x !== kind)) : kind;
          return { kind: k, r: R * sz, x: xs(i), y, ok: sz === ts && k === kind };
        });
        if (v === 'combo') { // one decoy with same size but other shape
          const d = st.opts.find((o) => !o.ok); if (d) { d.r = R * ts; d.kind = pick(SHAPES.filter((x) => x !== kind)); }
        }
      } else if (v === 'rotate') {
        const rots = [0, 1, 2, 3, 4, 5, 6, 7].sort(() => Math.random() - 0.5).slice(0, n);
        const tr = pick(rots);
        st.target = { kind: 'arrow', r: R, rot: tr * Math.PI / 4 };
        st.opts = rots.map((rr, i) => ({ kind: 'arrow', r: R * 0.8, rot: rr * Math.PI / 4, x: xs(i), y, ok: rr === tr }));
      } else if (v === 'odd') {
        const a = pick(SHAPES), b = pick(SHAPES.filter((x) => x !== a)), oddI = rint(0, n - 1);
        st.target = null; st.opts = Array.from({ length: n }, (_, i) => ({ kind: i === oddI ? b : a, r: R, x: xs(i), y: H / 2, ok: i === oddI }));
      } else if (v === 'memory') {
        const pool = [...SHAPES].sort(() => Math.random() - 0.5).slice(0, n);
        st.target = { kind: pick(pool), r: R }; st.opts = pool.map((k, i) => ({ kind: k, r: R, x: xs(i), y, ok: k === st.target.kind }));
      } else if (v === 'countm') {
        const counts = [1, 2, 3, 4, 5, 6, 7].sort(() => Math.random() - 0.5).slice(0, n);
        const tc = pick(counts);
        st.target = { count: tc }; st.opts = counts.map((cnt, i) => ({ count: cnt, x: xs(i), y, ok: cnt === tc }));
      }
    }
    function drawGroup(cnt, x, y, color, r) { for (let i = 0; i < cnt; i++) shape('circle', x - 30 + (i % 3) * 30, y - 25 + Math.floor(i / 3) * 26, r, color); }
    round();
    return {
      update(dt, s) {
        st.fb = Math.max(0, st.fb - dt);
        if (v === 'memory' && now() < st.hideAt) { input.clicks.length = 0; return; } // options appear after the shape hides
        for (const k of input.clicks) {
          const o = st.opts.find((o) => Math.abs(k.x - o.x) < 62 && Math.abs(k.y - o.y) < 62);
          if (!o) continue;
          if (o.ok) { hit(s, now() - st.t0); round(); } else { miss(s); st.fb = 0.6; round(); }
        }
      },
      draw(c) {
        frame(c);
        const prompts = { basic: 'اختر الشكل المطابق', size: 'اختر نفس الحجم', rotate: 'اختر نفس الاتجاه', odd: 'جد الشكل المختلف', memory: 'احفظ الشكل', countm: 'اختر نفس العدد', combo: 'طابق الشكل والحجم' };
        hint(v === 'memory' && now() >= st.hideAt ? 'أين كان الشكل؟' : prompts[v], c);
        if (st.target && !(v === 'memory' && now() >= st.hideAt)) {
          if (v === 'countm') drawGroup(st.target.count, W / 2, 180, c.amb, 9);
          else shape(st.target.kind, W / 2, 180, st.target.r, c.amb, true, st.target.rot || 0);
        }
        if (v === 'memory' && now() < st.hideAt) return;
        for (const o of st.opts) {
          g.strokeStyle = c.both; g.lineWidth = 2; g.strokeRect(o.x - 60, o.y - 60, 120, 120);
          const col = v === 'odd' ? c.amb : c.fel;
          if (v === 'countm') drawGroup(o.count, o.x, o.y, col, 8);
          else shape(o.kind, o.x, o.y, Math.min(55, o.r), col, true, o.rot || 0);
        }
        if (st.fb) text('حاول في السؤال التالي', W / 2, H - 30, c.both, 16);
      },
    };
  }

  /* =====================================================================
   *  5) VERNIER family (fine alignment; submit with button / Space)
   * =================================================================== */
  function vernierGame(P, v) {
    const tol = Math.max(3, 9 * P.size);
    const mode = { vertical: 'x', horizontal: 'y', center: 'xy', cross: 'xy', bisect: 'x', circle: 'xy', moving: 'x' }[v];
    const st = { msg: '', t: 0 };
    function round() {
      st.tx = rnd(260, W - 260); st.ty = rnd(170, H - 220);
      if (v === 'bisect') { const half = rnd(80, 200); st.a = st.tx - half; st.b = st.tx + half; }
      st.ux = st.tx + (mode.includes('x') ? rnd(70, 180) * (Math.random() < 0.5 ? -1 : 1) : 0);
      st.uy = st.ty + (mode.includes('y') ? rnd(60, 140) * (Math.random() < 0.5 ? -1 : 1) : 0);
      st.t0 = now();
    }
    round();
    const BTN = { x: W / 2 - 110, y: H - 70, w: 220, h: 48 };
    const inBtn = (p) => p.x > BTN.x && p.x < BTN.x + BTN.w && p.y > BTN.y && p.y < BTN.y + BTN.h;
    function submit(s) {
      const err = Math.hypot(mode.includes('x') ? st.ux - st.tx : 0, mode.includes('y') ? st.uy - st.ty : 0);
      if (err <= tol) { hit(s, now() - st.t0); st.msg = `ممتاز! الخطأ ${err.toFixed(1)} بكسل`; round(); }
      else { miss(s); st.msg = `الخطأ ${Math.round(err)} بكسل، حاول أدق`; round(); }
    }
    return {
      update(dt, s) {
        st.t += dt;
        if (v === 'moving') st.tx += Math.sin(st.t * 0.8 * P.speed) * 35 * dt * P.speed;
        const step = 70 * dt;
        if (mode.includes('x')) st.ux += keyAxis() * step;
        if (mode.includes('y')) st.uy += keyAxisY() * step;
        if (input.down && !inBtn(input)) { if (mode.includes('x')) st.ux = input.x; if (mode.includes('y')) st.uy = input.y; }
        for (const k of input.clicks) if (inBtn(k)) submit(s);
        if (pressed(' ') || pressed('Enter')) submit(s);
      },
      draw(c) {
        frame(c);
        const w = Math.max(3, 7 * P.size);
        g.fillStyle = c.amb; g.strokeStyle = c.amb; g.lineWidth = w;
        if (v === 'vertical' || v === 'moving') { g.fillRect(st.tx - w / 2, 70, w, 180); g.fillStyle = c.fel; g.fillRect(st.ux - w / 2, 270, w, 180); }
        else if (v === 'horizontal') { g.fillRect(150, st.ty - w / 2, 300, w); g.fillStyle = c.fel; g.fillRect(480, st.uy - w / 2, 300, w); }
        else if (v === 'center') { g.beginPath(); g.arc(st.tx, st.ty, 60 * P.size + 20, 0, 7); g.stroke(); shape('circle', st.ux, st.uy, Math.max(3, 5 * P.size), c.fel); }
        else if (v === 'cross') { g.fillRect(40, st.ty - w / 2, W - 80, w); g.fillRect(st.tx - w / 2, 50, w, H - 160); g.fillStyle = c.fel; g.fillRect(st.ux - 14, st.uy - 2, 28, 4); g.fillRect(st.ux - 2, st.uy - 14, 4, 28); }
        else if (v === 'bisect') { g.fillRect(st.a - w / 2, 120, w, 300); g.fillRect(st.b - w / 2, 120, w, 300); g.fillStyle = c.fel; g.fillRect(st.ux - w / 2, 160, w, 220); }
        else if (v === 'circle') { const r = 80 * P.size + 30; g.beginPath(); g.arc(st.tx, st.ty, r, Math.PI, 2 * Math.PI); g.stroke(); g.strokeStyle = c.fel; g.beginPath(); g.arc(st.ux, st.uy, r, 0, Math.PI); g.stroke(); }
        g.fillStyle = c.both; g.fillRect(BTN.x, BTN.y, BTN.w, BTN.h);
        text('تأكيد (Space)', W / 2, BTN.y + BTN.h / 2, '#000', 18);
        hint(st.msg || 'اسحب أو استخدم الأسهم ثم اضغط تأكيد', c);
      },
    };
  }

  /* =====================================================================
   *  6) TRACKING family (sampled every 0.5 s: on target = hit)
   * =================================================================== */
  function trackingGame(P, v) {
    const R = 32 * P.size + 10;
    const st = { t: rnd(0, 10), tick: 0, x: W / 2, y: H / 2, vx: 120, vy: 80, chg: 0, active: 0, others: [] };
    if (v === 'switch') st.others = [{ x: 300, y: 300, vx: 100, vy: -70 }];
    if (v === 'distract') st.others = Array.from({ length: 2 + P.density }, () => ({ x: rnd(100, W - 100), y: rnd(100, H - 100), vx: rnd(-120, 120), vy: rnd(-120, 120) }));
    const bounce = (o) => { if (o.x < 40 || o.x > W - 40) o.vx = -o.vx; if (o.y < 50 || o.y > H - 40) o.vy = -o.vy; o.x = clamp(o.x, 40, W - 40); o.y = clamp(o.y, 50, H - 40); };
    return {
      update(dt, s) {
        st.t += dt;
        const sp = P.speed;
        if (v === 'basic' || v === 'hidden') {
          st.x = W / 2 + Math.sin(st.t * 0.65 * sp) * (W / 2 - 90) * Math.cos(st.t * 0.19 * sp);
          st.y = H / 2 + Math.sin(st.t * 0.95 * sp + 1) * (H / 2 - 80);
        } else if (v === 'orbit') {
          const a = st.t * (0.6 + 0.5 * Math.sin(st.t * 0.3)) * sp; st.x = W / 2 + Math.cos(a) * 300; st.y = H / 2 + Math.sin(a) * 190;
        } else {
          if ((st.chg -= dt) <= 0) {
            const ang = v === 'zigzag' ? (Math.atan2(st.vy, st.vx) + (Math.random() < 0.5 ? 1 : -1) * rnd(1, 1.6)) : rnd(0, 6.28);
            const spd = 150 * sp; st.vx = Math.cos(ang) * spd; st.vy = Math.sin(ang) * spd; st.chg = v === 'zigzag' ? 0.8 / sp : rnd(0.5, 1.1);
          }
          st.x += st.vx * dt; st.y += st.vy * dt; const o = { x: st.x, y: st.y, vx: st.vx, vy: st.vy }; bounce(o); Object.assign(st, o);
        }
        for (const o of st.others) { o.x += o.vx * dt * sp; o.y += o.vy * dt * sp; bounce(o); }
        if (v === 'switch' && Math.floor(st.t / (3 / sp)) % 2 !== st.active) { // swap target and the other dot
          st.active = Math.floor(st.t / (3 / sp)) % 2; const o = st.others[0];[st.x, o.x] = [o.x, st.x];[st.y, o.y] = [o.y, st.y];
        }
        steerX(dt, 400); if (keyAxisY()) input.y = clamp(input.y + keyAxisY() * 400 * dt, 0, H);
        st.on = dist(input.x, input.y, st.x, st.y) < R;
        if ((st.tick += dt) >= 0.5) { st.tick -= 0.5; st.on ? hit(s) : miss(s); }
      },
      draw(c) {
        frame(c);
        for (const o of st.others) shape(v === 'butterfly' ? 'diamond' : 'circle', o.x, o.y, 18 * P.size + 4, c.fel);
        const hidden = v === 'hidden' && (st.t % 3) > 2.2;
        if (!hidden) shape(v === 'butterfly' ? 'diamond' : 'circle', st.x, st.y, 18 * P.size + 4, c.amb);
        g.strokeStyle = st.on ? c.both : c.fel; g.lineWidth = 4; g.beginPath(); g.arc(input.x, input.y, R, 0, 7); g.stroke();
        if (v === 'switch' || v === 'distract') hint('تابع النقطة بلون العين الكسولة', c);
        if (v === 'hidden') hint('استمر بالتتبع حتى لو اختفى الهدف', c);
      },
    };
  }

  /* =====================================================================
   *  7) LETTERS family (direction: 0 right, 1 down, 2 left, 3 up)
   * =================================================================== */
  function lettersGame(P, v) {
    const st = { scale: 1.2, msg: '' };
    function round() {
      st.dir = rint(0, 3); st.t0 = now(); st.pos = { x: rnd(300, W - 300), y: rnd(170, H - 230) };
      st.vx = v === 'moving' ? rnd(-90, 90) * P.speed : 0; st.vy = v === 'moving' ? rnd(-50, 50) * P.speed : 0;
    }
    round();
    const btns = () => { const cx = W / 2, cy = H - 60; return [{ d: 2, x: cx - 160, y: cy, a: '←' }, { d: 3, x: cx - 55, y: cy, a: '↑' }, { d: 1, x: cx + 55, y: cy, a: '↓' }, { d: 0, x: cx + 160, y: cy, a: '→' }]; };
    function answer(d, s) {
      if (d === st.dir) { hit(s, now() - st.t0); st.msg = '✓'; if (v === 'stair') st.scale = Math.max(0.22, st.scale * 0.85); }
      else { miss(s); st.msg = 'خطأ'; if (v === 'stair') st.scale = Math.min(1.6, st.scale * 1.25); }
      round();
    }
    function drawE(sz, color) { const u = sz / 5; g.fillStyle = color; g.fillRect(-sz / 2, -sz / 2, u, sz); for (let i = 0; i < 3; i++) g.fillRect(-sz / 2, -sz / 2 + i * 2 * u, sz, u); }
    return {
      update(dt, s) {
        st.pos.x += st.vx * dt; st.pos.y += st.vy * dt;
        if (st.pos.x < 120 || st.pos.x > W - 120) st.vx = -st.vx; if (st.pos.y < 110 || st.pos.y > H - 200) st.vy = -st.vy;
        const map = { ArrowRight: 0, ArrowDown: 1, ArrowLeft: 2, ArrowUp: 3 };
        for (const k in map) if (pressed(k)) answer(map[k], s);
        for (const k of input.clicks) for (const b of btns()) if (dist(k.x, k.y, b.x, b.y) < 34) answer(b.d, s);
      },
      draw(c) {
        frame(c);
        const sz = (v === 'stair' ? st.scale : 1) * 70 * P.size;
        const visible = !(v === 'flash' && now() - st.t0 > 600 / P.speed);
        if (visible) {
          g.save(); g.translate(st.pos.x, st.pos.y); g.rotate(st.dir * Math.PI / 2);
          if (v === 'c') { g.strokeStyle = c.amb; g.lineWidth = sz / 5; g.beginPath(); g.arc(0, 0, sz / 2 - sz / 10, 0.35, Math.PI * 2 - 0.35); g.stroke(); }
          else if (v === 'arrow') shape('arrow', 0, 0, sz / 2, c.amb);
          else drawE(sz, c.amb);
          g.restore();
        }
        if (v === 'crowd') { g.fillStyle = c.fel; const d = sz * 0.95; for (const [dx, dy, w, h] of [[-d, 0, sz / 5, sz], [d, 0, sz / 5, sz], [0, -d, sz, sz / 5], [0, d, sz, sz / 5]]) g.fillRect(st.pos.x + dx - w / 2, st.pos.y + dy - h / 2, w, h); }
        else { g.strokeStyle = c.fel; g.lineWidth = 2; g.strokeRect(st.pos.x - sz * 1.2, st.pos.y - sz * 1.2, sz * 2.4, sz * 2.4); }
        for (const b of btns()) { g.strokeStyle = c.both; g.lineWidth = 2; g.beginPath(); g.arc(b.x, b.y, 30, 0, 7); g.stroke(); text(b.a, b.x, b.y, c.both, 26); }
        hint(v === 'c' ? 'إلى أين تتجه فتحة الحلقة؟' : v === 'arrow' ? 'إلى أين يشير السهم؟' : 'إلى أين تتجه أذرع الحرف E؟', c);
        if (st.msg) text(st.msg, W / 2, H - 120, c.both, 18);
      },
    };
  }

  /* =====================================================================
   *  8) DODGE family
   * =================================================================== */
  function dodgeGame(P, v) {
    const st = { x: W / 2, obs: [], spawn: 0, hitT: 0, t: 0 };
    function spawn() {
      const sp = rnd(160, 220) * P.speed * (v === 'turbo' ? 1 + st.t / 60 : 1);
      if (v === 'gaps') { const gap = 170 * P.size + 70, gx = rnd(60, W - 60 - gap); st.obs.push({ wall: true, gx, gap, y: -30, v: sp * 0.8, eye: pick(['amb', 'fel']) }); return; }
      const n = v === 'rain' ? P.density * 2 : Math.ceil(P.density / 2);
      for (let i = 0; i < n; i++) {
        const o = { x: rnd(40, W - 40), y: -30 - rnd(0, 60), w: (v === 'rain' ? rnd(14, 26) : rnd(40, 90)) * P.size + 16, v: sp, vx: v === 'side' ? rnd(-140, 140) * P.speed : 0, eye: pick(['amb', 'fel']), good: false };
        if (v === 'colors') o.good = o.eye === 'amb';
        st.obs.push(o);
      }
      if (v === 'coins' && Math.random() < 0.7) st.obs.push({ x: rnd(40, W - 40), y: -30, w: 30, v: sp, vx: 0, eye: 'amb', good: true, coin: true });
    }
    return {
      update(dt, s) {
        st.t += dt;
        steerX(dt, 560); st.x += (input.x - st.x) * Math.min(1, dt * 12); st.hitT = Math.max(0, st.hitT - dt);
        const every = (v === 'gaps' ? 1.6 : v === 'rain' ? 0.6 : 0.9) / P.speed / (v === 'turbo' ? 1 + st.t / 90 : 1);
        if ((st.spawn -= dt) <= 0) { spawn(); st.spawn = every; }
        for (const o of st.obs) { o.y += o.v * dt; if (o.vx) { o.x += o.vx * dt; if (o.x < 30 || o.x > W - 30) o.vx = -o.vx; } }
        st.obs = st.obs.filter((o) => {
          const inRow = o.y > H - 75 && o.y < H - 30;
          if (o.wall) {
            if (inRow && !o.done) { o.done = true; (st.x > o.gx + 20 && st.x < o.gx + o.gap - 20) ? hit(s) : (miss(s, 2), st.hitT = 0.5); }
            return o.y < H + 30;
          }
          if (inRow && Math.abs(o.x - st.x) < o.w / 2 + 20) { if (o.good) hit(s, 0, 2); else { miss(s, 2); st.hitT = 0.5; } return false; }
          if (o.y > H + 30) { if (o.good) miss(s); else hit(s); return false; }
          return true;
        });
      },
      draw(c) {
        frame(c);
        for (const o of st.obs) {
          if (o.wall) { g.fillStyle = c[o.eye]; g.fillRect(16, o.y - 12, o.gx - 16, 24); g.fillRect(o.gx + o.gap, o.y - 12, W - 16 - o.gx - o.gap, 24); }
          else if (o.coin) shape('circle', o.x, o.y, 14, c.amb);
          else if (v === 'colors') shape(o.good ? 'star' : 'square', o.x, o.y, o.w / 2, c[o.eye]);
          else { g.fillStyle = c[o.eye]; g.fillRect(o.x - o.w / 2, o.y - 12, o.w, 24); }
        }
        g.fillStyle = st.hitT ? '#555' : c.both; g.beginPath(); g.moveTo(st.x, H - 80); g.lineTo(st.x + 24, H - 34); g.lineTo(st.x - 24, H - 34); g.closePath(); g.fill();
        if (v === 'coins') hint('اجمع العملات وتفادَ العوائق', c);
        if (v === 'colors') hint('اجمع النجوم وتفادَ المربعات', c);
        if (v === 'gaps') hint('مرّ من الفتحات', c);
        if (v === 'turbo') hint(`السرعة × ${(1 + st.t / 60).toFixed(1)}`, c);
      },
    };
  }

  /* =====================================================================
   *  9) COUNT family (answer 1..9 with the buttons or the keyboard)
   * =================================================================== */
  function countGame(P, v) {
    const st = { msg: '' };
    const R = 18 * P.size + 6;
    function place(n, area) {
      const pts = [];
      for (let i = 0; i < n; i++) { let x, y, tries = 0; do { x = rnd(area.x0, area.x1); y = rnd(area.y0, area.y1); tries++; } while (tries < 60 && pts.some((p) => dist(p.x, p.y, x, y) < R * 2.6)); pts.push({ x, y }); }
      return pts;
    }
    function round() {
      const max = Math.min(9, 4 + P.density);
      st.total = rint(2, max); st.items = []; st.flashI = -1;
      const full = { x0: 110, x1: W - 110, y0: 80, y1: H - 190 };
      if (v === 'select' || v === 'ignore') {
        const tk = v === 'select' ? 'triangle' : 'circle', dk = v === 'select' ? ['circle', 'square'] : ['square'];
        const nd = rint(2, 2 + P.density);
        place(st.total + nd, full).forEach((p, i) => st.items.push({ ...p, kind: i < st.total ? tk : pick(dk), eye: pick(['amb', 'fel']) }));
      } else if (v === 'frame') {
        st.box = { x0: W / 2 - 220, x1: W / 2 + 220, y0: 110, y1: H - 230 };
        place(st.total, { x0: st.box.x0 + 25, x1: st.box.x1 - 25, y0: st.box.y0 + 25, y1: st.box.y1 - 25 }).forEach((p, i) => st.items.push({ ...p, kind: 'circle', eye: i % 2 ? 'fel' : 'amb' }));
        place(rint(2, 2 + P.density), { x0: 60, x1: st.box.x0 - 30, y0: 80, y1: H - 190 }).forEach((p) => st.items.push({ ...p, kind: 'circle', eye: 'amb', out: true }));
      } else {
        place(st.total, full).forEach((p, i) => st.items.push({ ...p, kind: v === 'moving' ? 'star' : 'circle', eye: i % 2 ? 'fel' : 'amb', vx: v === 'moving' ? rnd(-80, 80) * P.speed : 0, vy: v === 'moving' ? rnd(-60, 60) * P.speed : 0 }));
      }
      st.showFor = v === 'quick' ? 0.7 / P.speed : v === 'flashes' ? st.total * 0.6 / P.speed + 0.3 : 3.5 / P.speed + 1;
      st.t = 0; st.t0 = now();
    }
    round();
    const btnX = (n) => W / 2 - 9 * 35 + (n - 1) * 70 + 35;
    function answer(n, s) {
      if (st.t < Math.min(st.showFor, 0.3)) return;
      if (n === st.total) { hit(s, now() - st.t0); st.msg = '✓ صحيح'; } else { miss(s); st.msg = `العدد الصحيح ${st.total}`; }
      round();
    }
    return {
      update(dt, s) {
        st.t += dt;
        for (const it of st.items) if (it.vx) { it.x += it.vx * dt; it.y += it.vy * dt; if (it.x < 60 || it.x > W - 60) it.vx = -it.vx; if (it.y < 60 || it.y > H - 180) it.vy = -it.vy; }
        if (v === 'flashes') st.flashI = Math.floor(st.t / (0.6 / P.speed));
        for (let n = 1; n <= 9; n++) if (pressed(String(n))) answer(n, s);
        for (const k of input.clicks) if (k.y > H - 100) { for (let n = 1; n <= 9; n++) if (Math.abs(k.x - btnX(n)) < 30) answer(n, s); }
      },
      draw(c) {
        frame(c);
        if (st.box) { g.strokeStyle = c.both; g.lineWidth = 3; g.strokeRect(st.box.x0, st.box.y0, st.box.x1 - st.box.x0, st.box.y1 - st.box.y0); }
        if (st.t < st.showFor) {
          if (v === 'flashes') { const it = st.items[st.flashI]; if (it && (st.t % (0.6 / P.speed)) < 0.35 / P.speed) shape('circle', it.x, it.y, R, c[it.eye]); }
          else for (const it of st.items) shape(it.kind, it.x, it.y, R, c[it.eye]);
        } else text('كم العدد؟', W / 2, H / 2 - 60, c.both, 24);
        for (let n = 1; n <= 9; n++) { g.strokeStyle = c.both; g.lineWidth = 2; g.strokeRect(btnX(n) - 28, H - 90, 56, 56); text(String(n), btnX(n), H - 62, c.both, 24); }
        const prompts = { basic: 'احسب كل النقاط', select: 'احسب المثلثات فقط', moving: 'احسب النجوم', flashes: 'احسب عدد الومضات', quick: 'احسب بسرعة', ignore: 'احسب الدوائر فقط', frame: 'احسب النقاط داخل الإطار فقط' };
        hint(st.msg ? `${st.msg} — ${prompts[v]}` : prompts[v], c);
      },
    };
  }

  /* =====================================================================
   *  10) REACTION family
   * =================================================================== */
  function reactionGame(P, v) {
    const limit = Math.max(450, 1500 / P.speed); // ms counted as a good reaction
    const st = { wait: rnd(1, 2.5), stim: null, msg: 'انتظر…', burst: [], spawn: 0 };
    const R = 36 * P.size + 10;
    function show() {
      const p = v === 'periph' ? pick([{ x: rnd(50, 150), y: rnd(60, H - 60) }, { x: rnd(W - 150, W - 50), y: rnd(60, H - 60) }, { x: rnd(60, W - 60), y: rnd(50, 110) }, { x: rnd(60, W - 60), y: rnd(H - 110, H - 50) }])
        : { x: rnd(160, W - 160), y: rnd(120, H - 120) };
      st.stim = { ...p, kind: pick(SHAPES), born: now(), go: true };
      if (v === 'gonogo') { st.stim.go = Math.random() < 0.65; st.stim.kind = st.stim.go ? 'circle' : 'square'; }
      if (v === 'side') { st.stim.side = Math.random() < 0.5 ? 'left' : 'right'; st.stim.x = st.stim.side === 'left' ? rnd(90, W / 2 - 120) : rnd(W / 2 + 120, W - 90); }
      if (v === 'choose') { const other = { x: W - st.stim.x, y: rnd(120, H - 120) }; st.stim.decoy = other; }
    }
    function finishTrial(ok, s, rt, msg) { ok ? hit(s, rt) : miss(s); st.msg = msg; st.stim = null; st.wait = rnd(0.8, 2.2) / Math.sqrt(P.speed); }
    return {
      update(dt, s) {
        if (v === 'burst') {
          if ((st.spawn -= dt) <= 0) { st.burst.push({ x: rnd(80, W - 80), y: rnd(80, H - 80), kind: pick(SHAPES), born: now() }); st.spawn = 0.9 / P.speed; }
          st.burst = st.burst.filter((b) => { if (now() - b.born > 900 / P.speed) { miss(s); return false; } return true; });
          for (const k of input.clicks) {
            const i = st.burst.findIndex((b) => dist(k.x, k.y, b.x, b.y) < R + 8);
            if (i >= 0) { hit(s, now() - st.burst[i].born); st.burst.splice(i, 1); } else miss(s);
          }
          return;
        }
        const press = input.clicks.length > 0 || pressed(' ');
        const arrow = pressed('ArrowLeft') ? 'left' : pressed('ArrowRight') ? 'right' : null;
        if (!st.stim) {
          if (press || arrow) { miss(s); st.msg = 'مبكر جداً! انتظر الشكل'; st.wait = rnd(1, 2); return; }
          if ((st.wait -= dt) <= 0) show();
          return;
        }
        const rt = now() - st.stim.born;
        if (v === 'gonogo' && !st.stim.go) {
          if (press) return finishTrial(false, s, 0, 'لا تضغط عند ظهور المربع');
          if (rt > 1500) return finishTrial(true, s, 0, '✓ أحسنت، لم تضغط');
          return;
        }
        if (rt > 2500) return finishTrial(false, s, 0, 'فاتك الشكل');
        if (v === 'side') {
          let side = arrow;
          if (!side && input.clicks.length) side = input.clicks[0].x < W / 2 ? 'left' : 'right';
          if (side) finishTrial(side === st.stim.side && rt < limit * 1.3, s, rt, side === st.stim.side ? `${Math.round(rt)} ملّي ثانية` : 'الجهة الخطأ');
          return;
        }
        if (v === 'click' || v === 'choose') {
          for (const k of input.clicks) {
            if (dist(k.x, k.y, st.stim.x, st.stim.y) < R + 12) return finishTrial(rt < limit * 1.4, s, rt, `${Math.round(rt)} ملّي ثانية`);
            return finishTrial(false, s, 0, v === 'choose' ? 'اخترت الشكل الخطأ' : 'انقر على الشكل نفسه');
          }
          return;
        }
        if (press) finishTrial(rt < limit, s, rt, rt < limit ? `ممتاز: ${Math.round(rt)} ملّي ثانية` : `بطيء: ${Math.round(rt)} ملّي ثانية`);
      },
      draw(c) {
        frame(c);
        g.strokeStyle = c.fel; g.lineWidth = 3; g.beginPath(); g.moveTo(W / 2 - 18, H / 2); g.lineTo(W / 2 + 18, H / 2); g.moveTo(W / 2, H / 2 - 18); g.lineTo(W / 2, H / 2 + 18); g.stroke();
        if (v === 'side') { g.setLineDash([8, 10]); g.beginPath(); g.moveTo(W / 2, 40); g.lineTo(W / 2, H - 40); g.stroke(); g.setLineDash([]); }
        for (const b of st.burst) shape(b.kind, b.x, b.y, R, c.amb);
        if (st.stim) {
          shape(st.stim.kind, st.stim.x, st.stim.y, R, c.amb);
          if (st.stim.decoy) shape(st.stim.kind, st.stim.decoy.x, st.stim.decoy.y, R, c.fel);
        }
        const prompts = { basic: 'اضغط (نقر أو Space) فور ظهور الشكل', click: 'انقر على الشكل', gonogo: 'اضغط للدائرة فقط — لا تضغط للمربع', side: 'اضغط السهم أو انقر الجهة التي ظهر فيها', choose: 'انقر الشكل بلون العين الكسولة', periph: 'ثبّت نظرك على الصليب واضغط عند ظهور هدف', burst: 'انقر كل شكل قبل أن يختفي' };
        hint(prompts[v], c);
        if (st.msg && v !== 'burst') text(st.msg, W / 2, H - 34, c.both, 18);
      },
    };
  }

  const ENGINES = { catch: catchGame, targets: targetsGame, pong: pongGame, match: matchGame, vernier: vernierGame, tracking: trackingGame, letters: lettersGame, dodge: dodgeGame, count: countGame, reaction: reactionGame };

  /* =====================================================================
   *  Runner
   * =================================================================== */
  function colours(cal, eye) {
    const e = eyeColors(cal, eye);
    return { amb: e.ambColor, fel: e.felColor, both: '#c8c8c8' };
  }
  const rate = (s) => (s.attempts ? Math.round((s.hits / s.attempts) * 100) : null);
  const avgRt = (s) => (s.rts.length ? Math.round(s.rts.reduce((a, b) => a + b, 0) / s.rts.length) : null);

  function start(opts) {
    const make = opts.ex && ENGINES[opts.ex.type];
    if (!make) { toast('هذا التمرين غير متاح', 'err'); return; }
    run = { ...opts, impl: make({ ...opts.ex.params, size: opts.ex.params.size * Math.min(2, Math.max(0.5, opts.sizeScale || 1)) }, opts.ex.v), colors: colours(opts.cal, opts.amblyopicEye), left: opts.seconds, played: 0,
      score: { score: 0, attempts: 0, hits: 0, rts: [] }, paused: false, over: false, startedAt: new Date().toISOString(), last: performance.now() };
    input.clicks = []; input.keys = {}; input.down = false;
    $('#gTitle').textContent = opts.ex.name;
    $('#gLevel').textContent = `المستوى ${lvLetter(opts.ex.level)} — ${levelName(opts.ex.level)}`;
    $('#gDemo').classList.toggle('hidden', !opts.demo);
    $('#gPause').textContent = 'إيقاف مؤقت';
    const stop = $('#gStop'); clearTimeout(+stop.dataset.timer); delete stop.dataset.armed; stop.textContent = 'إنهاء التمرين';
    $('#gameOver').classList.add('hidden');
    $('#gameWrap').classList.remove('hidden');
    requestAnimationFrame(loop);
  }

  function loop(t) {
    if (!run || run.over) return;
    const dt = Math.min(0.05, (t - run.last) / 1000); run.last = t;
    if (!run.paused) {
      run.left -= dt; run.played += dt;
      run.impl.update(dt, run.score);
      input.clicks = [];
      if (run.left <= 0) { run.left = 0; finish(true); }
    }
    if (!run) return;
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    run.impl.draw(run.colors);
    if (run.paused) { g.fillStyle = '#000a'; g.fillRect(0, 0, W, H); text('متوقف مؤقتاً', W / 2, H / 2, '#ddd', 32); }
    $('#gTime').textContent = fmtMin(Math.ceil(run.left));
    $('#gScore').textContent = run.score.score;
    const r = rate(run.score);
    $('#gRate').textContent = r === null ? '—' : r + '%';
    if (!run.over) requestAnimationFrame(loop);
  }

  function togglePause() {
    if (!run || run.over) return;
    run.paused = !run.paused; run.last = performance.now();
    $('#gPause').textContent = run.paused ? 'استئناف' : 'إيقاف مؤقت';
  }

  function finish(complete) {
    if (!run || run.over) return;
    run.over = true;
    const r = run, s = r.score, secs = Math.round(r.played), acc = rate(s), rt = avgRt(s);
    const box = $('#gameOverBox');
    $('#gameOver').classList.remove('hidden');
    const head = `<h2>${complete ? 'أحسنت! انتهى التمرين' : 'تم إنهاء التمرين'}</h2>
      <p>المدة: <b>${fmtMin(secs)}</b> · النتيجة: <b>${s.score}</b></p>
      <p>نسبة الاستجابة: <b>${acc === null ? '—' : acc + '%'}</b> (${s.hits} صحيحة من ${s.attempts})${rt ? ` · متوسط زمن الاستجابة <b>${rt}</b> ملّي ثانية` : ''}</p>`;
    if (r.demo) box.innerHTML = head + '<p class="muted small">وضع التجربة: لم تُحفظ الجلسة.</p><button class="btn" id="goClose" type="button">إغلاق</button>';
    else if (secs < 10) box.innerHTML = head + '<p class="muted small">الجلسة أقصر من 10 ثوانٍ فلم تُحفظ.</p><button class="btn" id="goClose" type="button">إغلاق</button>';
    else {
      box.innerHTML = head + '<div id="goMsg"></div><div class="row" style="justify-content:center"><button class="btn hidden" id="goRetry" type="button">إعادة المحاولة</button><button class="btn ghost" id="goClose" type="button">إغلاق</button></div>';
      const save = async () => {
        $('#goRetry').classList.add('hidden');
        showMsg('#goMsg', 'جاري حفظ الجلسة…', 'info');
        try {
          const res = await api('POST', '/api/me/sessions', {
            exercise: r.ex.id, duration_sec: Math.min(secs, r.seconds), score: s.score, attempts: s.attempts, hits: s.hits,
            avg_reaction_ms: rt ? clamp(rt, 50, 10000) : undefined, fellow_contrast: eyeColors(r.cal, r.amblyopicEye).felContrast, started_at: r.startedAt,
          });
          const x = res.session;
          let msg = x.passed ? `تم الحفظ ✓ — اجتزت التمرين (المطلوب ${res.pass_accuracy}%)`
            : x.completed ? `تم الحفظ ✓ — لم تصل لنسبة الاجتياز ${res.pass_accuracy}%، أعد المحاولة` : 'تم حفظ الجلسة ✓ (جزئية)';
          if (res.level_up) msg += ` 🎉 انفتح المستوى ${lvLetter(res.level_up)}!`;
          showMsg('#goMsg', msg, 'ok');
        } catch (e) { showMsg('#goMsg', 'لم تُحفظ الجلسة: ' + errText(e)); if (e.status !== 401) $('#goRetry').classList.remove('hidden'); }
      };
      $('#goRetry').onclick = save;
      save();
    }
    $('#goClose').onclick = () => { $('#gameWrap').classList.add('hidden'); const cb = r.onDone; run = null; if (cb) cb(); };
  }

  function abort() { run = null; $('#gameWrap').classList.add('hidden'); }

  $('#gPause').onclick = togglePause;
  $('#gStop').onclick = () => confirmButton($('#gStop'), 'اضغط مرة ثانية للإنهاء', () => finish(false));
  // ENGINES and input are exposed for the automated checks of the 70 exercises.
  return { start, abort, ENGINES, input, draw: (impl, c) => { g.fillStyle = '#000'; g.fillRect(0, 0, W, H); impl.draw(c); } };
})();
