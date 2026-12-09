// REST + live-stream client.
const KEY = 'ywc.session';
let session = null;
try { session = JSON.parse(localStorage.getItem(KEY)); } catch { session = null; }

export const getSession = () => session;
export function setSession(s) {
  session = s;
  try { s ? localStorage.setItem(KEY, JSON.stringify(s)) : localStorage.removeItem(KEY); } catch { /* storage blocked */ }
}

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch('/api' + path, {
    method,
    headers: { 'content-type': 'application/json', ...(session ? { authorization: 'Bearer ' + session.token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session) { setSession(null); location.reload(); }
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

export function stream(handlers, onStatus) {
  const es = new EventSource('/api/stream?token=' + encodeURIComponent(session.token));
  es.onopen = () => onStatus(true);
  es.onerror = () => onStatus(false);
  for (const [ev, fn] of Object.entries(handlers)) es.addEventListener(ev, (e) => fn(JSON.parse(e.data)));
  return es;
}
