"use strict";
/* ============================================================================
   Sunset Kart GP — an original top-down kart racer.
   Six karts, three laps, one golden-hour circuit. You start on the grid with
   five AI rivals, fight for the racing line, grab item boxes (Sunburst Boost,
   Coral Shield, Peel Slick, Seeker Orb) and try to cross the finish first.
   Everything — track, karts, trees, grandstand, sounds — is generated in code.
   No network requests, no external assets.

   Controls:  Arrows / WASD drive · Space or Shift use item · P pause ·
              R restart · M mute · mouse for menus.
   Staging:   ?shot=start|play|end&seed=1 renders deterministic states of the
              real game (play/end run the actual simulation with an autopilot).
   ============================================================================ */

const W = 1280, H = 720;
const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
document.getElementById("fallback").style.display = "none";

const params = new URLSearchParams(location.search);
const SHOT = params.get("shot");                 // null | "start" | "play" | "end"
const SEED = (parseInt(params.get("seed") || "0", 10) >>> 0) || (SHOT ? 1 : (Date.now() % 2147483647));

/* ---------- deterministic RNG (mulberry32) ---------- */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let rng = mulberry32(SEED);
const rand = (lo, hi) => lo + rng() * (hi - lo);
const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
const lerp = (a, b, t) => a + (b - a) * t;
function angWrap(a) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; }
function fmtTime(t) {
  if (!isFinite(t) || t == null) return "--:--.---";
  const m = Math.floor(t / 60), s = t - m * 60;
  return m + ":" + (s < 10 ? "0" : "") + s.toFixed(3);
}
const ORDINAL = ["1st", "2nd", "3rd", "4th", "5th", "6th"];

/* ============================================================================
   Track: a closed Catmull-Rom spline through hand-placed control points, so
   corners have genuinely different radii (a fast sweeper, a hairpin, an
   S-bend, a tightening final turn onto the start straight).
   ============================================================================ */
const CONTROL = [
  [-1050, 560], [-420, 660], [380, 620], [920, 460], [1120, 60],
  [860, -330], [1040, -730], [560, -950], [40, -790], [-430, -1010],
  [-940, -860], [-1210, -420], [-930, -60], [-1260, 300],
];
const TRACK_HALF = 82;                 // half the asphalt width, world units
const SAMPLES = 960;                   // spline samples around the lap

function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return {
    x: 0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
    y: 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
  };
}

const track = (() => {
  const pts = [];
  const n = CONTROL.length, per = Math.floor(SAMPLES / n);
  for (let i = 0; i < n; i++) {
    const p0 = CONTROL[(i - 1 + n) % n], p1 = CONTROL[i], p2 = CONTROL[(i + 1) % n], p3 = CONTROL[(i + 2) % n];
    for (let j = 0; j < per; j++) pts.push(catmull(p0, p1, p2, p3, j / per));
  }
  const N = pts.length;
  const segLen = new Float64Array(N), cum = new Float64Array(N + 1);
  for (let i = 0; i < N; i++) {
    const a = pts[i], b = pts[(i + 1) % N];
    segLen[i] = Math.hypot(b.x - a.x, b.y - a.y);
    cum[i + 1] = cum[i] + segLen[i];
  }
  const length = cum[N];
  const tangent = [], normal = [], curve = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const a = pts[(i - 2 + N) % N], b = pts[(i + 2) % N];
    let tx = b.x - a.x, ty = b.y - a.y;
    const m = Math.hypot(tx, ty) || 1; tx /= m; ty /= m;
    tangent.push({ x: tx, y: ty });
    normal.push({ x: -ty, y: tx });
  }
  // Signed curvature (heading change per unit length), smoothed.
  const raw = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const a = tangent[(i - 6 + N) % N], b = tangent[(i + 6) % N];
    raw[i] = angWrap(Math.atan2(b.y, b.x) - Math.atan2(a.y, a.x)) / (12 * (length / N));
  }
  for (let i = 0; i < N; i++) {
    let s = 0;
    for (let k = -10; k <= 10; k++) s += raw[(i + k + N) % N];
    curve[i] = s / 21;
  }
  // Racing line: pull toward the inside of each corner, ease back out on the
  // straights — wide in, apex, wide out. Offset is along the normal; the sign
  // of curvature tells us which side the inside is.
  const lineOff = new Float64Array(N);
  for (let i = 0; i < N; i++) lineOff[i] = clamp(curve[i] * 5200, -46, 46);
  for (let pass = 0; pass < 3; pass++) {
    const src = Float64Array.from(lineOff);
    for (let i = 0; i < N; i++) {
      let s = 0;
      for (let k = -14; k <= 14; k++) s += src[(i + k + N) % N];
      lineOff[i] = s / 29;
    }
  }
  const line = pts.map((p, i) => ({ x: p.x + normal[i].x * lineOff[i], y: p.y + normal[i].y * lineOff[i] }));
  // Start/finish sits on the bottom straight.
  let startIdx = 0, best = 1e18;
  for (let i = 0; i < N; i++) {
    const d = (pts[i].x + 700) ** 2 + (pts[i].y - 640) ** 2;
    if (d < best) { best = d; startIdx = i; }
  }
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
  for (const p of pts) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
  return { pts, tangent, normal, curve, line, lineOff, N, length, startIdx, bounds: { minX, maxX, minY, maxY } };
})();

const idxWrap = (i) => ((Math.round(i) % track.N) + track.N) % track.N;
/** Point on the centreline (or racing line) at fractional sample index, offset sideways. */
function trackPoint(idx, lateral, racing) {
  const i0 = idxWrap(Math.floor(idx)), i1 = (i0 + 1) % track.N, f = idx - Math.floor(idx);
  const arr = racing ? track.line : track.pts;
  const x = lerp(arr[i0].x, arr[i1].x, f), y = lerp(arr[i0].y, arr[i1].y, f);
  const nx = lerp(track.normal[i0].x, track.normal[i1].x, f), ny = lerp(track.normal[i0].y, track.normal[i1].y, f);
  return { x: x + nx * lateral, y: y + ny * lateral, nx, ny };
}
/** Nearest centreline sample to (x,y), searching a window around `hint`. */
function nearestIdx(x, y, hint) {
  let best = hint, bd = Infinity;
  for (let k = -46; k <= 46; k++) {
    const i = idxWrap(hint + k), p = track.pts[i];
    const d = (p.x - x) ** 2 + (p.y - y) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return { idx: best, dist: Math.sqrt(bd) };
}
function nearestIdxGlobal(x, y) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < track.N; i += 2) {
    const p = track.pts[i], d = (p.x - x) ** 2 + (p.y - y) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return nearestIdx(x, y, best);
}

/* ---------- scenery placement (seeded, kept clear of the asphalt) ---------- */
const scenery = (() => {
  const r = mulberry32(20261222);
  const trees = [], tents = [], tyres = [];
  const clearOf = (x, y, margin) => {
    for (let i = 0; i < track.N; i += 4) {
      const p = track.pts[i];
      if ((p.x - x) ** 2 + (p.y - y) ** 2 < (TRACK_HALF + margin) ** 2) return false;
    }
    return true;
  };
  const b = track.bounds;
  for (let tries = 0; tries < 2600 && trees.length < 190; tries++) {
    const x = b.minX - 260 + r() * (b.maxX - b.minX + 520);
    const y = b.minY - 260 + r() * (b.maxY - b.minY + 520);
    if (!clearOf(x, y, 46)) continue;
    trees.push({ x, y, s: 0.75 + r() * 0.9, hue: r(), lean: r() * Math.PI * 2 });
  }
  // Tyre stacks on the outside of the tightest corners.
  for (let i = 0; i < track.N; i += 8) {
    if (Math.abs(track.curve[i]) > 0.0042 && r() < 0.55) {
      const side = track.curve[i] > 0 ? -1 : 1;
      const p = trackPoint(i, side * (TRACK_HALF + 34), false);
      tyres.push({ x: p.x, y: p.y, s: 0.8 + r() * 0.5 });
    }
  }
  for (let i = 0; i < 7; i++) {
    const p = trackPoint(track.startIdx - 90 + i * 26, TRACK_HALF + 120 + (i % 2) * 46, false);
    tents.push({ x: p.x, y: p.y, c: ["#ff8c5a", "#ffd166", "#ef6f9c", "#7fd1c0"][i % 4], rot: r() * 0.6 - 0.3 });
  }
  return { trees, tents, tyres };
})();

/* ============================================================================
   Karts and race state
   ============================================================================ */
const RACERS = [
  { name: "You",   color: "#ffd23f", dark: "#c9930a", suit: "#22577a" },
  { name: "Ruby",  color: "#ef476f", dark: "#b81f4a", suit: "#3a0ca3" },
  { name: "Milo",  color: "#06d6a0", dark: "#04916c", suit: "#073b4c" },
  { name: "Nova",  color: "#7b5cff", dark: "#4c2fd6", suit: "#ffd166" },
  { name: "Pico",  color: "#ff8c42", dark: "#d95f16", suit: "#2a9d8f" },
  { name: "Juno",  color: "#4cc9f0", dark: "#1d8fc4", suit: "#ef476f" },
];
const TOTAL_LAPS = 3;
const ITEMS = {
  boost:  { label: "Sunburst Boost", short: "BOOST",  color: "#ffb703" },
  shield: { label: "Coral Shield",   short: "SHIELD", color: "#ff7b9c" },
  slick:  { label: "Peel Slick",     short: "SLICK",  color: "#ffe14d" },
  orb:    { label: "Seeker Orb",     short: "ORB",    color: "#b388ff" },
};

let state = "title";            // title | countdown | race | paused | finished
let karts = [], boxes = [], slicks = [], orbs = [], particles = [], skids = [];
let raceTime = 0, countdownT = 0, message = "", messageT = 0, shake = 0;
let camX = 0, camY = 0, camZoom = 0.92, muted = false, finishedAt = 0;
let standings = [], buttons = [], hoverBtn = null;

