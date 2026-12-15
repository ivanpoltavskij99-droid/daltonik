// «Дальтоник» — сервер: аккаунты, друзья, чат, комнаты, игровая логика.
// Без внешних зависимостей: только встроенные модули Node.js (>=20).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { genPuzzle, colorById } from './puzzle.js';
import * as bot from './bot.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
// Обычно страницы лежат в public/. Если все файлы загружены в корень репозитория — отдаём их оттуда (кроме серверных).
const FLAT = !fs.existsSync(path.join(__dirname, 'public', 'index.html'));
const PUBLIC_DIR = FLAT ? __dirname : path.join(__dirname, 'public');
const FLAT_ALLOWED = new Set(['/index.html', '/app.js', '/scenes.js', '/offline.js', '/story.js', '/storyui.js', '/style.css', '/manifest.webmanifest', '/puzzle.js', '/bot.js']);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const YANDEX_CLIENT_ID = process.env.YANDEX_CLIENT_ID || '';
const VK_CLIENT_ID = process.env.VK_CLIENT_ID || '';
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const scrypt = promisify(crypto.scrypt);

const BOT_ID = bot.BOT_ID;
const BOT2_ID = 'bot2';
const BOT2_NICK = 'Рекс';
const BOT2_USER = { id: BOT2_ID, nick: `${BOT2_NICK} (ИИ)`, stats: { games: 0, wins: 0 } };
const isBot = (id) => id === BOT_ID || id === BOT2_ID;
const BOT_USER = { id: BOT_ID, nick: `${bot.BOT_NICK} (ИИ)`, stats: { games: 0, wins: 0 } };
const SESSION_TTL = 30 * 24 * 3600 * 1000;
const MAX_FRAME = 64 * 1024;
const ROUND_TIMES = [180, 300, 480];

// ───────────────────────── База данных (JSON-файл) ─────────────────────────
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = path.join(DATA_DIR, 'db.json');
let db = { users: {}, sessions: {}, dms: {} };
try {
  db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) };
} catch { /* первый запуск */ }

const emailIndex = new Map();
const nickIndex = new Map();
const providerIndex = new Map();
const pidIndex = new Map();
function reindex() {
  emailIndex.clear(); nickIndex.clear(); providerIndex.clear(); pidIndex.clear();
  for (const u of Object.values(db.users)) {
    if (u.email) emailIndex.set(u.email, u.id);
    nickIndex.set(u.nick.toLowerCase(), u.id);
    if (u.pid) pidIndex.set(u.pid, u.id);
    for (const [prov, sub] of Object.entries(u.providers || {})) providerIndex.set(`${prov}:${sub}`, u.id);
  }
}
// Публичный ID: у аккаунта — 7 цифр (постоянный), у гостя — «G» + 6 цифр (временный: новый гость = новый ID)
function newPid(guest) {
  for (;;) {
    const digits = guest ? 6 : 7;
    const n = crypto.randomInt(10 ** (digits - 1), 10 ** digits);
    const pid = guest ? `G${n}` : String(n);
    if (!pidIndex.has(pid)) return pid;
  }
}
const normPid = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
for (const u of Object.values(db.users)) if (!u.pid) { u.pid = newPid(!!u.guest); pidIndex.set(u.pid, u.id); }
reindex();
const now0 = Date.now();
for (const [k, s] of Object.entries(db.sessions)) if (s.exp < now0) delete db.sessions[k];

// Гости без действующих сессий удаляются (вместе со ссылками на них у друзей)
{
  const live = new Set(Object.values(db.sessions).map((x) => x.uid));
  const dead = Object.values(db.users).filter((u) => u.guest && !live.has(u.id)).map((u) => u.id);
  for (const id of dead) delete db.users[id];
  if (dead.length) {
    for (const u of Object.values(db.users)) for (const k of ['friends', 'incoming', 'outgoing']) u[k] = u[k].filter((x) => !dead.includes(x));
    reindex();
  }
}

let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(saveNow, 300);
}
function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DB_FILE);
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { saveNow(); process.exit(0); });

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const publicUser = (u) => ({ id: u.id, nick: u.nick, pid: u.pid });
const meOf = (u) => ({ id: u.id, pid: u.pid, nick: u.nick, guest: !!u.guest, email: u.email || null, stats: u.stats, providers: Object.keys(u.providers || {}) });

const NICK_RE = /^[\p{L}\p{N}_-]{3,16}$/u;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

function uniqueNick(base) {
  let b = String(base || 'sapper').replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 12);
  if (b.length < 3) b = (b + 'sapper').slice(0, 8);
  let n = b;
  let i = 0;
  while (nickIndex.has(n.toLowerCase())) { i++; n = `${b}${Math.floor(Math.random() * 9000 + 1000)}`.slice(0, 16); if (i > 50) n = `${b}${Date.now() % 100000}`; }
  return n;
}

function createUser({ email, nick, pass, emailVerified, provider, subject, guest }) {
  const id = crypto.randomBytes(6).toString('hex');
  const u = {
    id, pid: newPid(!!guest), nick, guest: !!guest, email: email || null, emailVerified: !!emailVerified, pass: pass || null,
    providers: provider ? { [provider]: subject } : {},
    friends: [], incoming: [], outgoing: [],
    stats: { games: 0, wins: 0 }, created: Date.now(),
  };
  db.users[id] = u;
  reindex();
  save();
  return u;
}

function newSession(uid) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.sessions[sha(token)] = { uid, exp: Date.now() + SESSION_TTL };
  save();
  return token;
}
function userFromToken(token) {
  if (typeof token !== 'string' || token.length > 100) return null;
  const s = db.sessions[sha(token)];
  if (!s || s.exp < Date.now()) return null;
  return db.users[s.uid] || null;
}

// ───────────────────────── HTTP ─────────────────────────
const hits = new Map();
function limited(key, max, windowMs) {
  const t = Date.now();
  const arr = (hits.get(key) || []).filter((x) => t - x < windowMs);
  arr.push(t);
  hits.set(key, arr);
  return arr.length > max;
}
setInterval(() => { const t = Date.now(); for (const [k, v] of hits) if (!v.some((x) => t - x < 120000)) hits.delete(k); }, 60000).unref();

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.webp': 'image/webp',
};

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 64 * 1024) throw Object.assign(new Error('too big'), { code: 413 });
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw Object.assign(new Error('bad json'), { code: 400 }); }
}
const clientIp = (req) => (TRUST_PROXY && req.headers['x-forwarded-for']
  ? String(req.headers['x-forwarded-for']).split(',')[0].trim() : req.socket.remoteAddress);

async function hashPassword(password, saltHex) {
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return { salt: salt.toString('hex'), hash: key.toString('hex') };
}

const bearer = (req) => (req.headers.authorization || '').replace(/^Bearer /, '');
function oauthLogin({ provider, subject, email, emailVerified, displayName, guest }) {
  let uid = providerIndex.get(`${provider}:${subject}`);
  let u = uid ? db.users[uid] : null;
  // Гость нажал «войти через …» впервые: превращаем его в постоянный аккаунт — прогресс и друзья сохраняются.
  if (!u && guest && guest.guest) {
    guest.providers = { ...(guest.providers || {}), [provider]: subject };
    guest.guest = false;
    if (email && emailVerified && !emailIndex.has(email)) { guest.email = email; guest.emailVerified = true; }
    pidIndex.delete(guest.pid); guest.pid = newPid(false);
    reindex(); save();
    pushFriendsToFriends(guest);
    return guest;
  }
  if (!u && email && emailVerified) {
    const byMail = emailIndex.get(email);
    if (byMail) {
      u = db.users[byMail];
      u.providers = { ...(u.providers || {}), [provider]: subject };
      // Если почту раньше «регистрировали» без подтверждения — пароль мог поставить не владелец ящика.
      if (!u.emailVerified) { u.pass = null; u.emailVerified = true; }
      reindex();
      save();
    }
  }
  if (!u) {
    const base = displayName || (email ? email.split('@')[0] : 'sapper');
    u = createUser({ email: emailVerified ? email : null, nick: uniqueNick(base), emailVerified, provider, subject });
  }
  return u;
}

