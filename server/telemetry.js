// Telemetry ingest + alert rules + live event bus (Server-Sent Events).
const db = require('./db');

const STATES = ['REST', 'WALK', 'SLEEP', 'RUN', 'FIGHT'];          // FPGA state codes 0..4
const LEGACY = { I: 'REST', W: 'WALK', S: 'SLEEP', F: 'RUN' };      // current SmartDesk bitstream letters
const FLAG_GUNSHOT = 1, FLAG_DISTRESS_CALL = 2;

const CFG = {
  offlineMs:     Number(process.env.OFFLINE_SEC || 90) * 1000,
  noMoveMs:      Number(process.env.NO_MOVEMENT_MIN || 3) * 60000,   // demo value; ~6 h in a real deployment
  telemetryMs:   10000,                                              // store a graph point every 10 s per collar
  tempHigh: 41, tempLow: 15, lowBattery: 15,   // collar sensor reads skin/air temperature, not core body temperature
};

// ---------- live bus ----------
const clients = new Set();
function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}

// ---------- geometry ----------
function insidePolygon(lat, lng, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i], [yj, xj] = poly[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function nearestVillage(lat, lng) {
  let best = null, bd = Infinity;
  for (const v of db.PARK.villages) {
    const d = Math.hypot(v.lat - lat, (v.lng - lng) * Math.cos(lat * Math.PI / 180)) * 111;
    if (d < bd) { bd = d; best = v; }
  }
  return { village: best, km: bd };
}

// A collar can carry its own rectangular geofence [latMin, latMax, lonMin, lonMax] (degrees),
// e.g. the university box used by the ESP32 + FPGA demo. Otherwise the park boundary is used.
function parseFence(f) {
  try { const a = typeof f === 'string' ? JSON.parse(f) : f; return Array.isArray(a) && a.length === 4 && a.every(Number.isFinite) ? a : null; }
  catch { return null; }
}
function insideFence(lat, lng, fence) { return lat >= fence[0] && lat <= fence[1] && lng >= fence[2] && lng <= fence[3]; }

// ---------- alerts ----------
const SEVERITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 };

function raiseAlert(dev, type, severity, message, dedupeMs, ts = Date.now()) {
  const recent = db.get(
    "SELECT id FROM alerts WHERE device_id=? AND type=? AND status!='resolved' AND ts>?",
    [dev.id, type, ts - dedupeMs]);
  if (recent) return null;
  const { lastId } = db.run(
    'INSERT INTO alerts (device_id,animal_id,ts,type,severity,message,lat,lng,status) VALUES (?,?,?,?,?,?,?,?,?)',
    [dev.id, dev.animal_id, ts, type, severity, message, dev.lat, dev.lng, 'open']);
  const alert = alertById(lastId);
  broadcast('alert', alert);
  return alert;
}

function alertById(id) {
  return db.get(`SELECT a.*, an.name AS animal_name, an.species, u.name AS assigned_name, h.name AS handled_name
    FROM alerts a LEFT JOIN animals an ON an.id=a.animal_id
    LEFT JOIN users u ON u.id=a.assigned_to LEFT JOIN users h ON h.id=a.handled_by WHERE a.id=?`, [id]);
}

