// Fruit Ninja — webcam edition (reuses MediaPipe hand-tracking from rps-hand-gestures)
const $ = (id) => document.getElementById(id);

/* ---------- game constants ---------- */
const GRAVITY = 0.22;
const LIVES = 3;
const SPAWN_MIN = 700;
const SPAWN_MAX = 1400;
const BOMB_CHANCE = 0.15;
const COMBO_WINDOW = 900;
const BLADE_LEN = 10;
const BLADE_TTL = 150;
const FRUIT_RADIUS_MIN = 44;
const FRUIT_RADIUS_MAX = 62;
const BOMB_RADIUS = 30;

const FRUITS = [
  { name: 'apple', color: '#ff4757', highlight: '#ff8e6e', stem: '#5d4037', leaf: '#2ecc71', points: 10 },
  { name: 'banana', color: '#ffeaa7', highlight: '#ffe08a', stem: '#5d4037', leaf: '#2ecc71', points: 10 },
  { name: 'watermelon', color: '#2ecc71', highlight: '#66fcf1', stem: '#5d4037', leaf: '#2ecc71', points: 15 },
  { name: 'orange', color: '#ff9ff3', highlight: '#ffd166', stem: '#5d4037', leaf: '#2ecc71', points: 10 },
  { name: 'lemon', color: '#fdffb6', highlight: '#caffbf', stem: '#5d4037', leaf: '#2ecc71', points: 5 },
  { name: 'strawberry', color: '#ff5d73', highlight: '#ff8e6e', stem: '#5d4037', leaf: '#2ecc71', points: 15 },
];

/* ---------- audio (Web Audio API, same pattern as RPS) ---------- */
let AC = null;
function ensureAudio() {
  if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { AC = null; } }
  if (AC && AC.state === 'suspended') AC.resume();
}
function tone(freq, dur, type, gain, delay) {
  if (!state.sound || !AC) return;
  type = type || 'sine'; gain = gain || 0.12; delay = delay || 0;
  const t0 = AC.currentTime + delay;
  const o = AC.createOscillator(); const g = AC.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t0);
  g.gain.setValueAtTime(gain, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g); g.connect(AC.destination);
  o.start(t0); o.stop(t0 + dur + 0.05);
}
function sliceSound() { tone(900, 0.06, 'sine', 0.1); tone(1400, 0.06, 'sine', 0.08, 0.03); }
function bombSound() { tone(120, 0.3, 'sawtooth', 0.15); }
function missSound() { tone(180, 0.15, 'sine', 0.1); }
function gameOverSound() { tone(150, 0.4, 'sawtooth', 0.15); tone(100, 0.4, 'sawtooth', 0.12, 0.2); }

/* ---------- hand tracking (MediaPipe, from RPS) ---------- */
let handLandmarker = null, lastDet = 0;
let trackerError = null;
const TIPS = [4, 8, 12, 16, 20];
const HAND_CONNECTIONS = [
  [0,1],[1,2],[2,3],[3,4], [0,5],[5,6],[6,7],[7,8], [0,9],[9,10],[10,11],[11,12],
  [0,13],[13,14],[14,15],[15,16], [0,17],[17,18],[18,19],[19,20], [5,9],[9,13],[13,17],[17,0]
];
async function loadHandTracker() {
  const CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
  let vision;
  try {
    const m = await import(CDN + '/vision_bundle.mjs');
    vision = m.default || m;
  } catch (e) {
    await new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = CDN + '/vision_bundle.cjs'; s.onload = resolve; s.onerror = () => reject(new Error('Could not load MediaPipe vision bundle'));
      document.head.appendChild(s);
    });
    vision = window;
  }
  const fileset = await vision.FilesetResolver.forVisionTasks(CDN + '/wasm');
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task', delegate },
    runningMode: 'VIDEO', numHands: 1, minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5,
  });
  try { handLandmarker = await vision.HandLandmarker.createFromOptions(fileset, opts('GPU')); console.log('MediaPipe GPU ready'); }
  catch (e) {
    try { handLandmarker = await vision.HandLandmarker.createFromOptions(fileset, opts('CPU')); console.log('MediaPipe CPU ready'); }
    catch (e2) { trackerError = e2.message || String(e2); console.error('MediaPipe failed:', trackerError); }
  }
}

