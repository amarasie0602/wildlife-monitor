// SQLite database (sql.js = SQLite compiled to WebAssembly, so no native build is needed on Windows).
// The whole DB lives in memory and is saved to data/wildlife.db every few seconds and on exit.
const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');
const bcrypt = require('bcryptjs');
const { PARK, ANIMALS } = require('./seed');

const DB_FILE = path.join(__dirname, '..', 'data', 'wildlife.db');
let db, dirty = false;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','ranger')),
  password_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS animals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  species TEXT NOT NULL,
  sex TEXT, age_years INTEGER, status TEXT, notes TEXT,
  collared_on TEXT
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,                 -- collar id, e.g. COL-01
  kind TEXT NOT NULL,                  -- 'fpga' (real board) or 'sim'
  animal_id INTEGER REFERENCES animals(id),
  firmware TEXT, battery REAL, rssi INTEGER,
  lat REAL, lng REAL,
  state TEXT, energy INTEGER, sound INTEGER, temp REAL, flags INTEGER,
  last_seen INTEGER, state_since INTEGER, still_since INTEGER,
  gps TEXT                             -- 'fix' | 'searching' | null (no GPS data)
);
CREATE TABLE IF NOT EXISTS telemetry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT, ts INTEGER, state TEXT, energy INTEGER, sound INTEGER, temp REAL, lat REAL, lng REAL
);
CREATE INDEX IF NOT EXISTS ix_tel ON telemetry(device_id, ts);
CREATE TABLE IF NOT EXISTS segments (          -- behaviour timeline: one row per state period
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT, state TEXT, start_ts INTEGER, end_ts INTEGER
);
CREATE INDEX IF NOT EXISTS ix_seg ON segments(device_id, start_ts);
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT, animal_id INTEGER, ts INTEGER,
  type TEXT, severity TEXT, message TEXT, lat REAL, lng REAL,
  status TEXT DEFAULT 'open',          -- open | acknowledged | resolved
  assigned_to INTEGER REFERENCES users(id),
  handled_by INTEGER REFERENCES users(id), handled_ts INTEGER, notes TEXT
);
CREATE INDEX IF NOT EXISTS ix_alert ON alerts(status, ts);
`;

async function init({ reset = false } = {}) {
  const SQL = await initSqlJs();
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  const fresh = reset || !fs.existsSync(DB_FILE);
  db = fresh ? new SQL.Database() : new SQL.Database(fs.readFileSync(DB_FILE));
  db.exec(SCHEMA);
  for (const col of ['gps TEXT', 'fence TEXT', 'accuracy REAL'])                 // columns added after v1
    try { db.run('ALTER TABLE devices ADD COLUMN ' + col); } catch { /* column already there */ }
  if (fresh) seed();
  save();
  setInterval(() => { if (dirty) save(); }, 5000).unref();
  return fresh;
}

function save() {
  fs.writeFileSync(DB_FILE + '.tmp', Buffer.from(db.export()));
  fs.renameSync(DB_FILE + '.tmp', DB_FILE);
  dirty = false;
}

function run(sql, params = []) {
  db.run(sql, params); dirty = true;
  return { lastId: get('SELECT last_insert_rowid() AS id').id };
}
function all(sql, params = []) {
  const st = db.prepare(sql); st.bind(params);
  const rows = []; while (st.step()) rows.push(st.getAsObject());
  st.free(); return rows;
}
function get(sql, params = []) { return all(sql, params)[0]; }

function seed() {
  const users = [
    ['admin', 'Park Warden (Admin)', 'admin', 'admin123'],
    ['ranger1', 'Ranger Nimal Perera', 'ranger', 'ranger123'],
    ['ranger2', 'Ranger Kumari Silva', 'ranger', 'ranger123'],
    ['ranger3', 'Ranger Saman Jayasuriya', 'ranger', 'ranger123'],
  ];
  for (const [u, n, r, p] of users)
    run('INSERT INTO users (username,name,role,password_hash) VALUES (?,?,?,?)', [u, n, r, bcrypt.hashSync(p, 8)]);

  const now = Date.now();
  ANIMALS.forEach((a, i) => {
    const { lastId } = run(
      'INSERT INTO animals (name,species,sex,age_years,status,notes,collared_on) VALUES (?,?,?,?,?,?,?)',
      [a.name, a.species, a.sex, a.age, a.status, a.notes, a.collared]);
    const id = 'COL-' + String(i + 1).padStart(2, '0');
    run(`INSERT INTO devices (id,kind,animal_id,firmware,battery,rssi,lat,lng,state,energy,sound,temp,flags,last_seen,state_since,still_since)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, i === 0 ? 'fpga' : 'sim', lastId, i === 0 ? 'nexys-a7 v1.0' : 'sim v1.0',
       i === 0 ? 100 : i === 10 ? 15.05 : 55 + Math.round(Math.random() * 45),   /* COL-11 starts nearly flat (low-battery demo) */ -70 - Math.round(Math.random() * 25),
       a.lat, a.lng, 'REST', i === 0 ? null : 0, i === 0 ? null : 20, i === 0 ? null : 34, 0,
       i === 0 ? null : now, i === 0 ? null : now, i === 0 ? null : now]);   /* real board: nothing until it reports */
  });
}

module.exports = { init, run, all, get, save, PARK };
