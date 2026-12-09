// Yala Wildlife Command - single-page app (no build step).
import { api, getSession, setSession, stream } from './api.js';
import { CollarBridge } from './serial.js';
import {
  $, $$, esc, STATES, STATE_LABEL, COLORS, ALERT_LABEL, ALERT_ICON, emoji, viewState, stChip,
  ago, dur, hm, dt, battery, insidePolygon, drawChart,
} from './util.js';

const store = { user: null, park: null, devices: new Map(), alerts: [], rangers: [], es: null };
let current = null;                 // active view object {destroy, onTelemetry, onAlerts}
const bridgeLog = [];
const bridge = new CollarBridge({
  onLog: (t) => { bridgeLog.push(t); if (bridgeLog.length > 200) bridgeLog.shift(); current?.onBridge?.(); },
  onStatus: (on) => { toast(on ? 'Collar board connected' : 'Collar board disconnected', on ? 'USB bridge is forwarding live frames.' : '', on ? 'ok' : 'medium'); current?.onBridge?.(); },
});

// ---------------------------------------------------------------- boot / auth
async function boot() {
  const s = getSession();
  if (!s) return showLogin();
  try { store.user = await api('/me'); } catch { return showLogin(); }
  $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
  $('#who').textContent = `${store.user.name}`;
  const [park, ov, rangers] = await Promise.all([api('/park'), api('/overview'), api('/rangers')]);
  store.park = park; store.rangers = rangers; store.noMoveMin = ov.config.noMovementMin;
  store.version = (await api('/version')).version;
  $('#parkName').textContent = park.name + ' · Department of Wildlife Conservation';
  ov.devices.forEach((d) => store.devices.set(d.id, d));
  await refreshAlerts();
  store.es = stream({
    telemetry: (d) => { const old = store.devices.get(d.id) || {}; store.devices.set(d.id, { ...old, ...d }); current?.onTelemetry?.(d); },
    alert: (a) => { onNewAlert(a); },
    'alert-updated': () => refreshAlerts(),
    'alerts-changed': () => refreshAlerts(),
  }, (ok) => {
    $('#live').classList.toggle('off', !ok);
    if (ok) api('/version').then((v) => {                    // server restarted with new code -> ask for a reload
      if (store.version && v.version !== store.version && !$('#reloadBar')) {
        const bar = document.createElement('div'); bar.id = 'reloadBar';
        bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:4000;background:#eab308;color:#111;padding:10px;text-align:center;font-weight:700;cursor:pointer';
        bar.textContent = 'The dashboard server was restarted with an update - click here to reload' + (bridge.connected ? ' (then connect the board again)' : '');
        bar.onclick = () => location.reload(); document.body.append(bar);
      }
    }).catch(() => {});
  });
  setInterval(tickOnline, 5000);
  setInterval(() => { $('#clock').textContent = new Date().toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }); }, 1000);
  window.addEventListener('hashchange', route);
  route();
}

function showLogin() {
  $('#app').classList.add('hidden'); $('#login').classList.remove('hidden');
  $('#loginForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      const r = await api('/auth/login', { method: 'POST', body: { username: f.get('username'), password: f.get('password') } });
      setSession({ token: r.token }); unlockAudio(); boot();
    } catch (err) { $('#loginErr').textContent = err.message; }
  };
}
$('#logout').onclick = () => { setSession(null); location.hash = ''; location.reload(); };

// online flag ages out on the client too (server marks offline after 90 s)
function tickOnline() {
  const now = Date.now();
  for (const d of store.devices.values()) {
    const on = !!d.last_seen && now - d.last_seen <= 90000;
    if (on !== d.online) { d.online = on; current?.onTelemetry?.(d); }
  }
}

// ---------------------------------------------------------------- alerts
async function refreshAlerts() {
  store.alerts = await api('/alerts?status=active');
  const crit = store.alerts.filter((a) => a.status === 'open').length;
  const c = $('#navAlertCount'); c.textContent = crit; c.classList.toggle('hidden', !crit);
  current?.onAlerts?.();
}

function onNewAlert(a) {
  refreshAlerts();
  if (a.type === 'OFFLINE' && !['critical', 'high'].includes(a.severity)) { toast(`${ALERT_ICON[a.type]} ${ALERT_LABEL[a.type]}`, a.message, a.severity); return; }
  toast(`${ALERT_ICON[a.type] || '⚠️'} ${ALERT_LABEL[a.type] || a.type} - ${a.animal_name || a.device_id}`, a.message, a.severity, () => { location.hash = '#/animal/' + a.animal_id; });
  if (a.severity === 'critical' || a.severity === 'high') beep(a.severity === 'critical' ? 3 : 1);
}

function alertCard(a, { showAnimal = true, mapBtn = false } = {}) {
  const st = a.status;
  return `<div class="al ${a.severity} ${st}" data-alert="${a.id}">
    <div class="t"><span>${ALERT_ICON[a.type] || '⚠️'} ${esc(ALERT_LABEL[a.type] || a.type)}${showAnimal && a.animal_name ? ' · ' + esc(a.animal_name) : ''}</span><span class="sev ${a.severity}">${a.severity.toUpperCase()}</span></div>
    <div class="m">${esc(a.message)}</div>
    <div class="meta"><span>${dt(a.ts)} (${ago(a.ts)})</span><span>${esc(a.device_id)}</span>
      <span>Status: <b>${st}</b></span>${a.assigned_name ? `<span>👮 ${esc(a.assigned_name)}</span>` : ''}${a.handled_name && st !== 'open' ? `<span>by ${esc(a.handled_name)}</span>` : ''}</div>
    ${a.notes ? `<div class="m">📝 ${esc(a.notes)}</div>` : ''}
    <div class="acts">
      ${st === 'open' ? '<button class="btn small" data-act="ack">Acknowledge</button>' : ''}
      ${st !== 'resolved' ? '<button class="btn small" data-act="assign">Assign ranger</button><button class="btn small" data-act="resolve">Resolve</button>' : ''}
      ${mapBtn && a.lat ? '<button class="btn small ghost" data-act="map">Show on map</button>' : ''}
      ${showAnimal && a.animal_id ? `<a class="btn small ghost" href="#/animal/${a.animal_id}">Animal ›</a>` : ''}
    </div></div>`;
}