async function handleApi(req, res, url) {
  const route = `${req.method} ${url.pathname}`;
  const ip = clientIp(req);

  if (route === 'GET /api/config') {
    return json(res, 200, { google: GOOGLE_CLIENT_ID || null, yandex: YANDEX_CLIENT_ID || null, vk: VK_CLIENT_ID || null });
  }

  if (route === 'POST /api/register') {
    if (limited(`reg:${ip}`, 10, 60 * 60 * 1000)) return json(res, 429, { error: 'Слишком много попыток. Попробуйте позже.' });
    const b = await readJson(req);
    const email = String(b.email || '').trim().toLowerCase();
    const nick = String(b.nick || '').trim();
    const password = String(b.password || '');
    if (!EMAIL_RE.test(email)) return json(res, 400, { error: 'Введите корректную почту.' });
    if (!NICK_RE.test(nick)) return json(res, 400, { error: 'Ник: 3–16 символов — буквы, цифры, _ и -.' });
    if (password.length < 6 || password.length > 100) return json(res, 400, { error: 'Пароль: от 6 до 100 символов.' });
    if (emailIndex.has(email)) return json(res, 409, { error: 'Эта почта уже зарегистрирована.' });
    if (nickIndex.has(nick.toLowerCase())) return json(res, 409, { error: 'Этот ник занят.' });
    const pass = await hashPassword(password);
    const u = createUser({ email, nick, pass, emailVerified: false });
    return json(res, 200, { token: newSession(u.id), me: meOf(u) });
  }

  if (route === 'POST /api/login') {
    if (limited(`login:${ip}`, 20, 10 * 60 * 1000)) return json(res, 429, { error: 'Слишком много попыток. Подождите несколько минут.' });
    const b = await readJson(req);
    const email = String(b.email || '').trim().toLowerCase();
    const password = String(b.password || '');
    const u = db.users[emailIndex.get(email)];
    if (!u || !u.pass) {
      await hashPassword(password || 'x', '00'.repeat(16)); // выравниваем время ответа
      return json(res, 401, { error: u ? 'Этот аккаунт создан через Google/Яндекс — войдите этим способом.' : 'Неверная почта или пароль.' });
    }
    const { hash } = await hashPassword(password, u.pass.salt);
    const ok = crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(u.pass.hash, 'hex'));
    if (!ok) return json(res, 401, { error: 'Неверная почта или пароль.' });
    return json(res, 200, { token: newSession(u.id), me: meOf(u) });
  }

  if (route === 'POST /api/auth/google') {
    if (!GOOGLE_CLIENT_ID) return json(res, 501, { error: 'Вход через Google не настроен на сервере.' });
    if (limited(`oauth:${ip}`, 30, 10 * 60 * 1000)) return json(res, 429, { error: 'Слишком много попыток.' });
    const b = await readJson(req);
    const credential = String(b.credential || '');
    const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
    if (!r.ok) return json(res, 401, { error: 'Google отклонил токен.' });
    const info = await r.json();
    if (info.aud !== GOOGLE_CLIENT_ID || Number(info.exp) * 1000 < Date.now()) return json(res, 401, { error: 'Токен Google не подходит этому приложению.' });
    const u = oauthLogin({
      provider: 'google', subject: String(info.sub), email: String(info.email || '').toLowerCase(),
      emailVerified: info.email_verified === true || info.email_verified === 'true', displayName: info.given_name || info.name,
      guest: userFromToken(bearer(req)),
    });
    return json(res, 200, { token: newSession(u.id), me: meOf(u) });
  }

  if (route === 'POST /api/auth/yandex') {
    if (!YANDEX_CLIENT_ID) return json(res, 501, { error: 'Вход через Яндекс не настроен на сервере.' });
    if (limited(`oauth:${ip}`, 30, 10 * 60 * 1000)) return json(res, 429, { error: 'Слишком много попыток.' });
    const b = await readJson(req);
    const access = String(b.access_token || '');
    const r = await fetch('https://login.yandex.ru/info?format=json', { headers: { Authorization: `OAuth ${access}` } });
    if (!r.ok) return json(res, 401, { error: 'Яндекс отклонил токен.' });
    const info = await r.json();
    if (info.client_id && info.client_id !== YANDEX_CLIENT_ID) return json(res, 401, { error: 'Токен Яндекса выдан другому приложению.' });
    const u = oauthLogin({
      provider: 'yandex', subject: String(info.id), email: String(info.default_email || '').toLowerCase(),
      emailVerified: !!info.default_email, displayName: info.first_name || info.display_name || info.login,
      guest: userFromToken(bearer(req)),
    });
    return json(res, 200, { token: newSession(u.id), me: meOf(u) });
  }

  if (route === 'POST /api/auth/vk') {
    if (!VK_CLIENT_ID) return json(res, 501, { error: 'Вход через VK не настроен на сервере.' });
    if (limited(`oauth:${ip}`, 30, 10 * 60 * 1000)) return json(res, 429, { error: 'Слишком много попыток.' });
    const b = await readJson(req);
    const form = (o) => new URLSearchParams(o).toString();
    const tr = await fetch('https://id.vk.com/oauth2/auth', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form({ grant_type: 'authorization_code', code: String(b.code || ''), code_verifier: String(b.code_verifier || ''),
        client_id: VK_CLIENT_ID, device_id: String(b.device_id || ''), redirect_uri: String(b.redirect_uri || ''), state: String(b.state || '') }),
    });
    const tj = await tr.json().catch(() => ({}));
    if (!tr.ok || !tj.access_token) return json(res, 401, { error: 'VK отклонил вход.' });
    const ur = await fetch('https://id.vk.com/oauth2/user_info', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form({ client_id: VK_CLIENT_ID, access_token: tj.access_token }),
    });
    const uj = await ur.json().catch(() => ({}));
    const info = uj.user;
    if (!ur.ok || !info || !info.user_id) return json(res, 401, { error: 'VK не отдал данные профиля.' });
    const u = oauthLogin({
      provider: 'vk', subject: String(info.user_id), email: String(info.email || '').toLowerCase(),
      emailVerified: !!info.email, displayName: info.first_name || 'vk',
      guest: userFromToken(bearer(req)),
    });
    return json(res, 200, { token: newSession(u.id), me: meOf(u) });
  }

  if (route === 'POST /api/guest') {
    if (limited(`guest:${ip}`, 15, 60 * 60 * 1000)) return json(res, 429, { error: 'Слишком много гостей с вашего адреса. Попробуйте позже.' });
    const u = createUser({ nick: uniqueNick('Гость'), guest: true });
    return json(res, 200, { token: newSession(u.id), me: meOf(u) });
  }

  if (route === 'POST /api/upgrade') {
    const u = userFromToken((req.headers.authorization || '').replace(/^Bearer /, ''));
    if (!u) return json(res, 401, { error: 'Нужно войти.' });
    if (!u.guest) return json(res, 400, { error: 'У вас уже обычный аккаунт.' });
    const b = await readJson(req);
    const email = String(b.email || '').trim().toLowerCase();
    const password = String(b.password || '');
    if (!EMAIL_RE.test(email)) return json(res, 400, { error: 'Введите корректную почту.' });
    if (password.length < 6 || password.length > 100) return json(res, 400, { error: 'Пароль: от 6 до 100 символов.' });
    if (emailIndex.has(email)) return json(res, 409, { error: 'Эта почта уже зарегистрирована.' });
    u.email = email; u.pass = await hashPassword(password); u.emailVerified = false; u.guest = false;
    pidIndex.delete(u.pid); u.pid = newPid(false); // у аккаунта ID постоянный
    reindex(); save();
    pushFriendsToFriends(u);
    return json(res, 200, { me: meOf(u) });
  }

  if (route === 'POST /api/logout') {
    const tok = (req.headers.authorization || '').replace(/^Bearer /, '');
    delete db.sessions[sha(tok)];
    save();
    return json(res, 200, { ok: true });
  }

  if (route === 'POST /api/nick') {
    const u = userFromToken((req.headers.authorization || '').replace(/^Bearer /, ''));
    if (!u) return json(res, 401, { error: 'Нужно войти.' });
    const b = await readJson(req);
    const nick = String(b.nick || '').trim();
    if (!NICK_RE.test(nick)) return json(res, 400, { error: 'Ник: 3–16 символов — буквы, цифры, _ и -.' });
    const holder = nickIndex.get(nick.toLowerCase());
    if (holder && holder !== u.id) return json(res, 409, { error: 'Этот ник занят.' });
    u.nick = nick;
    reindex();
    save();
    pushFriendsToFriends(u);
    return json(res, 200, { me: meOf(u) });
  }

  return json(res, 404, { error: 'Не найдено' });
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  // общие модули (загадки и бот) нужны и браузеру для офлайн-режима
  const shared = rel === '/puzzle.js' || rel === '/bot.js';
  if (FLAT && !FLAT_ALLOWED.has(rel)) { res.writeHead(404); return res.end('Not found'); }
  const full = shared ? path.join(__dirname, rel) : path.normalize(path.join(PUBLIC_DIR, rel));
  if (!shared && !full.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  // CORS: клиент из APK/файла живёт на другом «домене». Куки не используем — токен в заголовке.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    return serveStatic(req, res, url);
  } catch (e) {
    if (e.code === 413 || e.code === 400) return json(res, e.code, { error: 'Некорректный запрос' });
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: 'Ошибка сервера' });
  }
});

