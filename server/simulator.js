// Simulated collars: every collar except the real FPGA one (COL-01) is driven from here.
// Behaviour follows each species' daily rhythm; scripted events (fights, gunshots, village
// incursions, collapse) fire every few minutes so the dashboard has something to show in a demo.
// Simulated time is compressed (state durations in minutes, not hours; movement sped up).
const db = require('./db');
const T = require('./telemetry');

const TICK_MS = 1600;                          // same 1.6 s window as the FPGA classifier
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

const SPECIES = {
  'Sri Lankan elephant':   { active: (h) => (h >= 1 && h < 5) ? 0.15 : (h >= 11 && h < 15) ? 0.35 : 0.75, temp: 36.0 },
  'Sri Lankan leopard':    { active: (h) => (h >= 18 || h < 7) ? 0.8 : 0.2, temp: 38.0 },
  'Sri Lankan sloth bear': { active: (h) => (h >= 19 || h < 5) ? 0.75 : 0.15, temp: 36.8 },
};
const DUR = { SLEEP: [300, 1200], REST: [120, 480], WALK: [120, 480], RUN: [15, 45] };   // seconds (compressed)
const STATE_READING = {           // energy (same scale as FPGA window energy), sound 0-255, temp offset
  SLEEP: { e: [20, 80],     s: [8, 20],    t: -0.6 },
  REST:  { e: [80, 400],    s: [15, 40],   t: -0.2 },
  WALK:  { e: [700, 1600],  s: [25, 60],   t: 0.3 },
  RUN:   { e: [1800, 3400], s: [40, 95],   t: 1.0 },
  FIGHT: { e: [3000, 6000], s: [150, 240], t: 1.6 },
};
const SPEED = { SLEEP: 0, REST: 0.00001, WALK: 0.00018, RUN: 0.0006, FIGHT: 0.00005 };   // degrees per tick

function nextState(species, hour) {
  const a = SPECIES[species].active(hour);
  const w = { SLEEP: (1 - a) * 0.55, REST: (1 - a) * 0.45 + 0.15, WALK: a * 0.8, RUN: a * 0.08 };
  let x = Math.random() * Object.values(w).reduce((p, q) => p + q, 0);
  for (const [s, v] of Object.entries(w)) { if ((x -= v) <= 0) return s; }
  return 'REST';
}

const sims = new Map();   // deviceId -> sim state

function load() {
  for (const d of db.all("SELECT d.*, a.species FROM devices d JOIN animals a ON a.id=d.animal_id WHERE d.kind='sim'")) {
    sims.set(d.id, {
      id: d.id, species: d.species, lat: d.lat, lng: d.lng, battery: d.battery, rssi: d.rssi,
      state: d.state || 'REST', until: Date.now() + rnd(10, 120) * 1000, heading: rnd(0, 2 * Math.PI),
      event: null,
    });
  }
}