/* ---------- game state ---------- */
let state = { phase: 'idle', score: 0, best: 0, lives: LIVES, combo: 0, comboTimer: 0, demo: false, sound: true };
let camOn = false, videoStream = null;
let fruits = [], particles = [], blade = [], slashFlashes = [];
let lastSpawn = 0;
let gameW = 0, gameH = 0;
let countdown = 3, countdownTimer = 0;
let sliceMsg = '', sliceMsgTimer = 0;

/* ---------- helpers ---------- */
const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
function shade(hex, amt) {
  const n = hex.indexOf('#') === 0 ? hex.slice(1) : hex;
  const r = Math.min(255, Math.max(0, parseInt(n.substr(0, 2), 16) * (1 + amt)));
  const g = Math.min(255, Math.max(0, parseInt(n.substr(2, 2), 16) * (1 + amt)));
  const b = Math.min(255, Math.max(0, parseInt(n.substr(4, 2), 16) * (1 + amt)));
  return `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`;
}
function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/* ---------- fruit ---------- */
class Fruit {
  constructor(isBomb) {
    this.isBomb = isBomb;
    this.type = isBomb ? null : pick(FRUITS);
    this.radius = isBomb ? BOMB_RADIUS : FRUIT_RADIUS_MIN + Math.random() * (FRUIT_RADIUS_MAX - FRUIT_RADIUS_MIN);
    this.x = 0; this.y = 0; this.vx = 0; this.vy = 0;
    this.rotation = Math.random() * 6.2832;
    this.spin = (Math.random() - 0.5) * 0.12;
    this.sliced = false;
    this.halfL = null; this.halfR = null;
    this.life = 1.0;
    this.spawn();
  }
  spawn() {
    this.x = 70 + Math.random() * (gameW - 140);
    this.y = gameH + this.radius + 10;
    this.vx = (Math.random() - 0.5) * 3.5;
    this.vy = -9 - Math.random() * 6;
    this.rotation = Math.random() * 6.2832;
  }
  update() {
    if (this.sliced) {
      this.halfL.x += this.halfL.vx; this.halfL.y += this.halfL.vy;
      this.halfL.vy += GRAVITY; this.halfL.rotation += this.halfL.spin;
      this.halfL.vx *= 0.98; this.halfL.life *= 0.985;
      this.halfR.x += this.halfR.vx; this.halfR.y += this.halfR.vy;
      this.halfR.vy += GRAVITY; this.halfR.rotation += this.halfR.spin;
      this.halfR.vx *= 0.98; this.halfR.life *= 0.985;
      this.life = Math.min(this.halfL.life, this.halfR.life);
      return;
    }
    this.x += this.vx; this.y += this.vy;
    this.vy += GRAVITY;
    this.rotation += this.spin;
    this.vx *= 0.99;
  }
  draw(ctx) {
    if (this.sliced) { this.drawHalves(ctx); return; }
    if (this.isBomb) { this.drawBomb(ctx); return; }
    this.drawWhole(ctx);
  }
  drawWhole(ctx) {
    const { x, y, radius, rotation } = this;
    const t = this.type;
    ctx.save();
    ctx.translate(x, y); ctx.rotate(rotation);
    ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = 10; ctx.shadowOffsetY = 5;
    const grad = ctx.createRadialGradient(-radius * 0.3, -radius * 0.3, radius * 0.15, 0, 0, radius);
    grad.addColorStop(0, t.highlight); grad.addColorStop(0.55, t.color); grad.addColorStop(1, shade(t.color, -0.35));
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(0, 0, radius, 0, 6.2832); ctx.fill();
    // highlight shine
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.beginPath(); ctx.arc(-radius * 0.35, -radius * 0.35, radius * 0.34, 0, 6.2832); ctx.fill();
    // stem
    ctx.fillStyle = t.stem;
    ctx.beginPath(); ctx.moveTo(0, -radius); ctx.lineTo(-3, -radius - 10); ctx.lineTo(3, -radius - 10); ctx.closePath(); ctx.fill();
    // leaf
    ctx.fillStyle = t.leaf;
    ctx.beginPath(); ctx.ellipse(8, -radius - 8, 6, 10, -0.4, 0, 6.2832); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.restore();
  }
  drawHalves(ctx) {
    const t = this.type;
    for (const h of [this.halfL, this.halfR]) {
      ctx.save();
      ctx.translate(h.x, h.y); ctx.rotate(h.rotation);
      ctx.globalAlpha = h.life;
      ctx.shadowColor = 'rgba(0,0,0,0.4)'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 4;
      const grad = ctx.createRadialGradient(-this.radius * 0.3, -this.radius * 0.3, this.radius * 0.15, 0, 0, this.radius);
      grad.addColorStop(0, t.highlight); grad.addColorStop(0.55, t.color); grad.addColorStop(1, shade(t.color, -0.35));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, this.radius, h.side === 'L' ? Math.PI / 2 : -Math.PI / 2, h.side === 'L' ? Math.PI * 1.5 : Math.PI * 0.5, true);
      ctx.lineTo(0, 0); ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.2)';
      ctx.beginPath(); ctx.arc(-this.radius * 0.35, -this.radius * 0.35, this.radius * 0.3, 0, 6.2832); ctx.fill();
      ctx.shadowBlur = 0;
      ctx.restore();
    }
  }
  drawBomb(ctx) {
    ctx.save();
    ctx.translate(this.x, this.y); ctx.rotate(this.rotation);
    ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 10; ctx.shadowOffsetY = 5;
    const grad = ctx.createRadialGradient(-this.radius * 0.3, -this.radius * 0.3, this.radius * 0.15, 0, 0, this.radius);
    grad.addColorStop(0, '#4a4a4a'); grad.addColorStop(0.55, '#222'); grad.addColorStop(1, '#0a0a0a');
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(0, 0, this.radius, 0, 6.2832); ctx.fill();
    // fuse
    ctx.strokeStyle = '#ff4757'; ctx.lineWidth = 3; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(0, -this.radius); ctx.lineTo(6, -this.radius - 14); ctx.stroke();
    // spark
    ctx.fillStyle = '#ffd166';
    ctx.beginPath(); ctx.arc(6, -this.radius - 14, 2.5, 0, 6.2832); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.restore();
  }
}