// ───────────────────────── WebSocket (RFC 6455, вручную) ─────────────────────────
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const conns = new Map(); // userId -> Conn

class Conn {
  constructor(socket) {
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.frag = [];
    this.fragOp = 0;
    this.fragLen = 0;
    this.user = null;
    this.alive = true;
    this.closed = false;
    this.tokens = 80;
    this.lastRefill = Date.now();
    socket.on('data', (d) => this.onData(d));
    socket.on('close', () => this.onClose());
    socket.on('error', () => {});
    this.authTimer = setTimeout(() => { if (!this.user) this.close(1008); }, 15000);
  }

  onData(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    while (!this.closed) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0;
      const op = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) {
        if (b.length < 10) return;
        const big = b.readBigUInt64BE(2);
        if (big > BigInt(MAX_FRAME)) return this.close(1009);
        len = Number(big); off = 10;
      }
      if (!masked) return this.close(1002);
      if (len > MAX_FRAME) return this.close(1009);
      if (b.length < off + 4 + len) return;
      const mask = b.subarray(off, off + 4);
      const payload = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) payload[i] = b[off + 4 + i] ^ mask[i & 3];
      this.buf = b.subarray(off + 4 + len);
      this.onFrame(fin, op, payload);
    }
  }

  onFrame(fin, op, p) {
    this.alive = true;
    if (op >= 8) {
      if (!fin || p.length > 125) return this.close(1002);
      if (op === 8) return this.close(1000);
      if (op === 9) return this.sendRaw(10, p);
      return undefined;
    }
    if (op === 0) {
      if (!this.fragOp) return this.close(1002);
      this.frag.push(p); this.fragLen += p.length;
    } else if (op === 1 || op === 2) {
      if (this.fragOp) return this.close(1002);
      this.fragOp = op; this.frag = [p]; this.fragLen = p.length;
    } else return this.close(1002);
    if (this.fragLen > MAX_FRAME) return this.close(1009);
    if (!fin) return undefined;
    const kind = this.fragOp;
    const data = Buffer.concat(this.frag);
    this.frag = []; this.fragOp = 0; this.fragLen = 0;
    if (kind !== 1) return undefined;
    let msg;
    try { msg = JSON.parse(data.toString('utf8')); } catch { return undefined; }
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return undefined;
    try { this.onMessage(msg); } catch (e) { console.error('ws handler error', e); }
    return undefined;
  }

  sendRaw(op, payload) {
    if (this.closed || this.socket.destroyed) return;
    const len = payload.length;
    let h;
    if (len < 126) h = Buffer.from([0x80 | op, len]);
    else if (len < 65536) { h = Buffer.alloc(4); h[0] = 0x80 | op; h[1] = 126; h.writeUInt16BE(len, 2); }
    else { h = Buffer.alloc(10); h[0] = 0x80 | op; h[1] = 127; h.writeBigUInt64BE(BigInt(len), 2); }
    this.socket.write(Buffer.concat([h, payload]));
  }

  send(obj) { this.sendRaw(1, Buffer.from(JSON.stringify(obj))); }

  close(code = 1000) {
    if (this.closed) return;
    try { const b = Buffer.alloc(2); b.writeUInt16BE(code); this.sendRaw(8, b); } catch { /* ignore */ }
    this.socket.end();
    setTimeout(() => this.socket.destroy(), 1000).unref();
    this.onClose();
  }

  onClose() {
    if (this.closed && this.gone) return;
    this.closed = true;
    this.gone = true;
    clearTimeout(this.authTimer);
    if (this.user && conns.get(this.user.id) === this) {
      conns.delete(this.user.id);
      onUserOffline(this.user);
    }
  }

  allow() {
    const t = Date.now();
    this.tokens = Math.min(80, this.tokens + ((t - this.lastRefill) / 1000) * 25);
    this.lastRefill = t;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }

  onMessage(msg) {
    if (!this.allow()) return;
    if (!this.user) {
      if (msg.t !== 'auth') return;
      const u = userFromToken(msg.token);
      if (!u) { this.send({ t: 'auth.fail' }); this.close(1008); return; }
      clearTimeout(this.authTimer);
      this.user = u;
      const old = conns.get(u.id);
      conns.set(u.id, this);
      if (old && old !== this) { old.send({ t: 'kicked' }); old.close(1000); }
      onUserOnline(u);
      return;
    }
    const h = H[msg.t];
    if (h) h(this, this.user, msg);
  }
}

server.on('upgrade', (req, socket) => {
  const url = new URL(req.url, 'http://localhost');
  const key = req.headers['sec-websocket-key'];
  if (url.pathname !== '/ws' || String(req.headers.upgrade).toLowerCase() !== 'websocket' || !key) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);
  new Conn(socket);
});

setInterval(() => {
  for (const c of conns.values()) {
    if (!c.alive) { c.close(1001); continue; }
    c.alive = false;
    c.sendRaw(9, Buffer.alloc(0));
  }
}, 25000).unref();

const sendTo = (uid, obj) => { const c = conns.get(uid); if (c) c.send(obj); };
const toast = (uid, msg) => sendTo(uid, { t: 'error', msg });

// ───────────────────────── Друзья ─────────────────────────
function friendsSnapshot(u) {
  const row = (id) => {
    const x = db.users[id]; if (!x) return null;
    const rm = rooms.get(userRoom.get(id));
    return { id, pid: x.pid, nick: x.nick, guest: !!x.guest, online: conns.has(id), inRoom: !!rm, playing: rm?.phase === 'playing' };
  };
  return {
    friends: u.friends.map(row).filter(Boolean).sort((a, b) => Number(b.online) - Number(a.online) || a.nick.localeCompare(b.nick)),
    incoming: u.incoming.map(row).filter(Boolean),
    outgoing: u.outgoing.map(row).filter(Boolean),
  };
}
const pushFriends = (uid) => { const u = db.users[uid]; if (u && conns.has(uid)) sendTo(uid, { t: 'friends', ...friendsSnapshot(u) }); };
function pushFriendsToFriends(u) {
  for (const fid of [...u.friends, ...u.incoming, ...u.outgoing]) pushFriends(fid);
}
const without = (arr, id) => arr.filter((x) => x !== id);
const relation = (a, b) => (a.friends.includes(b.id) ? 'friend' : a.outgoing.includes(b.id) ? 'outgoing' : a.incoming.includes(b.id) ? 'incoming' : 'none');

function makeFriends(a, b) {
  a.incoming = without(a.incoming, b.id); a.outgoing = without(a.outgoing, b.id);
  b.incoming = without(b.incoming, a.id); b.outgoing = without(b.outgoing, a.id);
  if (!a.friends.includes(b.id)) a.friends.push(b.id);
  if (!b.friends.includes(a.id)) b.friends.push(a.id);
}

