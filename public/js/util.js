// Small helpers shared by all views.
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const STATES = ['SLEEP', 'REST', 'WALK', 'RUN', 'FIGHT'];
export const STATE_LABEL = { SLEEP: 'Sleeping', REST: 'Resting', WALK: 'Walking', RUN: 'Running', FIGHT: 'Fight / distress', OFFLINE: 'Offline' };
export const COLORS = { SLEEP: '#818cf8', REST: '#34d399', WALK: '#60a5fa', RUN: '#fbbf24', FIGHT: '#f87171', OFFLINE: '#6b7280' };
export const ALERT_LABEL = {
  POACHING: 'Possible poaching', FIGHT: 'Fight / distress', DISTRESS: 'Distress call', NO_MOVEMENT: 'No movement',
  GEOFENCE: 'Left protected area', TEMPERATURE: 'Abnormal temperature', LOW_BATTERY: 'Low collar battery', OFFLINE: 'Collar offline',
};
export const ALERT_ICON = { POACHING: '🔫', FIGHT: '⚔️', DISTRESS: '📢', NO_MOVEMENT: '🛑', GEOFENCE: '🏘️', TEMPERATURE: '🌡️', LOW_BATTERY: '🔋', OFFLINE: '📡' };

export function emoji(species = '') {
  if (species.includes('elephant')) return '🐘';
  if (species.includes('leopard')) return '🐆';
  if (species.includes('bear')) return '🐻';
  return '🦌';
}
export const viewState = (d) => (d.online ? d.state : 'OFFLINE');
export const stChip = (s) => `<span class="st ${s}">${STATE_LABEL[s] || s}</span>`;

export function ago(ts, now = Date.now()) {
  if (!ts) return '-';
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return s + ' s ago';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) return (s / 3600).toFixed(1) + ' h ago';
  return Math.round(s / 86400) + ' d ago';
}
export function dur(ms) {
  if (ms < 60000) return Math.round(ms / 1000) + ' s';
  const m = Math.round(ms / 60000);
  if (m < 60) return m + ' min';
  return Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0') + ' m';
}
export const hm = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const dt = (ts) => new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function battery(pct) {
  if (pct == null) return '-';
  const c = pct < 15 ? '#ef4444' : pct < 35 ? '#eab308' : '#22c55e';
  return `<span class="batt"><b style="width:${Math.max(3, pct)}%;background:${c}"></b></span>${Math.round(pct)}%`;
}

export function insidePolygon(lat, lng, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i], [yj, xj] = poly[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Lightweight line chart on a <canvas>. points: [{ts, v, state?}]
export function drawChart(canvas, points, { color = '#4ade80', min, max, unit = '', windowMs = 2 * 3600000, now = Date.now(), stateBand = false, emptyText = 'no data yet' } = {}) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w) return;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const g = canvas.getContext('2d'); g.scale(dpr, dpr);
  const L = 40, R = 6, Tp = 6, B = stateBand ? 26 : 18;
  const t0 = now - windowMs;
  const pts = points.filter((p) => p.ts >= t0 && p.v != null);
  const vals = pts.map((p) => p.v);
  const lo = min ?? Math.min(...vals, 0), hi = max ?? Math.max(...vals, 1);
  const X = (t) => L + ((t - t0) / windowMs) * (w - L - R);
  const Y = (v) => Tp + (1 - (v - lo) / (hi - lo || 1)) * (h - Tp - B);
  g.font = '10.5px system-ui'; g.fillStyle = '#8fa79a'; g.strokeStyle = '#1f3327'; g.lineWidth = 1;
  for (let i = 0; i <= 3; i++) {
    const v = lo + ((hi - lo) * i) / 3, y = Y(v);
    g.beginPath(); g.moveTo(L, y); g.lineTo(w - R, y); g.stroke();
    g.fillText(Math.round(v * 10) / 10 + unit, 2, y + 3);
  }
  for (let i = 0; i <= 2; i++) {
    const t = t0 + (windowMs * i) / 2, label = hm(t), tw = g.measureText(label).width;
    g.fillText(label, Math.max(L, Math.min(X(t) - tw / 2, w - R - tw)), h - 3);
  }
  if (stateBand) {
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[i + 1];
      g.fillStyle = COLORS[p.state] || '#333';
      g.fillRect(X(p.ts), h - B + 4, Math.max(1, X(q ? q.ts : now) - X(p.ts)), 6);
    }
  }
  if (!pts.length) { g.fillStyle = '#8fa79a'; g.textAlign = 'center'; g.fillText(emptyText, (L + w) / 2, h / 2); return; }
  const grad = g.createLinearGradient(0, Tp, 0, h - B);
  grad.addColorStop(0, color + '55'); grad.addColorStop(1, color + '00');
  g.beginPath(); g.moveTo(X(pts[0].ts), Y(pts[0].v));
  for (const p of pts) g.lineTo(X(p.ts), Y(Math.max(lo, Math.min(hi, p.v))));
  g.strokeStyle = color; g.lineWidth = 1.8; g.stroke();
  g.lineTo(X(pts.at(-1).ts), h - B); g.lineTo(X(pts[0].ts), h - B); g.closePath(); g.fillStyle = grad; g.fill();
}