/* ---------- particle ---------- */
class Particle {
  constructor(x, y, color, speed, angle, gravityMult = 1, heavy = false) {
    this.x = x; this.y = y;
    this.vx = Math.cos(angle) * speed; this.vy = Math.sin(angle) * speed;
    this.color = color; this.life = 1.0;
    this.size = heavy ? rand(3, 6) : rand(1.5, 4);
    this.gravity = 0.18 * gravityMult;
    this.heavy = heavy;
  }
  update() {
    this.x += this.vx; this.y += this.vy;
    this.vy += this.gravity;
    this.life -= this.heavy ? 0.02 : 0.03;
    this.size *= 0.95;
    if (this.heavy) this.vx *= 0.98;
  }
  draw(ctx) {
    ctx.save();
    ctx.globalAlpha = this.life;
    ctx.fillStyle = this.color;
    ctx.beginPath();
    if (this.heavy) {
      ctx.arc(this.x, this.y, this.size, 0, 6.2832);
      ctx.fill();
      // splat tail
      ctx.strokeStyle = this.color;
      ctx.lineWidth = this.size * 0.6;
      ctx.beginPath(); ctx.moveTo(this.x, this.y); ctx.lineTo(this.x - this.vx * 0.3, this.y - this.vy * 0.3); ctx.stroke();
    } else {
      ctx.arc(this.x, this.y, this.size, 0, 6.2832);
      ctx.fill();
    }
    ctx.restore();
  }
}