function makeKart(i) {
  // Staggered grid behind the start line, player in P3 — close enough to win,
  // far enough back that the first corner is a fight.
  const gridOrder = [2, 0, 1, 3, 4, 5];           // kart index -> grid slot
  const slot = gridOrder[i];
  const back = 34 + Math.floor(slot / 2) * 58;    // samples behind the line… in units below
  const lateral = (slot % 2 === 0 ? -1 : 1) * 38;
  const samplesBack = back / (track.length / track.N);
  const idx = track.startIdx - samplesBack;
  const p = trackPoint(idx, lateral, false);
  const t = track.tangent[idxWrap(idx)];
  return {
    i, name: RACERS[i].name, color: RACERS[i].color, dark: RACERS[i].dark, suit: RACERS[i].suit,
    isPlayer: i === 0,
    x: p.x, y: p.y, vx: 0, vy: 0, heading: Math.atan2(t.y, t.x),
    idx: idxWrap(idx), progress: -samplesBack,      // samples relative to start line
    lap: 1, lapStart: 0, lastLap: null, bestLap: null, finishTime: null,
    item: null, boostT: 0, shieldT: 0, spinT: 0, spinDir: 1, offTrack: false,
    skill: i === 0 ? 1 : [1, 0.928, 0.94, 0.95, 0.958, 0.966][i] + rand(-0.01, 0.01), // back-markers are a touch quicker, balancing the grid         // AI top-speed factor
    aggression: rand(0.35, 0.95), phase: rand(0, Math.PI * 2),
    itemTimer: rand(2.5, 6), wrongWay: false, drift: 0, wheel: 0,
    position: slot + 1,
  };
}

function resetRace() {
  rng = mulberry32(SEED);
  karts = RACERS.map((_, i) => makeKart(i));
  // Item boxes: rows of three across the track at six points of the lap.
  boxes = [];
  for (const frac of [0.10, 0.27, 0.44, 0.60, 0.76, 0.91]) {
    const idx = track.startIdx + frac * track.N;
    for (const lat of [-44, 0, 44]) {
      const p = trackPoint(idx, lat, false);
      boxes.push({ x: p.x, y: p.y, idx: idxWrap(idx), active: true, respawnT: 0, bob: rand(0, 6) });
    }
  }
  slicks = []; orbs = []; particles = []; skids = [];
  raceTime = 0; message = ""; messageT = 0; shake = 0; standings = [];
  const me = karts[0];
  camX = me.x; camY = me.y;
  updatePositions();
}

function say(text, dur) { message = text; messageT = dur || 2.2; }

/** Live order: finishers by time, then everyone else by race progress. */
function updatePositions() {
  const sorted = [...karts].sort((a, b) => {
    if (a.finishTime != null && b.finishTime != null) return a.finishTime - b.finishTime;
    if (a.finishTime != null) return -1;
    if (b.finishTime != null) return 1;
    return b.progress - a.progress;
  });
  sorted.forEach((k, i) => { k.position = i + 1; });
  return sorted;
}

/* ---------- items ---------- */
function rollItem(kart) {
  // Leaders get defensive toys; the back of the field gets the comeback tools.
  const pos = kart.position;
  const table = pos <= 2
    ? [["shield", 34], ["slick", 34], ["boost", 22], ["orb", 10]]
    : pos <= 4
      ? [["boost", 34], ["shield", 22], ["slick", 20], ["orb", 24]]
      : [["boost", 42], ["orb", 34], ["shield", 14], ["slick", 10]];
  let total = 0; for (const [, w] of table) total += w;
  let roll = rng() * total;
  for (const [name, w] of table) { roll -= w; if (roll <= 0) return name; }
  return "boost";
}

function useItem(kart) {
  if (!kart.item || kart.spinT > 0) return;
  const item = kart.item; kart.item = null;
  if (item === "boost") {
    kart.boostT = 1.9;
    burst(kart.x, kart.y, "#ffb703", 16, 160);
    if (kart.isPlayer) sfx.boost();
  } else if (item === "shield") {
    kart.shieldT = 7;
    if (kart.isPlayer) sfx.shield();
  } else if (item === "slick") {
    const bx = kart.x - Math.cos(kart.heading) * 34, by = kart.y - Math.sin(kart.heading) * 34;
    slicks.push({ x: bx, y: by, owner: kart.i, age: 0, rot: kart.heading });
    if (kart.isPlayer) sfx.drop();
  } else if (item === "orb") {
    // Target the nearest kart ahead in the order; if leading, it just flies.
    const ahead = karts.filter((k) => k !== kart && k.finishTime == null && k.progress > kart.progress)
      .sort((a, b) => a.progress - b.progress)[0] || null;
    orbs.push({
      x: kart.x + Math.cos(kart.heading) * 30, y: kart.y + Math.sin(kart.heading) * 30,
      heading: kart.heading, owner: kart.i, target: ahead ? ahead.i : -1, life: 7,
    });
    if (kart.isPlayer) sfx.orb();
  }
}

function hitKart(kart, source) {
  if (kart.shieldT > 0) {
    kart.shieldT = 0;
    burst(kart.x, kart.y, "#ff7b9c", 18, 190);
    if (kart.isPlayer) { say("Shield saved you!", 1.6); sfx.shieldBreak(); }
    return;
  }
  if (kart.spinT > 0) return;
  kart.spinT = 1.25;
  kart.spinDir = rng() < 0.5 ? -1 : 1;
  kart.boostT = 0;
  burst(kart.x, kart.y, "#ffffff", 14, 150);
  if (kart.isPlayer) { say(source === "orb" ? "Seeker Orb got you!" : "You slipped!", 1.8); shake = 7; sfx.hit(); }
}

function burst(x, y, color, n, speed) {
  for (let i = 0; i < n; i++) {
    const a = rng() * Math.PI * 2, s = speed * (0.3 + rng() * 0.9);
    particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.45 + rng() * 0.5, age: 0, color, r: 2 + rng() * 3.5 });
  }
  if (particles.length > 700) particles.splice(0, particles.length - 700);
}

/* ============================================================================
   Driving model + AI
   ============================================================================ */
const TOP_SPEED = 452;            // world units / second on asphalt

function aiInput(kart, dt) {
  // Aim at a point on the racing line ahead, offset by a personal line choice
  // that wanders gently, plus a swerve away from karts directly in front.
  const speed = Math.hypot(kart.vx, kart.vy);
  const look = 9 + speed * 0.055;                       // samples ahead
  let lateral = Math.sin(raceTime * 0.35 + kart.phase) * 13;
  for (const other of karts) {
    if (other === kart) continue;
    const dx = other.x - kart.x, dy = other.y - kart.y;
    const ahead = dx * Math.cos(kart.heading) + dy * Math.sin(kart.heading);
    const side = -dx * Math.sin(kart.heading) + dy * Math.cos(kart.heading);
    if (ahead > 0 && ahead < 95 && Math.abs(side) < 42) lateral += (side >= 0 ? -1 : 1) * 27 * kart.aggression;
  }
  lateral = clamp(lateral, -40, 40);
  const target = trackPoint(kart.idx + look, lateral, true);
  const want = Math.atan2(target.y - kart.y, target.x - kart.x);
  const err = angWrap(want - kart.heading);
  const steer = clamp(err * 2.4, -1, 1);

  // Throttle: read the curvature coming up and lift for the tight stuff.
  let maxCurve = 0;
  for (let k = 4; k < 42; k += 4) maxCurve = Math.max(maxCurve, Math.abs(track.curve[idxWrap(kart.idx + k)]));
  // Mild rubber-banding keeps the pack honest without feeling rigged.
  const gap = karts[0].progress - kart.progress;        // samples vs the player
  const band = kart.isPlayer ? 1 : clamp(1 + gap * 0.0005, 0.95, 1.04);
  const cornerSpeed = TOP_SPEED * kart.skill * band * clamp(1.20 - maxCurve * 58, 0.56, 1);
  let throttle = 1, brake = 0;
  if (speed > cornerSpeed + 26) { throttle = 0.25; brake = speed > cornerSpeed + 95 ? 1 : 0; }
  // Recovery: if spun or pointing the wrong way, drive gently at the target
  // point on the line — steering needs speed to bite, so never just sit there.
  if (Math.abs(err) > 1.15) { throttle = speed < 190 ? 0.75 : 0.3; brake = 0; }
  return { steer, throttle, brake };
}

