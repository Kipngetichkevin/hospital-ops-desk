// Hospital Ops Desk server. Needs Node.js 18 or newer and nothing else.
//   node server.js             this computer only
//   node server.js --network   other computers on the hospital network can connect
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const { promisify } = require('util');

const PORT = Number(process.env.PORT) || 4870, HOUR = 3600e3;
const SESSION = 12 * HOUR, KEEP_BACKUPS = 30, MIN_PASSWORD = 8;
const scrypt = promisify(crypto.scrypt);
const sha = v => crypto.createHash('sha256').update(v).digest('hex');
const now = () => Date.now();

// ---- Who may do what. The page hides what a person cannot use; the checks that count are here.
const ROLES = ['admin', 'manager', 'ward', 'repair', 'gate', 'admissions'];
const CAN = {
  fix: ['admin', 'manager', 'repair'],
  gate: ['admin', 'manager', 'gate', 'admissions'],
  missingAdd: ['admin', 'manager', 'ward', 'admissions'],
  missing: ['admin', 'manager', 'ward', 'admissions', 'gate'],
  downtime: ['admin', 'manager', 'repair', 'admissions']
};
const can = (user, what) => CAN[what].includes(user.role);

// ---- Checking what computers send
const isNum = Number.isFinite;
const str = (v, max = 200) => typeof v === 'string' ? v.trim().slice(0, max) : '';
const lines = (v, max = 300) => Array.isArray(v) ? [...new Set(v.map(x => str(x)).filter(Boolean))].slice(0, max) : [];
const key = v => typeof v === 'string' && /^[a-z0-9]{1,24}$/.test(v) && !['constructor', 'prototype'].includes(v);
const safeKey = k => typeof k === 'string' && k.length > 0 && k.length <= 80 && !['__proto__', 'constructor', 'prototype'].includes(k);
const hours = v => isNum(v) && v >= 0 && v <= 10000 ? v : 0;

const SETTINGS = {
  names: v => ({ app: str(v.app, 40) || 'Hospital Ops Desk', hospital: str(v.hospital, 80), system: str(v.system, 40) || 'the records system', idle: isNum(v.idle) && v.idle >= 0 && v.idle <= 720 ? v.idle : 30 }),
  wards: v => {
    const seen = new Set(), out = (Array.isArray(v) ? v : []).map(w => ({ n: str(w?.n, 60), b: !!w?.b })).filter(w => safeKey(w.n) && !seen.has(w.n) && seen.add(w.n)).slice(0, 200);
    return out.length ? out : null;
  },
  types: v => {
    const seen = new Set(), out = (Array.isArray(v) ? v : []).filter(t => key(t?.k) && !seen.has(t.k) && seen.add(t.k)).map(t => ({ k: t.k, n: str(t.n, 60) || 'Problem', h: str(t.h, 80), l: str(t.l, 40) || 'Name', d: !!t.d, items: lines(t.items), issues: lines(t.issues) })).slice(0, 30);
    return out.length && out.every(t => t.issues.length) ? out : null;
  },
  devices: v => {
    const out = {};
    for (const [ward, kinds] of Object.entries(v)) if (safeKey(ward) && kinds && typeof kinds === 'object') {
      const k = Object.fromEntries(Object.entries(kinds).filter(([n]) => key(n)).map(([n, a]) => [n, lines(a, 500)]).filter(([, a]) => a.length));
      if (Object.keys(k).length) out[ward] = k;
    }
    return out;
  },
  steps: v => ({ down: lines(v.down), back: lines(v.back) }),
  gate: v => {
    const out = {};
    for (const k of ['v', 's', 'c', 'q', 'p', 'o']) {
      out[k] = { r: lines(v[k]?.r), l: hours(v[k]?.l) };
      if (k === 'p' || k === 'o') out[k].x = lines(v[k]?.x);
      if (!out[k].r.length || (out[k].x && !out[k].x.length)) return null;
    }
    return out;
  },
  forms: v => {
    const seen = new Set();
    return (Array.isArray(v) ? v : []).filter(f => key(f?.k) && str(f.n) && !seen.has(f.k) && seen.add(f.k)).slice(0, 30).map(f => {
      const used = new Set();
      return { k: f.k, n: str(f.n, 40), who: (Array.isArray(f.who) ? f.who : []).filter(r => ROLES.includes(r)),
        fields: (Array.isArray(f.fields) ? f.fields : []).filter(x => key(x?.k) && str(x.l) && !used.has(x.k) && used.add(x.k)).slice(0, 40)
          .map(x => ({ k: x.k, l: str(x.l, 80), t: ['text', 'long', 'number', 'date', 'choice', 'yesno'].includes(x.t) ? x.t : 'text', req: !!x.req, o: lines(x.o, 100) })) };
    }).filter(f => f.fields.length);
  }
};
const FIELDS = {
  t: { s: ['type', 'item', 'where', 'dept', 'issue', 'detail', 'st', 'who'], n: ['urg', 'fixed'] },
  g: { s: ['t', 'name', 'dept', 'why', 'car', 'badge', 'bag', 'item', 'ok', 'card', 'num'], n: ['end'], b: ['bad'] },
  m: { s: ['dept', 'bed', 'look'], n: ['risk', 'end'] }
};
function clean(c, rec) {
  const out = {};
  for (const [k, v] of Object.entries(rec)) {
    if (FIELDS[c].s.includes(k) && typeof v === 'string') out[k] = v.slice(0, 500);
    else if (FIELDS[c].n.includes(k) && (v === null || isNum(v))) out[k] = v;
    else if (FIELDS[c].b?.includes(k) && typeof v === 'boolean') out[k] = v;
  }
  return out;
}
// Work done while disconnected keeps its own time, but never a future one.
const time = v => isNum(v) && v <= now() + 5 * 60e3 && v > now() - 30 * 24 * HOUR ? v : now();

