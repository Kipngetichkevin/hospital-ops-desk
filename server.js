// Hospital Ops Desk server. Needs Node.js 18 or newer and nothing else.
//   node server.js             this computer only
//   node server.js --network   other computers on the hospital network, with an access code
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');

const PORT = Number(process.env.PORT) || 4870;

// The Windows app calls start() too. It rejects if the system cannot start.
function start({ network: NETWORK, dir: DIR }) {
const FILE = path.join(DIR, 'data.json'), BACKUPS = path.join(DIR, 'backups'), CODE_FILE = path.join(DIR, 'access-code.txt');
const KEEP_BACKUPS = 30;

fs.mkdirSync(BACKUPS, { recursive: true });
let state = { n: 1001, t: [], d: { on: null, ck: {}, c: {}, past: [] }, g: [], gn: 1, m: [] };
if (fs.existsSync(FILE)) {
  try { state = JSON.parse(fs.readFileSync(FILE, 'utf8')); }
  catch { return Promise.reject(new Error('The records file is damaged, so nothing was started or changed. Restore a copy from: ' + BACKUPS)); }
}
// A new number after every restart, so open pages always fetch a fresh copy.
let version = Date.now();

let code = '';
if (NETWORK) {
  if (fs.existsSync(CODE_FILE)) code = fs.readFileSync(CODE_FILE, 'utf8').trim();
  if (!/^\d{8}$/.test(code)) { code = String(crypto.randomInt(0, 1e8)).padStart(8, '0'); fs.writeFileSync(CODE_FILE, code); }
}

function store() {
  const d = new Date(), day = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
  const copy = path.join(BACKUPS, day + '.json');
  if (fs.existsSync(FILE) && !fs.existsSync(copy)) {
    fs.copyFileSync(FILE, copy);
    fs.readdirSync(BACKUPS).filter(f => /^\d{4}-\d\d-\d\d\.json$/.test(f)).sort().slice(0, -KEEP_BACKUPS).forEach(f => fs.unlinkSync(path.join(BACKUPS, f)));
  }
  // Write a new file first, then swap it in, so a power cut cannot leave half a file.
  const tmp = FILE + '.tmp', fd = fs.openSync(tmp, 'w');
  fs.writeSync(fd, JSON.stringify(state)); fs.fsyncSync(fd); fs.closeSync(fd);
  fs.renameSync(tmp, FILE);
}

// Only known fields of the right kind are kept.
const FIELDS = {
  t: { s: ['type', 'item', 'where', 'dept', 'issue', 'detail', 'by', 'st', 'who'], n: ['id', 'urg', 'at', 'more', 'fixed'] },
  g: { s: ['t', 'name', 'dept', 'why', 'car', 'badge', 'bag', 'item', 'ok', 'card', 'num'], n: ['id', 'at', 'end'], b: ['bad'] },
  m: { s: ['dept', 'bed', 'look'], n: ['id', 'risk', 'at', 'end'] }
};
const isNum = Number.isFinite;
function clean(c, u, rec) {
  const out = {};
  for (const [k, v] of Object.entries(rec)) {
    if (FIELDS[c].s.includes(k) && typeof v === 'string') out[k] = v.slice(0, 500);
    else if (FIELDS[c].n.includes(k) && (v === null || isNum(v))) out[k] = v;
    else if (FIELDS[c].b?.includes(k) && typeof v === 'boolean') out[k] = v;
  }
  if (!isNum(out.id) || !isNum(out.at)) return null;
  if (c === 't') {
    if (!['e', 's', 'i'].includes(out.type) || ![1, 2, 3].includes(out.urg)) return null;
    out.log = (Array.isArray(rec.log) ? rec.log : []).filter(x => Array.isArray(x) && isNum(x[0]) && typeof x[1] === 'string').slice(-200).map(x => [x[0], x[1].slice(0, 500)]);
  }
  if (c === 'g' && !['v', 's', 'c', 'q', 'p', 'o'].includes(out.t)) return null;
  out.u = u;
  return out;
}
const safeKey = k => typeof k === 'string' && k.length > 0 && k.length <= 60 && !['__proto__', 'constructor', 'prototype'].includes(k);

function applyOps(ops) {
  let changed = false;
  for (const { c, u, rec } of ops) {
    if (!safeKey(u)) continue;
    if (FIELDS[c]) {
      const list = state[c], i = list.findIndex(x => x.u === u);
      if (rec === null) { if (i >= 0) { list.splice(i, 1); changed = true; } continue; }
      const r = rec && typeof rec === 'object' ? clean(c, u, rec) : null;
      if (!r) continue;
      const peers = c === 't' ? state.t : state.g.concat(state.m);
      if (peers.some(x => x.u !== u && x.id === r.id)) r.id = i >= 0 ? list[i].id : Math.max(...peers.map(x => x.id)) + 1;
      if (i >= 0) list[i] = r; else list.push(r);
      changed = true;
    } else if (c === 'ck' || c === 'c') {
      if (rec === null) delete state.d[c][u];
      else if (c === 'ck' && typeof rec === 'boolean') state.d.ck[u] = rec;
      else if (c === 'c' && Array.isArray(rec) && rec.length === 2 && rec.every(isNum)) state.d.c[u] = rec;
      else continue;
      changed = true;
    } else if (c === 'd' && u === 'on' && (rec === null || isNum(rec))) { state.d.on = rec; changed = true; }
    else if (c === 'd' && u === 'past' && Array.isArray(rec) && rec.every(p => Array.isArray(p) && p.length === 2 && p.every(isNum))) { state.d.past = rec; changed = true; }
  }
  if (changed) {
    state.n = Math.max(state.n, ...state.t.map(x => x.id + 1));
    state.gn = Math.max(state.gn, ...state.g.concat(state.m).map(x => x.id + 1));
  }
  return changed;
}

const tries = new Map();
setInterval(() => tries.clear(), 60000).unref();
function allowed(req) {
  if (!NETWORK) return 200;
  const ip = req.socket.remoteAddress;
  if ((tries.get(ip) || 0) >= 10) return 429;
  const given = crypto.createHash('sha256').update(String(req.headers['x-code'] || '')).digest(), want = crypto.createHash('sha256').update(code).digest();
  if (crypto.timingSafeEqual(given, want)) return 200;
  if (req.headers['x-code']) tries.set(ip, (tries.get(ip) || 0) + 1);
  return 401;
}
const HEAD = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self'; frame-ancestors 'none'" };
const send = (res, status, body, type = 'application/json') => { res.writeHead(status, { ...HEAD, 'Content-Type': type }); res.end(body); };
const goodHost = h => NETWORK ? /^[a-z0-9.\-]+:\d+$/i.test(h || '') : h === 'localhost:' + PORT || h === '127.0.0.1:' + PORT;

// Optional file beside the records, to show the names staff know: { "recordsSystem": "...", "insurance": "..." }
function names(html) {
  let n; try { n = JSON.parse(fs.readFileSync(path.join(DIR, 'names.json'), 'utf8')); } catch { return html; }
  const ok = v => typeof v === 'string' && /^[\w .-]{1,30}$/.test(v);
  if (ok(n.recordsSystem)) html = html.replace(/(the )?records system/gi, () => n.recordsSystem);
  if (ok(n.insurance)) html = html.replace(/insurance claims/gi, () => n.insurance + ' claims');
  return html;
}
const page = () => names(fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'))
  .replace(/<link rel="stylesheet" href="https:\/\/fonts\.googleapis[^>]*>/, '<style>@font-face{font-family:Figtree;font-weight:300 900;src:url(/figtree.woff2) format("woff2")}</style><script>window.OPS_SERVER=true</script>');

const server = http.createServer((req, res) => {
  if (!goodHost(req.headers.host)) return send(res, 403, '{}');
  if (req.method === 'GET' && req.url === '/') return send(res, 200, page(), 'text/html; charset=utf-8');
  if (req.method === 'GET' && req.url === '/figtree.woff2') return send(res, 200, fs.readFileSync(path.join(__dirname, 'fonts', 'figtree.woff2')), 'font/woff2');
  if (req.method !== 'POST' || req.url !== '/api/sync') return send(res, 404, '{}');
  const origin = req.headers.origin;
  if ((origin && origin !== 'http://' + req.headers.host) || !String(req.headers['content-type']).startsWith('application/json')) return send(res, 403, '{}');
  const ok = allowed(req);
  if (ok !== 200) return send(res, ok, '{}');
  const parts = []; let size = 0;
  req.on('data', b => { size += b.length; if (size > 5e6) req.destroy(); else parts.push(b); });
  req.on('end', () => {
    let body;
    try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { return send(res, 400, '{}'); }
    if (!body || !Array.isArray(body.ops) || !body.ops.every(o => o && typeof o === 'object')) return send(res, 400, '{}');
    const before = JSON.stringify(state);
    try { if (body.ops.length && applyOps(body.ops)) { store(); version++; } }
    catch (e) { state = JSON.parse(before); console.error('Could not save:', e.message); return send(res, 500, '{}'); }
    send(res, 200, JSON.stringify(body.v === version ? { v: version } : { v: version, s: state }));
  });
});
return new Promise((resolve, reject) => {
  server.on('error', e => reject(e.code === 'EADDRINUSE' ? new Error('The system is already running on this computer.') : e));
  server.listen(PORT, NETWORK ? '0.0.0.0' : '127.0.0.1', () => resolve({
    port: PORT, code, dir: DIR, close: () => { server.close(); server.closeAllConnections(); },
    addresses: () => NETWORK ? Object.values(os.networkInterfaces()).flat().filter(a => a.family === 'IPv4' && !a.internal).map(a => 'http://' + a.address + ':' + PORT) : []
  }));
});
}

module.exports = { start, PORT };

if (require.main === module) {
  start({ network: process.argv.includes('--network'), dir: process.env.OPS_DATA || path.join(__dirname, 'data') }).then(s => {
    console.log('\nHospital Ops Desk is running. Keep this window open.\n\n  On this computer:   http://localhost:' + s.port);
    for (const a of s.addresses()) console.log('  On other computers: ' + a);
    if (s.code) console.log('\n  Access code: ' + s.code);
    console.log('\n  Records are kept in: ' + s.dir + '\n');
  }, e => { console.error('\n' + e.message + '\n'); process.exit(1); });
}