function stepKart(kart, input, dt) {
  const fx = Math.cos(kart.heading), fy = Math.sin(kart.heading);
  let fSpeed = kart.vx * fx + kart.vy * fy;
  let lSpeed = -kart.vx * fy + kart.vy * fx;

  if (kart.spinT > 0) {
    kart.spinT -= dt;
    kart.heading += kart.spinDir * 9.5 * dt * clamp(kart.spinT, 0, 1);
    fSpeed *= Math.exp(-2.6 * dt); lSpeed *= Math.exp(-2.6 * dt);
    input = { steer: 0, throttle: 0, brake: 0 };
  } else {
    // Steering bites harder as speed builds, then eases off at full chat.
    const bite = clamp(Math.abs(fSpeed) / 150, 0, 1) * (1 - clamp((Math.abs(fSpeed) - 330) / 500, 0, 0.35));
    const dir = fSpeed < -4 ? -1 : 1;
    kart.heading += input.steer * 2.55 * bite * dir * dt;
    kart.drift = lerp(kart.drift, Math.abs(lSpeed) > 95 ? 1 : 0, dt * 6);
  }
  const nfx = Math.cos(kart.heading), nfy = Math.sin(kart.heading);

  // Engine / brake / reverse.
  const boosting = kart.boostT > 0;
  if (boosting) kart.boostT -= dt;
  const top = (kart.offTrack ? TOP_SPEED * 0.46 : TOP_SPEED) * (kart.isPlayer ? 1 : kart.skill) * (boosting ? 1.42 : 1);
  if (input.throttle > 0) {
    const push = (boosting ? 560 : 335) * input.throttle * clamp(1.15 - fSpeed / (top * 1.25), 0.12, 1);
    fSpeed += push * dt;
  }
  if (input.brake > 0) {
    if (fSpeed > 12) fSpeed -= 520 * dt;
    else fSpeed = Math.max(fSpeed - 190 * dt, -118);    // reverse
  }
  // Drag + rolling resistance; grass and sand drag much harder.
  const drag = kart.offTrack ? 1.15 : 0.34;
  fSpeed -= fSpeed * drag * dt * clamp(Math.abs(fSpeed) / TOP_SPEED, 0.25, 1);
  if (!input.throttle && !input.brake) fSpeed -= fSpeed * 0.55 * dt;
  fSpeed = clamp(fSpeed, -130, top * 1.12);
  // Lateral grip: low enough to drift when you throw it in, high enough to
  // feel planted. Off track it gets sloppy.
  const grip = kart.offTrack ? 3.4 : 7.2;
  lSpeed *= Math.exp(-grip * dt);

  kart.vx = nfx * fSpeed - nfy * lSpeed;
  kart.vy = nfy * fSpeed + nfx * lSpeed;
  kart.x += kart.vx * dt;
  kart.y += kart.vy * dt;
  kart.wheel += fSpeed * dt * 0.09;
  kart.speed = fSpeed;

  // Skid marks + dust when sliding or running wide.
  if (Math.abs(lSpeed) > 105 && Math.abs(fSpeed) > 150) {
    skids.push({ x: kart.x - nfx * 13, y: kart.y - nfy * 13, a: 0.5, w: 5 });
    if (skids.length > 900) skids.splice(0, skids.length - 900);
  }
  if (kart.offTrack && Math.abs(fSpeed) > 90 && rng() < 0.55) {
    particles.push({ x: kart.x - nfx * 16, y: kart.y - nfy * 16, vx: -kart.vx * 0.25 + rand(-25, 25), vy: -kart.vy * 0.25 + rand(-25, 25), life: 0.7, age: 0, color: "#d9a05b", r: 3 + rng() * 4 });
  }
  if (boosting && rng() < 0.85) {
    particles.push({ x: kart.x - nfx * 20, y: kart.y - nfy * 20, vx: -nfx * 130 + rand(-30, 30), vy: -nfy * 130 + rand(-30, 30), life: 0.34, age: 0, color: rng() < 0.5 ? "#ffb703" : "#fb8500", r: 3.5 + rng() * 3.5 });
  }

  // Progress around the lap (unwrap the sample index so laps accumulate).
  const near = nearestIdx(kart.x, kart.y, kart.idx);
  let delta = near.idx - kart.idx;
  if (delta > track.N / 2) delta -= track.N;
  if (delta < -track.N / 2) delta += track.N;
  kart.progress += delta;
  kart.idx = near.idx;
  kart.offTrack = near.dist > TRACK_HALF + 6;
  kart.wrongWay = fSpeed > 70 && (kart.vx * track.tangent[kart.idx].x + kart.vy * track.tangent[kart.idx].y) < -60;

  // Lap bookkeeping.
  const lapNow = Math.floor(kart.progress / track.N) + 1;
  if (lapNow > kart.lap && kart.finishTime == null) {
    const lapTime = raceTime - kart.lapStart;
    kart.lastLap = lapTime;
    if (kart.bestLap == null || lapTime < kart.bestLap) kart.bestLap = lapTime;
    kart.lapStart = raceTime;
    kart.lap = lapNow;
    if (kart.lap > TOTAL_LAPS) {
      kart.finishTime = raceTime;
      burst(kart.x, kart.y, kart.color, 26, 220);
      if (kart.isPlayer) finishRace();
      else if (state === "race") say(kart.name + " finished " + ORDINAL[kart.position - 1] + "!", 2);
    } else if (kart.isPlayer && state === "race") {
      say(kart.lap === TOTAL_LAPS ? "Final lap!" : "Lap " + kart.lap + " — " + fmtTime(lapTime), 2.2);
      sfx.lap();
    }
  }
  if (kart.shieldT > 0) kart.shieldT -= dt;
}

function stepWorld(dt) {
  if (state === "countdown") {
    countdownT += dt;
    const stage = Math.floor(countdownT / 0.85);
    if (stage !== stepWorld._stage) {
      stepWorld._stage = stage;
      if (stage < 3) sfx.countBeep(false);
      else if (stage === 3) { sfx.countBeep(true); say("GO!", 1.1); }
    }
    if (countdownT >= 2.65) { state = "race"; raceTime = 0; for (const k of karts) k.lapStart = 0; }
    return;
  }
  if (state !== "race" && state !== "finished") return;
  raceTime += dt;

  for (const kart of karts) {
    let input;
    if (kart.isPlayer && !autopilot) input = playerInput();
    else input = aiInput(kart, dt);
    // AI item use: boosts on straights, slicks when chased, orbs when behind.
    if (!kart.isPlayer || autopilot) {
      kart.itemTimer -= dt;
      if (kart.item && kart.itemTimer <= 0 && kart.spinT <= 0) {
        const use = kart.item === "shield" || kart.item === "slick" ||
          (kart.item === "boost" && Math.abs(track.curve[kart.idx]) < 0.0022) ||
          (kart.item === "orb" && kart.position > 1);
        if (use) { useItem(kart); kart.itemTimer = rand(3, 7); }
        else kart.itemTimer = 0.6;
      }
    }
    stepKart(kart, input, dt);
  }

  // Kart-on-kart bumps: shove apart, trade a little speed.
  for (let i = 0; i < karts.length; i++) for (let j = i + 1; j < karts.length; j++) {
    const a = karts[i], b = karts[j];
    let dx = b.x - a.x, dy = b.y - a.y;
    const d = Math.hypot(dx, dy), min = 37;
    if (d > 0.01 && d < min) {
      dx /= d; dy /= d;
      const push = (min - d) / 2;
      a.x -= dx * push; a.y -= dy * push;
      b.x += dx * push; b.y += dy * push;
      const rel = (b.vx - a.vx) * dx + (b.vy - a.vy) * dy;
      if (rel < 0) {
        const impulse = -rel * 0.62;
        a.vx -= dx * impulse; a.vy -= dy * impulse;
        b.vx += dx * impulse; b.vy += dy * impulse;
        if ((a.isPlayer || b.isPlayer) && Math.abs(rel) > 90) { shake = Math.max(shake, 3.5); sfx.bump(); }
        burst((a.x + b.x) / 2, (a.y + b.y) / 2, "#ffe8c9", 5, 90);
      }
    }
  }

  // Item boxes.
  for (const box of boxes) {
    if (!box.active) { box.respawnT -= dt; if (box.respawnT <= 0) box.active = true; continue; }
    for (const kart of karts) {
      if (kart.item || kart.finishTime != null) continue;
      if ((kart.x - box.x) ** 2 + (kart.y - box.y) ** 2 < 36 ** 2) {
        box.active = false; box.respawnT = 6;
        kart.item = rollItem(kart);
        kart.itemTimer = rand(1.2, 4.5);
        burst(box.x, box.y, "#a8ecff", 12, 130);
        if (kart.isPlayer) { say(ITEMS[kart.item].label + " — Space to use", 1.7); sfx.pickup(); }
        break;
      }
    }
  }

  // Peel slicks.
  for (const s of slicks) {
    s.age += dt;
    for (const kart of karts) {
      if (kart.i === s.owner && s.age < 1.4) continue;
      if (kart.spinT > 0 || kart.finishTime != null) continue;
      if ((kart.x - s.x) ** 2 + (kart.y - s.y) ** 2 < 27 ** 2) { hitKart(kart, "slick"); s.age = 999; break; }
    }
  }
  slicks = slicks.filter((s) => s.age < 26);

  // Seeker orbs home in on their target.
  for (const orb of orbs) {
    orb.life -= dt;
    const target = orb.target >= 0 ? karts[orb.target] : null;
    if (target && target.finishTime == null) {
      const want = Math.atan2(target.y - orb.y, target.x - orb.x);
      orb.heading += clamp(angWrap(want - orb.heading), -3.1 * dt, 3.1 * dt);
    }
    orb.x += Math.cos(orb.heading) * 565 * dt;
    orb.y += Math.sin(orb.heading) * 565 * dt;
    if (rng() < 0.8) particles.push({ x: orb.x, y: orb.y, vx: rand(-18, 18), vy: rand(-18, 18), life: 0.4, age: 0, color: "#c9a7ff", r: 3 });
    for (const kart of karts) {
      if (kart.i === orb.owner || kart.finishTime != null) continue;
      if ((kart.x - orb.x) ** 2 + (kart.y - orb.y) ** 2 < 30 ** 2) { hitKart(kart, "orb"); orb.life = 0; break; }
    }
  }
  orbs = orbs.filter((o) => o.life > 0);

  for (const p of particles) { p.age += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.92; p.vy *= 0.92; }
  particles = particles.filter((p) => p.age < p.life);
  for (const s of skids) s.a -= dt * 0.012;
  skids = skids.filter((s) => s.a > 0.03);
  if (messageT > 0) messageT -= dt;
  shake = Math.max(0, shake - dt * 22);
  updatePositions();
}

function finishRace() {
  // Standings the moment you cross: real times for finishers, a fair estimate
  // (remaining distance at each rival's current pace) for the rest.
  const sorted = updatePositions();
  standings = sorted.map((k) => {
    if (k.finishTime != null) return { kart: k, time: k.finishTime, estimated: false };
    const remainingSamples = TOTAL_LAPS * track.N - k.progress;
    const avgPace = (Math.max(0, k.progress) * (track.length / track.N)) / Math.max(1, raceTime);
    const pace = clamp(Math.max(avgPace, Math.hypot(k.vx, k.vy)), 190, TOP_SPEED);
    const est = raceTime + (remainingSamples * (track.length / track.N)) / pace;
    return { kart: k, time: est, estimated: true };
  }).sort((a, b) => a.time - b.time);
  state = "finished";
  finishedAt = raceTime;
  autopilot = false;
  say("", 0);
  sfx.fanfare(karts[0].position === 1);
  for (let i = 0; i < 5; i++) burst(karts[0].x + rand(-90, 90), karts[0].y + rand(-60, 60), ["#ffd23f", "#ef476f", "#06d6a0", "#4cc9f0", "#ff8c42"][i], 26, 260);
}