// ───────────────────────── Комнаты и игра ─────────────────────────
const U = (id) => (id === BOT_ID ? BOT_USER : id === BOT2_ID ? BOT2_USER : db.users[id]);
const isOnline = (id) => isBot(id) || conns.has(id);
const humanOf = (room) => room.players.find((x) => !isBot(x));
const rooms = new Map();
const userRoom = new Map();
const offlineTimers = new Map();
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function newCode() {
  for (;;) {
    let c = '';
    for (let i = 0; i < 5; i++) c += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    if (!rooms.has(c)) return c;
  }
}

function roomSnapshot(room) {
  return {
    code: room.code, host: room.host, hostPid: U(room.host)?.pid, name: room.name, public: !!room.public, mode: room.mode, phase: room.phase, round: room.round, bot: !!room.bot, fill: !!room.fill,
    settings: room.settings, stats: room.stats,
    players: room.players.map((id) => ({ id, nick: U(id).nick, online: isOnline(id), bot: isBot(id), cos: U(id).cos || null })),
    serverNow: Date.now(),
  };
}
const broadcastRoom = (room) => { for (const id of room.players) sendTo(id, { t: 'room', room: roomSnapshot(room) }); };
const partnerOf = (room, uid) => room.players.find((x) => x !== uid) || null;

function rolePayload(room, uid) {
  const g = room.game;
  const p = g.puz;
  const base = {
    t: 'game.start', round: room.round, endsAt: g.endsAt, now: Date.now(),
    partner: U(partnerOf(room, uid))?.nick || '?', partnerId: partnerOf(room, uid), partnerCos: U(partnerOf(room, uid))?.cos || null, mode: room.mode,
  };
  if (room.mode === 3) {
    base.team = room.players.map((id) => ({ id, nick: U(id).nick, cos: U(id).cos || null, role: id === g.defuserId ? 'defuser' : id === g.deafId ? 'intel' : 'mute' }));
    base.me = uid;
    base.gesture = g.gesture ?? -1;
    if (uid === g.muteId) return { ...base, role: 'mute' };
  }
  if (uid === g.defuserId) {
    // Сапёру НЕ отправляем ни цветов, ни загадок — только серые оттенки и бирки.
    return { ...base, role: 'defuser', wires: p.col.map((_, i) => ({ pos: i, symbol: p.sym[i], shade: p.shades[i] })) };
  }
  return {
    ...base, role: 'intel',
    intel: {
      colors: p.colors.map((c) => ({ name: c.name, hex: c.hex })),
      target: { name: colorById(p.target).name, hex: colorById(p.target).hex },
      riddles: p.clues.map((c) => c.text),
    },
  };
}

const defaultRoomName = (u) => `Комната ${u.nick}`.slice(0, 24);
function createRoom(host, { name, isPublic = false, mode = 2 } = {}) {
  const room = {
    code: newCode(), host: host.id, players: [host.id], phase: 'lobby', round: 0,
    name: name || defaultRoomName(host), public: !!isPublic, mode: mode === 3 ? 3 : 2, created: Date.now(),
    settings: { time: 300 }, stats: { defused: 0, exploded: 0 }, chat: [], game: null, lastDefuser: null,
  };
  rooms.set(room.code, room);
  userRoom.set(host.id, room.code);
  return room;
}

function leaveRoom(uid, { silent = false } = {}) {
  const code = userRoom.get(uid);
  const room = code && rooms.get(code);
  userRoom.delete(uid);
  clearTimeout(offlineTimers.get(uid));
  offlineTimers.delete(uid);
  if (!room) return;
  room.players = without(room.players, uid);
  if (room.fill) { botCleanup(room); room.players = without(room.players, BOT_ID); room.fill = false; room.bot = false; }
  if (room.game && !room.game.done) { clearTimeout(room.game.timer); }
  room.game = null;
  room.phase = 'lobby';
  if (!room.players.some((id) => !isBot(id))) { botCleanup(room); rooms.delete(room.code); }
  else {
    if (room.host === uid) room.host = room.players[0];
    const left = db.users[uid]?.nick || '?';
    for (const id of room.players) sendTo(id, { t: 'room.partner_left', nick: left });
    broadcastRoom(room);
  }
  if (!silent) sendTo(uid, { t: 'room.gone' });
  pushFriends(uid);
  const u = db.users[uid];
  if (u) for (const f of u.friends) pushFriends(f);
}

function startRound(room) {
  if (room.players.length !== room.mode) return false;
  if (!room.players.every(isOnline)) return false;
  room.round += 1;
  const puz = genPuzzle();
  const dur = room.settings.time * 1000;
  let g;
  if (room.mode === 3) {
    // Роли вращаются каждый раунд: глухой → немой → дальтоник.
    const off = room.round === 1 ? crypto.randomInt(3) : room.roleOff + 1;
    room.roleOff = off;
    const P = room.players;
    const deafId = P[off % 3], muteId = P[(off + 1) % 3], defuserId = P[(off + 2) % 3];
    g = { puz, defuserId, intelId: deafId, deafId, muteId, gesture: -1 };
  } else {
    let defuserId;
    if (!room.lastDefuser || !room.players.includes(room.lastDefuser)) defuserId = room.players[crypto.randomInt(2)];
    else defuserId = partnerOf(room, room.lastDefuser);
    room.lastDefuser = defuserId;
    g = { puz, defuserId, intelId: partnerOf(room, defuserId) };
  }
  room.phase = 'playing';
  room.game = { ...g, endsAt: Date.now() + dur, done: false, timer: setTimeout(() => finishGame(room, 'timeout', null), dur) };
  broadcastRoom(room);
  for (const id of room.players) sendTo(id, rolePayload(room, id));
  if (room.bot) botOnRoundStart(room);
  return true;
}

function finishGame(room, outcome, cutIndex) {
  const g = room.game;
  if (!g || g.done) return;
  g.done = true;
  clearTimeout(g.timer);
  clearTimeout(room.botPending?.timer);
  room.botPending = null;
  room.phase = 'result';
  if (outcome === 'defused') room.stats.defused += 1; else room.stats.exploded += 1;
  const reveal = {
    wires: g.puz.col.map((c, i) => ({ pos: i, color: { name: colorById(c).name, hex: colorById(c).hex }, symbol: g.puz.sym[i] })),
    targetPos: g.puz.targetPos,
    target: colorById(g.puz.target).name,
  };
  for (const id of room.players) {
    if (isBot(id)) continue;
    const u = db.users[id];
    u.stats.games += 1;
    if (outcome === 'defused') u.stats.wins += 1;
    sendTo(id, { t: 'game.result', outcome, cutIndex, reveal, stats: room.stats, me: meOf(u) });
  }
  save();
  broadcastRoom(room);
  if (room.bot) botOnResult(room, outcome);
}

function onUserOnline(u) {
  sendTo(u.id, { t: 'hello', me: meOf(u), ...friendsSnapshot(u), serverNow: Date.now(), story: u.story || null });
  const code = userRoom.get(u.id);
  const room = code && rooms.get(code);
  clearTimeout(offlineTimers.get(u.id));
  offlineTimers.delete(u.id);
  if (room) {
    sendTo(u.id, { t: 'room', room: roomSnapshot(room) });
    sendTo(u.id, { t: 'chat.history', list: chatFor(room, u.id) });
    if (room.phase === 'playing' && room.game && !room.game.done) sendTo(u.id, rolePayload(room, u.id));
    broadcastRoom(room);
  }
  for (const f of u.friends) pushFriends(f);
}

function onUserOffline(u) {
  for (const f of u.friends) pushFriends(f);
  const code = userRoom.get(u.id);
  const room = code && rooms.get(code);
  if (room) {
    broadcastRoom(room);
    offlineTimers.set(u.id, setTimeout(() => { if (!conns.has(u.id)) leaveRoom(u.id, { silent: true }); }, 120000));
  }
}

// ───────────────────────── Бот «Лиса» ─────────────────────────
function botCleanup(room) {
  clearTimeout(room.botPending?.timer);
  room.botPending = null;
  room.botDead = true;
}