function step(s, now) {
  const hour = new Date(now).getHours();
  let flags = 0, energyOverride = null;
  const ev = s.event;

  if (ev && now > ev.end) s.event = null;
  if (s.event) {
    if (ev.kind === 'fight') { s.state = now < ev.fightEnd ? 'FIGHT' : 'RUN'; if (s.state === 'FIGHT' && Math.random() < 0.3) flags |= T.FLAG_DISTRESS_CALL; }
    if (ev.kind === 'gunshot') { s.state = 'RUN'; if (!ev.fired) { flags |= T.FLAG_GUNSHOT; ev.fired = true; } }
    if (ev.kind === 'nomove') { s.state = 'REST'; energyOverride = 0; }
    if (ev.kind === 'geofence') {
      s.state = 'WALK';
      const tgt = ev.phase === 'out' ? ev.target : ev.home;
      s.heading = Math.atan2(tgt.lat - s.lat, tgt.lng - s.lng);
      if (ev.phase === 'out' && Math.hypot(tgt.lat - s.lat, tgt.lng - s.lng) < 0.004) { ev.phase = 'linger'; ev.lingerEnd = now + 90000; }
      if (ev.phase === 'linger') { s.state = 'REST'; if (now > ev.lingerEnd) ev.phase = 'back'; }
      if (ev.phase === 'back' && T.insidePolygon(s.lat, s.lng, db.PARK.boundary) && Math.hypot(ev.home.lat - s.lat, ev.home.lng - s.lng) < 0.01) s.event = null;
    }
  } else if (now > s.until) {
    s.state = nextState(s.species, hour);
    const [a, b] = DUR[s.state]; s.until = now + rnd(a, b) * 1000;
  }

  // movement
  const v = s.event?.kind === 'geofence' ? (s.event.phase === 'linger' ? 0 : 0.0012) : SPEED[s.state];   // incursion sped up for the demo (~2-3 min)
  if (v > 0) {
    if (!s.event) s.heading += rnd(-0.35, 0.35);
    let nlat = s.lat + v * Math.sin(s.heading), nlng = s.lng + v * Math.cos(s.heading);
    if (!s.event && !T.insidePolygon(nlat, nlng, db.PARK.boundary)) {           // bounce back toward the centre
      s.heading = Math.atan2(db.PARK.center[0] - s.lat, db.PARK.center[1] - s.lng) + rnd(-0.4, 0.4);
      nlat = s.lat + v * Math.sin(s.heading); nlng = s.lng + v * Math.cos(s.heading);
    }
    s.lat = nlat; s.lng = nlng;
  }

  const R = STATE_READING[s.state];
  s.battery = Math.max(0, s.battery - 0.0004);
  return {
    state: s.state,
    energy: energyOverride ?? Math.round(rnd(...R.e)),
    sound: energyOverride === 0 ? Math.round(rnd(3, 8)) : Math.min(255, Math.round(rnd(...R.s) + (flags & T.FLAG_GUNSHOT ? 200 : 0))),
    temp: +(SPECIES[s.species].temp + R.t + rnd(-0.3, 0.3)).toFixed(1),
    flags, lat: +s.lat.toFixed(6), lng: +s.lng.toFixed(6),
    battery: +s.battery.toFixed(2), rssi: Math.round(s.rssi + rnd(-4, 4)), gps: 'fix',
  };
}

function triggerEvent(kind) {
  const now = Date.now();
  const list = [...sims.values()].filter((s) => !s.event);
  if (!list.length) return null;
  const by = (sp) => list.filter((s) => s.species.includes(sp));
  kind = kind || pick(['fight', 'fight', 'gunshot', 'geofence', 'nomove']);
  let s;
  if (kind === 'fight') { s = pick([...by('leopard'), ...by('bear'), ...by('elephant')]); s.event = { kind, end: now + 60000, fightEnd: now + 25000 }; }
  if (kind === 'gunshot') { s = pick([...by('elephant'), ...by('leopard')]); s.event = { kind, end: now + 60000 }; }
  if (kind === 'nomove') { s = pick(list); s.event = { kind, end: now + T.CFG.noMoveMs + 100000 }; }
  if (kind === 'geofence') {
    const village = pick(db.PARK.villages.slice(0, 2));
    const cands = by('elephant').length ? by('elephant') : list;           // the elephant closest to that village
    s = cands.reduce((best, x) => Math.hypot(x.lat - village.lat, x.lng - village.lng) < Math.hypot(best.lat - village.lat, best.lng - village.lng) ? x : best);
    s.event = { kind, end: now + 15 * 60000, phase: 'out', target: { lat: village.lat + 0.02, lng: village.lng + 0.02 }, home: { lat: s.lat, lng: s.lng } };
  }
  return s ? { device: s.id, kind } : null;
}