// The Windows app calls start() too. It rejects if the system cannot start.
function start({ network: NETWORK, dir: DIR }) {
const FILE = path.join(DIR, 'data.json'), USERS = path.join(DIR, 'users.json'), SESSIONS = path.join(DIR, 'sessions.json');
const BACKUPS = path.join(DIR, 'backups'), AUDIT = path.join(DIR, 'activity.jsonl');
const html = () => fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const defaults = JSON.parse(html().match(/<script type="application\/json" id="defaults">([\s\S]*?)<\/script>/)[1]);

fs.mkdirSync(BACKUPS, { recursive: true });
let state = {}, users = [], sessions = {};
const load = (file, or) => {
  if (!fs.existsSync(file)) return or;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { throw new Error('This file is damaged, so nothing was started or changed: ' + file + '\nRestore a copy from: ' + BACKUPS); }
};
try { state = load(FILE, {}); users = load(USERS, []); } catch (e) { return Promise.reject(e); }
try { sessions = load(SESSIONS, {}); } catch { sessions = {}; }
state = { n: 1001, t: [], g: [], gn: 1, m: [], r: [], ...state };
state.d = { on: null, ck: {}, c: {}, past: [], ...state.d };
state.cfg = { ...defaults, ...state.cfg };
// A new number after every restart, so open pages always fetch a fresh copy.
let version = now();

// Write a new file first, then swap it in, so a power cut cannot leave half a file.
function write(file, value) {
  const tmp = file + '.tmp', fd = fs.openSync(tmp, 'w');
  fs.writeSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); fs.closeSync(fd);
  fs.renameSync(tmp, file);
}
function store() {
  const d = new Date(), day = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
  const copy = path.join(BACKUPS, day + '.json');
  if (fs.existsSync(FILE) && !fs.existsSync(copy)) {
    fs.copyFileSync(FILE, copy);
    if (fs.existsSync(USERS)) fs.copyFileSync(USERS, path.join(BACKUPS, 'users.json'));
    fs.readdirSync(BACKUPS).filter(f => /^\d{4}-\d\d-\d\d\.json$/.test(f)).sort().slice(0, -KEEP_BACKUPS).forEach(f => fs.unlinkSync(path.join(BACKUPS, f)));
  }
  write(FILE, state);
}
const audit = (who, what) => { try { fs.appendFileSync(AUDIT, JSON.stringify({ at: now(), who, what }) + '\n'); } catch (e) { console.error('Could not write the activity list:', e.message); } };