/** Ответы бота идут строго по очереди, с «печатает…» и паузой, зависящей от длины. */
function botSay(room, text, minDelay = 500, who = BOT_ID) {
  const hids = room.players.filter((id) => !isBot(id));
  if (!hids.length) return;
  room.botQueue = (room.botQueue || Promise.resolve()).then(async () => {
    if (room.botDead) return;
    const deaf = (id) => room.mode === 3 && room.phase === 'playing' && room.game && !room.game.done && (room.game.deafId === id || room.game.defuserId === id);
    for (const id of hids) if (!deaf(id)) sendTo(id, { t: 'typing', on: true });
    await new Promise((r) => setTimeout(r, Math.min(2600, minDelay + text.length * 16)));
    if (room.botDead) return;
    const msg = { from: who, nick: who === BOT2_ID ? BOT2_NICK : bot.BOT_NICK, text, ts: Date.now(), bot: true };
    room.chat.push(msg);
    if (room.chat.length > 100) room.chat.shift();
    for (const id of hids) { sendTo(id, { t: 'typing', on: false }); if (!deaf(id)) sendTo(id, { t: 'chat', msg }); } // глухой человек сообщения ботов не читает
  });
}

function botOnRoundStart(room) {
  if (room.mode === 3) { bot3OnRoundStart(room); return; }
  const g = room.game;
  const p = g.puz;
  room.botLayout = null;
  clearTimeout(room.botPending?.timer);
  room.botPending = null;
  if (g.defuserId === BOT_ID) {
    botSay(room, `Я у бомбы. Бирки слева направо: ${bot.describeWires(p)}. Цвета не различаю — дальтоник. Что на бумажке? Скажи, какой по счёту резать.`);
  } else {
    botSay(room, `Я на связи, бумажка у меня: резать нужно ${colorById(p.target).name} провод. Что висит на проводах слева направо? Назови бирки: круг, квадрат, треугольник.`);
  }
}

function botOnResult(room, outcome) {
  if (room.mode === 3) { clearTimeout(room.botPending?.timer); room.botPending = null; }
  botSay(room, outcome === 'defused' ? 'Есть! Бомба обезврежена. Следующий раунд? Роли поменяются.' : outcome === 'timeout' ? 'Время вышло… Ничего, в следующий раз быстрее.' : 'Бум… Разберёмся, что пошло не так, и ещё раз.');
}

// ── Режим «трое с ботами»: человек + Лиса + Рекс. Боты занимают две оставшиеся роли. ──
const nameOfBot = (id) => (id === BOT2_ID ? BOT2_NICK : bot.BOT_NICK);
function bot3Show(room, pos) {
  const g = room.game; if (!g || g.done) return;
  g.gesture = pos;
  sendTo(humanOf(room), { t: 'gesture', pos });
}
function bot3Cutter(room, idx) {
  clearTimeout(room.botPending?.timer);
  const g = room.game;
  const timer = setTimeout(() => { room.botPending = null; if (room.game === g && !g.done) finishGame(room, idx === g.puz.targetPos ? 'defused' : 'exploded', idx); }, 3000);
  room.botPending = { idx, timer };
}
function fillOnRoundStart(room) {
  const g = room.game, p = g.puz, col = colorById(p.target).name;
  room.botLayout = null; clearTimeout(room.botPending?.timer); room.botPending = null;
  if (g.deafId === BOT_ID) botSay(room, `Я глухая, но записка у меня: резать нужно ${col} провод. Загадки: ${p.clues.map((c, i) => `${i + 1}) ${c.text}`).join(' ')}`, 600, BOT_ID);
  else if (g.defuserId === BOT_ID) botSay(room, `Я дальтоник и вижу бомбу. Бирки слева направо: ${bot.describeWires(p)}. Покажите пальцами, какой резать.`, 600, BOT_ID);
  else botSay(room, 'Я немая — покажу пальцами. Дальтоник, назови бирки слева направо, а глухой пусть расскажет записку.', 600, BOT_ID);
}
function fillOnChat(room, msg) {
  const g = room.game; if (room.phase !== 'playing' || !g || g.done) return;
  if (g.muteId === BOT_ID && msg.from === g.defuserId) {
    const lay = bot.parseLayout(msg.text);
    if (lay && !lay.partial && !lay.ambiguous) {
      room.botLayout = lay.layout;
      const sol = bot.solveFromLayout(g.puz, lay.layout);
      if (sol.pos !== undefined) {
        setTimeout(() => { if (room.game === g && !g.done) { g.gesture = sol.pos; for (const id of room.players) if (!isBot(id)) sendTo(id, { t: 'gesture', pos: sol.pos }); } }, 1500);
        botSay(room, `Показываю пальцами: провод №${sol.pos + 1}. Режь!`, 300, BOT_ID);
      } else botSay(room, 'Не сходится с загадками — проверь бирки слева направо.', 400, BOT_ID);
    } else botSay(room, 'Не разобрала бирки. Скажи: слева направо — круг, квадрат, треугольник.', 400, BOT_ID);
  }
}
function bot3OnRoundStart(room) {
  if (room.fill) { fillOnRoundStart(room); return; }
  const g = room.game, p = g.puz, hid = humanOf(room);
  room.botLayout = null; room.botHeard = false;
  clearTimeout(room.botPending?.timer); room.botPending = null;
  const col = colorById(p.target).name;
  if (hid === g.defuserId) { // человек — дальтоник; глухой бот читает записку, немой бот ждёт бирки
    botSay(room, `Я глухой, но записка у меня: резать нужно ${col} провод. Загадки: ${p.clues.map((c, i) => `${i + 1}) ${c.text}`).join(' ')} Назови бирки слева направо — немой Рекс покажет провод.`, 600, g.deafId);
  } else if (hid === g.deafId) { // человек — глухой: боты молчат для него; ждём, когда он расскажет записку
    botSay(room, 'Дальтоник называет бирки, немой ждёт твой рассказ. (Ты глухой — это сообщение ты не увидишь.)', 400, g.defuserId);
  } else { // человек — немой: читает, решает, показывает пальцами
    botSay(room, `Я глухая, записка у меня: резать нужно ${col} провод. Загадки: ${p.clues.map((c, i) => `${i + 1}) ${c.text}`).join(' ')}`, 600, g.deafId);
    botSay(room, `Я дальтоник и вижу бомбу. Бирки слева направо: ${bot.describeWires(p)}. Покажи пальцами, какой резать.`, 600, g.defuserId);
  }
}
function bot3OnChat(room, msg) {
  if (room.fill) { fillOnChat(room, msg); return; }
  const g = room.game, hid = humanOf(room);
  if (room.phase !== 'playing' || !g || g.done) { if (room.phase === 'lobby') botSay(room, 'Нажми «Начать» — и операция пойдёт!'); return; }
  const p = g.puz;
  if (hid === g.defuserId) {
    const lay = bot.parseLayout(msg.text);
    if (lay && !lay.partial && !lay.ambiguous) {
      room.botLayout = lay.layout;
      const sol = bot.solveFromLayout(p, lay.layout);
      if (sol.pos !== undefined) {
        setTimeout(() => { if (room.game === g && !g.done) bot3Show(room, sol.pos); }, 1500);
        botSay(room, `Рекс слышит и показывает пальцами: провод №${sol.pos + 1}. Режь!`, 300, g.muteId);
      } else botSay(room, 'Не сходится с загадками — проверь бирки слева направо.', 400, g.deafId);
    } else botSay(room, 'Не разобрала бирки. Скажи: слева направо — круг, квадрат, треугольник.', 400, g.deafId);
  } else if (hid === g.deafId) {
    if (!room.botHeard && msg.text.length >= 10) {
      room.botHeard = true;
      setTimeout(() => { if (room.game === g && !g.done) { bot3Show(room, p.targetPos); bot3Cutter(room, p.targetPos); } }, 1800);
    }
  }
}
function bot3OnGesture(room, pos) {
  const g = room.game;
  if (!g || g.done || room.mode !== 3 || !room.bot) return;
  if (room.fill && g.defuserId !== BOT_ID) return;
  if (pos < 0) { clearTimeout(room.botPending?.timer); room.botPending = null; return; }
  botSay(room, `Вижу ${pos + 1} пальц${pos === 0 ? 'ец' : 'а'} — режу провод №${pos + 1} через 3 секунды.`, 200, g.defuserId);
  bot3Cutter(room, pos);
}