let timer, evTimer;
function start({ events = true } = {}) {
  load();
  timer = setInterval(() => {
    const now = Date.now();
    for (const s of sims.values()) {
      try { T.ingest(s.id, step(s, now), now); } catch (e) { /* collar removed */ }
    }
  }, TICK_MS);
  if (events) {
    const schedule = (ms) => { evTimer = setTimeout(() => { triggerEvent(); schedule(rnd(150, 300) * 1000); }, ms); };
    schedule(45000);                       // first event ~45 s after start
  }
}
function reload() { const keep = new Map(sims); sims.clear(); load(); for (const [id, s] of keep) if (sims.has(id)) sims.set(id, s); }

// ---------- 24 h of history for a fresh database ----------
function seedHistory() {
  const now = Date.now();
  const devs = db.all('SELECT d.*, a.species, a.name FROM devices d JOIN animals a ON a.id=d.animal_id');
  const simDevs = devs.filter((d) => d.kind === 'sim');      // the real FPGA collar only shows real data
  const REAL_DUR = { SLEEP: [3600, 4 * 3600], REST: [900, 2 * 3600], WALK: [1200, 3 * 3600], RUN: [60, 600] };
  for (const d of simDevs) {
    let t = now - 24 * 3600000, last = null;
    while (t < now - 60000) {
      let st = nextState(d.species, new Date(t).getHours());
      if (st === last) st = st === 'WALK' ? 'REST' : 'WALK';
      const dur = rnd(...REAL_DUR[st]) * 1000;
      const end = Math.min(t + dur, now - 60000);
      db.run('INSERT INTO segments (device_id,state,start_ts,end_ts) VALUES (?,?,?,?)', [d.id, st, Math.round(t), Math.round(end)]);
      last = st; t = end;
    }
    // graph points for the last 2 h (one per minute)
    const segs = db.all('SELECT * FROM segments WHERE device_id=? AND end_ts > ? ORDER BY start_ts', [d.id, now - 2 * 3600000]);
    for (let ts = now - 2 * 3600000; ts < now - 60000; ts += 60000) {
      const seg = segs.find((g) => g.start_ts <= ts && g.end_ts > ts) || { state: 'REST' };
      const R = STATE_READING[seg.state];
      db.run('INSERT INTO telemetry (device_id,ts,state,energy,sound,temp,lat,lng) VALUES (?,?,?,?,?,?,?,?)',
        [d.id, ts, seg.state, Math.round(rnd(...R.e)), Math.round(rnd(...R.s)), +(SPECIES[d.species].temp + R.t + rnd(-0.3, 0.3)).toFixed(1), d.lat, d.lng]);
    }
  }
  // a few past incidents so the alert log is not empty
  const rangers = db.all("SELECT id FROM users WHERE role='ranger'");
  const past = [
    ['COL-03', 'FIGHT', 'high', 'Menika: violent irregular motion with loud vocalisation (fight / distress).', 20, 'resolved', 'Herd clash with a bull, no injuries seen.'],
    ['COL-02', 'GEOFENCE', 'high', 'Kandula left the protected area, 1.8 km from Tissamaharama. Human-wildlife conflict risk.', 15, 'resolved', 'Driven back with crackers, electric fence checked.'],
    ['COL-06', 'POACHING', 'critical', "Gunshot-like sound impulse at Natta's collar. Possible poaching - dispatch rangers.", 9, 'resolved', 'Patrol found snare traps near Block II, removed. Reported to police.'],
    ['COL-09', 'TEMPERATURE', 'medium', 'Walasa: abnormal collar temperature 41.6 °C.', 5, 'acknowledged', 'Likely direct sun on collar, keep watching.'],
  ];
  for (const [id, type, sev, msg, hAgo, status, notes] of past) {
    const d = devs.find((x) => x.id === id);
    const ts = now - hAgo * 3600000;
    const who = pick(rangers).id;
    db.run('INSERT INTO alerts (device_id,animal_id,ts,type,severity,message,lat,lng,status,assigned_to,handled_by,handled_ts,notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [id, d.animal_id, ts, type, sev, msg, d.lat, d.lng, status, who, who, ts + 25 * 60000, notes]);
  }
}

module.exports = { start, reload, seedHistory, triggerEvent, TICK_MS };