// ---- People
async function setPassword(u, password, change) {
  u.salt = crypto.randomBytes(16).toString('hex');
  u.hash = (await scrypt(password, u.salt, 64)).toString('hex');
  u.change = change;
  for (const k of Object.keys(sessions)) if (sessions[k].id === u.id) delete sessions[k];
}
async function checkPassword(u, password) {
  const given = await scrypt(password, u ? u.salt : 'nobody', 64);
  return !!u && crypto.timingSafeEqual(given, Buffer.from(u.hash, 'hex'));
}
const open = u => ({ id: u.id, name: u.name, job: u.job, role: u.role, change: !!u.change });
const listed = u => ({ ...open(u), user: u.user, active: u.active });
const badPassword = p => typeof p !== 'string' || p.length < MIN_PASSWORD || p.length > 200;
const admins = () => users.filter(u => u.role === 'admin' && u.active);
const findUser = name => users.find(u => u.user === str(name, 40).toLowerCase());
function newSession(u) {
  for (const k of Object.keys(sessions)) if (sessions[k].until < now()) delete sessions[k];
  const token = crypto.randomBytes(32).toString('hex');
  sessions[sha(token)] = { id: u.id, until: now() + SESSION };
  write(SESSIONS, sessions);
  return 'ops=' + token + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + SESSION / 1000;
}
const tokenOf = req => /(?:^|;\s*)ops=([a-f0-9]{64})/.exec(req.headers.cookie || '')?.[1];
function whoIs(req) {
  const t = tokenOf(req), s = t && sessions[sha(t)];
  return s && s.until > now() ? users.find(u => u.id === s.id && u.active) : undefined;
}
const tries = new Map();
setInterval(() => tries.clear(), 60000).unref();
const tooMany = k => (tries.get(k) || 0) >= 10, failed = k => tries.set(k, (tries.get(k) || 0) + 1);
const local = req => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && req.headers.host === 'localhost:' + PORT;

// ---- What each person is sent
const formsFor = u => state.cfg.forms.filter(f => u.role === 'admin' || f.who.includes(u.role));
function view(u) {
  const mine = new Set(formsFor(u).map(f => f.k));
  return { ...state, g: can(u, 'gate') ? state.g : [], m: can(u, 'missing') ? state.m : [], r: state.r.filter(x => mine.has(x.f)), cfg: { ...state.cfg, forms: formsFor(u) } };
}