function applyRules(dev, r, ts) {
  const name = db.get('SELECT name FROM animals WHERE id=?', [dev.animal_id])?.name || dev.id;
  if (r.flags & FLAG_GUNSHOT)
    raiseAlert(dev, 'POACHING', 'critical', `Gunshot-like sound impulse at ${name}'s collar. Possible poaching - dispatch rangers.`, 20000, ts);
  if (r.state === 'FIGHT' && !r.fpga)                     // (ESP32+FPGA collar: its own message below)
    raiseAlert(dev, 'FIGHT', 'high', `${name}: violent irregular motion with loud vocalisation (fight / distress).`, 300000, ts);
  if (r.flags & FLAG_DISTRESS_CALL && r.state !== 'FIGHT')
    raiseAlert(dev, 'DISTRESS', 'high', `${name}: distress vocalisation detected.`, 300000, ts);
  if (dev.still_since && r.energy === 0 && ts - dev.still_since > CFG.noMoveMs)
    raiseAlert(dev, 'NO_MOVEMENT', 'high', `${name}: no movement at all for ${Math.round((ts - dev.still_since) / 60000)} min. Possible injury or death - check on site.`, 3600000, ts);
  if (r.temp != null && (r.temp > CFG.tempHigh || r.temp < CFG.tempLow))
    raiseAlert(dev, 'TEMPERATURE', 'medium', `${name}: abnormal collar temperature ${r.temp.toFixed(1)} °C.`, 1800000, ts);
  // FPGA verdicts (ESP32 + FPGA geofence collar): the FPGA decides, the server only reports
  if (r.fpga?.violent)
    raiseAlert(dev, 'FIGHT', 'high', `${name}: violent motion reported by the collar FPGA (possible capture / poaching).`, 120000, ts);
  if (r.fpga?.still)
    raiseAlert(dev, 'NO_MOVEMENT', 'high', `${name}: collar FPGA reports no movement (dropped collar, injury or death?) - check on site.`, 600000, ts);
  const fence = parseFence(dev.fence);
  if (r.fpga) {
    if (r.fpga.breach) raiseAlert(dev, 'GEOFENCE', 'high', `${name} left the protected zone (FPGA geofence check).`, 300000, ts);
  } else if (fence) {
    if (dev.lat != null && !insideFence(dev.lat, dev.lng, fence))
      raiseAlert(dev, 'GEOFENCE', 'high', `${name} left the protected zone (geofence).`, 300000, ts);
  } else if (dev.lat != null && !insidePolygon(dev.lat, dev.lng, db.PARK.boundary)) {
    const { village, km } = nearestVillage(dev.lat, dev.lng);
    raiseAlert(dev, 'GEOFENCE', 'high', `${name} left the protected area, ${km.toFixed(1)} km from ${village.name}. Human-wildlife conflict risk.`, 900000, ts);
  }
  if (dev.battery != null && dev.battery < CFG.lowBattery)
    raiseAlert(dev, 'LOW_BATTERY', 'low', `Collar ${dev.id} battery at ${Math.round(dev.battery)}%.`, 6 * 3600000, ts);
}

