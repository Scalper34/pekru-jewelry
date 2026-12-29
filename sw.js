// Serves the encrypted pages after the visitor has unlocked them on this device.
const BASE = new URL('./', self.location).href;
let key, manifest, readAt = 0;

const idb = () => new Promise((ok, no) => {
  const r = indexedDB.open('pekru-lock', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('k');
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
async function store(mode, run) {
  const db = await idb();
  try {
    return await new Promise((ok, no) => {
      const r = run(db.transaction('k', mode).objectStore('k'));
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
  } finally { db.close(); }
}
async function open(url, name, init) {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = new Uint8Array(await res.arrayBuffer());
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.subarray(0, 12), additionalData: new TextEncoder().encode(name) }, key, data.subarray(12));
}
// The list of pages, or null while the site is locked.
async function pages() {
  key ||= await store('readonly', (s) => s.get('key'));
  if (!key) return null;
  if (manifest && Date.now() - readAt < 300000) return manifest;
  try {
    manifest = JSON.parse(new TextDecoder().decode(await open(`${BASE}d/index.bin`, 'index', { cache: 'no-cache' })));
    readAt = Date.now();
  } catch (error) {
    if (error.name === 'OperationError') { // the password has changed
      key = manifest = undefined;
      await store('readwrite', (s) => s.delete('key'));
      return null;
    }
    if (!manifest) throw error;
  }
  return manifest;
}
async function answer(request, path, again = true) {
  const list = await pages();
  if (!list) return fetch(request);
  let name = path === '' || path.endsWith('/') ? `${path}index.html` : path;
  if (!list[name] && list[`${path}/index.html`]) return Response.redirect(`${BASE}${path}/`, 301);
  const found = Boolean(list[name]);
  if (!found) {
    if (request.mode !== 'navigate') return new Response('', { status: 404 });
    name = '404.html';
  }
  const [file, type] = list[name];
  let body;
  try {
    body = await open(`${BASE}d/${file}.bin`, name);
  } catch (error) { // the site was updated since the list was read
    if (!again) throw error;
    readAt = 0;
    return answer(request, path, false);
  }
  // Safari plays films only from a server that can send a part of the file.
  const part = found && /^bytes=(\d+)-(\d*)$/.exec(request.headers.get('range') || '');
  if (part) {
    const from = Number(part[1]);
    const to = Math.min(part[2] ? Number(part[2]) : Infinity, body.byteLength - 1);
    if (from <= to) return new Response(body.slice(from, to + 1), { status: 206, headers: { 'Content-Type': type, 'Content-Range': `bytes ${from}-${to}/${body.byteLength}`, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' } });
  }
  return new Response(body, { status: found ? 200 : 404, headers: { 'Content-Type': type, 'Cache-Control': 'no-store' } });
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  const here = url.origin + url.pathname;
  if (e.request.method !== 'GET' || !here.startsWith(BASE)) return;
  const path = decodeURIComponent(here.slice(BASE.length));
  if (path === 'sw.js' || path.startsWith('d/')) return;
  e.respondWith(answer(e.request, path));
});