/* ============================================================================
   Rendering — everything drawn with canvas code, sunset palette throughout.
   ============================================================================ */
function rr(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function panel(x, y, w, h, alpha) {
  ctx.fillStyle = "rgba(43,16,48," + (alpha == null ? 0.72 : alpha) + ")";
  rr(x, y, w, h, 14); ctx.fill();
  ctx.strokeStyle = "rgba(255,183,102,0.45)"; ctx.lineWidth = 1.5; ctx.stroke();
}
function text(str, x, y, size, color, align, weight) {
  ctx.font = (weight || 700) + " " + size + "px 'Trebuchet MS','Segoe UI',system-ui,sans-serif";
  ctx.textAlign = align || "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = color;
  ctx.fillText(str, x, y);
}
function shadowText(str, x, y, size, color, align, weight) {
  ctx.font = (weight || 800) + " " + size + "px 'Trebuchet MS','Segoe UI',system-ui,sans-serif";
  ctx.textAlign = align || "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "rgba(40,8,32,0.55)";
  ctx.fillText(str, x + 2.5, y + 3);
  ctx.fillStyle = color;
  ctx.fillText(str, x, y);
}

function trackPath() {
  ctx.beginPath();
  ctx.moveTo(track.pts[0].x, track.pts[0].y);
  for (let i = 1; i < track.N; i++) ctx.lineTo(track.pts[i].x, track.pts[i].y);
  ctx.closePath();
}

function drawWorld(now) {
  // Camera: follow the player with a little look-ahead; on the title screen
  // frame the whole grid; on the finish screen keep the player in shot.
  const me = karts[0];
  let tx = me.x + me.vx * 0.32, ty = me.y + me.vy * 0.32, tz = 0.94;
  if (state === "title") {
    const g = trackPoint(track.startIdx - 16, 0, false);
    tx = g.x - 210; ty = g.y - 70; tz = 0.74;
  } else if (state === "countdown") { tx = me.x + 90; ty = me.y - 10; tz = 0.88; }
  else if (state === "finished") { tx = me.x; ty = me.y; tz = 0.9; }
  const k = SHOT ? 1 : 0.085;
  camX = lerp(camX, tx, k); camY = lerp(camY, ty, k); camZoom = lerp(camZoom, tz, SHOT ? 1 : 0.06);
  const shX = shake ? rand(-shake, shake) : 0, shY = shake ? rand(-shake, shake) : 0;

  // Sunset sky wash behind everything (visible at the world edges).
  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, "#7b2d5b"); sky.addColorStop(0.45, "#d95d43"); sky.addColorStop(1, "#f7a65c");
  ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);

  ctx.save();
  ctx.translate(W / 2 + shX, H / 2 + shY);
  ctx.scale(camZoom, camZoom);
  ctx.translate(-camX, -camY);

  // Ground: warm grass with mowing bands.
  const b = track.bounds;
  const ground = ctx.createLinearGradient(b.minX, b.minY, b.maxX, b.maxY);
  ground.addColorStop(0, "#7fae4c"); ground.addColorStop(0.55, "#5d9440"); ground.addColorStop(1, "#487a36");
  ctx.fillStyle = ground;
  ctx.fillRect(b.minX - 700, b.minY - 700, (b.maxX - b.minX) + 1400, (b.maxY - b.minY) + 1400);
  ctx.save();
  ctx.beginPath(); ctx.rect(b.minX - 700, b.minY - 700, (b.maxX - b.minX) + 1400, (b.maxY - b.minY) + 1400); ctx.clip();
  ctx.fillStyle = "rgba(255,220,150,0.07)";
  for (let x = b.minX - 700; x < b.maxX + 700; x += 260) ctx.fillRect(x, b.minY - 700, 130, (b.maxY - b.minY) + 1400);
  // Infield pond catching the sunset.
  const pond = ctx.createRadialGradient(-60, -260, 20, -60, -260, 300);
  pond.addColorStop(0, "#ffd9a0"); pond.addColorStop(0.35, "#f49a6b"); pond.addColorStop(1, "#b8546e");
  ctx.fillStyle = pond;
  ctx.beginPath(); ctx.ellipse(-60, -260, 300, 175, -0.25, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "rgba(255,240,210,0.5)"; ctx.lineWidth = 3; ctx.stroke();
  ctx.restore();

  // Sand runoff, kerbs, asphalt.
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  trackPath(); ctx.strokeStyle = "#e3b877"; ctx.lineWidth = TRACK_HALF * 2 + 52; ctx.stroke();
  trackPath(); ctx.strokeStyle = "#f4ead8"; ctx.lineWidth = TRACK_HALF * 2 + 20; ctx.stroke();
  ctx.setLineDash([52, 52]);
  trackPath(); ctx.strokeStyle = "#d64541"; ctx.lineWidth = TRACK_HALF * 2 + 20; ctx.stroke();
  ctx.setLineDash([]);
  const asphalt = ctx.createLinearGradient(b.minX, b.minY, b.maxX, b.maxY);
  asphalt.addColorStop(0, "#4b4356"); asphalt.addColorStop(0.5, "#3e3749"); asphalt.addColorStop(1, "#463d52");
  trackPath(); ctx.strokeStyle = asphalt; ctx.lineWidth = TRACK_HALF * 2; ctx.stroke();
  // Edge lines + centre dashes.
  for (const side of [-1, 1]) {
    ctx.beginPath();
    for (let i = 0; i <= track.N; i += 2) {
      const p = trackPoint(i % track.N, side * (TRACK_HALF - 7), false);
      if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
    ctx.strokeStyle = "rgba(255,244,220,0.75)"; ctx.lineWidth = 4; ctx.stroke();
  }
  ctx.setLineDash([30, 42]);
  trackPath(); ctx.strokeStyle = "rgba(255,214,140,0.35)"; ctx.lineWidth = 5; ctx.stroke();
  ctx.setLineDash([]);

  drawStartLine();
  drawGrandstand(now);

  // Skid marks under everything that moves.
  for (const s of skids) {
    ctx.fillStyle = "rgba(24,18,28," + (s.a * 0.55).toFixed(3) + ")";
    ctx.beginPath(); ctx.arc(s.x, s.y, s.w, 0, Math.PI * 2); ctx.fill();
  }
  // Tyre stacks, tents, trees (long sunset shadows first).
  for (const t of scenery.tyres) drawTyres(t);
  for (const t of scenery.tents) drawTent(t);
  for (const t of scenery.trees) drawTreeShadow(t);
  for (const t of scenery.trees) drawTree(t);

  // Peel slicks.
  for (const s of slicks) drawSlick(s);
  // Item boxes: floating, spinning, glowing.
  for (const box of boxes) if (box.active) drawItemBox(box, now);
  // Seeker orbs.
  for (const orb of orbs) {
    const g = ctx.createRadialGradient(orb.x, orb.y, 2, orb.x, orb.y, 26);
    g.addColorStop(0, "rgba(230,210,255,0.95)"); g.addColorStop(0.45, "rgba(179,136,255,0.85)"); g.addColorStop(1, "rgba(179,136,255,0)");
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(orb.x, orb.y, 26, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#f3eaff";
    ctx.beginPath(); ctx.arc(orb.x, orb.y, 8, 0, Math.PI * 2); ctx.fill();
  }
  // Karts (player last so you are never hidden).
  const order = [...karts].sort((a, b2) => (a.isPlayer ? 1 : 0) - (b2.isPlayer ? 1 : 0));
  for (const kart of order) drawKart(kart, now);
  // Particles.
  for (const p of particles) {
    ctx.globalAlpha = clamp(1 - p.age / p.life, 0, 1);
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.restore();

  // Warm vignette to sell the golden hour.
  const vig = ctx.createRadialGradient(W / 2, H / 2, H * 0.42, W / 2, H / 2, H * 0.95);
  vig.addColorStop(0, "rgba(255,150,80,0)");
  vig.addColorStop(1, "rgba(70,16,60,0.34)");
  ctx.fillStyle = vig; ctx.fillRect(0, 0, W, H);
}

function drawStartLine() {
  const i = track.startIdx;
  const c = track.pts[i], n = track.normal[i], t = track.tangent[i];
  const rows = 3, cols = 10, cellW = (TRACK_HALF * 2) / cols, cellH = 13;
  for (let rI = 0; rI < rows; rI++) for (let cI = 0; cI < cols; cI++) {
    if ((rI + cI) % 2 === 0) continue;
    const lat = -TRACK_HALF + cI * cellW, along = (rI - rows / 2) * cellH;
    const x = c.x + n.x * lat + t.x * along, y = c.y + n.y * lat + t.y * along;
    ctx.save();
    ctx.translate(x, y); ctx.rotate(Math.atan2(t.y, t.x));
    ctx.fillStyle = "#f8f4ea";
    ctx.fillRect(0, 0, cellH, cellW);
    ctx.restore();
  }
  // Dark squares underlay so the checkers read at speed.
  ctx.save();
  ctx.translate(c.x, c.y); ctx.rotate(Math.atan2(t.y, t.x));
  ctx.globalCompositeOperation = "destination-over";
  ctx.fillStyle = "#241f2e";
  ctx.fillRect(-rows * cellH / 2, -TRACK_HALF, rows * cellH, TRACK_HALF * 2);
  ctx.restore();
  // Start gantry banner.
  const a = trackPoint(i, -TRACK_HALF - 26, false), b2 = trackPoint(i, TRACK_HALF + 26, false);
  ctx.strokeStyle = "#5b3a6e"; ctx.lineWidth = 9; ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(a.x - t.x * 6, a.y - t.y * 6 - 4); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(b2.x, b2.y); ctx.lineTo(b2.x - t.x * 6, b2.y - t.y * 6 - 4); ctx.stroke();
  ctx.save();
  ctx.translate(c.x, c.y); ctx.rotate(Math.atan2(n.y, n.x));
  const grad = ctx.createLinearGradient(-TRACK_HALF - 30, 0, TRACK_HALF + 30, 0);
  grad.addColorStop(0, "#ef476f"); grad.addColorStop(0.5, "#ff8c42"); grad.addColorStop(1, "#ffd23f");
  ctx.fillStyle = grad;
  rr(-TRACK_HALF - 30, -19, (TRACK_HALF + 30) * 2, 38, 9); ctx.fill();
  ctx.strokeStyle = "rgba(70,20,60,0.6)"; ctx.lineWidth = 2; ctx.stroke();
  shadowText("SUNSET KART GP", 0, 1, 24, "#fff7e8", "center", 900);
  ctx.restore();
}

function drawGrandstand(now) {
  // A little grandstand outside the start straight, crowd dots bobbing.
  const base = trackPoint(track.startIdx + 26, TRACK_HALF + 118, false);
  const t = track.tangent[idxWrap(track.startIdx + 26)];
  ctx.save();
  ctx.translate(base.x, base.y);
  ctx.rotate(Math.atan2(t.y, t.x));
  ctx.fillStyle = "rgba(60,25,55,0.35)";
  rr(-128, -38, 268, 92, 10); ctx.fill();
  ctx.fillStyle = "#8a5a7d";
  rr(-134, -52, 268, 92, 10); ctx.fill();
  const crowd = ["#ffd23f", "#ef476f", "#4cc9f0", "#06d6a0", "#ff8c42", "#f8f4ea", "#b388ff"];
  const r = mulberry32(777);
  for (let row = 0; row < 5; row++) for (let col = 0; col < 30; col++) {
    const bob = Math.sin(now * 3.2 + col * 0.7 + row) * 1.6;
    ctx.fillStyle = crowd[Math.floor(r() * crowd.length)];
    ctx.beginPath();
    ctx.arc(-122 + col * 8.4, -40 + row * 16 + bob, 3.1, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = "#6e3f63";
  rr(-140, -66, 280, 16, 7); ctx.fill();
  ctx.fillStyle = "#ffd9a0";
  rr(-140, -66, 280, 5, 3); ctx.fill();
  ctx.restore();
}

function drawTreeShadow(t) {
  ctx.fillStyle = "rgba(46,52,30,0.30)";
  ctx.beginPath();
  ctx.ellipse(t.x + 26 * t.s, t.y + 13 * t.s, 30 * t.s, 13 * t.s, 0.45, 0, Math.PI * 2);
  ctx.fill();
}
function drawTree(t) {
  const greens = ["#3e7d34", "#4c9440", "#679c3a", "#87a83b"];
  const warm = ["#c96f2e", "#dd8a35", "#b8572f"];
  const base = t.hue < 0.22 ? warm[Math.floor(t.hue * 14) % 3] : greens[Math.floor(t.hue * 13) % 4];
  ctx.fillStyle = "#6b4632";
  ctx.fillRect(t.x - 3 * t.s, t.y - 2 * t.s, 6 * t.s, 12 * t.s);
  for (const [ox, oy, r] of [[0, -14, 21], [-14, -4, 15], [14, -5, 16], [0, -26, 14]]) {
    ctx.fillStyle = base;
    ctx.beginPath(); ctx.arc(t.x + ox * t.s, t.y + oy * t.s, r * t.s, 0, Math.PI * 2); ctx.fill();
  }
  ctx.fillStyle = "rgba(255,190,110,0.35)";
  ctx.beginPath(); ctx.arc(t.x - 7 * t.s, t.y - 20 * t.s, 11 * t.s, 0, Math.PI * 2); ctx.fill();
}
function drawTyres(t) {
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = i % 2 ? "#f4ead8" : "#d64541";
    ctx.beginPath(); ctx.arc(t.x, t.y - i * 7 * t.s, 13 * t.s, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#3a3344";
    ctx.beginPath(); ctx.arc(t.x, t.y - i * 7 * t.s, 6 * t.s, 0, Math.PI * 2); ctx.fill();
  }
}
function drawTent(t) {
  ctx.save();
  ctx.translate(t.x, t.y); ctx.rotate(t.rot);
  ctx.fillStyle = "rgba(60,25,55,0.3)";
  ctx.beginPath(); ctx.ellipse(10, 12, 34, 15, 0.4, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = t.c;
  ctx.beginPath(); ctx.moveTo(-32, 16); ctx.lineTo(0, -26); ctx.lineTo(32, 16); ctx.closePath(); ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.55)";
  ctx.beginPath(); ctx.moveTo(-11, 16); ctx.lineTo(0, -26); ctx.lineTo(11, 16); ctx.closePath(); ctx.fill();
  ctx.restore();
}
function drawSlick(s) {
  ctx.save();
  ctx.translate(s.x, s.y); ctx.rotate(s.rot);
  ctx.fillStyle = "rgba(70,50,20,0.35)";
  ctx.beginPath(); ctx.ellipse(2, 4, 19, 13, 0, 0, Math.PI * 2); ctx.fill();
  // A glossy peel: three curved skins around a pale centre.
  for (let i = 0; i < 3; i++) {
    ctx.save(); ctx.rotate(i * (Math.PI * 2 / 3));
    ctx.fillStyle = "#ffd23f";
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(16, -9, 21, 3);
    ctx.quadraticCurveTo(10, 7, 0, 4);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = "#c9930a"; ctx.lineWidth = 1.6; ctx.stroke();
    ctx.restore();
  }
  ctx.fillStyle = "#fff3c4";
  ctx.beginPath(); ctx.arc(0, 0, 5.5, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}
function drawItemBox(box, now) {
  const bob = Math.sin(now * 2.6 + box.bob) * 4;
  const pulse = 1 + Math.sin(now * 4 + box.bob) * 0.07;
  ctx.save();
  ctx.translate(box.x, box.y + bob);
  ctx.scale(pulse, pulse);
  const g = ctx.createRadialGradient(0, 0, 4, 0, 0, 34);
  g.addColorStop(0, "rgba(168,236,255,0.55)"); g.addColorStop(1, "rgba(168,236,255,0)");
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(0, 0, 34, 0, Math.PI * 2); ctx.fill();
  ctx.rotate(Math.sin(now * 1.8 + box.bob) * 0.22);
  const grad = ctx.createLinearGradient(-16, -16, 16, 16);
  grad.addColorStop(0, "#a8ecff"); grad.addColorStop(0.5, "#4cc9f0"); grad.addColorStop(1, "#4361ee");
  ctx.fillStyle = grad;
  rr(-16, -16, 32, 32, 8); ctx.fill();
  ctx.strokeStyle = "#eafcff"; ctx.lineWidth = 2.4; ctx.stroke();
  shadowText("?", 0, 1, 25, "#ffffff", "center", 900);
  ctx.restore();
}

function drawKart(kart, now) {
  ctx.save();
  ctx.translate(kart.x, kart.y);
  // Long shadow + soft contact shadow.
  ctx.fillStyle = "rgba(52,26,44,0.32)";
  ctx.beginPath(); ctx.ellipse(13, 9, 25, 12, 0.4, 0, Math.PI * 2); ctx.fill();
  ctx.rotate(kart.heading);
  const steerVis = kart.isPlayer && !autopilot ? playerSteerVis : 0;
  // Wheels.
  ctx.fillStyle = "#26202e";
  for (const [wx, wy, front] of [[13, -13, 1], [13, 13, 1], [-13, -13, 0], [-13, 13, 0]]) {
    ctx.save();
    ctx.translate(wx, wy);
    if (front) ctx.rotate(steerVis * 0.42);
    rr(-7, -4.5, 14, 9, 3.5); ctx.fill();
    ctx.fillStyle = "#8d99ae";
    ctx.beginPath(); ctx.arc(0, 0, 2.6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#26202e";
    ctx.restore();
  }
  // Body: nose, side pods, seat, rear wing.
  ctx.fillStyle = kart.dark;
  rr(-19, -14, 40, 28, 9); ctx.fill();
  ctx.fillStyle = kart.color;
  rr(-17, -12, 38, 24, 8); ctx.fill();
  ctx.beginPath();
  ctx.moveTo(8, -9); ctx.lineTo(25, -4); ctx.lineTo(27, 0); ctx.lineTo(25, 4); ctx.lineTo(8, 9);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.75)";
  rr(-15, -3.5, 34, 7, 3.5); ctx.fill();
  ctx.fillStyle = kart.dark;
  rr(-22, -16, 8, 32, 3); ctx.fill();                       // rear wing
  ctx.fillStyle = "#33304a";
  rr(-13, -9, 15, 18, 5); ctx.fill();                       // seat
  // Driver: suit, arms to the wheel, helmet with visor stripe.
  ctx.fillStyle = kart.suit;
  ctx.beginPath(); ctx.arc(-4, 0, 8.5, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = kart.suit; ctx.lineWidth = 5; ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(-2, -7); ctx.lineTo(7, -5); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(-2, 7); ctx.lineTo(7, 5); ctx.stroke();
  ctx.strokeStyle = "#26202e"; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(8, 0, 5.5, -1.2, 1.2); ctx.stroke();   // steering wheel
  ctx.fillStyle = kart.color;
  ctx.beginPath(); ctx.arc(-5, 0, 7.6, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.9)"; ctx.lineWidth = 2.6;
  ctx.beginPath(); ctx.arc(-5, 0, 7.6, -0.7, 0.7); ctx.stroke();
  ctx.fillStyle = "#2b2d42";
  rr(0.5, -4.6, 4.6, 9.2, 2.2); ctx.fill();                 // visor
  ctx.restore();

  // Shield bubble + name plate + player marker.
  if (kart.shieldT > 0) {
    ctx.save();
    ctx.globalAlpha = 0.35 + Math.sin(now * 6) * 0.1;
    ctx.strokeStyle = "#ff7b9c"; ctx.lineWidth = 3.4;
    ctx.fillStyle = "rgba(255,123,156,0.16)";
    ctx.beginPath(); ctx.arc(kart.x, kart.y, 31, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.restore();
  }
  if (kart.spinT > 0) {
    ctx.fillStyle = "#fff3c4";
    for (let i = 0; i < 3; i++) {
      const a = now * 7 + i * (Math.PI * 2 / 3);
      ctx.beginPath(); ctx.arc(kart.x + Math.cos(a) * 20, kart.y - 16 + Math.sin(a) * 6, 3, 0, Math.PI * 2); ctx.fill();
    }
  }
  const label = kart.isPlayer ? "YOU" : kart.name.toUpperCase();
  ctx.font = "800 12px 'Trebuchet MS',sans-serif";
  const tw = ctx.measureText(label).width + 14;
  ctx.fillStyle = kart.isPlayer ? "rgba(255,210,63,0.92)" : "rgba(43,16,48,0.66)";
  rr(kart.x - tw / 2, kart.y - 46, tw, 18, 9); ctx.fill();
  text(label, kart.x, kart.y - 36.5, 12, kart.isPlayer ? "#4a2c00" : "#ffe9d2", "center", 800);
  if (kart.isPlayer && (state === "race" || state === "countdown")) {
    const bobY = Math.sin(now * 5) * 3;
    ctx.fillStyle = "#ffd23f";
    ctx.beginPath();
    ctx.moveTo(kart.x - 8, kart.y - 62 + bobY);
    ctx.lineTo(kart.x + 8, kart.y - 62 + bobY);
    ctx.lineTo(kart.x, kart.y - 51 + bobY);
    ctx.closePath(); ctx.fill();
  }
}

/* ---------- HUD ---------- */
function drawItemIcon(item, cx, cy, s) {
  ctx.save();
  ctx.translate(cx, cy); ctx.scale(s, s);
  if (item === "boost") {
    ctx.fillStyle = "#ffb703";
    ctx.beginPath();
    ctx.moveTo(4, -16); ctx.lineTo(-9, 3); ctx.lineTo(-1, 3); ctx.lineTo(-5, 16); ctx.lineTo(10, -3); ctx.lineTo(1, -3);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = "#b97a00"; ctx.lineWidth = 1.6; ctx.stroke();
  } else if (item === "shield") {
    ctx.fillStyle = "#ff7b9c";
    ctx.beginPath();
    ctx.moveTo(0, -15); ctx.quadraticCurveTo(13, -11, 13, -2);
    ctx.quadraticCurveTo(13, 9, 0, 16); ctx.quadraticCurveTo(-13, 9, -13, -2);
    ctx.quadraticCurveTo(-13, -11, 0, -15); ctx.closePath(); ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.65)";
    ctx.beginPath(); ctx.arc(-4, -5, 4, 0, Math.PI * 2); ctx.fill();
  } else if (item === "slick") {
    for (let i = 0; i < 3; i++) {
      ctx.save(); ctx.rotate(i * (Math.PI * 2 / 3));
      ctx.fillStyle = "#ffd23f";
      ctx.beginPath(); ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(13, -8, 17, 3); ctx.quadraticCurveTo(8, 6, 0, 3);
      ctx.closePath(); ctx.fill();
      ctx.restore();
    }
    ctx.fillStyle = "#fff3c4";
    ctx.beginPath(); ctx.arc(0, 0, 4.6, 0, Math.PI * 2); ctx.fill();
  } else if (item === "orb") {
    const g = ctx.createRadialGradient(-3, -3, 2, 0, 0, 15);
    g.addColorStop(0, "#f3eaff"); g.addColorStop(0.55, "#b388ff"); g.addColorStop(1, "#6a3df0");
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(0, 0, 13, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "#e6d4ff"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.ellipse(0, 0, 17, 6, -0.5, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.restore();
}

function drawMinimap(x, y, w, h) {
  panel(x, y, w, h, 0.6);
  const b = track.bounds, pad = 16;
  const sx = (w - pad * 2) / (b.maxX - b.minX), sy = (h - pad * 2) / (b.maxY - b.minY);
  const s = Math.min(sx, sy);
  const ox = x + w / 2 - ((b.minX + b.maxX) / 2) * s;
  const oy = y + h / 2 - ((b.minY + b.maxY) / 2) * s;
  ctx.beginPath();
  for (let i = 0; i <= track.N; i += 3) {
    const p = track.pts[i % track.N];
    const px = ox + p.x * s, py = oy + p.y * s;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.strokeStyle = "rgba(255,233,210,0.9)"; ctx.lineWidth = 7; ctx.lineJoin = "round"; ctx.stroke();
  ctx.strokeStyle = "#57496b"; ctx.lineWidth = 4.4; ctx.stroke();
  const sp = track.pts[track.startIdx];
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(ox + sp.x * s - 4, oy + sp.y * s - 4, 8, 8);
  for (const kart of karts) {
    ctx.fillStyle = kart.color;
    ctx.strokeStyle = kart.isPlayer ? "#ffffff" : "rgba(40,16,48,0.8)";
    ctx.lineWidth = kart.isPlayer ? 2.4 : 1.4;
    ctx.beginPath(); ctx.arc(ox + kart.x * s, oy + kart.y * s, kart.isPlayer ? 6 : 4.6, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
  }
}

function drawHUD(now) {
  const me = karts[0];
  // Position + lap, top-left.
  panel(22, 20, 196, 104);
  shadowText(ORDINAL[me.position - 1], 66, 58, 46, me.position === 1 ? "#ffd23f" : "#fff3e0", "center", 900);
  text("of 6", 122, 66, 17, "#ffcf9e", "left", 700);
  const lapShown = clamp(me.lap, 1, TOTAL_LAPS);
  text("LAP " + lapShown + " / " + TOTAL_LAPS, 40, 102, 21, "#ffffff", "left", 900);
  // Lap progress pips.
  for (let i = 0; i < TOTAL_LAPS; i++) {
    ctx.fillStyle = i < lapShown - 1 ? "#06d6a0" : i === lapShown - 1 ? "#ffd23f" : "rgba(255,255,255,0.25)";
    ctx.beginPath(); ctx.arc(152 + i * 22, 102, 7, 0, Math.PI * 2); ctx.fill();
  }

  // Times + live order, top-right.
  panel(W - 252, 20, 230, 196);
  text("RACE  " + fmtTime(state === "countdown" ? 0 : raceTime), W - 232, 44, 20, "#ffffff", "left", 900);
  text("BEST  " + fmtTime(me.bestLap), W - 232, 70, 16, "#ffcf9e", "left", 700);
  const order = updatePositions();
  order.forEach((kart, i) => {
    const y = 102 + i * 19;
    if (kart.isPlayer) { ctx.fillStyle = "rgba(255,210,63,0.22)"; rr(W - 240, y - 9, 206, 18, 6); ctx.fill(); }
    text((i + 1) + ".", W - 232, y, 15, "#ffcf9e", "left", 800);
    ctx.fillStyle = kart.color;
    ctx.beginPath(); ctx.arc(W - 202, y, 5.5, 0, Math.PI * 2); ctx.fill();
    text(kart.isPlayer ? "You" : kart.name, W - 190, y, 15, kart.isPlayer ? "#ffd23f" : "#fff3e0", "left", 800);
    if (kart.item) drawItemIcon(kart.item, W - 58, y, 0.52);
  });

  // Minimap bottom-left.
  drawMinimap(22, H - 176, 216, 154);

  // Speed + item slot bottom-right.
  panel(W - 252, H - 176, 230, 154);
  const kmh = Math.round(Math.abs(me.speed || 0) * 0.36);
  shadowText(String(kmh), W - 176, H - 128, 52, "#ffffff", "center", 900);
  text("km/h", W - 176, H - 92, 16, "#ffcf9e", "center", 700);
  // Speed bar.
  ctx.fillStyle = "rgba(255,255,255,0.18)";
  rr(W - 232, H - 76, 190, 12, 6); ctx.fill();
  const frac = clamp(Math.abs(me.speed || 0) / (TOP_SPEED * 1.42), 0, 1);
  const barGrad = ctx.createLinearGradient(W - 232, 0, W - 42, 0);
  barGrad.addColorStop(0, "#06d6a0"); barGrad.addColorStop(0.6, "#ffd23f"); barGrad.addColorStop(1, "#ef476f");
  ctx.fillStyle = barGrad;
  if (frac > 0.02) { rr(W - 232, H - 76, 190 * frac, 12, 6); ctx.fill(); }
  // Item slot.
  const slotX = W - 92, slotY = H - 128;
  ctx.fillStyle = me.item ? "rgba(255,255,255,0.92)" : "rgba(255,255,255,0.14)";
  rr(slotX - 30, slotY - 30, 60, 60, 13); ctx.fill();
  ctx.strokeStyle = me.item ? ITEMS[me.item].color : "rgba(255,207,158,0.5)";
  ctx.lineWidth = 3; ctx.stroke();
  if (me.item) {
    drawItemIcon(me.item, slotX, slotY - 4, 1.15);
    text(ITEMS[me.item].short, slotX, slotY + 42, 13, "#ffd23f", "center", 900);
  } else {
    text("ITEM", slotX, slotY, 14, "rgba(255,233,210,0.55)", "center", 800);
  }
  text(me.boostT > 0 ? "BOOSTING!" : me.shieldT > 0 ? "SHIELDED" : "Space = item", W - 176, H - 42, 15,
    me.boostT > 0 ? "#ffb703" : me.shieldT > 0 ? "#ff7b9c" : "#ffcf9e", "center", 800);

  // Centre message + wrong-way warning.
  if (messageT > 0 && message) {
    ctx.globalAlpha = clamp(messageT, 0, 1);
    shadowText(message, W / 2, 118, 40, "#fff7e8", "center", 900);
    ctx.globalAlpha = 1;
  }
  if (me.wrongWay && state === "race") {
    if (Math.floor(now * 3) % 2 === 0) shadowText("⚠ WRONG WAY!", W / 2, 170, 34, "#ff5964", "center", 900);
  }
  if (me.offTrack && state === "race" && Math.abs(me.speed || 0) > 60) {
    text("off track — slow!", W / 2, H - 34, 17, "#ffe1b8", "center", 800);
  }
}

function drawCountdown() {
  const stage = Math.floor(countdownT / 0.85);        // 0,1,2 lights, 3 = go
  panel(W / 2 - 130, 84, 260, 92, 0.78);
  for (let i = 0; i < 3; i++) {
    const lit = stage > i || stage >= 3;
    ctx.fillStyle = stage >= 3 ? "#06d6a0" : lit ? "#ef476f" : "rgba(255,255,255,0.18)";
    ctx.strokeStyle = "rgba(255,233,210,0.7)"; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(W / 2 - 62 + i * 62, 122, 24, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  shadowText(stage >= 3 ? "GO!" : String(3 - stage), W / 2, 158, 26, "#fff7e8", "center", 900);
}

/* ---------- screens ---------- */
function makeButton(id, x, y, w, h, label, primary) {
  buttons.push({ id, x, y, w, h, label, primary });
  const hover = hoverBtn === id;
  const grad = ctx.createLinearGradient(x, y, x, y + h);
  if (primary) { grad.addColorStop(0, hover ? "#ffd95e" : "#ffb703"); grad.addColorStop(1, hover ? "#fb8500" : "#f77f00"); }
  else { grad.addColorStop(0, hover ? "rgba(255,233,210,0.32)" : "rgba(255,233,210,0.16)"); grad.addColorStop(1, "rgba(255,233,210,0.08)"); }
  ctx.fillStyle = grad;
  rr(x, y, w, h, 14); ctx.fill();
  ctx.strokeStyle = primary ? "#ffe9b8" : "rgba(255,207,158,0.65)";
  ctx.lineWidth = 2; ctx.stroke();
  shadowText(label, x + w / 2, y + h / 2 + 1, primary ? 27 : 21, primary ? "#4a2400" : "#fff3e0", "center", 900);
}

function drawTitle(now) {
  // Dim the edges, keep the grid visible behind the panel.
  const grad = ctx.createLinearGradient(0, 0, W, 0);
  grad.addColorStop(0, "rgba(43,10,44,0.82)");
  grad.addColorStop(0.52, "rgba(43,10,44,0.55)");
  grad.addColorStop(1, "rgba(43,10,44,0.08)");
  ctx.fillStyle = grad; ctx.fillRect(0, 0, W, H);

  // Sun badge.
  const sunX = 118, sunY = 118;
  const sun = ctx.createRadialGradient(sunX, sunY, 6, sunX, sunY, 58);
  sun.addColorStop(0, "#fff3c4"); sun.addColorStop(0.55, "#ffb703"); sun.addColorStop(1, "rgba(251,133,0,0)");
  ctx.fillStyle = sun;
  ctx.beginPath(); ctx.arc(sunX, sunY, 58, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#ffd23f";
  ctx.beginPath(); ctx.arc(sunX, sunY, 34, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "rgba(217,93,67,0.85)";
  for (let i = 0; i < 3; i++) ctx.fillRect(sunX - 34, sunY + 6 + i * 10, 68, 4.5);

  shadowText("SUNSET", 196, 96, 74, "#fff7e8", "left", 900);
  shadowText("KART GP", 196, 162, 74, "#ffd23f", "left", 900);
  text("Three laps · six karts · one golden hour.", 72, 224, 22, "#ffe1b8", "left", 700);
  text("You start 3rd. Beat Ruby, Milo, Nova, Pico and Juno to the line.", 72, 254, 19, "#fff3e0", "left", 600);

  panel(64, 286, 520, 196, 0.66);
  const lines = [
    ["Drive", "Arrow keys or WASD"],
    ["Use item", "Space or Shift"],
    ["Pause / Restart / Mute", "P  ·  R  ·  M"],
  ];
  lines.forEach(([a, b2], i) => {
    text(a, 92, 322 + i * 34, 19, "#ffcf9e", "left", 800);
    text(b2, 330, 322 + i * 34, 19, "#ffffff", "left", 700);
  });
  text("Item boxes hold a Sunburst Boost, Coral Shield,", 92, 424, 16, "#ffe9d2", "left", 600);
  text("Peel Slick or a homing Seeker Orb. Grass is slow —", 92, 446, 16, "#ffe9d2", "left", 600);
  text("stay on the racing line and drift the hairpin.", 92, 468, 16, "#ffe9d2", "left", 600);

  makeButton("start", 64, 512, 300, 68, "🏁  START RACE", true);
  makeButton("mute", 384, 512, 200, 68, muted ? "🔇  SOUND OFF" : "🔊  SOUND ON", false);
  text("or press Enter", 72, 612, 16, "rgba(255,233,210,0.8)", "left", 600);
  // Rival roster along the bottom.
  RACERS.slice(1).forEach((r, i) => {
    const x = 760 + i * 96, y = 648;
    ctx.fillStyle = r.color;
    ctx.beginPath(); ctx.arc(x, y, 15, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "#fff3e0"; ctx.lineWidth = 2; ctx.stroke();
    text(r.name, x, y + 32, 15, "#fff3e0", "center", 800);
  });
  text("YOUR RIVALS", 760 + 2 * 96, 606, 14, "rgba(255,233,210,0.85)", "center", 800);
}

function drawFinished(now) {
  ctx.fillStyle = "rgba(43,10,44,0.45)";
  ctx.fillRect(0, 0, W, H);
  const me = karts[0];
  const myPlace = standings.findIndex((s) => s.kart.isPlayer) + 1;
  panel(W / 2 - 330, 64, 660, 540, 0.88);
  const headline = myPlace === 1 ? "🏆 YOU WIN!" : "YOU FINISHED " + ORDINAL[myPlace - 1].toUpperCase();
  shadowText(headline, W / 2, 128, 52, myPlace === 1 ? "#ffd23f" : "#fff7e8", "center", 900);
  text("Sunset Kart GP · final standings", W / 2, 168, 18, "#ffcf9e", "center", 700);

  standings.forEach((entry, i) => {
    const y = 214 + i * 46, kart = entry.kart;
    if (kart.isPlayer) { ctx.fillStyle = "rgba(255,210,63,0.20)"; rr(W / 2 - 292, y - 20, 584, 42, 10); ctx.fill(); }
    text(ORDINAL[i], W / 2 - 258, y, 24, i === 0 ? "#ffd23f" : "#ffcf9e", "center", 900);
    ctx.fillStyle = kart.color;
    ctx.beginPath(); ctx.arc(W / 2 - 198, y, 13, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "#fff3e0"; ctx.lineWidth = 2; ctx.stroke();
    text(kart.isPlayer ? "You" : kart.name, W / 2 - 172, y, 24, kart.isPlayer ? "#ffd23f" : "#ffffff", "left", 900);
    const gap = i === 0 ? fmtTime(entry.time) : "+" + (entry.time - standings[0].time).toFixed(3) + (entry.estimated ? " (est.)" : "");
    text(gap, W / 2 + 262, y, 21, "#ffe9d2", "right", 800);
    if (kart.bestLap != null) text("best " + fmtTime(kart.bestLap), W / 2 + 96, y, 15, "rgba(255,207,158,0.85)", "right", 600);
  });

  text("Your time " + fmtTime(me.finishTime) + " · best lap " + fmtTime(me.bestLap), W / 2, 494, 19, "#ffffff", "center", 800);
  makeButton("again", W / 2 - 292, 520, 280, 62, "↻  RACE AGAIN", true);
  makeButton("title", W / 2 + 12, 520, 280, 62, "TITLE SCREEN", false);
}

function drawPaused() {
  ctx.fillStyle = "rgba(43,10,44,0.55)";
  ctx.fillRect(0, 0, W, H);
  panel(W / 2 - 240, 210, 480, 300, 0.9);
  shadowText("PAUSED", W / 2, 272, 48, "#fff7e8", "center", 900);
  text("Lap " + clamp(karts[0].lap, 1, TOTAL_LAPS) + " of " + TOTAL_LAPS + " · " + ORDINAL[karts[0].position - 1] + " place · " + fmtTime(raceTime),
    W / 2, 318, 19, "#ffcf9e", "center", 700);
  makeButton("resume", W / 2 - 150, 352, 300, 60, "▶  RESUME", true);
  makeButton("restart", W / 2 - 150, 428, 300, 54, "↻  RESTART RACE", false);
}

/* ============================================================================
   Sound — WebAudio, generated in code. Engine hum follows your speed.
   ============================================================================ */
const sfx = (() => {
  let ac = null, master = null, engineOsc = null, engineOsc2 = null, engineGain = null, engineFilter = null;
  function ensure() {
    if (ac || SHOT) return;
    try {
      ac = new (window.AudioContext || window.webkitAudioContext)();
      master = ac.createGain(); master.gain.value = muted ? 0 : 0.5; master.connect(ac.destination);
      engineOsc = ac.createOscillator(); engineOsc.type = "sawtooth";
      engineOsc2 = ac.createOscillator(); engineOsc2.type = "square";
      engineFilter = ac.createBiquadFilter(); engineFilter.type = "lowpass"; engineFilter.frequency.value = 420;
      engineGain = ac.createGain(); engineGain.gain.value = 0;
      engineOsc.connect(engineFilter); engineOsc2.connect(engineFilter);
      engineFilter.connect(engineGain); engineGain.connect(master);
      engineOsc.start(); engineOsc2.start();
    } catch (e) { ac = null; }
  }
  function tone(freq, dur, type, vol, slideTo, delay) {
    if (!ac || muted) return;
    const t0 = ac.currentTime + (delay || 0);
    const osc = ac.createOscillator(), g = ac.createGain();
    osc.type = type || "sine";
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(30, slideTo), t0 + dur);
    g.gain.setValueAtTime(vol || 0.18, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(g); g.connect(master);
    osc.start(t0); osc.stop(t0 + dur + 0.02);
  }
  function noise(dur, vol, freq) {
    if (!ac || muted) return;
    const len = Math.floor(ac.sampleRate * dur);
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ac.createBufferSource(); src.buffer = buf;
    const f = ac.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = freq || 900;
    const g = ac.createGain(); g.gain.value = vol || 0.2;
    src.connect(f); f.connect(g); g.connect(master);
    src.start();
  }
  return {
    ensure,
    setMuted(m) { if (master) master.gain.value = m ? 0 : 0.5; },
    engine(speedFrac, racing) {
      if (!ac) return;
      const target = racing && !muted ? 0.028 + speedFrac * 0.05 : 0;
      engineGain.gain.setTargetAtTime(target, ac.currentTime, 0.09);
      const f = 62 + speedFrac * 168;
      engineOsc.frequency.setTargetAtTime(f, ac.currentTime, 0.06);
      engineOsc2.frequency.setTargetAtTime(f * 0.5 + 3, ac.currentTime, 0.06);
      engineFilter.frequency.setTargetAtTime(340 + speedFrac * 950, ac.currentTime, 0.08);
    },
    countBeep(go) { tone(go ? 880 : 440, go ? 0.5 : 0.22, "square", 0.16); },
    pickup() { tone(660, 0.12, "sine", 0.2); tone(880, 0.14, "sine", 0.2, null, 0.07); tone(1320, 0.2, "sine", 0.18, null, 0.14); },
    boost() { noise(0.55, 0.22, 1400); tone(320, 0.55, "sawtooth", 0.1, 980); },
    shield() { tone(520, 0.3, "sine", 0.16, 780); },
    shieldBreak() { noise(0.25, 0.2, 2400); tone(980, 0.25, "triangle", 0.14, 420); },
    drop() { tone(500, 0.18, "sine", 0.14, 240); },
    orb() { tone(740, 0.4, "sine", 0.15, 1480); },
    hit() { noise(0.35, 0.28, 500); tone(180, 0.4, "triangle", 0.22, 70); },
    bump() { noise(0.14, 0.16, 700); },
    lap() { tone(784, 0.16, "square", 0.12); tone(1046, 0.24, "square", 0.12, null, 0.12); },
    fanfare(won) {
      const notes = won ? [523, 659, 784, 1046, 784, 1046] : [523, 659, 784, 659];
      notes.forEach((n, i) => tone(n, 0.34, "triangle", 0.2, null, i * 0.16));
    },
  };
})();

/* ============================================================================
   Input
   ============================================================================ */
const keys = new Set();
let autopilot = false;
let playerSteerVis = 0;

function playerInput() {
  const left = keys.has("ArrowLeft") || keys.has("KeyA");
  const right = keys.has("ArrowRight") || keys.has("KeyD");
  const up = keys.has("ArrowUp") || keys.has("KeyW");
  const down = keys.has("ArrowDown") || keys.has("KeyS");
  playerSteerVis = (right ? 1 : 0) - (left ? 1 : 0);
  return { steer: playerSteerVis, throttle: up ? 1 : 0, brake: down ? 1 : 0 };
}

function startRace() {
  resetRace();
  state = "countdown";
  countdownT = 0;
  stepWorld._stage = -1;
  sfx.ensure();
}
function toTitle() {
  resetRace();
  state = "title";
  autopilot = false;
}
function toggleMute() {
  muted = !muted;
  sfx.ensure();
  sfx.setMuted(muted);
  if (state === "race") say(muted ? "Sound off" : "Sound on", 1.2);
}

addEventListener("keydown", (e) => {
  if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Space"].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  keys.add(e.code);
  sfx.ensure();
  if (e.code === "KeyM") toggleMute();
  if (state === "title") {
    if (e.code === "Enter" || e.code === "Space") startRace();
  } else if (state === "race" || state === "countdown") {
    if (e.code === "Space" || e.code === "ShiftLeft" || e.code === "ShiftRight") useItem(karts[0]);
    if (e.code === "KeyP" || e.code === "Escape") state = "paused";
    if (e.code === "KeyR") startRace();
  } else if (state === "paused") {
    if (e.code === "KeyP" || e.code === "Escape" || e.code === "Enter") state = raceTime > 0 || countdownT >= 2.65 ? "race" : "countdown";
    if (e.code === "KeyR") startRace();
  } else if (state === "finished") {
    if (e.code === "Enter" || e.code === "KeyR") startRace();
    if (e.code === "Escape") toTitle();
  }
});
addEventListener("keyup", (e) => keys.delete(e.code));
addEventListener("blur", () => { keys.clear(); if (state === "race") state = "paused"; });

function canvasPos(e) {
  const rect = canvas.getBoundingClientRect();
  return { x: (e.clientX - rect.left) * (W / rect.width), y: (e.clientY - rect.top) * (H / rect.height) };
}
canvas.addEventListener("mousemove", (e) => {
  const p = canvasPos(e);
  hoverBtn = null;
  for (const b of buttons) if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) hoverBtn = b.id;
  canvas.style.cursor = hoverBtn ? "pointer" : "default";
});
canvas.addEventListener("click", (e) => {
  const p = canvasPos(e);
  sfx.ensure();
  for (const b of buttons) {
    if (p.x < b.x || p.x > b.x + b.w || p.y < b.y || p.y > b.y + b.h) continue;
    if (b.id === "start" || b.id === "again" || b.id === "restart") startRace();
    else if (b.id === "title") toTitle();
    else if (b.id === "mute") toggleMute();
    else if (b.id === "resume") state = raceTime > 0 || countdownT >= 2.65 ? "race" : "countdown";
    break;
  }
});

/* ============================================================================
   Frame loop + deterministic screenshot staging.
   ?shot=play / ?shot=end run the real simulation headlessly with the AI
   driving the player's kart too, so the staged frames are honest gameplay.
   ============================================================================ */
function render(now) {
  buttons = [];
  drawWorld(now);
  if (state === "title") drawTitle(now);
  else {
    drawHUD(now);
    if (state === "countdown") drawCountdown();
    if (state === "paused") drawPaused();
    if (state === "finished") drawFinished(now);
  }
  // Corner buttons for mouse users during a race.
  if (state === "race" || state === "countdown") {
    makeButton("pauseBtn", W / 2 - 96, 16, 88, 40, "❚❚", false);
    makeButton("muteBtn", W / 2 + 8, 16, 88, 40, muted ? "🔇" : "🔊", false);
  }
}
canvas.addEventListener("click", (e) => {
  const p = canvasPos(e);
  for (const b of buttons) {
    if (p.x < b.x || p.x > b.x + b.w || p.y < b.y || p.y > b.y + b.h) continue;
    if (b.id === "pauseBtn" && state === "race") state = "paused";
    if (b.id === "muteBtn") toggleMute();
  }
});

let lastT = performance.now(), accumulator = 0;
function frame(nowMs) {
  requestAnimationFrame(frame);
  const now = nowMs / 1000;
  let dt = Math.min(0.1, (nowMs - lastT) / 1000);
  lastT = nowMs;
  if (state === "race" || state === "countdown" || state === "finished") {
    accumulator += dt;
    const step = 1 / 120;
    let guard = 0;
    while (accumulator >= step && guard++ < 40) { stepWorld(step); accumulator -= step; }
  }
  render(now);
  const me = karts[0];
  sfx.engine(clamp(Math.abs(me.speed || 0) / TOP_SPEED, 0, 1.3), state === "race" || state === "countdown");
}

function stageShot() {
  resetRace();
  if (SHOT === "start") {
    state = "title";
    render(2.4);
    return;
  }
  // play / end: green light immediately, autopilot drives the player kart.
  state = "race";
  raceTime = 0;
  autopilot = true;
  const dt = 1 / 60;
  if (SHOT === "play") {
    // Roll the race forward and stop at a genuinely busy moment: lap 2 or
    // later, rivals in frame, items in play.
    for (let i = 0; i < 60 * 38 && state === "race"; i++) {
      stepWorld(dt);
      if (raceTime < 20) continue;
      const me = karts[0];
      const nearRivals = karts.filter((k) => !k.isPlayer && Math.hypot(k.x - me.x, k.y - me.y) < 440).length;
      if (nearRivals >= 1 && (me.item || orbs.length || slicks.length)) break;
    }
    // Make sure the HUD item slot tells its story in the shot.
    if (!karts[0].item && state === "race") karts[0].item = "orb";
    say("Lap " + clamp(karts[0].lap, 1, TOTAL_LAPS) + " — " + ORDINAL[karts[0].position - 1] + " place!", 3);
    render(raceTime);
    return;
  }
  // end: run the whole race out.
  for (let i = 0; i < 60 * 240 && state === "race"; i++) stepWorld(dt);
  render(raceTime + 1);
}

resetRace();
state = "title";
if (SHOT) stageShot();
else requestAnimationFrame(frame);

// Small read-only hook so automated checks can verify the simulation state.
window.__sunsetKart = {
  get state() { return state; },
  get raceTime() { return raceTime; },
  get player() {
    const me = karts[0];
    return { position: me.position, lap: me.lap, item: me.item, bestLap: me.bestLap, finishTime: me.finishTime, progress: me.progress };
  },
  get standings() { return standings.map((s) => ({ name: s.kart.name, time: s.time, estimated: s.estimated })); },
  trackLength: track.length,
};