/* ---------- blade ---------- */
function addBladePoint(x, y) {
  blade.push({ x, y, t: performance.now() });
  while (blade.length > BLADE_LEN) blade.shift();
  const cutoff = performance.now() - BLADE_TTL;
  while (blade.length && blade[0].t < cutoff) blade.shift();
}
function drawBlade(ctx) {
  if (blade.length < 2) return;
  ctx.save();
  for (let i = 1; i < blade.length; i++) {
    const p0 = blade[i - 1], p1 = blade[i];
    const age = performance.now() - p1.t;
    const alpha = Math.max(0, 1 - age / BLADE_TTL);
    const width = Math.max(2, 14 * alpha);
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y);
    ctx.strokeStyle = `rgba(255, 255, 255, ${alpha * 0.9})`;
    ctx.lineWidth = width; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.shadowColor = 'rgba(46,230,168,0.6)'; ctx.shadowBlur = 10 * alpha;
    ctx.stroke();
  }
  ctx.shadowBlur = 0;
  ctx.restore();
}
/* ---------- slash flash ---------- */
function updateSlashFlashes(now) {
  for (let i = slashFlashes.length - 1; i >= 0; i--) {
    slashFlashes[i].life -= 0.15;
    if (slashFlashes[i].life <= 0) slashFlashes.splice(i, 1);
  }
}
function drawSlashFlashes(ctx) {
  for (const s of slashFlashes) {
    ctx.save();
    ctx.globalAlpha = s.life;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 6 * s.life;
    ctx.lineCap = 'round';
    ctx.shadowColor = s.color; ctx.shadowBlur = 12 * s.life;
    ctx.beginPath(); ctx.moveTo(s.x1, s.y1); ctx.lineTo(s.x2, s.y2); ctx.stroke();
    ctx.restore();
  }
}

/* ---------- game logic ---------- */
function spawnFruit() {
  const isBomb = Math.random() < BOMB_CHANCE;
  fruits.push(new Fruit(isBomb));
}
function sliceFruit(fruit, bladeDir) {
  if (fruit.sliced) return;
  fruit.sliced = true;
  const r = fruit.radius;
  const cx = fruit.x, cy = fruit.y;

  // slash flash — bright line perpendicular to blade direction at cut point
  const flashLen = r * 1.6;
  const perpX = -bladeDir.y, perpY = bladeDir.x;
  slashFlashes.push({
    x1: cx - perpX * flashLen, y1: cy - perpY * flashLen,
    x2: cx + perpX * flashLen, y2: cy + perpY * flashLen,
    life: 1.0, color: '#fff'
  });

  // split into two halves flying apart dramatically
  const sep = 4 + Math.random() * 3;
  const spinL = -(0.3 + Math.random() * 0.3);
  const spinR = (0.3 + Math.random() * 0.3);
  fruit.halfL = { x: cx - r * 0.4, y: cy, vx: -sep - Math.random() * 2, vy: -3 - Math.random() * 2, rotation: spinL, spin: spinL, life: 1.0, side: 'L' };
  fruit.halfR = { x: cx + r * 0.4, y: cy, vx: sep + Math.random() * 2, vy: -3 - Math.random() * 2, rotation: spinR, spin: spinR, life: 1.0, side: 'R' };

  // juice splatter — burst outward from cut point
  const color = fruit.isBomb ? '#ff4757' : fruit.type.color;
  const juiceCount = fruit.isBomb ? 8 : 20;
  for (let i = 0; i < juiceCount; i++) {
    const ang = Math.random() * 6.2832;
    const sp = rand(2, 10);
    particles.push(new Particle(cx, cy, color, sp, ang));
  }
  // gravity drops — fall downward from cut point
  for (let i = 0; i < (fruit.isBomb ? 4 : 8); i++) {
    const ang = Math.PI / 2 + (Math.random() - 0.5) * 1.2;
    const sp = rand(3, 7);
    particles.push(new Particle(cx, cy, color, sp, ang, 0.25, true));
  }

  // score + combo
  if (fruit.isBomb) {
    state.combo = 0;
    updateHUD();
    sliceMsg = 'BOMB!'; sliceMsgTimer = 60;
    bombSound();
    return;
  }
  const base = fruit.type.points;
  const mult = Math.max(1, state.combo);
  const gained = base * mult;
  state.score += gained;
  state.combo++;
  state.comboTimer = COMBO_WINDOW;
  updateHUD();
  sliceSound();
  if (state.combo >= 3) {
    sliceMsg = state.combo >= 5 ? 'CRITICAL!' : 'COMBO x' + state.combo;
    sliceMsgTimer = state.combo >= 5 ? 70 : 50;
  } else {
    sliceMsg = 'Nice!'; sliceMsgTimer = 40;
  }
}
function missFruit(fruit) {
  if (fruit.isBomb) return;
  state.lives--;
  missSound();
  updateHUD();
  if (state.lives <= 0) gameOver();
}
function updateHUD() {
  $('score').textContent = state.score;
  $('lives').textContent = '❤️'.repeat(state.lives);
  $('combo').textContent = 'x' + Math.max(1, state.combo);
  $('highscore').textContent = state.best;
  $('pillCombo').classList.toggle('active', state.combo >= 2);
}
function gameOver() {
  state.phase = 'over';
  if (state.score > state.best) { state.best = state.score; $('finalBest').textContent = state.best; try { localStorage.setItem('fn_best', String(state.best)); } catch (e) {} }
  $('finalScore').textContent = state.score;
  gameOverSound();
  $('gameOver').classList.remove('hidden');
  stopCamera();
}
function resetGame() {
  state = { phase: 'idle', score: 0, best: state.best, lives: LIVES, combo: 0, comboTimer: 0, demo: state.demo, sound: state.sound };
  fruits = []; particles = []; blade = [];
  updateHUD();
  $('gameOver').classList.add('hidden');
}