function bindAlertActions(root, { onMap } = {}) {
  root.onclick = async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const card = b.closest('[data-alert]'); const id = Number(card.dataset.alert);
    const a = store.alerts.find((x) => x.id === id) || { id, lat: null };
    const act = b.dataset.act;
    if (act === 'map') return onMap?.(a);
    if (act === 'assign') {
      const opts = store.rangers.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join('');
      const v = await modal('Assign ranger', `<label>Ranger<select name="r">${opts}</select></label>`);
      if (v) await act2(`/alerts/${id}/assign`, { ranger_id: Number(v.r) });
    } else {
      const v = await modal(act === 'ack' ? 'Acknowledge alert' : 'Resolve alert',
        `<label>Notes (optional)<textarea name="n" rows="3" placeholder="${act === 'ack' ? 'e.g. Patrol team 2 on the way' : 'e.g. Snares removed, animal unharmed'}"></textarea></label>`);
      if (v) await act2(`/alerts/${id}/${act}`, { notes: v.n || null });
    }
  };
}
async function act2(path, body) {
  try { await api(path, { method: 'POST', body }); await refreshAlerts(); } catch (e) { toast('Action failed', e.message, 'high'); }
}

// ---------------------------------------------------------------- router
function route() {
  current?.destroy?.(); current = null;
  const h = location.hash.replace(/^#/, '') || '/';
  const [, page, arg] = h.split('/');
  $$('nav a').forEach((a) => a.classList.toggle('on', a.dataset.nav === (page || 'overview') || (page === 'animal' && a.dataset.nav === 'overview')));
  const view = $('#view');
  if (page === 'animal') current = animalView(view, Number(arg));
  else if (page === 'alerts') current = alertsView(view);
  else if (page === 'devices') current = devicesView(view);
  else current = overviewView(view);
}

// ---------------------------------------------------------------- map helpers
function baseMap(el, { zoom } = {}) {
  const map = L.map(el, { zoomControl: true, attributionControl: true }).setView(store.park.center, zoom ?? store.park.zoom);
  const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 18, attribution: 'Imagery © Esri' });
  const osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap' });
  sat.addTo(map);
  L.control.layers({ Satellite: sat, Map: osm }, null, { position: 'topright' }).addTo(map);
  L.polygon(store.park.boundary, { color: '#4ade80', weight: 2, fillColor: '#4ade80', fillOpacity: 0.06, dashArray: '6 4' })
    .bindTooltip(store.park.name + ' (protected area)').addTo(map);
  for (const v of store.park.villages)
    L.circleMarker([v.lat, v.lng], { radius: 6, color: '#fca5a5', fillColor: '#ef4444', fillOpacity: 0.7, weight: 1 })
      .bindTooltip('🏘️ ' + v.name + ' (village)', { permanent: true, direction: 'right', className: 'place' }).addTo(map);
  for (const s of store.park.stations)
    L.marker([s.lat, s.lng], { icon: L.divIcon({ className: '', html: '<div style="font-size:20px">🛖</div>', iconSize: [22, 22] }) })
      .bindTooltip(s.name).addTo(map);
  // "back to the park" button
  const Reset = L.Control.extend({ options: { position: 'topleft' }, onAdd() {
    const b = L.DomUtil.create('a', 'leaflet-bar'); b.href = '#'; b.title = 'Show the whole park'; b.textContent = '⌂';
    b.style.cssText = 'display:block;width:30px;height:30px;line-height:30px;text-align:center;font-size:18px;background:#fff;color:#333;text-decoration:none';
    L.DomEvent.on(b, 'click', (e) => { L.DomEvent.preventDefault(e); map.invalidateSize(); map.setView(store.park.center, zoom ?? store.park.zoom); });
    return b; } });
  new Reset().addTo(map);
  // the map box may change size after creation (layout, window resize): keep Leaflet in sync
  let gone = false;
  const ro = new ResizeObserver(() => { if (!gone) map.invalidateSize(); });
  ro.observe(el); map.on('unload', () => { gone = true; ro.disconnect(); });
  setTimeout(() => { if (gone) return; map.invalidateSize(); if (map.getZoom() < 6) map.setView(store.park.center, zoom ?? store.park.zoom); }, 300);
  return map;
}
function markerIcon(d, alerting) {
  const s = viewState(d);
  return L.divIcon({ className: '', iconSize: [34, 34], iconAnchor: [17, 17],
    html: `<div class="mk ${alerting ? 'alerting' : ''} ${s === 'OFFLINE' ? 'offline' : ''}" style="border-color:${COLORS[s]}">${emoji(d.species)}</div>` });
}
const alertingIds = () => new Set(store.alerts.filter((a) => a.status !== 'resolved' && ['critical', 'high'].includes(a.severity)).map((a) => a.device_id));