// ---------- ingest ----------
// reading: { state, energy?, sound?, temp?, flags?, lat?, lng?, battery?, rssi? }
function ingest(deviceId, reading, ts = Date.now()) {
  const dev = db.get('SELECT * FROM devices WHERE id=?', [deviceId]);
  if (!dev) throw Object.assign(new Error('Unknown collar ' + deviceId), { status: 404 });
  if (!STATES.includes(reading.state)) throw Object.assign(new Error('Bad state'), { status: 400 });

  const r = {
    state: reading.state,
    energy: reading.energy ?? null, sound: reading.sound ?? null, temp: reading.temp ?? null,
    flags: reading.flags ?? 0,
    fpga: reading.fpga ?? null,          // {breach, violent, still, level} from the ESP32 + FPGA collar
  };
  const wasOffline = dev.last_seen && ts - dev.last_seen > CFG.offlineMs;

  // behaviour timeline
  if (r.state !== dev.state) {
    db.run('UPDATE segments SET end_ts=? WHERE device_id=? AND end_ts IS NULL', [ts, deviceId]);
    db.run('INSERT INTO segments (device_id,state,start_ts,end_ts) VALUES (?,?,?,NULL)', [deviceId, r.state, ts]);
    dev.state_since = ts;
  } else if (!db.get('SELECT id FROM segments WHERE device_id=? AND end_ts IS NULL', [deviceId])) {
    db.run('INSERT INTO segments (device_id,state,start_ts,end_ts) VALUES (?,?,?,NULL)', [deviceId, r.state, ts]);
  }
  // "completely still" tracking (energy exactly 0 = not even breathing / turning)
  const still = r.energy === 0;
  dev.still_since = still ? (dev.still_since && dev.energy === 0 ? dev.still_since : ts) : null;

  Object.assign(dev, {
    state: r.state, energy: r.energy, sound: r.sound, temp: r.temp, flags: r.flags, last_seen: ts,
    lat: reading.lat ?? dev.lat, lng: reading.lng ?? dev.lng,
    battery: reading.battery ?? dev.battery, rssi: reading.rssi ?? dev.rssi,
    // a collar packet without a GPS fix must not hide a WiFi position the ESP32 sent
    gps: reading.gps === 'searching' && /^wifi/.test(dev.gps || '') ? dev.gps : (reading.gps ?? dev.gps),
  });
  db.run(`UPDATE devices SET state=?,energy=?,sound=?,temp=?,flags=?,last_seen=?,lat=?,lng=?,battery=?,rssi=?,
          state_since=?,still_since=?,gps=? WHERE id=?`,
    [dev.state, dev.energy, dev.sound, dev.temp, dev.flags, ts, dev.lat, dev.lng, dev.battery, dev.rssi,
     dev.state_since, dev.still_since, dev.gps ?? null, deviceId]);

  // graph points (downsampled) - always keep state changes
  const last = db.get('SELECT ts FROM telemetry WHERE device_id=? ORDER BY ts DESC LIMIT 1', [deviceId]);
  if (!last || ts - last.ts >= CFG.telemetryMs || dev.state_since === ts)
    db.run('INSERT INTO telemetry (device_id,ts,state,energy,sound,temp,lat,lng) VALUES (?,?,?,?,?,?,?,?)',
      [deviceId, ts, dev.state, dev.energy, dev.sound, dev.temp, dev.lat, dev.lng]);

  if (wasOffline) {
    db.run("UPDATE alerts SET status='resolved', handled_ts=?, notes='Collar back online (auto)' WHERE device_id=? AND type='OFFLINE' AND status!='resolved'", [ts, deviceId]);
    broadcast('alerts-changed', {});
  }
  applyRules(dev, r, ts);
  broadcast('telemetry', publicDevice(dev, ts));
  return dev;
}

// Position (and optional FPGA status) from the ESP32 WiFi-geolocation collar.
//   p = { lat, lon, accuracy, source: 'wifi'|'sim', fence:[latMin,latMax,lonMin,lonMax], fpga:{online, status} }
function position(deviceId, p, ts = Date.now()) {
  const dev = db.get('SELECT * FROM devices WHERE id=?', [deviceId]);
  if (!dev) throw Object.assign(new Error('Unknown collar ' + deviceId), { status: 404 });
  const lat = Number(p.lat), lon = Number(p.lon);
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw Object.assign(new Error('Bad position'), { status: 400 });
  const fence = parseFence(p.fence);
  db.run('UPDATE devices SET fence=COALESCE(?,fence), accuracy=? WHERE id=?',
    [fence ? JSON.stringify(fence) : null, Number.isFinite(Number(p.accuracy)) ? Number(p.accuracy) : null, deviceId]);
  let fpga = null, state = dev.state || 'REST';
  if (p.fpga && p.fpga.online && Number.isInteger(p.fpga.status)) {
    const s = p.fpga.status;
    fpga = { breach: !!(s & 1), violent: !!(s & 2), still: !!(s & 4), level: (s >> 3) & 3 };
    state = fpga.violent ? 'FIGHT' : fpga.still ? 'REST' : 'WALK';
  }
  // keep the sensor values the FPGA packets reported (the position message carries none)
  return ingest(deviceId, { state, energy: dev.energy, sound: dev.sound, temp: dev.temp, flags: 0,
    lat, lng: lon, gps: p.source === 'sim' ? 'wifi-sim' : 'wifi', fpga }, ts);
}