async function botGeneral(room, role, text) {
  const hid = humanOf(room);
  const puz = room.game?.puz;
  if (bot.llmEnabled() && !limited(`bot:${hid}`, 25, 60000)) {
    const history = room.chat.slice(-12).map((m) => ({ role: m.from === BOT_ID ? 'assistant' : 'user', content: m.text }));
    const reply = await bot.llmReply({ system: bot.systemPrompt({ role, puz, layout: room.botLayout }), history });
    if (reply) return reply;
  }
  return bot.cannedReply({ role, text, puz });
}

async function botOnChat(room, msg) {
  if (room.mode === 3) { bot3OnChat(room, msg); return; }
  try {
    const g = room.game;
    const playing = g && !g.done && room.phase === 'playing';
    const text = msg.text;
    if (!playing) { botSay(room, await botGeneral(room, 'lobby', text)); return; }
    const p = g.puz;
    if (g.defuserId !== BOT_ID) {
      // бот — разведчик: ждёт бирки и решает загадки
      const lay = bot.parseLayout(text);
      if (lay?.layout) {
        room.botLayout = lay.layout;
        const sol = bot.solveFromLayout(p, lay.layout);
        if (sol.pos !== undefined) { botSay(room, `Сложила с загадками: ${colorById(p.target).name} провод — №${sol.pos + 1} слева. Режь его!`); return; }
        botSay(room, 'Не сходится: с такими бирками ни один порядок цветов не подходит к моим загадкам. Проверь бирки слева направо ещё раз.');
        return;
      }
      if (lay?.ambiguous || lay?.partial) { botSay(room, 'Не уловила порядок. Скажи просто: слева направо — круг, квадрат, треугольник.'); return; }
      botSay(room, await botGeneral(room, 'intel', text));
      return;
    }
    // бот — сапёр: режет по команде партнёра, с паузой на «стоп»
    const pk = bot.parsePick(text);
    if (room.botPending && pk?.cancel) {
      clearTimeout(room.botPending.timer); room.botPending = null;
      botSay(room, 'Ок, стою. Назови номер провода ещё раз.');
      return;
    }
    if (pk?.idx !== undefined) {
      clearTimeout(room.botPending?.timer);
      const idx = pk.idx;
      botSay(room, `Режу провод №${idx + 1} через 3 секунды. Скажи «стоп», если не так.`, 200);
      const timer = setTimeout(() => {
        room.botPending = null;
        if (room.game === g && !g.done) finishGame(room, idx === g.puz.targetPos ? 'defused' : 'exploded', idx);
      }, 3800);
      room.botPending = { idx, timer };
      return;
    }
    if (pk?.ambiguous) { botSay(room, 'Не поняла, какой именно резать. Назови номер слева: первый, второй или третий.'); return; }
    botSay(room, await botGeneral(room, 'defuser', text));
  } catch (e) { console.error('bot', e); }
}

// ───────────────────────── Обработчики сообщений ─────────────────────────
const H = Object.create(null);
const cleanText = (s, max) => String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

H['friend.search'] = (c, u, m) => {
  const q = cleanText(m.q, 16).toLowerCase();
  if (q.length < 2) return c.send({ t: 'friend.results', list: [] });
  const list = [];
  for (const x of Object.values(db.users)) {
    if (x.id === u.id || !x.nick.toLowerCase().includes(q)) continue;
    list.push({ id: x.id, pid: x.pid, nick: x.nick, rel: relation(u, x) });
    if (list.length >= 10) break;
  }
  c.send({ t: 'friend.results', list });
};

const sendRequest = (u, x) => {
  const rel = relation(u, x);
  if (rel === 'friend') return toast(u.id, `${x.nick} уже у вас в друзьях.`);
  if (rel === 'outgoing') return toast(u.id, `Заявка для ${x.nick} уже отправлена.`);
  if (rel === 'incoming') { makeFriends(u, x); sendTo(x.id, { t: 'notice', msg: `${u.nick} принял(а) вашу заявку` }); toast(u.id, `Теперь вы с ${x.nick} друзья`); }
  else {
    if (x.incoming.length >= 50) return toast(u.id, 'У этого игрока слишком много заявок.');
    u.outgoing.push(x.id); x.incoming.push(u.id);
    sendTo(x.id, { t: 'friend.req', from: publicUser(u) });
    sendTo(u.id, { t: 'notice', msg: `Заявка отправлена: ${x.nick}` });
  }
  save(); pushFriends(u.id); pushFriends(x.id);
  return undefined;
};

H['friend.addid'] = (c, u, m) => {
  if (limited(`fid:${u.id}`, 20, 60000)) return toast(u.id, 'Слишком много попыток. Подождите минуту.');
  const pid = normPid(m.pid);
  if (pid.length < 5 || pid.length > 8) return toast(u.id, 'Введите ID целиком, например 4829157 или G583920.');
  const x = db.users[pidIndex.get(pid)];
  if (!x) return toast(u.id, `Игрок с ID ${pid} не найден. Проверьте ID: у гостей он меняется при каждом новом входе.`);
  if (x.id === u.id) return toast(u.id, 'Это ваш собственный ID 🙂');
  return sendRequest(u, x);
};

H['friend.add'] = (c, u, m) => {
  const x = db.users[m.id];
  if (!x || x.id === u.id) return;
  sendRequest(u, x);
  c.send({ t: 'friend.results', list: [] });
};

H['friend.accept'] = (c, u, m) => {
  const x = db.users[m.id];
  if (!x || !u.incoming.includes(x.id)) return;
  makeFriends(u, x);
  save(); pushFriends(u.id); pushFriends(x.id);
  sendTo(x.id, { t: 'notice', msg: `${u.nick} принял(а) вашу заявку` });
};

const dropRequest = (c, u, m) => {
  const x = db.users[m.id];
  if (!x) return;
  u.incoming = without(u.incoming, x.id); u.outgoing = without(u.outgoing, x.id);
  x.incoming = without(x.incoming, u.id); x.outgoing = without(x.outgoing, u.id);
  save(); pushFriends(u.id); pushFriends(x.id);
};
H['friend.decline'] = dropRequest;
H['friend.cancel'] = dropRequest;

H['friend.remove'] = (c, u, m) => {
  const x = db.users[m.id];
  if (!x) return;
  u.friends = without(u.friends, x.id); x.friends = without(x.friends, u.id);
  save(); pushFriends(u.id); pushFriends(x.id);
};

const dmKey = (a, b) => [a, b].sort().join(':');
H['dm'] = (c, u, m) => {
  const x = db.users[m.to];
  const text = cleanText(m.text, 400);
  if (!x || !text || !u.friends.includes(x.id)) return;
  const msg = { from: u.id, to: x.id, text, ts: Date.now() };
  const k = dmKey(u.id, x.id);
  const arr = (db.dms[k] = db.dms[k] || []);
  arr.push(msg);
  if (arr.length > 100) arr.splice(0, arr.length - 100);
  save();
  sendTo(u.id, { t: 'dm', msg });
  sendTo(x.id, { t: 'dm', msg });
};
H['dm.history'] = (c, u, m) => {
  const x = db.users[m.with];
  if (!x || !u.friends.includes(x.id)) return;
  c.send({ t: 'dm.history', with: x.id, list: db.dms[dmKey(u.id, x.id)] || [] });
};

H['room.create'] = (c, u, m) => {
  if (limited(`rc:${u.id}`, 10, 60000)) return toast(u.id, 'Слишком часто создаёте комнаты. Подождите минуту.');
  const name = cleanText(m.name, 24);
  if (name && name.length < 3) return toast(u.id, 'Название комнаты — от 3 до 24 символов.');
  if (userRoom.has(u.id)) leaveRoom(u.id, { silent: true });
  const room = createRoom(u, { name, isPublic: !!m.public, mode: Number(m.mode) });
  pushFriends(u.id);
  for (const f of u.friends) pushFriends(f);
  broadcastRoom(room);
  c.send({ t: 'chat.history', list: [] });
  return undefined;
};