// ---- Changes
function applyOps(ops, u) {
  let changed = false, denied = 0;
  const by = u.name + (u.job ? ', ' + u.job : '');
  // Undo: people may take back what they just added, unless someone has worked on it since.
  const mayDelete = x => u.role === 'admin' || (x.cu === u.id && x.ca > now() - 10 * 60e3 && !(x.log && x.log.length > 1));
  const newId = (list, want) => isNum(want) && want > 0 && !list.some(x => x.id === want) ? want : Math.max(0, ...list.map(x => x.id)) + 1;
  for (const { c, u: id, rec } of ops) {
    if (!safeKey(id)) continue;
    if (c === 'cfg') {
      if (u.role !== 'admin') { denied++; continue; }
      const v = SETTINGS[id] && rec && typeof rec === 'object' ? SETTINGS[id](rec) : null;
      if (!v) { denied++; continue; }
      state.cfg[id] = v; changed = true; audit(u.name, 'Changed settings: ' + id); continue;
    }
    if (['t', 'g', 'm', 'r'].includes(c)) {
      const list = state[c], i = list.findIndex(x => x.u === id), old = list[i];
      const word = { t: 'report', g: 'gate record', m: 'missing patient alert', r: 'page record' }[c];
      if (rec === null) {
        if (!old) continue;
        if (!mayDelete(old)) { denied++; continue; }
        list.splice(i, 1); changed = true; audit(u.name, 'Deleted ' + word + ' ' + old.id); continue;
      }
      if (!rec || typeof rec !== 'object') continue;
      const mark = old ? { u: id, id: old.id, at: old.at, cu: old.cu, ca: old.ca } : { u: id, id: newId(c === 'g' || c === 'm' ? state.g.concat(state.m) : list, rec.id), at: time(rec.at), cu: u.id, ca: now() };
      let r;
      if (c === 't') {
        const log = (Array.isArray(rec.log) ? rec.log : []).filter(x => Array.isArray(x) && typeof x[1] === 'string').map(x => [time(x[0]), x[1].slice(0, 400)]);
        if (!old) {
          r = { detail: '', where: '', ...clean('t', rec), ...mark, by, st: 'New', who: '', more: 0, fixed: null, log: [[mark.at, 'Reported by ' + by]] };
          if (!state.cfg.types.some(t => t.k === r.type) || ![1, 2, 3].includes(r.urg) || !r.item || !r.dept || !r.issue) { denied++; continue; }
        } else {
          r = can(u, 'fix') ? { ...old, ...clean('t', rec) } : { ...old };
          if (!['New', 'In progress', 'Waiting for parts', 'Fixed'].includes(r.st) || ![1, 2, 3].includes(r.urg)) { denied++; continue; }
          r.type = old.type; r.fixed = r.st === 'Fixed' ? old.fixed || time(rec.fixed) : null;
          r.more = old.more + (rec.more > old.more ? 1 : rec.more < old.more && old.more > 0 ? -1 : 0);
          // The history can only grow, and each line shows who wrote it.
          r.log = old.log.concat(log.length > old.log.length ? log.slice(old.log.length).slice(0, 5).map(x => [x[0], x[1] + ', by ' + u.name]) : log.length < old.log.length ? [[now(), 'Last change undone, by ' + u.name]] : []).slice(-300);
        }
      } else if (c === 'g') {
        if (!can(u, 'gate')) { denied++; continue; }
        r = { ...clean('g', rec), ...mark, sb: old ? old.sb : u.name, eb: old ? old.eb : '' };
        if (!['v', 's', 'c', 'q', 'p', 'o'].includes(r.t) || !r.name) { denied++; continue; }
        // An inpatient leaves with a stamped pass number, or is recorded as a problem first.
        if (r.t === 'p' && r.end && !r.num && !r.bad) { denied++; continue; }
        if (r.end) { if (!old || !old.end) { r.end = time(r.end); r.eb = u.name; } } else { r.end = null; r.eb = ''; }
      } else if (c === 'm') {
        if (!can(u, old ? 'missing' : 'missingAdd')) { denied++; continue; }
        r = { look: '', risk: 0, end: null, ...clean('m', rec), ...mark, sb: old ? old.sb : u.name };
        if (!r.dept || !r.bed) { denied++; continue; }
        if (r.end) r.end = old && old.end || time(r.end);
      } else {
        const f = formsFor(u).find(f => f.k === (old ? old.f : rec.f));
        if (!f || old) { denied++; continue; }
        const v = rec.v && typeof rec.v === 'object' ? rec.v : {};
        r = { ...mark, f: f.k, by, v: Object.fromEntries(f.fields.map(x => [x.k, str(Object.hasOwn(v, x.k) ? v[x.k] : '', 1000)])) };
        if (f.fields.some(x => x.req && !r.v[x.k])) { denied++; continue; }
      }
      if (old) list[i] = r; else list.push(r);
      changed = true; audit(u.name, (old ? 'Updated ' : 'Added ') + word + ' ' + r.id);
      continue;
    }
    if (c === 'ck' || c === 'c') {
      if (u.role === 'gate') { denied++; continue; }
      if (rec === null) delete state.d[c][id];
      else if (c === 'ck' && typeof rec === 'boolean') state.d.ck[id] = rec;
      else if (c === 'c' && Array.isArray(rec) && rec.length === 2 && rec.every(isNum)) state.d.c[id] = rec;
      else continue;
      changed = true;
    } else if (c === 'd') {
      if (!can(u, 'downtime')) { denied++; continue; }
      if (id === 'on' && (rec === null || isNum(rec))) { state.d.on = rec; changed = true; audit(u.name, rec ? 'Marked the system as down' : 'Marked the system as back'); }
      else if (id === 'past' && Array.isArray(rec) && rec.every(p => Array.isArray(p) && p.length === 2 && p.every(isNum))) { state.d.past = rec.slice(-500); changed = true; }
    }
  }
  if (changed) {
    state.n = Math.max(state.n, ...state.t.map(x => x.id + 1));
    state.gn = Math.max(state.gn, ...state.g.concat(state.m).map(x => x.id + 1));
  }
  return { changed, denied };
}

