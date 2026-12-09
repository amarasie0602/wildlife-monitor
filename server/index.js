// Wildlife Authority Dashboard - server
//   npm install && npm start      ->  http://localhost:3456
//   npm run reset-db              ->  wipe data/wildlife.db and re-seed the demo
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const db = require('./db');
const T = require('./telemetry');
const sim = require('./simulator');

const PORT = Number(process.env.PORT || 3456);   // 3000 is often taken by other dev servers
const fs = require('fs');
const SECRET_FILE = path.join(__dirname, '..', 'data', '.jwt_secret');
const SECRET = process.env.JWT_SECRET || (() => {           // persisted so logins survive a restart
  try { return fs.readFileSync(SECRET_FILE, 'utf8'); } catch { /* first run */ }
  const s = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(SECRET_FILE), { recursive: true }); fs.writeFileSync(SECRET_FILE, s); return s;
})();
const KEY_FILE = path.join(__dirname, '..', 'data', '.collar_key');
const COLLAR_KEY = process.env.COLLAR_KEY || (() => {      // shared secret for WiFi collars / base stations
  try { return fs.readFileSync(KEY_FILE, 'utf8').trim(); } catch { /* first run */ }
  const k = crypto.randomBytes(9).toString('base64url');
  fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true }); fs.writeFileSync(KEY_FILE, k); return k;
})();
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(require('os').networkInterfaces()))
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push({ name, ip: a.address });
  return out;
}
let LISTEN_PORT = null;
const app = express();
app.use(express.json({ limit: '100kb' }));
const VERSION = String(Date.now());                          // changes on every server start
app.use(express.static(path.join(__dirname, '..', 'public'), { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
app.get('/api/version', (req, res) => res.json({ version: VERSION }));
app.use('/vendor/leaflet', express.static(path.join(__dirname, '..', 'node_modules', 'leaflet', 'dist')));

// ---------- auth ----------
const sign = (u) => jwt.sign({ id: u.id, username: u.username, name: u.name, role: u.role }, SECRET, { expiresIn: '12h' });
function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : req.query.token;
  try { req.user = jwt.verify(token, SECRET); next(); }
  catch { res.status(401).json({ error: 'Please log in' }); }
}
const adminOnly = (req, res, next) => req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Admin only' });
const wrap = (fn) => (req, res) => { try { fn(req, res); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };

app.post('/api/auth/login', wrap((req, res) => {
  const { username, password } = req.body || {};
  const u = db.get('SELECT * FROM users WHERE username=?', [String(username || '').trim().toLowerCase()]);
  if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash)) return res.status(401).json({ error: 'Wrong username or password' });
  res.json({ token: sign(u), user: { id: u.id, username: u.username, name: u.name, role: u.role } });
}));
app.get('/api/me', auth, (req, res) => res.json(req.user));

// ---------- overview ----------
const DEVICE_SQL = `SELECT d.*, a.name AS animal_name, a.species, a.sex, a.age_years, a.status AS iucn
  FROM devices d LEFT JOIN animals a ON a.id=d.animal_id`;

app.get('/api/park', auth, (req, res) => res.json(db.PARK));

app.get('/api/overview', auth, wrap((req, res) => {
  const now = Date.now();
  const devices = db.all(DEVICE_SQL + ' ORDER BY d.id').map((d) => T.publicDevice(d, now));
  const open = db.all("SELECT id FROM alerts WHERE status!='resolved'");
  res.json({ now, devices, openAlerts: open.length, config: { offlineSec: T.CFG.offlineMs / 1000, noMovementMin: T.CFG.noMoveMs / 60000 } });
}));

// ---------- animals ----------
app.get('/api/animals', auth, wrap((req, res) => {
  res.json(db.all('SELECT a.*, d.id AS device_id FROM animals a LEFT JOIN devices d ON d.animal_id=a.id ORDER BY a.name'));
}));

app.get('/api/animals/:id', auth, wrap((req, res) => {
  const id = Number(req.params.id), now = Date.now();
  const animal = db.get('SELECT * FROM animals WHERE id=?', [id]);
  if (!animal) return res.status(404).json({ error: 'Not found' });
  const device = db.get(DEVICE_SQL + ' WHERE d.animal_id=?', [id]);
  const from = now - 24 * 3600000;
  let segments = [], telemetry = [], breakdown = {};
  if (device) {
    segments = db.all('SELECT state,start_ts,end_ts FROM segments WHERE device_id=? AND (end_ts IS NULL OR end_ts>?) ORDER BY start_ts', [device.id, from])
      .map((s) => ({ ...s, start_ts: Math.max(s.start_ts, from), end_ts: s.end_ts ?? now }));
    for (const s of segments) breakdown[s.state] = (breakdown[s.state] || 0) + (s.end_ts - s.start_ts);
    telemetry = db.all('SELECT ts,state,energy,sound,temp FROM telemetry WHERE device_id=? AND ts>? ORDER BY ts', [device.id, now - 2 * 3600000]);
  }
  const alerts = db.all(`SELECT a.*, u.name AS assigned_name, h.name AS handled_name FROM alerts a
    LEFT JOIN users u ON u.id=a.assigned_to LEFT JOIN users h ON h.id=a.handled_by WHERE a.animal_id=? ORDER BY a.ts DESC LIMIT 50`, [id]);
  res.json({ animal, device: device && T.publicDevice(device, now), segments, breakdown, telemetry, alerts, now });
}));

app.post('/api/animals', auth, adminOnly, wrap((req, res) => {
  const a = req.body || {};
  if (!a.name || !a.species) return res.status(400).json({ error: 'Name and species are required' });
  const { lastId } = db.run('INSERT INTO animals (name,species,sex,age_years,status,notes,collared_on) VALUES (?,?,?,?,?,?,?)',
    [a.name, a.species, a.sex || null, a.age_years || null, a.status || null, a.notes || '', a.collared_on || new Date().toISOString().slice(0, 10)]);
  res.json(db.get('SELECT * FROM animals WHERE id=?', [lastId]));
}));

app.put('/api/animals/:id', auth, adminOnly, wrap((req, res) => {
  const a = req.body || {}, id = Number(req.params.id);
  const cur = db.get('SELECT * FROM animals WHERE id=?', [id]);
  if (!cur) return res.status(404).json({ error: 'Not found' });
  const m = { ...cur, ...a };
  db.run('UPDATE animals SET name=?,species=?,sex=?,age_years=?,status=?,notes=? WHERE id=?', [m.name, m.species, m.sex, m.age_years, m.status, m.notes, id]);
  res.json(db.get('SELECT * FROM animals WHERE id=?', [id]));
}));

// ---------- alerts ----------
app.get('/api/alerts', auth, wrap((req, res) => {
  const where = [], p = [];
  if (req.query.status === 'active') where.push("a.status!='resolved'");
  else if (req.query.status) { where.push('a.status=?'); p.push(req.query.status); }
  if (req.query.type) { where.push('a.type=?'); p.push(req.query.type); }
  if (req.query.animal) { where.push('a.animal_id=?'); p.push(Number(req.query.animal)); }
  const rows = db.all(`SELECT a.*, an.name AS animal_name, an.species, u.name AS assigned_name, h.name AS handled_name
    FROM alerts a LEFT JOIN animals an ON an.id=a.animal_id LEFT JOIN users u ON u.id=a.assigned_to LEFT JOIN users h ON h.id=a.handled_by
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.ts DESC LIMIT ?`, [...p, Math.min(Number(req.query.limit) || 200, 1000)]);
  rows.sort((x, y) => (x.status === 'resolved') - (y.status === 'resolved') ||
    (x.status !== 'resolved' ? T.SEVERITY_RANK[x.severity] - T.SEVERITY_RANK[y.severity] : 0) || y.ts - x.ts);
  res.json(rows);
}));

function updateAlert(req, res, sql, params) {
  const id = Number(req.params.id);
  if (!db.get('SELECT id FROM alerts WHERE id=?', [id])) return res.status(404).json({ error: 'Not found' });
  db.run(sql, [...params, id]);
  const a = T.alertById(id);
  T.broadcast('alert-updated', a);
  res.json(a);
}
app.post('/api/alerts/:id/ack', auth, wrap((req, res) =>
  updateAlert(req, res, "UPDATE alerts SET status='acknowledged', handled_by=?, handled_ts=?, notes=COALESCE(?,notes) WHERE id=?",
    [req.user.id, Date.now(), req.body?.notes || null])));
app.post('/api/alerts/:id/resolve', auth, wrap((req, res) =>
  updateAlert(req, res, "UPDATE alerts SET status='resolved', handled_by=?, handled_ts=?, notes=COALESCE(?,notes) WHERE id=?",
    [req.user.id, Date.now(), req.body?.notes || null])));
app.post('/api/alerts/:id/assign', auth, wrap((req, res) => {
  const rid = Number(req.body?.ranger_id);
  if (!db.get("SELECT id FROM users WHERE id=?", [rid])) return res.status(400).json({ error: 'Unknown ranger' });
  updateAlert(req, res, "UPDATE alerts SET assigned_to=?, status=CASE WHEN status='open' THEN 'acknowledged' ELSE status END, handled_by=COALESCE(handled_by,?), handled_ts=COALESCE(handled_ts,?) WHERE id=?",
    [rid, req.user.id, Date.now()]);
}));

app.get('/api/rangers', auth, (req, res) => res.json(db.all('SELECT id,name,role,username FROM users ORDER BY role DESC, name')));

// ---------- devices ----------
app.get('/api/devices', auth, wrap((req, res) => res.json(db.all(DEVICE_SQL + ' ORDER BY d.id').map((d) => T.publicDevice(d)))));

app.post('/api/devices', auth, adminOnly, wrap((req, res) => {
  const { id, kind = 'fpga', animal_id = null, lat, lng } = req.body || {};
  if (!/^COL-\d{2,3}$/.test(id || '')) return res.status(400).json({ error: 'Collar id must look like COL-13' });
  if (db.get('SELECT id FROM devices WHERE id=?', [id])) return res.status(400).json({ error: 'Collar already registered' });
  if (animal_id && db.get('SELECT id FROM devices WHERE animal_id=?', [animal_id])) return res.status(400).json({ error: 'That animal already has a collar' });
  db.run('INSERT INTO devices (id,kind,animal_id,firmware,battery,rssi,lat,lng,state) VALUES (?,?,?,?,?,?,?,?,?)',
    [id, kind, animal_id, kind === 'fpga' ? 'nexys-a7 v1.0' : 'sim v1.0', 100, -75, lat ?? db.PARK.center[0], lng ?? db.PARK.center[1], 'REST']);
  if (kind === 'sim') sim.reload();
  res.json(T.publicDevice(db.get(DEVICE_SQL + ' WHERE d.id=?', [id])));
}));

app.put('/api/devices/:id', auth, adminOnly, wrap((req, res) => {
  const dev = db.get('SELECT * FROM devices WHERE id=?', [req.params.id]);
  if (!dev) return res.status(404).json({ error: 'Not found' });
  const animal_id = req.body?.animal_id === '' ? null : req.body?.animal_id ?? dev.animal_id;
  if (animal_id && db.get('SELECT id FROM devices WHERE animal_id=? AND id!=?', [animal_id, dev.id])) return res.status(400).json({ error: 'That animal already has a collar' });
  db.run('UPDATE devices SET animal_id=? WHERE id=?', [animal_id, dev.id]);
  res.json(T.publicDevice(db.get(DEVICE_SQL + ' WHERE d.id=?', [dev.id])));
}));

// Telemetry from the real collar. The browser reads the Nexys A7 over USB (Web Serial)
// and forwards each frame here; a radio base station would call this same endpoint.
app.post('/api/ingest', auth, wrap((req, res) => {
  const { device_id, frame } = req.body || {};
  const reading = T.decodeFrame(frame || {});
  const dev = T.ingest(device_id, reading);
  res.json({ ok: true, state: dev.state });
}));

// Telemetry straight from a WiFi collar (ESP32 bridge). No login: it proves itself with the collar key.
//   POST /api/collar/ingest   header X-Collar-Key: <key>
//   body { device_id: "COL-01", frames: ["a601...", ...] }   (hex strings, oldest first, up to 100)
function collarKeyOk(req) {
  const key = req.get('x-collar-key') || '';
  return key.length === COLLAR_KEY.length && crypto.timingSafeEqual(Buffer.from(key), Buffer.from(COLLAR_KEY));
}
app.post('/api/collar/ingest', wrap((req, res) => {
  if (!collarKeyOk(req)) return res.status(401).json({ error: 'Bad collar key' });
  const { device_id, frames } = req.body || {};
  if (!Array.isArray(frames) || frames.length > 100) return res.status(400).json({ error: 'frames must be an array (max 100)' });
  let accepted = 0, last = null; const errors = [];
  for (const hex of frames) {
    try {
      if (typeof hex !== 'string' || !/^([0-9a-fA-F]{2})+$/.test(hex)) throw new Error('bad hex');
      const bytes = hex.match(/../g).map((h) => parseInt(h, 16));
      last = T.ingest(device_id, T.decodeFrame({ bytes })).state; accepted++;
    } catch (e) { errors.push(e.message); }
  }
  res.json({ ok: true, accepted, rejected: errors.length, state: last, errors: errors.slice(0, 3) });
}));

// Position from the ESP32 WiFi-geolocation collar (esp32/wildguard_geo), with the FPGA's status byte.
//   POST /api/collar/position   header X-Collar-Key
//   body { device_id, lat, lon, accuracy, source: "wifi"|"sim", fence: [latMin, latMax, lonMin, lonMax],
//          fpga: { online: true, status: <byte> } }
app.post('/api/collar/position', wrap((req, res) => {
  if (!collarKeyOk(req)) return res.status(401).json({ error: 'Bad collar key' });
  const b = req.body || {};
  const dev = T.position(b.device_id, b);
  res.json({ ok: true, state: dev.state });
}));

// WiFi collar setup info for the Collars page (admin)
app.get('/api/collar/setup', auth, adminOnly, (req, res) => {
  res.json({ key: COLLAR_KEY, port: LISTEN_PORT, addresses: lanAddresses() });
});

// Demo control (admin): fire a scenario on a simulated collar right now.
app.post('/api/demo/event', auth, adminOnly, wrap((req, res) => {
  const r = sim.triggerEvent(req.body?.kind);
  if (!r) return res.status(409).json({ error: 'No free simulated collar' });
  res.json(r);
}));

// ---------- live stream ----------
app.get('/api/stream', auth, (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  T.clients.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => { clearInterval(ping); T.clients.delete(res); });
});