// Список комнат: открытые комнаты в лобби с одним игроком. Закрытая комната находится только по точному ID (коду).
H['rooms.list'] = (c, u, m) => {
  if (limited(`rl:${u.id}`, 40, 60000)) return;
  const q = cleanText(m.q, 24).toLowerCase();
  const key = q.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const out = [];
  for (const r of rooms.values()) {
    if (r.bot || r.players.includes(u.id)) continue;
    const host = U(r.host);
    const joinable = r.phase === 'lobby' && r.players.length < r.mode;
    const exactId = key && (r.code === key || host?.pid === key);
    let match;
    if (!q) match = r.public && joinable;
    else if (exactId) match = true;
    else match = r.public && joinable && (r.name.toLowerCase().includes(q) || (key.length >= 2 && r.code.startsWith(key)) || host?.nick.toLowerCase().includes(q));
    if (!match) continue;
    out.push({ code: r.code, name: r.name, public: !!r.public, joinable, phase: r.phase, players: r.players.length, max: r.mode, time: r.settings.time, host: { nick: host?.nick, pid: host?.pid }, created: r.created });
  }
  out.sort((a, b) => Number(b.joinable) - Number(a.joinable) || b.created - a.created);
  c.send({ t: 'rooms.list', q: m.q || '', list: out.slice(0, 30) });
};


function joinRoom(c, u, code) {
  code = cleanText(code, 8).toUpperCase();
  const room = rooms.get(code);
  if (!room) return toast(u.id, 'Комната не найдена. Проверьте код.');
  if (!room.players.includes(u.id)) {
    if (room.players.length >= room.mode) return toast(u.id, room.mode === 3 ? 'В комнате уже трое.' : 'В комнате уже двое.');
    if (userRoom.has(u.id)) leaveRoom(u.id, { silent: true });
    room.players.push(u.id);
    userRoom.set(u.id, code);
    pushFriends(u.id);
    for (const f of u.friends) pushFriends(f);
  }
  broadcastRoom(room);
  c.send({ t: 'chat.history', list: chatFor(room, u.id) });
  if (room.phase === 'playing' && room.game && !room.game.done) c.send(rolePayload(room, u.id));
  return undefined;
}
H['room.join'] = (c, u, m) => joinRoom(c, u, m.code);

H['room.bot'] = (c, u) => {
  if (userRoom.has(u.id)) leaveRoom(u.id, { silent: true });
  const room = createRoom(u);
  room.bot = true;
  room.players.push(BOT_ID);
  pushFriends(u.id);
  for (const f of u.friends) pushFriends(f);
  broadcastRoom(room);
  c.send({ t: 'chat.history', list: [] });
  botSay(room, 'Привет! Я Лиса, буду твоим напарником. Нажми «Начать». Со мной можно говорить голосом (🎤) или писать — я отвечаю текстом.');
};

H['room.bot3'] = (c, u) => {
  if (userRoom.has(u.id)) leaveRoom(u.id, { silent: true });
  const room = createRoom(u, { mode: 3, name: 'Игра с ботами' });
  room.bot = true;
  room.players.push(BOT_ID, BOT2_ID);
  pushFriends(u.id);
  for (const f of u.friends) pushFriends(f);
  broadcastRoom(room);
  c.send({ t: 'chat.history', list: [] });
  botSay(room, 'Привет! Нас трое: ты, я (Лиса) и Рекс. Роли выдаются случайно: глухой, немой, дальтоник. Нажми «Начать».');
};

// Бот-заполнитель: двое людей хотят играть втроём — добавляем Лису как третьего.
H['room.addbot'] = (c, u) => {
  const room = rooms.get(userRoom.get(u.id));
  if (!room || room.host !== u.id) return toast(u.id, 'Добавить бота может только хозяин комнаты.');
  if (room.phase !== 'lobby') return toast(u.id, 'Бота можно добавить только в лобби.');
  if (room.bot) return toast(u.id, 'В этой комнате уже есть боты.');
  if (room.mode !== 3) return toast(u.id, 'Сначала выберите режим «трое».');
  if (room.players.length !== 2) return toast(u.id, room.players.length >= 3 ? 'В комнате уже трое.' : 'Бота добавляют, когда в комнате двое людей.');
  room.players.push(BOT_ID); room.fill = true; room.bot = true; room.botDead = false; room.chat = [];
  broadcastRoom(room);
  for (const id of room.players) if (!isBot(id)) sendTo(id, { t: 'chat.history', list: [] });
  botSay(room, 'Привет! Я Лиса — буду третьей в вашей команде. Роли выдаются случайно: глухой, немой, дальтоник. Нажмите «Начать».');
};
H['room.rmbot'] = (c, u) => {
  const room = rooms.get(userRoom.get(u.id));
  if (!room || room.host !== u.id || !room.fill) return;
  if (room.phase !== 'lobby') return toast(u.id, 'Бота можно убрать только в лобби.');
  botCleanup(room); room.players = without(room.players, BOT_ID); room.fill = false; room.bot = false;
  broadcastRoom(room);
};

const THROW_KINDS = ['chips', 'soda', 'pizza', 'tomato', 'paper', 'donut'];
const THROW_LINES = { chips: ['Эй, чипсы! Я это съем, не мешай.', 'Хрусть! Спасибо за чипсы.'], soda: ['Ой, газировка! Холодненькая.', 'Шшш… Кто трясёт банку?'], pizza: ['Пицца? Ну наконец-то нормальная еда.', 'Пиццей в напарника? Ладно, прощаю.'], tomato: ['Помидором?! Вот это точность.', 'Фу, помидор! Я тебе это припомню.'], paper: ['Бумажный шарик? Детский сад.', 'Эй, не отвлекай, мы бомбу обезвреживаем.'], donut: ['Пончик! Отличная идея.', 'Вкусный пончик, но давай по делу.'] };
H['throw'] = (c, u, m) => {
  const room = myRoom(u);
  if (!room || !THROW_KINDS.includes(m.kind) || !room.players.includes(m.to) || m.to === u.id) return;
  if (limited(`throw:${u.id}`, 6, 5000)) return;
  for (const id of room.players) if (!isBot(id)) sendTo(id, { t: 'throw', from: u.id, to: m.to, kind: m.kind, nick: u.nick });
  if (isBot(m.to) && room.bot) { const l = THROW_LINES[m.kind]; botSay(room, l[crypto.randomInt(l.length)], 900, m.to); }
};

H['room.leave'] = (c, u) => leaveRoom(u.id);

const myRoom = (u) => rooms.get(userRoom.get(u.id));

H['room.settings'] = (c, u, m) => {
  const room = myRoom(u);
  if (!room || room.host !== u.id || room.phase !== 'lobby') return;
  if (m.time !== undefined) {
    const time = Number(m.time);
    if (!ROUND_TIMES.includes(time)) return;
    room.settings.time = time;
  }
  if (m.mode !== undefined && !room.bot) {
    const mode = Number(m.mode);
    if ((mode === 2 || mode === 3) && room.players.length <= mode) room.mode = mode;
  }
  if (m.public !== undefined && !room.bot) room.public = !!m.public;
  if (m.name !== undefined) {
    const name = cleanText(m.name, 24);
    if (name.length >= 3) room.name = name;
  }
  broadcastRoom(room);
};

H['room.start'] = (c, u) => {
  const room = myRoom(u);
  if (!room || room.host !== u.id || room.phase !== 'lobby') return;
  if (room.players.length < room.mode) return toast(u.id, room.mode === 3 ? `Нужно трое игроков (сейчас ${room.players.length}) — отправьте код или пригласите друзей.` : 'Нужен второй игрок — отправьте ему код или пригласите друга.');
  if (!startRound(room)) toast(u.id, 'Все игроки должны быть онлайн.');
};

H['room.next'] = (c, u) => {
  const room = myRoom(u);
  if (!room || room.phase !== 'result') return;
  if (!startRound(room)) toast(u.id, 'Все игроки должны быть онлайн.');
};