/* ---------- camera ---------- */
async function startCamera() {
  try {
    // Safari desktop may not support facingMode: 'environment' — request any video
    videoStream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } });
    video.srcObject = videoStream;
    // Wait for metadata with a fallback timeout so a hanging stream doesn't freeze the game
    await Promise.race([
      new Promise((res) => { video.onloadedmetadata = res; }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('video metadata timeout')), 5000))
    ]);
    try { video.play(); } catch (e) { console.warn('video.play() blocked:', e); }
    gameW = video.videoWidth || 1280;
    gameH = video.videoHeight || 720;
    game.width = gameW; game.height = gameH;
    camOn = true;
    $('camNote').classList.add('off');
    $('game-wrap').classList.add('visible');
    $('hud').classList.add('visible');
  } catch (e) {
    $('camNoteText').textContent = 'Camera access denied — enable it to play.';
    console.error('startCamera failed:', e);
    throw e;
  }
}
function stopCamera() {
  camOn = false;
  if (videoStream) { videoStream.getTracks().forEach(t => t.stop()); videoStream = null; }
  video.srcObject = null;
}

/* ---------- countdown + start ---------- */
async function beginGame() {
  resetGame();
  state.phase = 'countdown';
  $('countdown').classList.add('visible');
  try {
    await startCamera();
  } catch (e) {
    // Camera failed — still show the countdown so the user sees something, but hand tracking won't work
    $('camNote').classList.add('off');
    $('game-wrap').classList.add('visible');
    $('hud').classList.add('visible');
    alert('Camera access is required to play. Please allow camera access and try again.');
    state.phase = 'idle';
    $('countdown').classList.remove('visible');
    return;
  }
  let n = 3;
  const cdEl = $('countdown');
  const iv = setInterval(() => {
    n--;
    cdEl.textContent = n;
    cdEl.className = 'countdown visible n' + n;
    if (n <= 0) { clearInterval(iv); cdEl.classList.remove('visible'); state.phase = 'playing'; lastSpawn = performance.now(); }
  }, 1000);
}
function startGame() {
  if (state.phase === 'playing' || state.phase === 'countdown') return;
  ensureAudio();
  beginGame();
}
function toggleDemo() {
  state.demo = !state.demo;
  $('demoBtn').classList.toggle('active', state.demo);
  if (state.demo && state.phase === 'idle') { ensureAudio(); beginGame(); }
}
function toggleSound() {
  state.sound = !state.sound;
  $('soundBtn').textContent = state.sound ? '🔊 Sound' : '🔇 Muted';
  $('soundBtn').classList.toggle('active', !state.sound);
  ensureAudio();
}