app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

// ---------- start ----------
(async () => {
  const fresh = await db.init({ reset: process.argv.includes('--reset') });
  if (fresh) { sim.seedHistory(); db.save(); console.log('Fresh database seeded with demo data.'); }
  sim.start({ events: process.env.SIM_EVENTS !== '0' });
  setInterval(T.checkOffline, 10000);
  setInterval(T.prune, 10 * 60000);
  const shutdown = () => { db.save(); process.exit(0); };
  process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
  // listen on PORT, or the next free port if something else is already using it
  const listen = (port, triesLeft) => {
    const srv = app.listen(port, () => {
      const url = `http://localhost:${port}`;
      LISTEN_PORT = port;
      console.log(`\n  Wildlife Authority Dashboard  ->  ${url}`);
      console.log('  Logins: admin / admin123   ranger1 / ranger123');
      for (const a of lanAddresses()) console.log(`  WiFi collars can reach this PC at http://${a.ip}:${port}   (${a.name})`);
      console.log(`  Collar key: ${COLLAR_KEY}`);
      console.log('  Keep this window open while using the dashboard.\n');
      if (process.argv.includes('--open')) {
        const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open ${url}` : `xdg-open ${url}`;
        require('child_process').exec(cmd);
      }
    });
    srv.on('error', (e) => {
      if (e.code === 'EADDRINUSE' && triesLeft > 0) { console.log(`  Port ${port} is busy, trying ${port + 1}...`); listen(port + 1, triesLeft - 1); }
      else { console.error('  Could not start the server:', e.message); process.exit(1); }
    });
  };
  listen(PORT, 20);
})();