H['room.lobby'] = (c, u) => {
  const room = myRoom(u);
  if (!room || room.phase !== 'result') return;
  room.phase = 'lobby'; room.game = null;
  broadcastRoom(room);
};

H['room.invite'] = (c, u, m) => {
  const x = db.users[m.friendId] || db.users[pidIndex.get(normPid(m.pid))];
  if (!x) return toast(u.id, 'Игрок с таким ID не найден.');
  if (x.id === u.id) return toast(u.id, 'Это ваш собственный ID 🙂');
  if (limited(`inv:${u.id}`, 12, 60000)) return toast(u.id, 'Слишком много приглашений. Подождите минуту.');
  let room = myRoom(u);
  if (!room) { room = createRoom(u); broadcastRoom(room); c.send({ t: 'chat.history', list: [] }); pushFriends(u.id); for (const f of u.friends) pushFriends(f); }
  if (room.bot) return toast(u.id, 'Это комната с ботом.');
  if (room.players.length >= room.mode) return toast(u.id, 'Комната заполнена.');
  if (!conns.has(x.id)) return toast(u.id, `${x.nick} сейчас не в сети.`);
  if (userRoom.has(x.id)) return toast(u.id, `${x.nick} сейчас в другой комнате.`);
  sendTo(x.id, { t: 'invite', from: publicUser(u), code: room.code, friend: u.friends.includes(x.id) });
  c.send({ t: 'invite.sent', to: publicUser(x) });
  return undefined;
};

// В режиме на троих глухой не читает чат, а немой не пишет — во время раунда.
const chatFor = (room, uid) => (room.mode === 3 && room.phase === 'playing' && room.game && !room.game.done && (room.game.deafId === uid || room.game.defuserId === uid) ? room.chat.filter((m) => m.from === uid) : room.chat);
H['chat'] = (c, u, m) => {
  const room = myRoom(u);
  const text = cleanText(m.text, 300);
  if (!room || !text) return;
  const g = room.game;
  const live = room.mode === 3 && room.phase === 'playing' && g && !g.done;
  if (live && g.muteId === u.id) return toast(u.id, 'Вы немой — писать в чат нельзя. Показывайте жестами!');
  const msg = { from: u.id, nick: u.nick, text, ts: Date.now(), voice: !!m.voice };
  room.chat.push(msg);
  if (room.chat.length > 100) room.chat.shift();
  for (const id of room.players) {
    if (live && (g.deafId === id || g.defuserId === id) && id !== u.id) continue;
    sendTo(id, { t: 'chat', msg });
  }
  if (room.bot) botOnChat(room, msg);
};

H['game.cut'] = (c, u, m) => {
  const room = myRoom(u);
  const g = room?.game;
  if (!g || g.done || room.phase !== 'playing' || g.defuserId !== u.id) return;
  const idx = Number(m.index);
  if (![0, 1, 2].includes(idx)) return;
  finishGame(room, idx === g.puz.targetPos ? 'defused' : 'exploded', idx);
};

H['rtc'] = (c, u, m) => {
  const room = myRoom(u);
  if (!room || !m.data || typeof m.data !== 'object') return;
  let other = null;
  if (m.to) { if (room.players.includes(m.to) && m.to !== u.id) other = m.to; } else other = partnerOf(room, u.id);
  if (other) sendTo(other, { t: 'rtc', from: u.id, data: m.data });
};

// Немой показывает провод: -1 — опустить руку, 0..2 — номер провода слева направо.
H['gesture'] = (c, u, m) => {
  const room = myRoom(u);
  const g = room?.game;
  if (!g || g.done || room.phase !== 'playing' || room.mode !== 3 || g.muteId !== u.id) return;
  const pos = Number(m.pos);
  if (![-1, 0, 1, 2].includes(pos)) return;
  g.gesture = pos;
  for (const id of room.players) if (id !== u.id) sendTo(id, { t: 'gesture', pos });
  if (room.bot) bot3OnGesture(room, pos);
};

// Поворот головы (камера игрока) — другим в комнате.
H['look'] = (c, u, m) => {
  const room = myRoom(u);
  if (!room) return;
  const yaw = Math.max(-3.2, Math.min(3.2, Number(m.yaw) || 0));
  const pitch = Math.max(-1.2, Math.min(1.2, Number(m.pitch) || 0));
  for (const id of room.players) if (id !== u.id) sendTo(id, { t: 'look', id: u.id, yaw, pitch });
};

// Окно «Все комнаты»: вообще все комнаты игроков (кроме ботов). Код отдаём только открытым.
H['rooms.all'] = (c, u) => {
  if (limited(`ra:${u.id}`, 60, 60000)) return;
  const out = [];
  for (const r of rooms.values()) {
    if (r.bot) continue;
    const host = U(r.host);
    const joinable = r.phase === 'lobby' && r.players.length < r.mode && !r.players.includes(u.id);
    out.push({
      code: r.public ? r.code : null, name: r.name, public: !!r.public, joinable: joinable && r.public, phase: r.phase,
      players: r.players.length, max: r.mode, time: r.settings.time, host: { nick: host?.nick, pid: host?.pid }, mine: r.players.includes(u.id), created: r.created,
    });
  }
  out.sort((a, b) => Number(b.joinable) - Number(a.joinable) || b.created - a.created);
  c.send({ t: 'rooms.all', list: out.slice(0, 100), total: out.length });
};

// ICE-серверы для WebRTC. TURN включается переменными TURN_URLS / TURN_USERNAME / TURN_CREDENTIAL.
function iceServers() {
  const list = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
  // Запасной общедоступный TURN-ретранслятор: без него голос часто не проходит через мобильный интернет.
  // Свой TURN (надёжнее) задаётся TURN_URLS/TURN_USERNAME/TURN_CREDENTIAL; PUBLIC_TURN=0 отключает запасной.
  if (!process.env.TURN_URLS && process.env.PUBLIC_TURN !== '0') {
    list.push({ urls: ['turn:openrelay.metered.ca:80', 'turn:openrelay.metered.ca:443', 'turn:openrelay.metered.ca:443?transport=tcp', 'turns:openrelay.metered.ca:443?transport=tcp'], username: 'openrelayproject', credential: 'openrelayproject' });
  }
  if (process.env.TURN_URLS) list.push({ urls: process.env.TURN_URLS.split(',').map((x) => x.trim()), username: process.env.TURN_USERNAME || '', credential: process.env.TURN_CREDENTIAL || '' });
  return list;
}
H['ice'] = (c) => c.send({ t: 'ice', servers: iceServers() });

// Сюжет: прогресс хранится на сервере (JSON до 5 КБ), чтобы не пропадал при смене устройства.
H['story.save'] = (c, u, m) => {
  if (limited(`ss:${u.id}`, 30, 60000)) return;
  if (typeof m.data !== 'string' || m.data.length > 5000) return;
  try { const o = JSON.parse(m.data); if (!o || typeof o !== 'object' || Array.isArray(o)) return; } catch { return; }
  u.story = m.data;
  save();
};
// Надетая косметика видна другим игрокам. Принимаем только ID из известного набора.
const COS_OK = { hat: /^hat_(cap|beret|beanie|cowboy|helmet|top)$/, glasses: /^gl_(none|shades|round|visor)$/, uniform: /^un_(navy|black|desert|forest|crimson)$/ };
H['cosmetic'] = (c, u, m) => {
  if (limited(`cs:${u.id}`, 30, 60000)) return;
  const cos = {};
  for (const [k, re] of Object.entries(COS_OK)) if (typeof m[k] === 'string' && re.test(m[k])) cos[k] = m[k];
  u.cos = cos;
  save();
  const room = myRoom(u);
  if (room && room.phase === 'lobby') broadcastRoom(room);
};

H['ping'] = (c) => c.send({ t: 'pong' });

export { server };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(PORT, () => {
    console.log(`«Дальтоник» запущен: http://localhost:${PORT}`);
    console.log(`Google: ${GOOGLE_CLIENT_ID ? 'включён' : 'выключен (нет GOOGLE_CLIENT_ID)'} · Яндекс: ${YANDEX_CLIENT_ID ? 'включён' : 'выключен (нет YANDEX_CLIENT_ID)'}`);
  });
}