// ---- Requests
const HEAD = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self'; frame-ancestors 'none'" };
const send = (res, status, body, more) => { res.writeHead(status, { ...HEAD, 'Content-Type': 'application/json', ...more }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
const goodHost = h => NETWORK ? /^[a-z0-9.\-]+:\d+$/i.test(h || '') : h === 'localhost:' + PORT || h === '127.0.0.1:' + PORT;
const no = (res, error, status = 400) => send(res, status, { error });

const API = {
  me(req, res, b, u) { send(res, 200, u ? { me: open(u) } : { setup: !users.length, here: local(req) }); },
  async setup(req, res, b) {
    if (users.length) return no(res, 'The Admin account already exists.', 403);
    if (!local(req)) return no(res, 'Create the Admin account on the main computer first.', 403);
    const user = str(b.user, 40).toLowerCase(), name = str(b.name, 60);
    if (!name || !/^[a-z0-9._-]{3,40}$/.test(user)) return no(res, 'Enter your name, and a username of 3 or more letters or numbers without spaces.');
    if (badPassword(b.password)) return no(res, 'Use a password of at least ' + MIN_PASSWORD + ' characters.');
    const u = { id: crypto.randomUUID(), user, name, job: str(b.job, 60) || 'Administrator', role: 'admin', active: true };
    await setPassword(u, b.password, false);
    if (users.length) return no(res, 'The Admin account already exists.', 403);
    users.push(u); write(USERS, users); audit(u.name, 'Created the Admin account');
    send(res, 200, { me: open(u) }, { 'Set-Cookie': newSession(u) });
  },
  async login(req, res, b) {
    const name = str(b.user, 40).toLowerCase(), k = name + '|' + req.socket.remoteAddress;
    if (tooMany(k)) return no(res, 'Too many tries. Wait one minute.', 429);
    const u = findUser(name), ok = await checkPassword(u, str(b.password, 200) === '' ? '' : String(b.password).slice(0, 200));
    if (!ok || !u.active) { failed(k); audit(name || '(blank)', 'Failed to sign in'); return no(res, 'The username or password is not correct.', 401); }
    audit(u.name, 'Signed in');
    send(res, 200, { me: open(u) }, { 'Set-Cookie': newSession(u) });
  },
  logout(req, res, b, u) {
    const t = tokenOf(req); if (t && sessions[sha(t)]) { delete sessions[sha(t)]; write(SESSIONS, sessions); }
    if (u) audit(u.name, 'Signed out');
    send(res, 200, {}, { 'Set-Cookie': 'ops=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
  },
  async password(req, res, b, u) {
    if (!u) return no(res, 'Sign in first.', 401);
    const k = u.id + '|password'; if (tooMany(k)) return no(res, 'Too many tries. Wait one minute.', 429);
    if (!await checkPassword(u, String(b.old || '').slice(0, 200))) { failed(k); return no(res, 'The current password is not correct.'); }
    if (badPassword(b.password)) return no(res, 'Use a password of at least ' + MIN_PASSWORD + ' characters.');
    if (b.password === b.old) return no(res, 'Choose a password that is different from the current one.');
    await setPassword(u, b.password, false); write(USERS, users); audit(u.name, 'Changed their password');
    send(res, 200, { me: open(u) }, { 'Set-Cookie': newSession(u) });
  },
  async users(req, res, b, u) {
    if (!u || u.role !== 'admin' || u.change) return no(res, 'Only an Admin can do that.', 403);
    if (b.do === 'add') {
      const user = str(b.user, 40).toLowerCase(), name = str(b.name, 60);
      if (!name || !/^[a-z0-9._-]{3,40}$/.test(user)) return no(res, 'Enter a name, and a username of 3 or more letters or numbers without spaces.');
      if (findUser(user)) return no(res, 'That username is already used.');
      if (!ROLES.includes(b.role)) return no(res, 'Choose what this person can use.');
      if (badPassword(b.password)) return no(res, 'Use a first password of at least ' + MIN_PASSWORD + ' characters.');
      const p = { id: crypto.randomUUID(), user, name, job: str(b.job, 60), role: b.role, active: true };
      await setPassword(p, b.password, true);
      if (findUser(user)) return no(res, 'That username is already used.');
      users.push(p); audit(u.name, 'Added ' + name + ' as ' + b.role);
    } else if (b.do === 'update' || b.do === 'reset') {
      const p = users.find(x => x.id === b.id); if (!p) return no(res, 'That person was not found.', 404);
      if (b.do === 'reset') {
        if (p.id === u.id) return no(res, 'Use Change password for your own account.');
        if (badPassword(b.password)) return no(res, 'Use a password of at least ' + MIN_PASSWORD + ' characters.');
        await setPassword(p, b.password, true); write(SESSIONS, sessions); audit(u.name, 'Reset the password of ' + p.name);
      } else {
        const role = ROLES.includes(b.role) ? b.role : p.role, active = typeof b.active === 'boolean' ? b.active : p.active;
        if (p.role === 'admin' && p.active && (role !== 'admin' || !active) && admins().length < 2) return no(res, 'There must be at least one Admin.');
        p.role = role; p.active = active; p.name = str(b.name, 60) || p.name; p.job = typeof b.job === 'string' ? str(b.job, 60) : p.job;
        audit(u.name, 'Changed ' + p.name + ': ' + role + (active ? '' : ', account off'));
      }
      version++;
    } else if (b.do !== 'list') return no(res, 'Unknown request.');
    if (b.do !== 'list') write(USERS, users);
    send(res, 200, { users: users.map(listed) });
  },
  activity(req, res, b, u) {
    if (!u || u.role !== 'admin' || u.change) return no(res, 'Only an Admin can see this.', 403);
    let text = '';
    if (fs.existsSync(AUDIT)) { const size = fs.statSync(AUDIT).size, from = Math.max(0, size - 200000), fd = fs.openSync(AUDIT, 'r'), buf = Buffer.alloc(size - from); fs.readSync(fd, buf, 0, buf.length, from); fs.closeSync(fd); text = buf.toString('utf8'); }
    const list = text.split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(x => x && x.at);
    send(res, 200, { list: list.slice(-300).reverse() });
  },
  sync(req, res, b, u) {
    if (!u) return no(res, 'Sign in first.', 401);
    if (u.change) return send(res, 403, { me: open(u) });
    if (!Array.isArray(b.ops) || b.ops.length > 5000 || !b.ops.every(o => o && typeof o === 'object')) return no(res, 'Bad request.');
    let denied = 0;
    if (b.ops.length) {
      const before = JSON.stringify(state);
      try { const r = applyOps(b.ops, u); denied = r.denied; if (r.changed) { store(); version++; } }
      catch (e) { state = JSON.parse(before); console.error('Could not save:', e.message); return no(res, 'Could not save.', 500); }
    }
    send(res, 200, b.v === version && !b.ops.length ? { v: version, me: open(u) } : { v: version, me: open(u), s: view(u), denied });
  }
};

const page = () => html().replace(/<link rel="stylesheet" href="https:\/\/fonts\.googleapis[^>]*>/, '<style>@font-face{font-family:Figtree;font-weight:300 900;src:url(/figtree.woff2) format("woff2")}</style><script>window.OPS_SERVER=true</script>');

const server = http.createServer((req, res) => {
  if (!goodHost(req.headers.host)) return no(res, 'Unknown address.', 403);
  if (req.method === 'GET' && req.url === '/') return send(res, 200, page(), { 'Content-Type': 'text/html; charset=utf-8' });
  if (req.method === 'GET' && req.url === '/figtree.woff2') return send(res, 200, fs.readFileSync(path.join(__dirname, 'fonts', 'figtree.woff2')), { 'Content-Type': 'font/woff2' });
  const what = req.method === 'POST' && req.url.startsWith('/api/') ? req.url.slice(5) : '';
  if (!Object.hasOwn(API, what)) return no(res, 'Not found.', 404);
  const origin = req.headers.origin;
  if ((origin && origin !== 'http://' + req.headers.host) || !String(req.headers['content-type']).startsWith('application/json')) return no(res, 'Not allowed.', 403);
  const parts = []; let size = 0; const limit = whoIs(req) ? 5e6 : 1e4;
  req.on('data', b => { size += b.length; if (size > limit) req.destroy(); else parts.push(b); });
  req.on('end', async () => {
    let body;
    try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { return no(res, 'Bad request.'); }
    if (!body || typeof body !== 'object') return no(res, 'Bad request.');
    try { await API[what](req, res, body, whoIs(req)); }
    catch (e) { console.error(e); if (!res.headersSent) no(res, 'Something went wrong.', 500); }
  });
});

// Forgotten Admin password: put an empty file called reset-admin.txt in the records folder and start again.
async function resetAdmin() {
  const ask = path.join(DIR, 'reset-admin.txt'); if (!fs.existsSync(ask)) return;
  const a = admins()[0] || users.find(u => u.role === 'admin');
  if (a) {
    const p = crypto.randomBytes(6).toString('hex');
    await setPassword(a, p, true); a.active = true; write(USERS, users); write(SESSIONS, sessions);
    fs.writeFileSync(path.join(DIR, 'new-admin-password.txt'), 'Username: ' + a.user + '\r\nTemporary password: ' + p + '\r\nDelete this file after you sign in.\r\n');
    audit('Main computer', 'Reset the password of ' + a.name);
  }
  fs.unlinkSync(ask);
}
return resetAdmin().then(() => new Promise((resolve, reject) => {
  server.on('error', e => reject(e.code === 'EADDRINUSE' ? new Error('The system is already running on this computer.') : e));
  server.listen(PORT, NETWORK ? '0.0.0.0' : '127.0.0.1', () => resolve({
    port: PORT, dir: DIR, close: () => { server.close(); server.closeAllConnections(); },
    addresses: () => NETWORK ? Object.values(os.networkInterfaces()).flat().filter(a => a.family === 'IPv4' && !a.internal).map(a => 'http://' + a.address + ':' + PORT) : []
  }));
}));
}

module.exports = { start, PORT };

if (require.main === module) {
  start({ network: process.argv.includes('--network'), dir: process.env.OPS_DATA || path.join(__dirname, 'data') }).then(s => {
    console.log('\nHospital Ops Desk is running. Keep this window open.\n\n  On this computer:   http://localhost:' + s.port);
    for (const a of s.addresses()) console.log('  On other computers: ' + a);
    console.log('\n  Records are kept in: ' + s.dir + '\n');
  }, e => { console.error('\n' + e.message + '\n'); process.exit(1); });
}