/* ---------- main loop ---------- */
const video = $('video'), game = $('game'), gctx = game.getContext('2d');
let trackerStatus = 'loading'; // 'loading' | 'ready' | 'failed'
function runGameLogic(now) {
  if (now - lastSpawn > rand(SPAWN_MIN, SPAWN_MAX)) { spawnFruit(); lastSpawn = now; }
  if (state.comboTimer > 0) {
    state.comboTimer -= (now - (loop.lastTime || now));
    if (state.comboTimer <= 0) { state.combo = 0; updateHUD(); }
  }
  loop.lastTime = now;

  // compute blade direction from last segment
  let bladeDir = { x: 0, y: -1 };
  if (blade.length >= 2) {
    const p0 = blade[blade.length - 2], p1 = blade[blade.length - 1];
    const dx = p1.x - p0.x, dy = p1.y - p0.y;
    const len = Math.hypot(dx, dy) || 1;
    bladeDir = { x: dx / len, y: dy / len };
  }

  if (blade.length >= 2) {
    for (let i = blade.length - 1; i >= 1; i--) {
      const p0 = blade[i - 1], p1 = blade[i];
      for (let f = fruits.length - 1; f >= 0; f--) {
        const fr = fruits[f];
        if (fr.sliced) continue;
        if (distToSegment(fr.x, fr.y, p0.x, p0.y, p1.x, p1.y) < fr.radius * 0.95) {
          sliceFruit(fr, bladeDir); fruits.splice(f, 1); break;
        }
      }
    }
  }

  updateSlashFlashes(now);

  for (let f = fruits.length - 1; f >= 0; f--) {
    fruits[f].update();
    if (!fruits[f].sliced && fruits[f].y - fruits[f].radius > gameH + 60) { missFruit(fruits[f]); fruits.splice(f, 1); }
  }
  for (let p = particles.length - 1; p >= 0; p--) {
    particles[p].update();
    if (particles[p].life <= 0) particles.splice(p, 1);
  }
  if (sliceMsgTimer > 0) { sliceMsgTimer--; if (sliceMsgTimer <= 0) sliceMsg = ''; }

  drawFruits(gctx); drawParticles(gctx); drawSlashFlashes(gctx); drawBlade(gctx); drawSliceMsg(gctx);
}
function loop(now) {
  // show tracker errors prominently on canvas
  if (trackerError) {
    gctx.save();
    gctx.fillStyle = 'rgba(0,0,0,0.75)';
    gctx.fillRect(0, 0, gameW, gameH);
    gctx.fillStyle = '#fff';
    gctx.font = 'bold 26px "Baloo 2", sans-serif';
    gctx.textAlign = 'center';
    gctx.fillText('Hand tracking unavailable', gameW / 2, gameH / 2 - 24);
    gctx.font = '18px "Baloo 2", sans-serif';
    gctx.fillStyle = '#ffd166';
    gctx.fillText(trackerError, gameW / 2, gameH / 2 + 12);
    gctx.fillStyle = '#2ee6a8';
    gctx.fillText('Use mouse/touch to slice instead', gameW / 2, gameH / 2 + 44);
    gctx.restore();
    if (state.phase === 'playing') runGameLogic(now);
    requestAnimationFrame(loop);
    return;
  }
  // tracker still loading
  if (trackerStatus === 'loading' && handLandmarker) trackerStatus = 'ready';
  if (trackerStatus === 'loading') {
    $('chip').textContent = 'loading hand tracker…';
    if (state.phase === 'playing') runGameLogic(now);
    requestAnimationFrame(loop);
    return;
  }
  // hand tracking active
  if (camOn && handLandmarker && video.readyState >= 2 && state.phase !== 'over') {
    if (now - lastDet > 40) {
      lastDet = now;
      let res = null;
      try { res = handLandmarker.detectForVideo(video, now); } catch (e) { res = null; }
      if (res && res.landmarks && res.landmarks[0]) {
        const lm = res.landmarks[0];
        const pts = lm.map((p) => ({ x: (1 - p.x) * gameW, y: p.y * gameH }));
        gctx.save(); gctx.clearRect(0, 0, gameW, gameH);
        drawHandOverlay(gctx, pts);
        gctx.restore();
        const tip = pts[8];
        addBladePoint(tip.x, tip.y);
        $('chip').textContent = '👐 hand tracked'; $('chip').classList.add('valid');
      } else {
        $('chip').textContent = '👀 no hand'; $('chip').classList.remove('valid');
        gctx.clearRect(0, 0, gameW, gameH);
      }
    }
    if (state.phase === 'playing') runGameLogic(now);
  } else if (state.phase === 'playing') {
    gctx.clearRect(0, 0, gameW, gameH);
    runGameLogic(now);
  }

  requestAnimationFrame(loop);
}
function drawHandOverlay(ctx, pts) {
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = 'rgba(46, 230, 168, 0.5)';
  ctx.beginPath();
  for (const [a, b] of HAND_CONNECTIONS) { ctx.moveTo(pts[a].x, pts[a].y); ctx.lineTo(pts[b].x, pts[b].y); }
  ctx.stroke();
  for (let i = 0; i < pts.length; i++) {
    ctx.beginPath();
    ctx.arc(pts[i].x, pts[i].y, TIPS.includes(i) ? 4 : 2.5, 0, 6.2832);
    ctx.fillStyle = TIPS.includes(i) ? '#ffd166' : 'rgba(255,255,255,0.8)';
    ctx.fill();
  }
}
function drawFruits(ctx) { for (const fr of fruits) fr.draw(ctx); }
function drawParticles(ctx) { for (const p of particles) p.draw(ctx); }
function drawSliceMsg(ctx) {
  if (!sliceMsg || sliceMsgTimer <= 0) return;
  ctx.save();
  ctx.translate(gameW / 2, gameH * 0.42);
  const alpha = Math.min(1, sliceMsgTimer / 40);
  ctx.globalAlpha = alpha;
  ctx.font = 'bold 48px "Baloo 2", sans-serif';
  ctx.textAlign = 'center';
  const color = sliceMsg.startsWith('BOMB') ? '#ff4757' : (sliceMsg.startsWith('COMBO') || sliceMsg.startsWith('CRITICAL') ? '#ffd166' : '#2ee6a8');
  ctx.fillStyle = color;
  ctx.shadowColor = color; ctx.shadowBlur = 20;
  ctx.fillText(sliceMsg, 0, 0);
  ctx.restore();
}