// ---------------------------------------------------------------- OVERVIEW
function overviewView(root) {
  let filter = 'all';
  root.innerHTML = `
    <div class="stats" id="stats"></div>
    <div class="ov">
      <div class="panel">
        <div class="panel-h"><h2>Live map · ${esc(store.park.name)}</h2><span class="muted" id="mapNote"></span></div>
        <div id="map"></div>
        <div class="legend">${['SLEEP', 'REST', 'WALK', 'RUN', 'FIGHT', 'OFFLINE'].map((s) => `<span><i style="background:${COLORS[s]}"></i>${STATE_LABEL[s]}</span>`).join('')}
          <span>🏘️ village</span><span>🛖 ranger station</span><span style="color:#4ade80">- - protected area</span></div>
      </div>
      <div class="alert-col">
        <div class="panel"><div class="panel-h"><h2>Active alerts</h2><a href="#/alerts" class="muted">All alerts ›</a></div>
          <div class="alert-list" id="alertList"></div></div>
      </div>
    </div>
    <div class="panel" style="margin-top:14px">
      <div class="panel-h"><h2>Collared animals</h2>
        <div class="seg" id="spFilter"><button data-f="all" class="on">All</button><button data-f="elephant">🐘 Elephants</button><button data-f="leopard">🐆 Leopards</button><button data-f="bear">🐻 Sloth bears</button></div></div>
      <table><thead><tr><th>Animal</th><th>Collar</th><th>Behaviour</th><th>For</th><th>Motion</th><th>Sound</th><th>Temp</th><th>Location</th><th>Battery</th><th>Last report</th></tr></thead>
      <tbody id="animalRows"></tbody></table>
    </div>`;

  const map = baseMap($('#map'));
  const markers = new Map(), fences = new Map();
  function placeMarkers() {
    const al = alertingIds();
    for (const d of store.devices.values()) {
      if (fenceOf(d) && fences.get(d.id) !== JSON.stringify(fenceOf(d))) { fences.set(d.id, JSON.stringify(fenceOf(d))); fenceRect(d)?.addTo(map); }
      if (d.lat == null || !d.animal_id) continue;
      let m = markers.get(d.id);
      if (!m) {
        m = L.marker([d.lat, d.lng], { icon: markerIcon(d, al.has(d.id)), riseOnHover: true }).addTo(map);
        m.on('click', () => { location.hash = '#/animal/' + d.animal_id; });
        markers.set(d.id, m);
      } else { m.setLatLng([d.lat, d.lng]); m.setIcon(markerIcon(d, al.has(d.id))); }
      m.bindTooltip(`<b>${esc(d.animal_name)}</b> · ${STATE_LABEL[viewState(d)]}<br><span class="muted">${esc(d.species)} · ${d.id}</span>`, { direction: 'top', offset: [0, -16] });
    }
  }

  function renderStats() {
    const devs = [...store.devices.values()].filter((d) => d.animal_id);
    const online = devs.filter((d) => d.online).length;
    const outside = devs.filter((d) => !inZone(d)).length;
    const active = devs.filter((d) => d.online && ['WALK', 'RUN', 'FIGHT'].includes(d.state)).length;
    const crit = store.alerts.filter((a) => a.severity === 'critical' && a.status !== 'resolved').length;
    $('#stats').innerHTML = `
      <div class="stat"><div class="v">${devs.length}</div><div class="l">Animals tracked</div></div>
      <div class="stat ${crit ? 'bad' : store.alerts.length ? 'warn' : ''}"><div class="v">${store.alerts.length}</div><div class="l">Active alerts${crit ? ` · <b style="color:var(--critical)">${crit} critical</b>` : ''}</div></div>
      <div class="stat ${online < devs.length ? 'warn' : ''}"><div class="v">${online}/${devs.length}</div><div class="l">Collars online</div></div>
      <div class="stat ${outside ? 'bad' : ''}"><div class="v">${outside}</div><div class="l">Outside protected area</div></div>
      <div class="stat"><div class="v">${active}</div><div class="l">Moving right now</div></div>`;
  }

  function renderRows() {
    const now = Date.now(), al = alertingIds();
    const devs = [...store.devices.values()].filter((d) => d.animal_id && (filter === 'all' || (d.species || '').includes(filter)))
      .sort((a, b) => (al.has(b.id) - al.has(a.id)) || a.animal_name.localeCompare(b.animal_name));
    $('#animalRows').innerHTML = devs.map((d) => {
      const s = viewState(d), inside = inZone(d);
      return `<tr class="click ${al.has(d.id) ? 'alerting' : ''}" data-a="${d.animal_id}">
        <td>${emoji(d.species)} <b>${esc(d.animal_name)}</b> <span class="muted">${esc(d.species.replace('Sri Lankan ', ''))}</span></td>
        <td>${d.id}${d.kind === 'fpga' ? ' <span class="pill" title="Real Nexys A7 board">FPGA</span>' : ''}</td>
        <td>${stChip(s)}</td><td class="muted">${d.online && d.state_since ? dur(now - d.state_since) : '-'}</td>
        <td>${d.energy ?? '-'}</td><td>${d.sound ?? '-'}</td><td>${d.temp != null ? d.temp.toFixed(1) + ' °C' : '-'}</td>
        <td>${inside ? `<span class="muted">${fenceOf(d) ? 'In zone' : 'In park'}</span>` : '<b style="color:var(--critical)">OUTSIDE</b>'}</td>
        <td>${battery(d.battery)}</td><td class="muted">${ago(d.last_seen, now)}</td></tr>`;
    }).join('') || '<tr><td colspan="10" class="empty">No animals</td></tr>';
  }
  $('#animalRows').onclick = (e) => { const r = e.target.closest('tr[data-a]'); if (r) location.hash = '#/animal/' + r.dataset.a; };
  $('#spFilter').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; filter = b.dataset.f; $$('#spFilter button').forEach((x) => x.classList.toggle('on', x === b)); renderRows(); };

  function renderAlerts() {
    $('#alertList').innerHTML = store.alerts.length ? store.alerts.map((a) => alertCard(a, { mapBtn: true })).join('') : '<div class="empty">✅ No active alerts</div>';
  }
  bindAlertActions($('#alertList'), { onMap: (a) => { if (Number.isFinite(a.lat) && Number.isFinite(a.lng)) map.flyTo([a.lat, a.lng], 14); } });

  const all = () => { renderStats(); renderRows(); renderAlerts(); placeMarkers(); };
  all();
  let rowTimer = 0;
  return {
    onTelemetry: (d) => {
      const m = markers.get(d.id);
      if (m) { const x = store.devices.get(d.id); m.setLatLng([x.lat, x.lng]); m.setIcon(markerIcon(x, alertingIds().has(d.id))); }
      if (!rowTimer) rowTimer = setTimeout(() => { rowTimer = 0; renderRows(); renderStats(); }, 700);
    },
    onAlerts: all,
    destroy: () => { clearTimeout(rowTimer); map.remove(); },
  };
}