function publicDevice(d, now = Date.now()) {
  return { ...d, online: !!d.last_seen && now - d.last_seen <= CFG.offlineMs };
}

// Decode one frame from the FPGA collar (see README "Collar protocol").
//   collar v2 (17 bytes): A6 id state eHi eLo sound temp flags latDeg latMin(3) lonDeg lonMin(3) chk
//       flags: b0 gunshot b1 distress b2 GPS fix b3 south b4 west b5 temp valid
//   short (9 bytes):      A5 id state energyHi energyLo sound temp flags chk(xor of bytes 1..7)
//   legacy: single ASCII letter I/W/S/F from the old SmartDesk bitstream
function decodeFrame(frame) {
  const b = frame.bytes;
  if (Array.isArray(b) && b[0] === 0xA6) {
    if (b.length !== 17 || b.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) throw Object.assign(new Error('Bad frame'), { status: 400 });
    const chk = b.slice(1, 16).reduce((x, y) => x ^ y, 0);
    if (chk !== b[16]) throw Object.assign(new Error('Checksum mismatch'), { status: 400 });
    const f = b[7], fix = !!(f & 4);
    const r = {
      collarNumber: b[1], state: STATES[b[2]] || 'REST', energy: (b[3] << 8) | b[4], sound: b[5],
      temp: f & 32 ? b[6] / 4 + 10 : null, flags: f & 3, gps: fix ? 'fix' : 'searching',
    };
    if (fix) {
      const lat = b[8] + ((b[9] << 16) | (b[10] << 8) | b[11]) / 600000;
      const lng = b[12] + ((b[13] << 16) | (b[14] << 8) | b[15]) / 600000;
      r.lat = +(f & 8 ? -lat : lat).toFixed(6); r.lng = +(f & 16 ? -lng : lng).toFixed(6);
    }
    return r;
  }
  if (typeof frame.legacy === 'string') {
    const st = LEGACY[frame.legacy];
    if (!st) throw Object.assign(new Error('Unknown legacy letter'), { status: 400 });
    return { state: st };
  }
  if (!Array.isArray(b) || b.length !== 9 || b[0] !== 0xA5) throw Object.assign(new Error('Bad frame'), { status: 400 });
  const chk = b.slice(1, 8).reduce((x, y) => x ^ y, 0);
  if (chk !== b[8]) throw Object.assign(new Error('Checksum mismatch'), { status: 400 });
  return {
    collarNumber: b[1], state: STATES[b[2]] || 'REST', energy: (b[3] << 8) | b[4],
    sound: b[5], temp: b[6] / 4 + 10, flags: b[7],                     // temp: 0.25 °C steps from 10 °C
  };
}

// Offline watchdog
function checkOffline() {
  const now = Date.now();
  for (const d of db.all('SELECT * FROM devices')) {
    if (d.last_seen && now - d.last_seen > CFG.offlineMs) {
      const a = raiseAlert(d, 'OFFLINE', 'medium',
        `Collar ${d.id} has not reported for ${Math.round((now - d.last_seen) / 1000)} s.` + (d.kind === 'fpga' ? ' Connect the Nexys A7 board on the Collars page.' : ''),
        24 * 3600000, now);
      if (a) broadcast('telemetry', publicDevice(d, now));
    }
  }
}

function prune() {
  db.run('DELETE FROM telemetry WHERE ts < ?', [Date.now() - 48 * 3600000]);
  db.run('DELETE FROM segments WHERE end_ts IS NOT NULL AND end_ts < ?', [Date.now() - 7 * 24 * 3600000]);
}

module.exports = { ingest, position, parseFence, insideFence, decodeFrame, broadcast, clients, alertById, publicDevice, checkOffline, prune,
  insidePolygon, STATES, CFG, SEVERITY_RANK, FLAG_GUNSHOT, FLAG_DISTRESS_CALL };