/* ---------- wiring ---------- */
$('startBtn').addEventListener('click', startGame);
$('demoBtn').addEventListener('click', toggleDemo);
$('soundBtn').addEventListener('click', toggleSound);
$('restartBtn').addEventListener('click', () => { $('gameOver').classList.add('hidden'); startGame(); });

/* ---------- mouse/touch fallback blade (works without camera) ---------- */
function trackPointer(e) {
  if (state.phase !== 'playing') return;
  const rect = gameWrap.getBoundingClientRect();
  const x = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left;
  const y = (e.touches ? e.touches[0].clientY : e.clientY) - rect.top;
  addBladePoint(x, y);
  $('chip').textContent = '🖱️ pointer'; $('chip').classList.add('valid');
}
addEventListener('mousemove', trackPointer);
addEventListener('touchmove', (e) => { e.preventDefault(); trackPointer(e); }, { passive: false });

addEventListener('keydown', (e) => {
  if (e.key === '1') { state.demo = true; $('demoBtn').classList.add('active'); }
  else if (e.key === '2') { state.demo = false; $('demoBtn').classList.remove('active'); }
});

/* init */
try { const b = localStorage.getItem('fn_best'); if (b) { state.best = Number(b); $('highscore').textContent = state.best; } } catch (e) {}
loadHandTracker();
requestAnimationFrame(loop);

/* test hooks */
window.__fn = { state, sliceFruit, spawnFruit, addBladePoint, getBlade: () => blade };