// ---------------------------------------------------------------- ANIMAL DETAIL
function animalView(root, id) {
  let data = null, map = null, mk = null, accCircle = null, alive = true;
  const live = [];                         // live chart points appended from the stream
  root.innerHTML = '<div class="empty">Loading…</div>';

  async function load() {
    data = await api('/animals/' + id);
    if (!alive) return;
    render();
  }

  function render() {
    const { animal: a, device: d } = data;
    const s = d ? viewState(store.devices.get(d.id) || d) : 'OFFLINE';
    const isAdmin = store.user.role === 'admin';
    root.innerHTML = `
      <div class="crumbs"><a href="#/">Overview</a> › ${esc(a.name)}</div>
      <div class="hero">
        <div class="ava">${emoji(a.species)}</div>
        <div><h1>${esc(a.name)}</h1>
          <div class="sub">${esc(a.species)} <span class="iucn ${esc(a.status)}">${esc(a.status || '')}</span>
            <span>${a.sex === 'F' ? '♀ Female' : '♂ Male'} · ${a.age_years ?? '?'} yrs</span>
            <span>Collar ${d ? esc(d.id) + (d.kind === 'fpga' ? ' (FPGA board)' : '') : 'none'}</span>
            ${isAdmin ? '<button class="btn small ghost" id="editBtn">Edit profile</button>' : ''}</div></div>
        <div class="bigstate" id="bigState"></div>
      </div>
      <div class="panel">
        <div class="panel-h"><h2>Behaviour - last 24 hours</h2><span class="muted">${STATES.map((x) => `<span class="st ${x}" style="margin-left:6px">${STATE_LABEL[x]}</span>`).join('')}</span></div>
        <div class="timeline" id="timeline"></div><div class="ticks" id="ticks"></div>
      </div>
      <div class="det">
        <div style="display:flex;flex-direction:column;gap:14px">
          <div class="grid3">
            <div class="panel"><div class="chart-h"><h3>Motion energy</h3><span class="now" id="nowE">-</span></div><canvas class="chart" id="cE"></canvas></div>
            <div class="panel"><div class="chart-h"><h3>Sound level</h3><span class="now" id="nowS">-</span></div><canvas class="chart" id="cS"></canvas></div>
            <div class="panel"><div class="chart-h"><h3>Body / collar temp</h3><span class="now" id="nowT">-</span></div><canvas class="chart" id="cT"></canvas></div>
          </div>
          <div class="panel"><div class="panel-h"><h2>Alert history</h2><span class="muted">${data.alerts.length} total</span></div>
            <div class="alert-list" id="aHist">${data.alerts.length ? data.alerts.map((x) => alertCard({ ...x, animal_name: a.name }, { showAnimal: false })).join('') : '<div class="empty">No alerts for this animal</div>'}</div></div>
        </div>
        <div style="display:flex;flex-direction:column;gap:14px">
          <div class="panel"><div class="panel-h"><h2>Time spent (24 h)</h2></div><div class="bars" id="bars"></div></div>
          <div class="panel"><div class="panel-h"><h2>Location</h2><span class="muted" id="locNote"></span></div><div id="miniMap"></div></div>
          <div class="panel"><div class="panel-h"><h2>Collar</h2></div><dl class="kv" id="collarKv"></dl></div>
          <div class="panel"><div class="panel-h"><h2>Field notes</h2></div><div class="notes">${esc(a.notes || '-')}</div>
            <dl class="kv" style="margin-top:10px"><dt>Collared on</dt><dd>${esc(a.collared_on || '-')}</dd></dl></div>
        </div>
      </div>`;
    bindAlertActions($('#aHist'));
    if (isAdmin) $('#editBtn').onclick = editProfile;
    renderTimeline(); renderBars(); renderLive(); drawCharts();
    if (d) {
      map = baseMap($('#miniMap'), { zoom: 12 });
      map.setView([d.lat, d.lng], 12);
      mk = L.marker([d.lat, d.lng], { icon: markerIcon(store.devices.get(d.id) || d, false) }).addTo(map);
      const live = store.devices.get(d.id) || d;
      fenceRect(live)?.addTo(map);
      accCircle = L.circle([d.lat, d.lng], { radius: 0, color: '#60a5fa', weight: 1, fillOpacity: 0.1 }).addTo(map);
      renderLive();
    }
  }

  function renderTimeline() {
    const now = data.now, from = now - 24 * 3600000;
    if (!data.segments.length) { $('#timeline').innerHTML = '<div style="width:100%;display:grid;place-items:center;color:var(--muted);font-size:12.5px">No behaviour recorded yet' + (data.device?.kind === 'fpga' ? ' - connect the Nexys A7 board on the Collars page' : '') + '</div>'; }
    else $('#timeline').innerHTML = data.segments.map((g) =>
      `<div title="${STATE_LABEL[g.state]} ${hm(g.start_ts)}-${hm(g.end_ts)} (${dur(g.end_ts - g.start_ts)})" style="position:absolute;left:${((g.start_ts - from) / (now - from)) * 100}%;width:${((g.end_ts - g.start_ts) / (now - from)) * 100}%;background:${COLORS[g.state]}"></div>`).join('');
    const ticks = []; for (let i = 0; i <= 6; i++) ticks.push(`<span>${hm(from + (i * (now - from)) / 6)}</span>`);
    $('#ticks').innerHTML = ticks.join('');
  }
  function renderBars() {
    const tot = Object.values(data.breakdown).reduce((p, q) => p + q, 0) || 1;
    $('#bars').innerHTML = STATES.map((s) => {
      const v = data.breakdown[s] || 0;
      return `<div class="bar"><span>${STATE_LABEL[s]}</span><div class="track"><div class="fill" style="width:${(v / tot) * 100}%;background:${COLORS[s]}"></div></div><span class="muted">${dur(v)}</span></div>`;
    }).join('');
  }
  function renderLive() {
    if (!data.device) { $('#bigState').innerHTML = '<div class="s">NO COLLAR</div>'; return; }
    const d = store.devices.get(data.device.id) || data.device, s = viewState(d), now = Date.now();
    const el = $('#bigState'); el.style.borderColor = COLORS[s];
    el.innerHTML = `<div class="s" style="color:${COLORS[s]}">${STATE_LABEL[s].toUpperCase()}</div>
      <div class="since">${d.online ? 'for ' + dur(now - (d.state_since || now)) : 'last report ' + ago(d.last_seen)}</div>`;
    $('#nowE').textContent = d.energy ?? '-'; $('#nowS').textContent = d.sound ?? '-'; $('#nowT').textContent = d.temp != null ? d.temp.toFixed(1) + ' °C' : '-';
    const inside = inZone(d);
    $('#locNote').innerHTML = (inside ? `${d.lat.toFixed(5)}, ${d.lng.toFixed(5)}` : '<b style="color:var(--critical)">OUTSIDE protected zone</b>')
      + (d.kind === 'fpga' && !['fix', 'wifi', 'wifi-sim'].includes(d.gps) ? ' · <span style="color:var(--medium)">GPS ' + (d.gps === 'searching' ? 'searching' : 'not connected') + '</span>' : '')
      + (d.gps === 'wifi' ? ` · WiFi location ±${Math.round(d.accuracy || 0)} m` : d.gps === 'wifi-sim' ? ' · ESP32 simulated walk' : '');
    if (map && accCircle) { accCircle.setLatLng([d.lat, d.lng]).setRadius(d.gps === 'wifi' && d.accuracy ? d.accuracy : 0); }
    if (map && ['wifi', 'wifi-sim'].includes(d.gps) && !map._wifiFollowed) { map.setView([d.lat, d.lng], 16); map._wifiFollowed = true; }
    if (map && d.kind === 'fpga' && d.gps === 'fix' && !map._followed) { map.setView([d.lat, d.lng], 15); map._followed = true; }
    $('#collarKv').innerHTML = `
      <dt>Collar</dt><dd>${esc(d.id)} · ${d.kind === 'fpga' ? 'Nexys A7 FPGA (real hardware)' : 'simulated'}</dd>
      <dt>Status</dt><dd>${d.online ? '<span style="color:var(--accent)">● online</span>' : '<span class="muted">● offline</span>'} · last report ${ago(d.last_seen)}</dd>
      <dt>GPS</dt><dd>${gpsLabel(d)}${d.kind === 'fpga' && !['fix', 'wifi', 'wifi-sim'].includes(d.gps) ? ' <span class="muted">(showing last known / home position)</span>' : ''}</dd>
      <dt>Battery</dt><dd>${battery(d.battery)}</dd><dt>Signal</dt><dd>${d.rssi ?? '-'} dBm</dd><dt>Firmware</dt><dd>${esc(d.firmware || '-')}</dd>`;
  }
  function drawCharts() {
    if (!data.device) return;
    const pts = [...data.telemetry, ...live];
    const now = Date.now();
    const d = store.devices.get(data.device.id) || data.device;
    const emptyText = d.kind !== 'fpga' ? 'no data yet' : !d.last_seen ? 'connect the board (Collars page)'
      : ['wifi', 'wifi-sim'].includes(d.gps) ? 'position + FPGA status only (ESP32)' : 'no sensor data - old bitstream? (use the collar bitstream)';
    drawChart($('#cE'), pts.map((p) => ({ ts: p.ts, v: p.energy, state: p.state })), { color: '#60a5fa', min: 0, now, stateBand: true, emptyText });
    drawChart($('#cS'), pts.map((p) => ({ ts: p.ts, v: p.sound, state: p.state })), { color: '#fbbf24', min: 0, max: 255, now, emptyText });
    drawChart($('#cT'), pts.map((p) => ({ ts: p.ts, v: p.temp })), { color: '#f87171', min: 30, max: 42, unit: '°', now, emptyText });
  }

  async function editProfile() {
    const a = data.animal;
    const v = await modal('Edit ' + a.name, `
      <label>Name<input name="name" value="${esc(a.name)}"></label>
      <div class="row"><label>Sex<select name="sex"><option ${a.sex === 'M' ? 'selected' : ''}>M</option><option ${a.sex === 'F' ? 'selected' : ''}>F</option></select></label>
      <label>Age (years)<input name="age_years" type="number" value="${a.age_years ?? ''}"></label></div>
      <label>IUCN status<select name="status">${['Critically Endangered', 'Endangered', 'Vulnerable', 'Near Threatened'].map((s) => `<option ${a.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
      <label>Field notes<textarea name="notes" rows="4">${esc(a.notes || '')}</textarea></label>`);
    if (!v) return;
    try { await api('/animals/' + a.id, { method: 'PUT', body: { ...v, age_years: v.age_years ? Number(v.age_years) : null } }); await load(); toast('Profile saved', '', 'ok'); }
    catch (e) { toast('Save failed', e.message, 'high'); }
  }

  load().catch((e) => { root.innerHTML = `<div class="empty">${esc(e.message)}</div>`; });
  let lastPoint = 0;
  const refresh = setInterval(() => load().catch(() => {}), 60000);
  const resize = () => drawCharts(); window.addEventListener('resize', resize);
  return {
    onTelemetry: (d) => {
      if (!data?.device || d.id !== data.device.id) return;
      const x = store.devices.get(d.id);
      if (Date.now() - lastPoint > 3000) { live.push({ ts: x.last_seen, state: x.state, energy: x.energy, sound: x.sound, temp: x.temp }); lastPoint = Date.now(); drawCharts(); }
      renderLive();
      if (mk && x.lat != null) { mk.setLatLng([x.lat, x.lng]); mk.setIcon(markerIcon(x, false)); }
    },
    onAlerts: () => {},
    destroy: () => { alive = false; clearInterval(refresh); window.removeEventListener('resize', resize); map?.remove(); },
  };
}

// ---------------------------------------------------------------- ALERTS
function alertsView(root) {
  let status = 'active', type = '', rows = [];
  root.innerHTML = `
    <div class="panel">
      <div class="panel-h"><h2>Alert log</h2>
        <div class="filters">
          <div class="seg" id="stSeg"><button data-s="active" class="on">Active</button><button data-s="open">New</button><button data-s="acknowledged">In progress</button><button data-s="resolved">Resolved</button><button data-s="">All</button></div>
          <select id="typeSel"><option value="">All types</option>${Object.entries(ALERT_LABEL).map(([k, v]) => `<option value="${k}">${ALERT_ICON[k]} ${v}</option>`).join('')}</select>
        </div></div>
      <div id="aCounts" class="muted" style="margin-bottom:10px"></div>
      <div class="alert-list" id="aAll" style="max-height:none"></div>
    </div>`;
  async function load() {
    const q = new URLSearchParams({ limit: 300 }); if (status) q.set('status', status); if (type) q.set('type', type);
    rows = await api('/alerts?' + q);
    $('#aAll').innerHTML = rows.length ? rows.map((a) => alertCard(a)).join('') : '<div class="empty">Nothing here</div>';
    const by = {}; rows.forEach((r) => { by[r.severity] = (by[r.severity] || 0) + 1; });
    $('#aCounts').textContent = `${rows.length} alerts` + (rows.length ? ' · ' + Object.entries(by).map(([k, v]) => `${v} ${k}`).join(' · ') : '');
  }
  $('#stSeg').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; status = b.dataset.s; $$('#stSeg button').forEach((x) => x.classList.toggle('on', x === b)); load(); };
  $('#typeSel').onchange = (e) => { type = e.target.value; load(); };
  bindAlertActions($('#aAll'));
  load();
  return { onAlerts: () => load(), destroy: () => {} };
}

// ---------------------------------------------------------------- DEVICES (collars)
function devicesView(root) {
  const isAdmin = store.user.role === 'admin';
  let animals = [];
  root.innerHTML = `
    <div class="bridge">
      <div class="panel">
        <div class="panel-h"><h2><span class="big-dot" id="bDot"></span>Real collar - Nexys A7 over USB</h2></div>
        <p class="muted" style="margin-top:0">This PC acts as the base station: it reads the FPGA collar's UART and forwards every frame to the server. Use Chrome or Edge, plug in the board (programmed with the collar bitstream from the <code>fpga</code> folder), then connect. Close any other app using the COM port first (e.g. the old SmartDesk dashboard).</p>
        <div class="row">
          <label>Forward frames as collar<select id="bDev"></select></label>
          <button class="btn primary" id="bBtn">Connect board</button>
        </div>
        <p class="muted" id="bInfo" style="margin-bottom:0"></p>
      </div>
      <div class="panel"><div class="panel-h"><h2>Bridge log</h2><span class="muted" id="bCount"></span></div><div class="log" id="bLog"></div></div>
    </div>
    ${isAdmin ? `<div class="panel" style="margin-top:14px">
      <div class="panel-h"><h2>📶 WiFi collar (ESP32) setup</h2><span class="muted">No USB cable needed: the ESP32 sends the board's frames over WiFi</span></div>
      <div class="bridge">
        <div>
          <ol class="muted" style="margin:0 0 8px;padding-left:18px;line-height:1.7">
            <li>Wire it: FPGA <b>Pmod JA pin 7 → ESP32 GPIO16 (RX2)</b>, JA pin 11 (GND) → ESP32 GND. Power the ESP32 from its own USB.</li>
            <li>Put this PC and the ESP32 on the <b>same WiFi</b> (a phone hotspot works).</li>
            <li>Open <code>esp32/wildguard_geo/wildguard_geo.ino</code> (WiFi geolocation + FPGA) or <code>esp32/collar_wifi_bridge/collar_wifi_bridge.ino</code> (forwards collar frames), paste the settings on the right (section 4 in wildguard_geo), set your WiFi name + password, upload.</li>
            <li>If Windows asks, <b>allow Node.js</b> on private networks (firewall).</li>
          </ol>
          <div id="wifiAddrs" class="muted"></div>
        </div>
        <div><pre class="log" id="wifiCfg" style="height:auto;white-space:pre-wrap"></pre>
          <button class="btn small" id="wifiCopy">Copy settings</button></div>
      </div></div>
    <div class="panel" style="margin-top:14px">
      <div class="panel-h"><h2>Demo scenarios</h2><span class="muted">Fire an event on a random simulated collar</span></div>
      <div class="row">
        <button class="btn" data-ev="gunshot">🔫 Gunshot / poaching</button><button class="btn" data-ev="fight">⚔️ Fight</button>
        <button class="btn" data-ev="geofence">🏘️ Elephant heads to village (~2 min)</button><button class="btn" data-ev="nomove">🛑 Animal stops moving (alert after ${store.noMoveMin} min)</button>
      </div></div>` : ''}
    <div class="panel" style="margin-top:14px">
      <div class="panel-h"><h2>Collars</h2></div>
      <table><thead><tr><th>Collar</th><th>Type</th><th>Animal</th><th>Status</th><th>Behaviour</th><th>GPS</th><th>Battery</th><th>Signal</th><th>Firmware</th><th>Last report</th></tr></thead><tbody id="dRows"></tbody></table>
    </div>
    ${isAdmin ? `<div class="grid2" style="margin-top:14px">
      <div class="panel"><div class="panel-h"><h2>Register a collar</h2></div>
        <form id="regForm" class="row">
          <label>Collar ID<input name="id" placeholder="COL-13" required pattern="COL-\\d{2,3}"></label>
          <label>Type<select name="kind"><option value="fpga">FPGA board (real)</option><option value="sim">Simulated</option></select></label>
          <label>Fit on animal<select name="animal_id" id="regAnimal"></select></label>
          <button class="btn primary">Register</button></form></div>
      <div class="panel"><div class="panel-h"><h2>Add an animal</h2></div>
        <form id="aniForm" class="row">
          <label>Name<input name="name" required></label>
          <label>Species<select name="species"><option>Sri Lankan elephant</option><option>Sri Lankan leopard</option><option>Sri Lankan sloth bear</option></select></label>
          <label>Sex<select name="sex"><option>M</option><option>F</option></select></label>
          <label>Age<input name="age_years" type="number" min="0"></label>
          <button class="btn primary">Add</button></form></div>
    </div>` : ''}`;

  async function loadAnimals() {
    animals = await api('/animals');
    const free = animals.filter((a) => !a.device_id);
    if ($('#regAnimal')) $('#regAnimal').innerHTML = '<option value="">- none yet -</option>' + free.map((a) => `<option value="${a.id}">${emoji(a.species)} ${esc(a.name)}</option>`).join('');
    renderRows();
  }
  function renderRows() {
    const now = Date.now();
    const devs = [...store.devices.values()].sort((a, b) => a.id.localeCompare(b.id));
    $('#dRows').innerHTML = devs.map((d) => `<tr>
      <td><b>${d.id}</b></td><td>${d.kind === 'fpga' ? '<span class="pill">FPGA</span>' : '<span class="muted">sim</span>'}</td>
      <td>${isAdmin ? `<select data-dev="${d.id}" style="width:auto">${'<option value="">- unassigned -</option>' + animals.map((a) => `<option value="${a.id}" ${a.id === d.animal_id ? 'selected' : ''} ${a.device_id && a.device_id !== d.id ? 'disabled' : ''}>${esc(a.name)}</option>`).join('')}</select>` : esc(d.animal_name || '-')}</td>
      <td>${d.online ? '<span style="color:var(--accent)">● online</span>' : '<span class="muted">● offline</span>'}</td>
      <td>${stChip(viewState(d))}</td><td>${gpsLabel(d)}</td><td>${battery(d.battery)}</td><td>${d.rssi ?? '-'} dBm</td><td class="muted">${esc(d.firmware || '-')}</td><td class="muted">${ago(d.last_seen, now)}</td></tr>`).join('');
  }
  $('#dRows').onchange = async (e) => {
    const s = e.target.closest('select[data-dev]'); if (!s) return;
    try { const d = await api('/devices/' + s.dataset.dev, { method: 'PUT', body: { animal_id: s.value ? Number(s.value) : '' } }); store.devices.set(d.id, { ...store.devices.get(d.id), ...d }); toast('Collar updated', `${d.id} → ${d.animal_name || 'unassigned'}`, 'ok'); loadAnimals(); }
    catch (err) { toast('Could not assign', err.message, 'high'); loadAnimals(); }
  };

  function renderBridge() {
    const fpga = [...store.devices.values()].filter((d) => d.kind === 'fpga');
    const sel = $('#bDev'); const keep = sel.value || bridge.deviceId;
    sel.innerHTML = fpga.map((d) => `<option ${d.id === keep ? 'selected' : ''}>${d.id}</option>`).join('');
    sel.disabled = bridge.connected;
    $('#bDot').classList.toggle('on', bridge.connected);
    $('#bBtn').textContent = bridge.connected ? 'Disconnect' : 'Connect board';
    $('#bBtn').classList.toggle('danger', bridge.connected); $('#bBtn').classList.toggle('primary', !bridge.connected);
    $('#bInfo').textContent = !CollarBridge.supported() ? '⚠ This browser has no Web Serial. Open the dashboard in Chrome or Edge.'
      : bridge.connected ? `Forwarding as ${bridge.deviceId}. Shake the board and watch ${store.devices.get(bridge.deviceId)?.animal_name || 'the animal'} change on the map.` : 'Not connected.';
    $('#bCount').textContent = bridge.connected ? `${bridge.bytes} bytes in · ${bridge.frames} frames · ${bridge.errors} rejected` : '';
    const log = $('#bLog'); log.textContent = bridgeLog.join('\n') || 'Waiting for connection…'; log.scrollTop = log.scrollHeight;
  }
  $('#bBtn').onclick = async () => {
    if (bridge.connected) return bridge.disconnect();
    if (!CollarBridge.supported()) return toast('Web Serial not available', 'Use Chrome or Edge.', 'high');
    try { await bridge.connect($('#bDev').value); } catch (e) { if (e.name !== 'NotFoundError') toast('Could not open port', e.message, 'high'); }
  };

  if (isAdmin) {
    root.querySelector('.row [data-ev]')?.parentElement.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-ev]'); if (!b) return;
      try { const r = await api('/demo/event', { method: 'POST', body: { kind: b.dataset.ev } }); const d = store.devices.get(r.device); toast('Scenario started', `${b.textContent.trim()} on ${d?.animal_name || r.device} (${r.device})`, 'ok'); }
      catch (err) { toast('Could not start', err.message, 'high'); }
    });
    $('#regForm').onsubmit = async (e) => {
      e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
      try { const d = await api('/devices', { method: 'POST', body: { ...f, animal_id: f.animal_id ? Number(f.animal_id) : null } }); store.devices.set(d.id, d); e.target.reset(); toast('Collar registered', d.id, 'ok'); loadAnimals(); renderBridge(); }
      catch (err) { toast('Could not register', err.message, 'high'); }
    };
    $('#aniForm').onsubmit = async (e) => {
      e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
      try { const a = await api('/animals', { method: 'POST', body: { ...f, age_years: f.age_years ? Number(f.age_years) : null, status: f.species.includes('elephant') ? 'Endangered' : 'Vulnerable' } }); e.target.reset(); toast('Animal added', a.name + ' - now fit a collar on it', 'ok'); loadAnimals(); }
      catch (err) { toast('Could not add', err.message, 'high'); }
    };
  }

  if (isAdmin) api('/collar/setup').then((c) => {
    const ip = c.addresses.find((a) => /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(a.ip)) || c.addresses[0];
    const server = ip ? `http://${ip.ip}:${c.port}` : `http://<this-PC-IP>:${c.port}`;
    $('#wifiCfg').textContent =
`const char* WIFI_SSID  = "your-wifi-name";
const char* WIFI_PASS  = "your-wifi-password";
const char* SERVER_URL = "${server}";
const char* COLLAR_KEY = "${c.key}";
const char* DEVICE_ID  = "COL-01";`;
    $('#wifiAddrs').innerHTML = 'This PC\'s addresses: ' + (c.addresses.map((a) => `<code>${esc(a.ip)}</code> <span>(${esc(a.name)})</span>`).join(', ') || 'none found - connect to WiFi')
      + '. If the ESP32 cannot connect, try another of these in SERVER_URL.';
    $('#wifiCopy').onclick = () => navigator.clipboard.writeText($('#wifiCfg').textContent).then(() => toast('Copied', 'Paste into the top of the .ino file', 'ok'));
  }).catch(() => {});
  renderBridge(); loadAnimals();
  let t = 0;
  return {
    onTelemetry: () => { if (!t) t = setTimeout(() => { t = 0; renderRows(); renderBridge(); }, 1000); },
    onBridge: renderBridge,
    destroy: () => clearTimeout(t),
  };
}

// a collar may carry its own geofence box [latMin, latMax, lonMin, lonMax] (ESP32 + FPGA demo)
function fenceOf(d) {
  try { const f = typeof d.fence === 'string' ? JSON.parse(d.fence) : d.fence; return Array.isArray(f) && f.length === 4 ? f : null; }
  catch { return null; }
}
function inZone(d) {
  if (d.lat == null) return true;
  const f = fenceOf(d);
  return f ? d.lat >= f[0] && d.lat <= f[1] && d.lng >= f[2] && d.lng <= f[3] : insidePolygon(d.lat, d.lng, store.park.boundary);
}
function fenceRect(d) {
  const f = fenceOf(d);
  return f && L.rectangle([[f[0], f[2]], [f[1], f[3]]], { color: '#22c55e', weight: 2, dashArray: '4 4', fillOpacity: 0.07 })
    .bindTooltip(`${esc(d.animal_name || d.id)}'s geofence (same box as the FPGA)`);
}

function gpsLabel(d) {
  if (d.kind === 'sim') return '<span class="muted">simulated</span>';
  if (d.gps === 'wifi') return `<span style="color:var(--accent)">● WiFi location${d.accuracy ? ' ±' + Math.round(d.accuracy) + ' m' : ''}</span>`;
  if (d.gps === 'wifi-sim') return '<span style="color:var(--medium)">● ESP32 simulated walk</span>';
  if (d.gps === 'fix') return '<span style="color:var(--accent)">● fix</span>';
  if (d.gps === 'searching') return '<span style="color:var(--medium)">● searching</span>';
  return '<span class="muted">● no GPS data</span>';
}

// ---------------------------------------------------------------- toasts / modal / sound
function toast(title, msg = '', kind = 'low', onClick) {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.innerHTML = `<b>${esc(title)}</b><span class="muted">${esc(msg)}</span>`;
  el.onclick = () => { onClick?.(); el.remove(); };
  $('#toasts').prepend(el);
  setTimeout(() => el.remove(), kind === 'critical' ? 15000 : 7000);
  while ($('#toasts').children.length > 4) $('#toasts').lastChild.remove();
}

function modal(title, bodyHtml) {
  return new Promise((resolve) => {
    const m = $('#modal'), c = $('#modalCard');
    c.innerHTML = `<h2>${esc(title)}</h2><form id="mForm" style="display:flex;flex-direction:column;gap:12px">${bodyHtml}
      <div class="acts"><button type="button" class="btn ghost" id="mCancel">Cancel</button><button class="btn primary">Save</button></div></form>`;
    m.classList.remove('hidden');
    const done = (v) => { m.classList.add('hidden'); resolve(v); };
    $('#mCancel').onclick = () => done(null);
    m.onclick = (e) => { if (e.target === m) done(null); };
    $('#mForm').onsubmit = (e) => { e.preventDefault(); done(Object.fromEntries(new FormData(e.target))); };
    c.querySelector('input,select,textarea')?.focus();
  });
}

let actx = null;
function unlockAudio() { try { actx = actx || new AudioContext(); actx.resume(); } catch { actx = null; } }
document.addEventListener('click', unlockAudio, { once: true });
function beep(times = 1) {
  if (!actx) return;
  for (let i = 0; i < times; i++) {
    const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime + i * 0.28;
    o.frequency.value = 880; o.type = 'square'; g.gain.setValueAtTime(0.06, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    o.connect(g).connect(actx.destination); o.start(t); o.stop(t + 0.22);
  }
}

boot();
