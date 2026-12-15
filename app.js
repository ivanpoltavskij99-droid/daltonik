// «Дальтоник» — клиент: аккаунты, друзья, комнаты, чат, голос, игровой цикл.
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const c of kids.flat()) { if (c == null || c === false) continue; e.append(c.nodeType ? c : document.createTextNode(String(c))); }
  return e;
}

const GLYPH = { circle: '●', triangle: '▲', square: '■' };
const SYM_NAME = { circle: 'круг', triangle: 'треугольник', square: 'квадрат' };

// ───────────── 3D (загружаем безопасно: без CDN игра всё равно работает) ─────────────
let Local = null;
/*LOCAL_LOADER*/ try { Local = await import('./offline.js'); } catch (e) { console.error('офлайн-режим не загрузился', e); }
let StoryMod = null;
/*STORY_LOADER*/ try { StoryMod = await import('./storyui.js'); } catch (e) { console.error('сюжет не загрузился', e); }
let Scenes = null;
/*SCENES_LOADER*/ try { Scenes = await import('./scenes.js'); } catch (e) { console.error('3D не загрузилось', e); }

// Адрес сервера: в браузере с сайта — тот же адрес; в APK/файле — задаётся в окне входа
const SERVER = (window.DALTONIK_SERVER || (location.protocol.startsWith('http') ? location.origin : '')).replace(/\/+$/, '');

// ───────────── состояние ─────────────
const S = {
  token: localStorage.getItem('token'), me: null, cfg: {},
  friends: { friends: [], incoming: [], outgoing: [] },
  room: null, game: null, result: null, chat: [], unread: 0,
  ws: null, serverOffset: 0, kicked: false, reconnectDelay: 1000,
  stage: null, stageKey: '', sel: -1,
  dmWith: null, invited: {}, dmCache: {}, dmUnread: {}, mode: 'login', ftab: 'list', joinedFromUrl: false,
};

// ───────────── звук ─────────────
const sfx = {
  ctx: null, muted: localStorage.getItem('muted') === '1',
  init() { if (this.ctx) { this.ctx.resume?.(); return; } try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { /* нет звука */ } },
  tone(freq, dur = 0.1, type = 'square', vol = 0.05, when = 0) {
    if (this.muted || !this.ctx) return;
    const c = this.ctx; const o = c.createOscillator(); const g = c.createGain();
    o.type = type; o.frequency.value = freq;
    const t = c.currentTime + when;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur + 0.02);
  },
  tick() { this.tone(1200, 0.04, 'square', 0.03); },
  snip() { this.tone(2200, 0.05, 'sawtooth', 0.05); this.tone(1500, 0.08, 'sawtooth', 0.04, 0.05); },
  win() { [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.25, 'triangle', 0.07, i * 0.12)); },
  boom() {
    if (this.muted || !this.ctx) return;
    const c = this.ctx; const len = Math.floor(c.sampleRate * 1.6);
    const buf = c.createBuffer(1, len, c.sampleRate); const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.5);
    const s = c.createBufferSource(); s.buffer = buf;
    const f = c.createBiquadFilter(); f.type = 'lowpass';
    f.frequency.setValueAtTime(1200, c.currentTime); f.frequency.exponentialRampToValueAtTime(80, c.currentTime + 1.4);
    const g = c.createGain(); g.gain.value = 0.9;
    s.connect(f).connect(g).connect(c.destination); s.start();
    this.tone(60, 0.8, 'sine', 0.25);
  },
};
addEventListener('pointerdown', () => sfx.init(), { passive: true });

// ───────────── фоновая музыка (процедурная, без файлов) ─────────────
const prefs = {
  get(k, d) { try { const v = localStorage.getItem('pref:' + k); return v === null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('pref:' + k, String(v)); } catch { /* ok */ } },
};
const music = {
  vol: +prefs.get('music', 0.5), track: '', want: '', step: 0, next: 0, gain: null, tg: null, timer: null,
  mtof: (n) => 440 * Math.pow(2, (n - 69) / 12),
  ensure() {
    const c = sfx.ctx; if (!c) return false;
    if (!this.gain) { this.gain = c.createGain(); this.gain.gain.value = 0; this.gain.connect(c.destination); }
    if (!this.timer) { this.next = c.currentTime + 0.1; this.timer = setInterval(() => this.tick(), 120); }
    return true;
  },
  setVol(v) { this.vol = v; prefs.set('music', v); this.apply(); },
  apply() { if (!this.gain) return; const on = !sfx.muted && this.vol > 0 && !document.hidden && this.track; this.gain.gain.setTargetAtTime(on ? this.vol * 0.55 : 0, sfx.ctx.currentTime, 0.4); },
  play(name) { this.want = name; if (!this.ensure()) return; if (name !== this.track) { this.track = name; this.step = 0; this.next = sfx.ctx.currentTime + 0.15; } this.apply(); },
  note(f, t, dur, type, vol, dest) {
    const c = sfx.ctx, o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + Math.min(0.04, dur * 0.3)); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(dest || this.gain); o.start(t); o.stop(t + dur + 0.05);
  },
  noise(t, dur, vol, hp) {
    const c = sfx.ctx, len = Math.floor(c.sampleRate * dur), b = c.createBuffer(1, len, c.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const s = c.createBufferSource(); s.buffer = b; const f = c.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = hp; const g = c.createGain(); g.gain.value = vol;
    s.connect(f).connect(g).connect(this.gain); s.start(t);
  },
  kick(t) { const c = sfx.ctx, o = c.createOscillator(), g = c.createGain(); o.frequency.setValueAtTime(150, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.14); g.gain.setValueAtTime(0.9, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.2); o.connect(g).connect(this.gain); o.start(t); o.stop(t + 0.22); },
  tick() {
    const c = sfx.ctx; if (!c || !this.track) return;
    const T = { menu: 84, hq: 76, tense: 96, field: 70, drive: 132, quiz: 64 }[this.track] || 80;
    const sp = 60 / T / 2; // восьмая
    while (this.next < c.currentTime + 0.5) { this.bar(this.step++, this.next, sp); this.next += sp; }
  },
  bar(i, t, sp) {
    const m = this.mtof, k = this.track, s = i % 16, bar = Math.floor(i / 16) % 4;
    if (k === 'menu' || k === 'hq') {
      const roots = [57, 53, 60, 55], r = roots[bar];
      if (s === 0) { for (const iv of [0, 7, 12, 15]) this.note(m(r + iv - 12), t, sp * 15, 'sine', 0.13); this.note(m(r - 24), t, sp * 15, 'triangle', 0.2); }
      if (s % 2 === 0) { const arp = [0, 7, 12, 15, 12, 7, 3, 7]; this.note(m(r + 12 + arp[(s / 2) % 8]), t, sp * 1.8, 'triangle', 0.07); }
      if (k === 'hq' && s % 4 === 2) this.noise(t, 0.04, 0.05, 6000);
    } else if (k === 'tense') {
      const r = [45, 45, 43, 41][bar];
      if (s % 4 === 0) this.note(m(r - 12), t, sp * 3.5, 'sawtooth', 0.12);
      if (s % 8 === 0) this.kick(t);
      if (s === 6 || s === 14) this.note(m(r + 24 + (bar % 2) * 3), t, sp * 3, 'sine', 0.05);
      if (s % 2 === 1) this.noise(t, 0.03, 0.04, 8000);
      if (s === 0) this.note(m(r + 12), t, sp * 16, 'triangle', 0.06);
    } else if (k === 'field') {
      const r = [52, 50, 48, 50][bar];
      if (s === 0) { this.note(m(r), t, sp * 16, 'sine', 0.14); this.note(m(r + 7), t, sp * 16, 'sine', 0.09); }
      if (s === 4 || s === 11) this.note(m(r + 24 + (i % 3) * 2), t, sp * 4, 'sine', 0.06);
    } else if (k === 'quiz') {
      const r = [40, 40, 39, 38][bar];
      if (s === 0) { this.note(m(r), t, sp * 16, 'sawtooth', 0.09); this.note(m(r + 1), t, sp * 16, 'sine', 0.1); }
      if (s % 8 === 0) { this.kick(t); }
      if (s % 8 === 1) this.kick(t + sp * 0.5);
      if (s === 12) this.note(m(r + 31), t, sp * 2, 'triangle', 0.04);
    } else if (k === 'drive') {
      const r = [45, 45, 48, 43][bar];
      if (s % 4 === 0) this.kick(t);
      if (s % 2 === 0) this.note(m(r - (s % 8 === 6 ? 5 : 0)), t, sp * 1.6, 'sawtooth', 0.11);
      else this.noise(t, 0.04, 0.07, 7000);
      if (s === 4 || s === 12) this.noise(t, 0.12, 0.1, 2500);
      if (s % 8 === 0) this.note(m(r + 24 + [0, 3, 7, 5][bar]), t, sp * 6, 'square', 0.035);
    }
  },
};
function musicRoute() {
  const vis = (id) => $(`#screen-${id}`) && !$(`#screen-${id}`).classList.contains('hidden');
  let tr = 'menu';
  if (vis('drive')) tr = 'drive'; else if (vis('quiz')) tr = 'quiz'; else if (vis('field')) tr = 'field';
  else if (vis('game')) tr = 'tense'; else if (vis('story')) tr = 'hq';
  music.play(tr);
}
setInterval(() => { if (sfx.ctx) musicRoute(); }, 700);
document.addEventListener('visibilitychange', () => music.apply());
addEventListener('pointerdown', () => setTimeout(musicRoute, 50), { passive: true });

// ───────────── уведомления ─────────────
function toast(msg, { err = false, ttl = 4500, actions = [] } = {}) {
  const el = h('div', { class: `toast${err ? ' err' : ''}` }, h('span', {}, msg));
  for (const a of actions) el.append(h('button', { class: 'btn small', onclick: () => { a.fn(); el.remove(); } }, a.label));
  $('#toasts').append(el);
  if (ttl) setTimeout(() => el.remove(), ttl);
  return el;
}

// ───────────── API ─────────────
async function api(path, body, auth = false, timeoutMs = 0) {
  const r = await fetch(SERVER + path, {
    signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(auth && S.token ? { Authorization: `Bearer ${S.token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = {};
  try { data = await r.json(); } catch { /* пусто */ }
  if (!r.ok) throw new Error(data.error || `Ошибка ${r.status}`);
  return data;
}

// ───────────── WebSocket ─────────────
function send(t, o = {}) { if (S.local) { S.local.send(t, o); return; } if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ ...o, t })); }

function connect() {
  if (!S.token) return;
  clearTimeout(S.rt);
  const ws = new WebSocket(`${SERVER.replace(/^http/, 'ws')}/ws`);
  S.ws = ws;
  ws.onopen = () => { ws.send(JSON.stringify({ t: 'auth', token: S.token })); S.reconnectDelay = 1000; };
  ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } onMsg(m); };
  ws.onclose = () => {
    if (S.ws !== ws) return;
    S.ws = null;
    setConn(false);
    if (S.token && !S.kicked) { S.rt = setTimeout(connect, S.reconnectDelay); S.reconnectDelay = Math.min(S.reconnectDelay * 1.7, 10000); }
  };
}
setInterval(() => send('ping'), 25000);

let connEl = null;
function setConn(ok) {
  if (ok) { connEl?.remove(); connEl = null; return; }
  if (!connEl && S.me) { connEl = toast('Связь потеряна. Переподключаемся…', { err: true, ttl: 0 }); }
}

function onMsg(m) {
  switch (m.t) {
    case 'hello':
      setConn(true);
      S.me = m.me; S.friends = { friends: m.friends, incoming: m.incoming, outgoing: m.outgoing };
      $('#loading').classList.add('hidden');
      Story?.load(m.story);
      renderMe(); renderFriends(); route();
      send('ice');
      if (!S.joinedFromUrl) {
        S.joinedFromUrl = true;
        const code = new URLSearchParams(location.search).get('room');
        if (code) { send('room.join', { code }); history.replaceState(null, '', location.pathname); }
      }
      break;
    case 'auth.fail': logoutLocal(); break;
    case 'kicked':
      S.kicked = true; S.me = null; route();
      toast('Вход выполнен с другого устройства. Обновите страницу, чтобы вернуться сюда.', { err: true, ttl: 0, actions: [{ label: 'Обновить', fn: () => location.reload() }] });
      break;
    case 'friends':
      S.friends = { friends: m.friends, incoming: m.incoming, outgoing: m.outgoing };
      renderFriends(); renderRoom(); break;
    case 'friend.results': renderFindResults(m.list); break;
    case 'notice': toast(m.msg); break;
    case 'friend.req':
      sfx.tone(780, 0.1, 'triangle', 0.07); setFtab('req');
      toast(`${m.from.nick} (ID ${m.from.pid}) хочет добавить вас в друзья`, { ttl: 20000, actions: [{ label: 'Принять', fn: () => send('friend.accept', { id: m.from.id }) }] });
      break;
    case 'rooms.list': renderRooms(m); break;
    case 'invite.sent': S.invited[m.to.id] = Date.now(); toast(`Приглашение отправлено: ${m.to.nick}`); renderRoomInvites(); break;
    case 'error': toast(m.msg, { err: true }); break;
    case 'dm': onDm(m.msg); break;
    case 'dm.history': S.dmCache[m.with] = m.list; if (S.dmWith?.id === m.with) renderDm(); break;
    case 'invite':
      sfx.tone(880, 0.12, 'triangle', 0.08);
      toast(`${m.from.nick} (ID ${m.from.pid}) зовёт вас в игру`, { ttl: 30000, actions: [{ label: 'Принять', fn: () => send('room.join', { code: m.code }) }] });
      break;
    case 'room': onRoom(m.room); Story?.onRoom(m.room); break;
    case 'room.gone': S.room = null; S.game = null; S.result = null; S.chat = []; S.typing = false; stopVoice(); stopSpeech(); document.body.classList.remove('mute-role'); route(); break;
    case 'room.partner_left': toast(`${m.nick} покинул(а) комнату`); break;
    case 'typing': S.typing = !!m.on; renderChat(); break;
    case 'chat.history': S.chat = m.list || []; renderChat(); break;
    case 'chat': addChat(m.msg); break;
    case 'throw': onThrow(m); break;
    case 'game.start': onGameStart(m); break;
    case 'game.result': onResult(m); break;
    case 'rtc': onRtc(m); break;
    case 'ice': if (Array.isArray(m.servers) && m.servers.length) voice.ice = m.servers; break;
    case 'rooms.all': renderAllRooms(m); break;
    case 'gesture': if (S.game) { S.game.gesture = m.pos; S.stage?.setGesture?.(m.pos); renderGestureInfo(); } break;
    case 'look': S.stage?.setRemoteLook?.(m.id, m.yaw, m.pitch); break;
    default: break;
  }
}

// ───────────── маршрутизация экранов и сцен ─────────────
function show(id) {
  for (const s of $$('.screen')) s.classList.toggle('hidden', s.id !== `screen-${id}`);
}
function disposeStage() { try { S.stage?.dispose(); } catch (e) { console.error(e); } S.stage = null; S.stageKey = ''; }

const soloBot = (r) => !!(r && r.bot && !r.fill);
function partnerOf(g) { return g && g.partnerId ? { id: g.partnerId, nick: g.partner, cos: g.partnerCos } : null; }
function ensureStage(kind, key = '') {
  const want = `${kind}:${key}`;
  if (S.stageKey === want && (S.stage || !Scenes)) return;
  disposeStage();
  S.stageKey = want;
  S.sel = -1;
  const host = $('#stage');
  host.classList.toggle('gray', kind === 'defuser' || (kind === 'police' && S.game?.role === 'defuser'));
  if (!Scenes) return;
  try {
    if (kind === 'menu') S.stage = new Scenes.MenuStage(host);
    else if (kind === 'defuser') { S.stage = new Scenes.DefuserStage(host, S.game.wires, { me: 'me' }); S.stage.onSelect = onWireSelect; S.stage.setPartner?.(partnerOf(S.game)); }
    else if (kind === 'intel') { S.stage = new Scenes.IntelStage(host, { me: 'me' }); S.stage.onPaper = openPaper; S.stage.setPartner?.(partnerOf(S.game)); }
    else if (kind === 'police') {
      const g = S.game;
      S.stage = new Scenes.PoliceStage(host, { role: g.role, team: g.team, me: g.me, wires: g.wires });
      S.stage.onSelect = onWireSelect;
      S.stage.setGesture(g.gesture ?? -1);
    }
  } catch (e) {
    console.error(e);
    S.stage = null;
    toast('Не удалось запустить 3D (WebGL). Игра работает без картинки.', { err: true });
  }
}

function route() {
  $('#loading').classList.add('hidden');
  if (!S.me) { show('auth'); ensureStage('menu'); return; }
  if (S.storyScreen) { show(S.storyScreen); return; }
  const r = S.room;
  if (!r) { show('menu'); ensureStage('menu'); closeOverlays(); return; }
  const inGame = (r.phase === 'playing' || r.phase === 'result') && S.game && S.game.round === r.round;
  if (inGame) {
    show('game');
    ensureStage(S.game.mode === 3 ? 'police' : S.game.role, `${S.game.round}:${S.game.role}`);
    return;
  }
  document.body.classList.remove('mute-role');
  show('room'); ensureStage('menu'); renderRoom(); pollAllRooms();
  if (r.phase === 'lobby') closeOverlays();
}

function closeOverlays() {
  for (const id of ['paper-overlay', 'result-overlay', 'help-overlay']) $(`#${id}`).classList.add('hidden');
}

// ───────────── авторизация ─────────────
function setMode(mode) {
  S.mode = mode;
  $$('#auth-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === mode));
  $('#nick-row').classList.toggle('hidden', mode !== 'register');
  $('#auth-submit').textContent = mode === 'register' ? 'Создать аккаунт' : 'Войти';
  $('#f-pass').autocomplete = mode === 'register' ? 'new-password' : 'current-password';
  $('#auth-error').textContent = '';
}
$$('#auth-tabs button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.tab)));

async function afterAuth(res) {
  S.token = res.token; localStorage.setItem('token', res.token);
  S.kicked = false; S.joinedFromUrl = S.joinedFromUrl && false;
  connect();
}
$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#auth-error').textContent = '';
  if (!serverOk()) return;
  const btn = $('#auth-submit'); btn.disabled = true;
  try {
    const body = { email: $('#f-email').value, password: $('#f-pass').value };
    if (S.mode === 'register') body.nick = $('#f-nick').value;
    await afterAuth(await api(S.mode === 'register' ? '/api/register' : '/api/login', body));
  } catch (err) { $('#auth-error').textContent = err.message; }
  btn.disabled = false;
});

async function oauth(provider, body) {
  try { await afterAuth(await api(`/api/auth/${provider}`, body)); }
  catch (err) { $('#auth-error').textContent = err.message; show('auth'); $('#loading').classList.add('hidden'); }
}

function serverOk() {
  if (SERVER) return true;
  $('#auth-error').textContent = 'Вход по почте требует сервер игры. Нажмите «Играть как гость».';
  return false;
}
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const rnd = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));
async function startVk() {
  const verifier = rnd(48), state = rnd(16);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  try { sessionStorage.setItem('vk:pkce', JSON.stringify({ verifier, state })); } catch { /* ignore */ }
  const q = new URLSearchParams({ response_type: 'code', client_id: S.cfg.vk, code_challenge: challenge, code_challenge_method: 'S256',
    redirect_uri: `${location.origin}/`, state, scope: 'email' });
  location.href = `https://id.vk.com/authorize?${q}`;
}
let gsiReady = null;
function loadGsi() {
  if (!gsiReady) gsiReady = new Promise((ok) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = () => { window.google?.accounts.id.initialize({ client_id: S.cfg.google, callback: (r) => oauth('google', { credential: r.credential }) }); ok(); };
    s.onerror = () => ok();
    document.head.append(s);
  });
  return gsiReady;
}
// Кнопки входа в контейнер (экран входа и меню гостя — «привязать аккаунт»)
function mountOauth(root, { none } = {}) {
  root.innerHTML = '';
  let any = false;
  if (S.cfg.google) {
    any = true;
    const g = document.createElement('div'); root.append(g);
    loadGsi().then(() => window.google?.accounts.id.renderButton(g, { theme: 'filled_black', size: 'large', text: 'continue_with', locale: 'ru', width: 300 }));
  }
  if (S.cfg.yandex) {
    any = true;
    const a = document.createElement('a'); a.className = 'btn yandex';
    a.innerHTML = '<b>Я</b> Войти через Яндекс';
    a.href = `https://oauth.yandex.ru/authorize?response_type=token&client_id=${encodeURIComponent(S.cfg.yandex)}&redirect_uri=${encodeURIComponent(`${location.origin}/`)}`;
    root.append(a);
  }
  if (S.cfg.vk) {
    any = true;
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn vk';
    b.innerHTML = '<b>VK</b> Войти через VK';
    b.addEventListener('click', () => startVk());
    root.append(b);
  }
  if (none) none.classList.toggle('hidden', any);
}
async function initOauth() {
  if (!SERVER) { document.body.classList.add('no-server'); return; }
  try { S.cfg = await api('/api/config'); } catch { S.cfg = {}; }
  if (!S.cfg.google && window.DALTONIK_GOOGLE) S.cfg.google = window.DALTONIK_GOOGLE;
  mountOauth($('#oauth-box'), { none: $('#oauth-none') });
  // Из файла на телефоне (не с сайта) Google вход не пропускает: даём ссылку на сайт игры
  if (!location.protocol.startsWith('http') && SERVER) {
    const l = document.createElement('a'); l.className = 'btn primary'; l.href = SERVER; l.textContent = '🌐 Открыть сайт игры для входа через Google';
    $('#oauth-box').prepend(l);
    $('#oauth-none').classList.add('hidden');
  }
}
window.__mountLink = () => {
  if (SERVER && S.cfg) mountOauth($('#link-box'));
  $('#link-wrap').classList.toggle('hidden', !($('#link-box').children.length));
};

// Гость: без регистрации и без адреса сервера. Если сервер доступен — обычный гость-аккаунт онлайн
// (друзья, игра с живым человеком); если нет — офлайн-режим с Лисой прямо в приложении.
function startOffline(reason) {
  if (!Local) { $('#auth-error').textContent = 'Не удалось запустить игру. Обновите страницу.'; return; }
  S.local = Local.createLocalServer(onMsg);
  S.joinedFromUrl = true;
  document.body.classList.add('offline');
  if (reason) toast(reason);
  S.local.start();
}
$('#btn-guest').addEventListener('click', async () => {
  $('#auth-error').textContent = '';
  const btn = $('#btn-guest'); btn.disabled = true;
  try {
    if (SERVER) {
      try { await afterAuth(await api('/api/guest', {}, false, 5000)); return; }
      catch { startOffline('Сервер недоступен — играем офлайн с Лисой. Друзья и игра с человеком появятся при подключении.'); return; }
    }
    startOffline();
  } finally { btn.disabled = false; }
});
$('#btn-upgrade').addEventListener('click', async () => {
  const email = prompt('Почта для аккаунта (Google/Яндекс/любая):');
  if (!email) return;
  const password = prompt('Придумайте пароль (от 6 символов):');
  if (!password) return;
  try { const r = await api('/api/upgrade', { email, password }, true); S.me = r.me; renderMe(); toast('Аккаунт сохранён. Теперь можно входить по почте и паролю.'); } catch (e) { toast(e.message, { err: true }); }
});

function logoutLocal() {
  clearInterval(roomsTimer);
  if (S.local) { S.local.destroy(); S.local = null; document.body.classList.remove('offline'); S.typing = false; stopSpeech(); }
  Story?.reset();
  S.token = null; localStorage.removeItem('token');
  S.me = null; S.room = null; S.game = null; S.result = null; S.chat = [];
  try { S.ws?.close(); } catch { /* ok */ }
  S.ws = null; stopVoice(); closeOverlays(); route();
}
$('#btn-logout').addEventListener('click', async () => { if (!S.local) { try { await api('/api/logout', {}, true); } catch { /* ok */ } } logoutLocal(); });
$('#btn-nick').addEventListener('click', async () => {
  const nick = prompt('Новый ник (3–16 символов):', S.me.nick);
  if (!nick || nick === S.me.nick) return;
  try { const r = await api('/api/nick', { nick }, true); S.me = r.me; renderMe(); toast('Ник изменён'); } catch (e) { toast(e.message, { err: true }); }
});

function renderMe() {
  $('#me-nick').textContent = S.me.nick + (S.me.guest ? ' (гость)' : '');
  const pid = S.me.pid || '—';
  $('#my-pid').textContent = pid; $('#my-pid-big').textContent = pid;
  $('#pid-kind').textContent = S.me.guest ? '(временный)' : '(постоянный)';
  $('#pid-note').textContent = S.me.guest
    ? 'Вы гость: ID меняется при каждом новом входе. Нажмите «💾 Сохранить аккаунт», чтобы получить постоянный ID.'
    : 'Отправьте этот ID другу — он добавит вас в друзья.';
  $('#btn-upgrade').classList.toggle('hidden', !S.me.guest);
  $('#link-wrap').classList.toggle('hidden', !S.me.guest);
  if (S.me.guest) window.__mountLink?.();
  $('#me-stats').textContent = `${S.me.stats.wins} побед из ${S.me.stats.games} игр`;
}

// ───────────── друзья ─────────────
const statusOf = (f) => (!f.online ? 'не в сети' : f.playing ? 'в игре' : f.inRoom ? 'в лобби' : 'в сети');
function renderFriends() {
  const { friends, incoming, outgoing } = S.friends;
  const online = friends.filter((f) => f.online).length;
  $('#cnt-friends').textContent = friends.length ? `${online}/${friends.length}` : '';
  $('#cnt-req').textContent = incoming.length ? String(incoming.length) : '';

  const list = $('#ft-list'); list.replaceChildren();
  if (!friends.length) list.append(h('div', { class: 'empty' }, 'Пока никого. Введите ID друга выше и нажмите «Добавить».'));
  for (const f of friends) {
    const un = S.dmUnread[f.id] || 0;
    const canInvite = f.online && !f.inRoom;
    list.append(h('div', { class: `frow${f.online ? '' : ' off'}` },
      h('span', { class: `dot${f.online ? (f.playing ? ' busy' : ' on') : ''}` }),
      h('span', { class: 'nm' }, f.nick, h('div', { class: 'st' }, `${statusOf(f)} · ID ${f.pid}`)),
      h('button', { class: 'icon-btn', title: 'Написать', onclick: () => openDm(f) }, '💬', un ? h('span', { class: 'badge' }, un) : null),
      h('button', { class: 'icon-btn go', title: canInvite ? 'Пригласить в игру' : 'Сейчас недоступен', disabled: canInvite ? false : 'disabled', onclick: () => inviteFriend(f) }, '🎮'),
      h('button', { class: 'icon-btn', title: 'Удалить из друзей', onclick: () => { if (confirm(`Удалить ${f.nick} из друзей?`)) send('friend.remove', { id: f.id }); } }, '✕'),
    ));
  }
  const req = $('#ft-req'); req.replaceChildren();
  if (!incoming.length && !outgoing.length) req.append(h('div', { class: 'empty' }, 'Заявок нет.'));
  for (const f of incoming) {
    req.append(h('div', { class: 'frow' }, h('span', { class: 'nm' }, f.nick, h('div', { class: 'st' }, `хочет дружить · ID ${f.pid}`)),
      h('button', { class: 'btn small primary', onclick: () => send('friend.accept', { id: f.id }) }, 'Принять'),
      h('button', { class: 'btn small', onclick: () => send('friend.decline', { id: f.id }) }, 'Отклонить')));
  }
  for (const f of outgoing) {
    req.append(h('div', { class: 'frow' }, h('span', { class: 'nm' }, f.nick, h('div', { class: 'st' }, `ждём ответа · ID ${f.pid}`)),
      h('button', { class: 'btn small', onclick: () => send('friend.cancel', { id: f.id }) }, 'Отменить')));
  }
  if (S.ftab === 'req' && !incoming.length && !outgoing.length) setFtab('list');
  renderRoomInvites();
}
function inviteFriend(f) {
  send('room.invite', { friendId: f.id });
  S.invited[f.id] = Date.now();
  renderRoomInvites();
}
function setFtab(t) {
  S.ftab = t;
  $$('#friend-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.ft === t));
  for (const id of ['list', 'req']) $(`#ft-${id}`).classList.toggle('hidden', id !== t);
}
$$('#friend-tabs button').forEach((b) => b.addEventListener('click', () => setFtab(b.dataset.ft)));

// Одно поле: ID (7 цифр или G + 6 цифр) → заявка сразу; иначе — поиск по нику
const PID_RE = /^[Gg]?\d{5,7}$/;
$('#find-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('#find-q').value.trim().replace(/[\s-]/g, '');
  if (!q) return;
  if (PID_RE.test(q)) { send('friend.addid', { pid: q }); $('#find-q').value = ''; $('#find-results').replaceChildren(); }
  else send('friend.search', { q });
});
function renderFindResults(list) {
  const box = $('#find-results'); box.replaceChildren();
  if (!list.length) { box.append(h('div', { class: 'empty' }, 'Никого не нашли. Лучше добавлять по ID — он точный.')); return; }
  for (const u of list) {
    let action;
    if (u.rel === 'friend') action = h('span', { class: 'muted small' }, 'уже друг');
    else if (u.rel === 'outgoing') action = h('span', { class: 'muted small' }, 'заявка отправлена');
    else action = h('button', { class: 'btn small primary', onclick: (ev) => { send('friend.add', { id: u.id }); ev.target.disabled = true; ev.target.textContent = 'Отправлено'; } }, u.rel === 'incoming' ? 'Принять' : 'Добавить');
    box.append(h('div', { class: 'frow' }, h('span', { class: 'nm' }, u.nick, h('div', { class: 'st' }, `ID ${u.pid}`)), action));
  }
}

// «Мой ID»
async function copyText(text, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg); } catch { prompt('Скопируйте:', text); }
}
$('#btn-myid').addEventListener('click', () => S.me && copyText(S.me.pid, 'ID скопирован — отправьте его другу'));
$('#btn-copyid').addEventListener('click', () => S.me && copyText(S.me.pid, 'ID скопирован — отправьте его другу'));

// ───────────── личные сообщения ─────────────
function openDm(f) {
  S.dmWith = f; S.dmUnread[f.id] = 0;
  $('#dm-title').textContent = f.nick;
  $('#dm-panel').classList.remove('hidden');
  send('dm.history', { with: f.id });
  renderDm(); renderFriends();
}
$('#dm-close').addEventListener('click', () => { S.dmWith = null; $('#dm-panel').classList.add('hidden'); });
$('#dm-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('#dm-input').value.trim();
  if (!v || !S.dmWith) return;
  send('dm', { to: S.dmWith.id, text: v });
  $('#dm-input').value = '';
});
function renderDm() {
  const box = $('#dm-chat'); box.replaceChildren();
  for (const m of S.dmCache[S.dmWith?.id] || []) box.append(h('div', { class: `msg${m.from === S.me.id ? ' mine' : ''}` }, m.text));
  box.scrollTop = box.scrollHeight;
}
function onDm(msg) {
  const other = msg.from === S.me.id ? msg.to : msg.from;
  (S.dmCache[other] = S.dmCache[other] || []).push(msg);
  if (S.dmWith?.id === other) renderDm();
  else if (msg.from !== S.me.id) {
    S.dmUnread[other] = (S.dmUnread[other] || 0) + 1;
    const f = S.friends.friends.find((x) => x.id === other);
    sfx.tone(700, 0.08, 'triangle', 0.06);
    toast(`💬 ${f?.nick || 'Друг'}: ${msg.text.slice(0, 60)}`, { actions: f ? [{ label: 'Ответить', fn: () => openDm(f) }] : [] });
    renderFriends();
  }
}

// ───────────── комната ─────────────
$('#btn-bot').addEventListener('click', () => send('room.bot'));
$('#btn-bot3').addEventListener('click', () => send('room.bot3'));
$('#btn-addbot').addEventListener('click', () => send(S.room?.fill ? 'room.rmbot' : 'room.addbot'));

// ───────────── вкладка «Комнаты» ─────────────
let roomsTimer = null;
function setMenuTab(t) {
  S.menuTab = t;
    clearInterval(roomsTimer);
  if (t === 'rooms') { loadRooms(); roomsTimer = setInterval(() => { if (!document.hidden && !$('#screen-menu').classList.contains('hidden') && document.activeElement !== $('#rooms-q')) loadRooms(); }, 4000); }
}
function loadRooms() { send('rooms.list', { q: $('#rooms-q').value.trim() }); }
$('#rooms-search').addEventListener('submit', (e) => { e.preventDefault(); loadRooms(); });
$('#rooms-refresh').addEventListener('click', loadRooms);
$$('#rc-vis button').forEach((b) => b.addEventListener('click', () => {
  $$('#rc-vis button').forEach((x) => x.classList.toggle('active', x === b));
  $('#rc-hint').textContent = b.dataset.v === '1' ? 'Открытую комнату видят все во вкладке. Закрытая находится только по её ID.' : 'Закрытая комната не показывается в списке: войти можно только по её ID.';
}));
$$('#rc-mode button').forEach((b) => b.addEventListener('click', () => $$('#rc-mode button').forEach((x) => x.classList.toggle('active', x === b))));
$('#room-create-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('#rc-name').value.trim();
  if (name && name.length < 3) { toast('Название комнаты — от 3 до 24 символов.', { err: true }); return; }
  send('room.create', { name, public: $('#rc-vis button.active').dataset.v === '1', mode: Number($('#rc-mode button.active').dataset.m) });
  $('#rc-name').value = '';
});
const fmtMin = (sec) => `${Math.round(sec / 60)} мин`;
function renderRooms(m) {
  const box = $('#rooms-list'); box.replaceChildren();
  if ($('#rooms-q').value.trim() !== String(m.q).trim()) return; // устаревший ответ на прошлый запрос
  if (!m.list.length) {
    box.append(h('div', { class: 'empty' }, m.q ? 'Ничего не найдено. Проверьте название или ID.' : 'Открытых комнат пока нет. Создайте свою ниже!'));
    return;
  }
  for (const r of m.list) {
    const status = r.joinable ? `ждёт игрока · ${fmtMin(r.time)}` : r.phase === 'playing' ? 'идёт игра' : 'комната заполнена';
    box.append(h('div', { class: `room-row${r.joinable ? '' : ' off'}` },
      h('div', { class: 'rr-main' },
        h('div', { class: 'rr-name' }, r.public ? '' : '🔒 ', r.name),
        h('div', { class: 'st' }, `${r.max === 3 ? '🚓 трое' : '👥 двое'} · ${r.players}/${r.max || 2} · хозяин ${r.host.nick} · ID ${r.host.pid} · ${status}`),
        h('div', { class: 'st' }, 'ID комнаты ', h('span', { class: 'code mini' }, r.code))),
      h('button', { class: `btn small${r.joinable ? ' primary' : ''}`, disabled: r.joinable ? false : 'disabled', onclick: () => send('room.join', { code: r.code }) }, 'Войти')));
  }
}
$('#btn-join').addEventListener('click', () => { const c = $('#join-code').value.trim(); if (c) send('room.join', { code: c }); });
$('#join-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btn-join').click(); });
$('#btn-leave').addEventListener('click', () => { stopSpeech(); send('room.leave'); });
$('#btn-leave2').addEventListener('click', () => { if (confirm('Выйти из игры? Раунд будет прерван для всех.')) send('room.leave'); });
$('#btn-copy').addEventListener('click', async () => {
  const link = `${SERVER}/?room=${S.room.code}`;
  try { await navigator.clipboard.writeText(link); toast('Ссылка скопирована — отправьте её другу'); } catch { prompt('Скопируйте ссылку:', link); }
});
$('#btn-copycode').addEventListener('click', () => S.room && copyText(S.room.code, 'Код комнаты скопирован'));
$$('#time-seg button').forEach((b) => b.addEventListener('click', () => send('room.settings', { time: Number(b.dataset.t) })));
$$('#mode-seg button').forEach((b) => b.addEventListener('click', () => send('room.settings', { mode: Number(b.dataset.m) })));
$$('#vis-seg button').forEach((b) => b.addEventListener('click', () => send('room.settings', { public: b.dataset.v === '1' })));
$('#invite-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('#invite-id').value.trim().replace(/[\s-]/g, '');
  if (!v) return;
  if (!PID_RE.test(v)) { toast('Введите ID целиком: 7 цифр (у гостя G и 6 цифр).', { err: true }); return; }
  send('room.invite', { pid: v }); $('#invite-id').value = '';
});
$('#btn-start').addEventListener('click', () => send(S.room?.phase === 'result' ? 'room.next' : 'room.start'));

function onRoom(room) {
  const prev = S.room;
  S.room = room;
  S.serverOffset = room.serverNow - Date.now();
  if (room.phase === 'lobby') { S.game = null; S.result = null; }
    if (!prev || prev.code !== room.code) { S.chat = []; S.unread = 0; renderChat(); }
  route();
  renderRoom();
  voiceSync();
}

const maxP = (r) => r.mode || 2;
function renderRoomInvites() {
  const r = S.room;
  if (!r || !S.me) return;
  const rf = $('#room-friends'); rf.replaceChildren();
  const waiting = r.players.length < maxP(r) && !soloBot(r);
  $('#invite-card').classList.toggle('hidden', !waiting);
  if (!waiting) return;
  const fr = S.friends.friends.slice().sort((a, b) => Number(b.online) - Number(a.online));
  if (!fr.length) rf.append(h('div', { class: 'empty' }, 'Друзей пока нет. Добавьте друга по ID в главном меню или позовите по ID ниже.'));
  for (const f of fr) {
    const can = f.online && !f.inRoom;
    const sent = S.invited[f.id] && Date.now() - S.invited[f.id] < 30000;
    rf.append(h('div', { class: `frow${f.online ? '' : ' off'}` },
      h('span', { class: `dot${f.online ? (f.playing ? ' busy' : ' on') : ''}` }),
      h('span', { class: 'nm' }, f.nick, h('div', { class: 'st' }, statusOf(f))),
      h('button', { class: `btn small${can && !sent ? ' primary' : ''}`, disabled: can && !sent ? false : 'disabled', onclick: () => inviteFriend(f) }, !f.online ? 'не в сети' : f.inRoom ? 'занят' : sent ? 'отправлено ✓' : 'Пригласить')));
  }
}
setInterval(() => { if (S.room && S.room.players.length < maxP(S.room)) renderRoomInvites(); }, 5000);

function renderRoom() {
  const r = S.room;
  if (!r || !S.me) return;
  $('#room-code').textContent = r.code;
  $('#room-name').textContent = soloBot(r) ? (maxP(r) === 3 ? 'Игра с ботами Лисой и Рексом' : 'Игра с ботом Лисой') : (r.name || 'Комната');
  updateMicButtons();
  {
    const hostMe = r.host === S.me.id, ab = $('#btn-addbot');
    const can = hostMe && maxP(r) === 3 && !S.local && r.phase === 'lobby' && (r.fill || (!r.bot && r.players.length === 2));
    ab.classList.toggle('hidden', !can);
    ab.textContent = r.fill ? '🤖 Убрать бота' : '🤖 Добавить бота';
  }
  $('#btn-copy').classList.toggle('hidden', soloBot(r)); $('#btn-copycode').classList.toggle('hidden', soloBot(r));
  const isHost = r.host === S.me.id;
  const box = $('#room-players'); box.replaceChildren();
  const max = maxP(r);
  box.classList.toggle('m3', max === 3);
  const slot = (p) => h('div', { class: `slot${p ? '' : ' empty-slot'}`, 'data-id': p?.id || false },
    p ? h('span', { class: `dot${p.online ? ' on' : ''}` }) : h('span', { class: 'dot' }),
    h('div', { class: 'who' },
      h('b', {}, p ? `${p.nick}${p.id === S.me.id ? ' (вы)' : ''}` : 'Ждём игрока…'),
      h('div', { class: 'st' }, p ? [p.id === r.host ? '👑 хозяин' : 'гость комнаты', p.bot ? ' · ИИ' : '', p.online ? '' : ' · не в сети'].join('') : 'отправьте код, ссылку или ID')));
  for (let i = 0; i < max; i++) box.append(slot(r.players[i]));
  $('#room-wait').classList.toggle('hidden', r.players.length >= max);
  $('#room-wait').textContent = max === 3 ? 'Нужны трое: глухой, немой и дальтоник. Друзья заходят по ссылке или коду.' : 'Ждём второго игрока. Он может зайти по ссылке или коду комнаты.';
  for (const id of ['mode-label', 'mode-seg']) $(`#${id}`).classList.toggle('hidden', soloBot(r) || !!S.local);
  $$('#mode-seg button').forEach((b) => { b.classList.toggle('active', Number(b.dataset.m) === max); b.disabled = !isHost || r.phase !== 'lobby'; });
  renderRoomInvites();
  $$('#time-seg button').forEach((b) => { b.classList.toggle('active', Number(b.dataset.t) === r.settings.time); b.disabled = !isHost || r.phase !== 'lobby'; });
  for (const id of ['vis-label', 'vis-seg']) $(`#${id}`).classList.toggle('hidden', soloBot(r));
  $$('#vis-seg button').forEach((b) => { b.classList.toggle('active', (b.dataset.v === '1') === !!r.public); b.disabled = !isHost || r.phase !== 'lobby'; });
  const start = $('#btn-start');
  if (r.phase === 'result') { start.textContent = '↻ Следующий раунд'; start.disabled = r.players.length < max; }
  else if (r.players.length < max) { start.textContent = max === 3 ? `Ждём игроков… ${r.players.length}/3` : 'Ждём второго игрока…'; start.disabled = true; }
  else { start.textContent = isHost ? '▶ Начать операцию' : 'Хозяин начнёт операцию…'; start.disabled = !isHost; }
  $('#room-score').textContent = r.round ? `Раундов: ${r.round} · обезврежено: ${r.stats.defused} · взрывов: ${r.stats.exploded}` : 'Роли в каждом раунде меняются.';
}

// ───────────── окно «Все комнаты» рядом с лобби ─────────────
function pollAllRooms() { if (!S.local && S.me && !$('#screen-room').classList.contains('hidden')) send('rooms.all'); }
setInterval(() => { if (!document.hidden) pollAllRooms(); }, 4000);
$('#ar-refresh').addEventListener('click', pollAllRooms);
function renderAllRooms(m) {
  const box = $('#ar-list'); box.replaceChildren();
  $('#ar-count').textContent = String(m.total ?? m.list.length);
  if (!m.list.length) { box.append(h('div', { class: 'empty' }, 'Пока нет ни одной комнаты.')); return; }
  for (const r of m.list) {
    const st = r.mine ? 'вы здесь' : r.phase === 'playing' ? 'идёт игра' : r.joinable ? 'ждёт игроков' : r.players >= r.max ? 'заполнена' : 'закрытая';
    box.append(h('div', { class: `room-row${r.joinable ? '' : ' off'}` },
      h('div', { class: 'rr-main' },
        h('div', { class: 'rr-name' }, r.public ? '' : '🔒 ', r.name),
        h('div', { class: 'st' }, `${r.max === 3 ? '🚓' : '👥'} ${r.players}/${r.max} · ${st} · ${r.host.nick}`)),
      r.joinable ? h('button', { class: 'btn small primary', onclick: () => send('room.join', { code: r.code }) }, 'Войти') : null));
  }
}

// ───────────── чат комнаты ─────────────
function mountChat(listId) {
  const list = $(`#${listId}`);
  const form = h('form', { class: 'chat-form' }, h('input', { maxlength: 300, placeholder: 'Сообщение…', autocomplete: 'off' }), h('button', { class: 'btn', type: 'submit' }, '➤'));
  form.addEventListener('submit', (e) => { e.preventDefault(); const i = form.querySelector('input'); const v = i.value.trim(); if (v) send('chat', { text: v }); i.value = ''; });
  list.after(form);
}
mountChat('chat-lobby'); mountChat('chat-game');

function chatLine(m) {
  if (m.sys) return h('div', { class: 'msg sys' }, m.text);
  const mine = m.from === S.me?.id;
  return h('div', { class: `msg${mine ? ' mine' : ''}` }, mine ? null : h('small', {}, m.bot ? `${m.nick} · ИИ` : m.nick), m.voice ? '🎤 ' : '', m.text);
}
function renderChat() {
  for (const id of ['chat-lobby', 'chat-game']) {
    const box = $(`#${id}`); box.replaceChildren(...S.chat.map(chatLine), ...(S.typing && S.room?.bot ? [h('div', { class: 'msg sys' }, maxP(S.room) === 3 ? 'Боты печатают…' : 'Лиса печатает…')] : [])); box.scrollTop = box.scrollHeight;
  }
}
function addChat(msg) {
  S.chat.push(msg);
  renderChat();
  const panelOpen = !$('#chat-panel').classList.contains('hidden');
  if (msg.from !== S.me.id) {
    sfx.tone(600, 0.06, 'triangle', 0.05);
    if (!$('#screen-game').classList.contains('hidden') && !panelOpen) { S.unread += 1; $('#chat-unread').textContent = String(S.unread); }
  }
}
$('#chat-toggle').addEventListener('click', () => {
  $('#chat-panel').classList.toggle('hidden');
  S.unread = 0; $('#chat-unread').textContent = '';
  renderChat();
});

// ───────────── игра ─────────────
const fmt = (sec) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;

function onGameStart(m) {
  S.game = m; S.result = null; S.sel = -1;
  S.serverOffset = m.now - Date.now();
  document.body.classList.toggle('mute-role', m.mode === 3 && m.role === 'mute');
  if (m.mode === 3 && m.role === 'mute') { micOff(); if (voice.mode === 'talk') toast('Вы немой в этом раунде: микрофон временно не передаётся 🤐', { ttl: 3000 }); }
  applyHear();
  closeOverlays();
  $('#vignette').className = '';
  route();
  buildHud();
  $('#hud-chat-wrap').classList.toggle('hidden', m.mode === 3 && m.role === 'defuser');
  buildThrow();
}

// ───────────── бросаем предметы ─────────────
const THROW_ITEMS = [['chips', '🍟', 'чипсы'], ['soda', '🥤', 'газировку'], ['pizza', '🍕', 'пиццу'], ['tomato', '🍅', 'помидор'], ['paper', '📄', 'бумажный комок'], ['donut', '🍩', 'пончик']];
const throwSt = { to: null, last: 0, open: false };
function throwTargets() {
  const g = S.game; if (!g) return [];
  if (g.mode === 3) return (g.team || []).filter((p) => p.id !== g.me).map((p) => ({ id: p.id, nick: p.nick }));
  return g.partnerId ? [{ id: g.partnerId, nick: g.partner }] : [];
}
function buildThrow() {
  $('#throw-box')?.remove();
  const tg = throwTargets(); if (!tg.length) return;
  if (!tg.some((t) => t.id === throwSt.to)) throwSt.to = tg[0].id;
  const box = h('div', { id: 'throw-box', class: 'throw-box' });
  const panel = h('div', { class: 'throw-panel hidden' });
  const render = () => {
    panel.replaceChildren();
    if (tg.length > 1) panel.append(h('div', { class: 'throw-targets' }, tg.map((t) => h('button', { class: `btn mini${t.id === throwSt.to ? ' primary' : ''}`, onclick: () => { throwSt.to = t.id; render(); } }, t.nick))));
    panel.append(h('div', { class: 'throw-items' }, THROW_ITEMS.map(([k, ic, nm]) => h('button', { class: 'btn throw-it', title: nm, onclick: () => doThrow(k) }, ic))));
  };
  render();
  const tgl = h('button', { class: 'icon-btn', title: 'Бросить в друга', onclick: () => { panel.classList.toggle('hidden'); } }, '🎯');
  box.append(panel, tgl);
  $('#screen-game').append(box);
}
function doThrow(kind) {
  const now = Date.now();
  if (now - throwSt.last < 1200) return;
  if (!throwSt.to) return;
  throwSt.last = now;
  send('throw', { to: throwSt.to, kind });
  const bx = $('#throw-box'); bx?.classList.add('cool'); setTimeout(() => bx?.classList.remove('cool'), 1200);
}
function splat(ic) {
  const d = h('div', { class: 'splat' }, ic); document.body.append(d);
  setTimeout(() => d.classList.add('fade'), 900); setTimeout(() => d.remove(), 1700);
}
function onThrow(m) {
  const g = S.game; if (!g || !S.me) return;
  const key = (id) => (id === S.me.id ? 'me' : id);
  const info = THROW_ITEMS.find((x) => x[0] === m.kind);
  if (S.stage?.throwItem) {
    // в 3p сцена знает себя по g.me, в 2p — по 'me'
    const k3 = (id) => (g.mode === 3 ? id : key(id));
    try { S.stage.throwItem(m.kind, k3(m.from), k3(m.to)); } catch (e) { console.error(e); }
  }
  if (m.to === S.me.id) setTimeout(() => splat(info ? info[1] : '🎯'), 1250);
  if (m.to === S.me.id) toast(`${m.nick} бросил(а) в вас ${info ? info[1] : '🎯'}`, { ttl: 1800 });
}

function buildHud() {
  const g = S.game;
  const acts = $('#hud-actions'); acts.replaceChildren();
  $('#chat-panel').classList.add('hidden');
  const hint = $('#hint-toast'); hint.classList.remove('fade');
  if (g.mode === 3) { buildHud3(g, acts, hint); return; }
  if (g.role === 'defuser') {
    $('#hud-role').textContent = '✂ РОЛЬ: САПЁР · видишь всё чёрно-белым';
    acts.append(h('div', { class: 'pill', id: 'wire-info' }, 'Бирки слева направо: ', g.wires.map((w) => `${w.pos + 1}) ${GLYPH[w.symbol]} ${SYM_NAME[w.symbol]}`).join('  ·  ')));
    acts.append(h('button', { class: 'btn danger big hidden', id: 'btn-cut', onclick: doCut }, '✂ Перерезать'));
    if (!S.stage) for (const w of g.wires) acts.append(h('button', { class: 'btn', onclick: () => onWireSelect(w.pos) }, `Провод ${w.pos + 1}`));
    hint.textContent = 'Крутите бомбу. Расскажите партнёру, какие бирки висят на проводах слева направо. Он скажет, какой резать.';
  } else {
    $('#hud-role').textContent = '📄 РОЛЬ: РАЗВЕДЧИК · у тебя бумажка';
    acts.append(h('button', { class: 'btn primary big', onclick: openPaper }, '📄 Открыть бумажку'));
    hint.textContent = 'Бомбу вы не видите. Спросите сапёра про бирки на проводах слева направо и решите загадки.';
    setTimeout(openPaper, 700);
  }
  setTimeout(() => hint.classList.add('fade'), 12000);
  updateMicButtons();
}

function renderGestureInfo() {
  const el = $('#gesture-info'); if (!el) return;
  const p = S.game?.gesture ?? -1;
  el.textContent = p >= 0 ? `Немой показывает: ${'☝✌🤟'[p]} — это провод №${p + 1} слева` : 'Немой пока ничего не показывает';
  $$('.gbtn').forEach((b) => b.classList.toggle('active', Number(b.dataset.p) === p));
}
function buildHud3(g, acts, hint) {
  const names = { defuser: 'ДАЛЬТОНИК', intel: 'ГЛУХОЙ', mute: 'НЕМОЙ' };
  const others = g.team.filter((p) => p.id !== g.me).map((p) => `${p.nick} — ${names[p.role].toLowerCase()}`).join(' · ');
  if (g.role === 'defuser') {
    $('#hud-role').textContent = '✂ ДАЛЬТОНИК · всё чёрно-белое, слышишь и говоришь';
    acts.append(h('div', { class: 'pill', id: 'wire-info' }, 'Бирки слева направо: ', g.wires.map((w) => `${w.pos + 1}) ${GLYPH[w.symbol]} ${SYM_NAME[w.symbol]}`).join('  ·  ')));
    acts.append(h('div', { class: 'pill', id: 'gesture-info' }, ''));
    acts.append(h('button', { class: 'btn danger big hidden', id: 'btn-cut', onclick: doCut }, '✂ Перерезать'));
    if (!S.stage) for (const w of g.wires) acts.append(h('button', { class: 'btn', onclick: () => onWireSelect(w.pos) }, `Провод ${w.pos + 1}`));
    hint.textContent = `Только ты видишь бомбу. Назови бирки вслух — немой услышит. Он покажет пальцами нужный провод. ${others}`;
  } else if (g.role === 'intel') {
    $('#hud-role').textContent = '📄 ГЛУХОЙ · ничего не слышишь и не читаешь чат';
    acts.append(h('button', { class: 'btn primary big', onclick: openPaper }, '📄 Открыть бумажку'));
    hint.textContent = `У тебя записка. Ты говоришь в микрофон — немой и дальтоник слышат тебя, но ты их нет. Расскажи всё немому. ${others}`;
    setTimeout(openPaper, 700);
  } else {
    $('#hud-role').textContent = '🤐 НЕМОЙ · слышишь всех, но молчишь и не пишешь';
    acts.append(h('div', { class: 'pill', id: 'gesture-info' }, ''));
    for (const [p, label] of [[0, '☝ 1'], [1, '✌ 2'], [2, '🤟 3'], [-1, '✋ опустить']]) {
      acts.append(h('button', { class: 'btn gbtn', 'data-p': p, onclick: () => { S.game.gesture = p; S.stage?.setGesture?.(p); send('gesture', { pos: p }); renderGestureInfo(); } }, label));
    }
    hint.textContent = `Слушай глухого (у него записка) и дальтоника (видит бомбу и бирки). Реши, какой провод резать, и покажи его пальцами. ${others}`;
  }
  renderGestureInfo();
  if (g.role === 'mute') $('#gesture-info').textContent = 'Покажи номер провода слева направо';
  setTimeout(() => hint.classList.add('fade'), 14000);
  updateMicButtons();
}

function onWireSelect(i) {
  S.sel = i;
  const b = $('#btn-cut');
  if (!b) return;
  b.classList.toggle('hidden', i < 0);
  b.textContent = `✂ Перерезать провод №${i + 1}`;
}
function doCut() {
  if (S.sel < 0 || S.result) return;
  const idx = S.sel;
  $('#btn-cut').disabled = true;
  // В сюжете без щипцов провод перекусывается долго, и таймер всё это время идёт.
  const delay = Story?.pendingBomb() ? Story.cutDelay() : 0;
  if (delay > 1) {
    const bar = h('div', { class: 'cutbar' }, h('i', {}));
    $('#hud-actions').append(bar);
    toast('Перекусываем провод… Купите щипцы в магазине сюжета — будет быстрее.', { ttl: delay * 1000 });
    bar.firstChild.style.transition = `width ${delay}s linear`;
    requestAnimationFrame(() => { bar.firstChild.style.width = '100%'; });
    setTimeout(() => { bar.remove(); if (!S.result) { sfx.snip(); send('game.cut', { index: idx }); } }, delay * 1000);
    return;
  }
  sfx.snip();
  send('game.cut', { index: idx });
}

function openPaper() {
  const intel = S.game?.intel;
  if (!intel) return;
  const chip = (c) => h('span', { class: 'chip', style: `background:${c.hex}` }, c.name);
  $('#paper-colors').replaceChildren(...intel.colors.flatMap((c, i) => (i ? [', ', chip(c)] : [chip(c)])));
  $('#paper-target').replaceChildren(chip(intel.target));
  $('#paper-riddles').replaceChildren(...intel.riddles.map((t) => h('li', {}, t)));
  $('#paper-overlay').classList.remove('hidden');
}
$('#paper-close').addEventListener('click', () => $('#paper-overlay').classList.add('hidden'));
$('#paper-overlay').addEventListener('click', (e) => { if (e.target.id === 'paper-overlay') e.target.classList.add('hidden'); });

function openHelp() { $('#help-overlay').classList.remove('hidden'); }
for (const id of ['btn-help', 'btn-help2', 'btn-help3']) $(`#${id}`).addEventListener('click', openHelp);
$('#help-close').addEventListener('click', () => $('#help-overlay').classList.add('hidden'));
$('#help-overlay').addEventListener('click', (e) => { if (e.target.id === 'help-overlay') e.target.classList.add('hidden'); });

// таймер
let lastSec = -1;
setInterval(() => {
  const g = S.game;
  if (!g || S.result) return;
  const rem = Math.max(0, Math.ceil((g.endsAt - (Date.now() + S.serverOffset)) / 1000));
  const t = $('#hud-timer');
  t.textContent = fmt(rem);
  t.classList.toggle('low', rem <= 30);
  if (g.role === 'defuser') S.stage?.setTime(fmt(rem));
  if (rem !== lastSec) { lastSec = rem; if (rem <= 30 && rem > 0) sfx.tick(); }
}, 200);

function onResult(m) {
  if (!S.game) return;
  S.result = m;
  document.body.classList.remove('mute-role');
  applyHear();
  $('#paper-overlay').classList.add('hidden');
  $('#btn-cut')?.classList.add('hidden');
  if (S.me) { S.me = m.me; renderMe(); }
  if (S.game.role === 'defuser' || S.game.mode === 3) S.stage?.playResult?.(m.outcome, m.cutIndex);
  else S.stage?.playResult?.(m.outcome);
  if (m.outcome === 'defused') sfx.win();
  else { sfx.boom(); const v = $('#vignette'); v.className = ''; void v.offsetWidth; v.className = 'boom'; }
  $('#hud-timer').textContent = m.outcome === 'defused' ? 'SAFE' : 'BOOM';
  setTimeout(() => showResult(m), S.stage ? (m.outcome === 'defused' ? 1800 : 2300) : 0);
}

function showResult(m) {
  if (S.result !== m) return;
  const title = $('#res-title');
  title.textContent = m.outcome === 'defused' ? 'БОМБА ОБЕЗВРЕЖЕНА' : m.outcome === 'timeout' ? 'ВРЕМЯ ВЫШЛО' : 'ВЗРЫВ';
  title.className = m.outcome === 'defused' ? 'ok' : 'bad';
  $('#res-sub').textContent = `Нужно было резать ${m.reveal.target} провод — №${m.reveal.targetPos + 1} слева.`;
  const table = $('#res-table'); table.replaceChildren(h('tr', {}, h('th', {}, '№'), h('th', {}, 'Цвет'), h('th', {}, 'Бирка')));
  for (const w of m.reveal.wires) {
    table.append(h('tr', { class: w.pos === m.reveal.targetPos ? 'target' : '' }, h('td', {}, w.pos + 1),
      h('td', {}, h('span', { class: 'chip', style: `background:${w.color.hex}` }, w.color.name)), h('td', {}, `${GLYPH[w.symbol]} ${SYM_NAME[w.symbol]}`)));
  }
  $('#res-stats').textContent = `Команда: обезврежено ${m.stats.defused} · взрывов ${m.stats.exploded}`;
  $('#result-overlay').classList.remove('hidden');
  Story?.decorateResult(m);
}
$('#btn-next').addEventListener('click', () => { if (Story?.afterDefuse()) return; send('room.next'); });
$('#btn-tolobby').addEventListener('click', () => send('room.lobby'));

// ───────────── звук/кнопки ─────────────
function syncMute() { $('#btn-mute').textContent = sfx.muted ? '🔇 Звук выключен' : '🔊 Звук включён'; }
$('#btn-mute').addEventListener('click', () => { sfx.muted = !sfx.muted; localStorage.setItem('muted', sfx.muted ? '1' : '0'); syncMute(); music.apply(); });
syncMute();

// ───────────── голос (WebRTC, сетка «каждый с каждым», сигналинг через наш сервер) ─────────────
// Слышать друзей можно БЕЗ своего микрофона: связь поднимается сама, как только игроки в одной комнате.
// Микрофон — отдельный переключатель: звук подменяется на лету (replaceTrack) без нового соединения.
const voice = { stream: null, track: null, on: false, peers: new Map(), early: new Map(), hiAt: new Map(), ice: [{ urls: 'stun:stun.l.google.com:19302' }], meters: new Map(), ctx: null };
const isHost = () => !!S.room && S.room.host === S.me?.id;
const liveRole = () => (S.room?.mode === 3 && S.room.phase === 'playing' && S.game?.mode === 3 && !S.result ? S.game.role : null);
// Три режима микрофона (как в Standoff 2): off — ни слышно, ни говорить; listen — слышите, но вас нет; talk — слышите и говорите.
const MIC_MODES = {
  off: { icon: '🔇', name: 'Выключен', desc: 'Вы не слышите друзей и они не слышат вас' },
  listen: { icon: '🎧', name: 'Только слушать', desc: 'Вы слышите друзей, вас не слышно' },
  talk: { icon: '🎤', name: 'Слушать и говорить', desc: 'Вы слышите друзей и вас слышат' },
};
voice.mode = (() => { try { const v = localStorage.getItem('pref:micmode'); return MIC_MODES[v] ? v : 'listen'; } catch { return 'listen'; } })();
const canTalk = () => voice.mode === 'talk' && liveRole() !== 'mute';
const canHear = () => voice.mode !== 'off' && liveRole() !== 'intel';

function updateMicButtons() {
  const md = MIC_MODES[voice.mode], talking = voice.on || speech.on;
  for (const id of ['btn-mic', 'btn-mic2']) {
    const el = $(`#${id}`);
    el.classList.toggle('on', talking); el.classList.toggle('listen', voice.mode === 'listen'); el.classList.toggle('off', voice.mode === 'off' || liveRole() === 'mute');
    el.dataset.mode = voice.mode; el.title = `Микрофон: ${md.name}`;
  }
  $('#btn-mic2').textContent = md.icon;
  $('#btn-mic').textContent = `${md.icon} ${md.name}`;
}
function applyHear() { for (const p of voice.peers.values()) p.audio.muted = !canHear(); updateMicButtons(); }

function ensureCtx() {
  if (!voice.ctx) { try { voice.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { /* нет звука */ } }
  voice.ctx?.resume?.();
  return voice.ctx;
}
function meter(key, stream) {
  const ctx = ensureCtx(); if (!ctx || voice.meters.has(key)) return;
  try {
    const an = ctx.createAnalyser(); an.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(an);
    voice.meters.set(key, { an, buf: new Uint8Array(an.fftSize), on: false });
  } catch { /* не критично */ }
}
function unmeter(key) { voice.meters.delete(key); markSpeaking(key, false); }
function markSpeaking(key, on) {
  const id = key === 'me' ? S.me?.id : key;
  $$(`.slot[data-id="${id}"]`).forEach((e) => e.classList.toggle('speaking', on));
  if (key !== 'me') S.stage?.setSpeaking?.(key, on);
}
setInterval(() => {
  for (const [key, m] of voice.meters) {
    m.an.getByteTimeDomainData(m.buf);
    let sum = 0; for (const v of m.buf) { const d = (v - 128) / 128; sum += d * d; }
    const rms = Math.sqrt(sum / m.buf.length);
    if (key === 'me') for (const id of ['btn-mic', 'btn-mic2']) $(`#${id}`).style.setProperty('--lvl', String(Math.min(1, rms * 8).toFixed(2)));
    const on = rms > 0.035;
    if (on !== m.on) { m.on = on; markSpeaking(key, on); }
  }
}, 120);

function dropPeer(id) {
  const p = voice.peers.get(id); if (!p) return;
  voice.peers.delete(id); unmeter(id);
  try { p.pc.close(); } catch { /* ok */ }
  p.audio.srcObject = null; p.audio.remove();
}
function newPeer(id) {
  dropPeer(id);
  const pc = new RTCPeerConnection({ iceServers: voice.ice, iceCandidatePoolSize: 2 });
  const audio = h('audio', { autoplay: true, playsinline: true });
  audio.style.display = 'none'; document.body.append(audio);
  const peer = { id, pc, tr: null, pending: voice.early.get(id) || [], audio, announced: false };
  voice.early.delete(id);
  voice.peers.set(id, peer);
  pc.onicecandidate = (e) => { if (e.candidate) send('rtc', { to: id, data: { kind: 'ice', candidate: e.candidate } }); };
  pc.ontrack = (e) => {
    const stream = e.streams[0] || new MediaStream([e.track]);
    audio.srcObject = stream; audio.muted = !canHear();
    audio.play?.().catch(() => { if (canHear()) toast('🔊 Коснитесь экрана, чтобы включить звук друга', { ttl: 4000 }); });
    meter(id, stream);
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected' && !peer.announced) { peer.announced = true; const n = S.room?.players.find((x) => x.id === id)?.nick; if (n) toast(`🔊 Голосовая связь с ${n}: ${voice.mode === 'talk' ? 'слышите друг друга' : voice.mode === 'listen' ? 'вы слышите его, вас не слышно' : 'ваш микрофон выключен'}`, { ttl: 3500 }); }
    if (pc.connectionState === 'failed') setTimeout(voiceSync, 1500);
    // «disconnected» бывает при смене сети (Wi‑Fi ↔ мобильный): если не восстановилось за 5 с — пересоздаём связь
    if (pc.connectionState === 'disconnected') setTimeout(() => { if (voice.peers.get(id) === peer && pc.connectionState === 'disconnected') { dropPeer(id); voiceSync(); } }, 5000);
  };
  return peer;
}
function attachTrack(peer) {
  if (!peer.tr) return;
  peer.tr.direction = 'sendrecv';
  peer.tr.sender.replaceTrack(voice.on && canTalk() ? voice.track : null).catch(() => {});
}
async function startPeer(id) {
  const peer = newPeer(id);
  peer.tr = peer.pc.addTransceiver('audio', { direction: 'sendrecv' });
  attachTrack(peer);
  await peer.pc.setLocalDescription(await peer.pc.createOffer());
  send('rtc', { to: id, data: { kind: 'offer', sdp: peer.pc.localDescription } });
}
async function flushIce(peer) { for (const c of peer.pending) { try { await peer.pc.addIceCandidate(c); } catch { /* ok */ } } peer.pending = []; }
async function onRtc(m) {
  const id = m.from, d = m.data || {};
  if (!id || !S.room || soloBot(S.room) || !S.me) return;
  try {
    if (d.kind === 'hi') { if (S.me.id < id) await startPeer(id); }
    else if (d.kind === 'offer') {
      const peer = newPeer(id);
      await peer.pc.setRemoteDescription(d.sdp);
      peer.tr = peer.pc.getTransceivers().find((t) => t.receiver.track.kind === 'audio') || null;
      attachTrack(peer);
      await flushIce(peer);
      await peer.pc.setLocalDescription(await peer.pc.createAnswer());
      send('rtc', { to: id, data: { kind: 'answer', sdp: peer.pc.localDescription } });
    } else if (d.kind === 'answer') {
      const peer = voice.peers.get(id);
      if (peer && !peer.pc.currentRemoteDescription) { await peer.pc.setRemoteDescription(d.sdp); await flushIce(peer); }
    } else if (d.kind === 'ice' && d.candidate) {
      const peer = voice.peers.get(id);
      if (peer?.pc.remoteDescription) { try { await peer.pc.addIceCandidate(d.candidate); } catch { /* ok */ } }
      else if (peer) peer.pending.push(d.candidate);
      else voice.early.set(id, [...(voice.early.get(id) || []), d.candidate]);
    }
  } catch (e) { console.error('rtc', e); }
}
/** Согласовать соединения с теми, кто сейчас в комнате. Инициатор — игрок с меньшим ID. */
function voiceSync() {
  const r = S.room;
  if (S.local || !r || soloBot(r) || !S.me) { for (const id of [...voice.peers.keys()]) dropPeer(id); return; }
  const ids = r.players.filter((p) => p.id !== S.me.id && p.online && !p.bot).map((p) => p.id);
  for (const id of [...voice.peers.keys()]) if (!ids.includes(id)) dropPeer(id);
  for (const id of ids) {
    const p = voice.peers.get(id);
    if (p && !['failed', 'closed'].includes(p.pc.connectionState)) continue;
    if (S.me.id < id) startPeer(id).catch((e) => console.error('offer', e));
    else if (Date.now() - (voice.hiAt.get(id) || 0) > 3000) { voice.hiAt.set(id, Date.now()); send('rtc', { to: id, data: { kind: 'hi' } }); }
  }
}
setInterval(() => { if (S.room && !soloBot(S.room)) voiceSync(); }, 6000);
addEventListener('pointerup', () => { ensureCtx(); for (const p of voice.peers.values()) p.audio.play?.().catch(() => {}); }, { passive: true });

function micOff() {
  if (!voice.on && !voice.track) return;
  voice.on = false;
  for (const p of voice.peers.values()) p.tr?.sender.replaceTrack(null).catch(() => {});
  voice.stream?.getTracks().forEach((t) => t.stop());
  voice.stream = null; voice.track = null; unmeter('me'); updateMicButtons();
}
function stopVoice() { micOff(); for (const id of [...voice.peers.keys()]) dropPeer(id); voice.early.clear(); updateMicButtons(); }
/** Захват микрофона. Возвращает true, если звук пошёл. */
async function micStart() {
  sfx.init(); ensureCtx();
  if (voice.on && voice.track?.readyState === 'live') return true;
  if (!navigator.mediaDevices?.getUserMedia) { toast('Браузер не даёт доступ к микрофону (нужен HTTPS). Слушать других можно и без него.', { err: true, ttl: 6000 }); return false; }
  try {
    try { voice.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }); }
    catch (e) { if (e?.name === 'NotAllowedError' || e?.name === 'NotFoundError') throw e; voice.stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  } catch (e) {
    const why = e?.name === 'NotAllowedError' ? 'Микрофон запрещён: разрешите его в настройках браузера/приложения для этого сайта.'
      : e?.name === 'NotFoundError' ? 'Микрофон не найден на устройстве.' : 'Не удалось включить микрофон.';
    toast(`${why} Включён режим «Только слушать».`, { err: true, ttl: 6000 }); return false;
  }
  voice.track = voice.stream.getAudioTracks()[0]; voice.on = true;
  voice.track.onended = () => { if (voice.on) { micOff(); setMicMode('listen', { quiet: true }); toast('Микрофон отключился (его занял другой звук или приложение). Выберите «Слушать и говорить» снова.', { err: true }); } };
  for (const p of voice.peers.values()) attachTrack(p);
  meter('me', voice.stream);
  return true;
}
/** Переключение режима. В комнатах с ботом «говорить» = распознавание речи → текст. */
async function setMicMode(mode, { quiet = false } = {}) {
  if (!MIC_MODES[mode]) return;
  sfx.init(); ensureCtx();
  if (mode === 'talk' && liveRole() === 'mute') { toast('Вы немой: говорить нельзя 🤐 — показывайте жестами. Включён режим «Только слушать».'); mode = 'listen'; }
  if (mode === 'talk') {
    if (soloBot(S.room)) { voice.mode = 'talk'; if (!speech.on) toggleSpeech(); if (!speech.on) mode = 'listen'; }
    else if (!(await micStart())) mode = 'listen';
  }
  voice.mode = mode;
  try { localStorage.setItem('pref:micmode', mode); } catch { /* ok */ }
  if (mode !== 'talk') { micOff(); if (speech.on) stopSpeech(); }
  for (const p of voice.peers.values()) attachTrack(p);
  applyHear();
  if (!quiet) toast(`${MIC_MODES[mode].icon} ${MIC_MODES[mode].name}: ${MIC_MODES[mode].desc}.`, { ttl: 3200 });
}
function openMicMenu(anchor) {
  document.getElementById('mic-menu')?.remove();
  const menu = document.createElement('div'); menu.id = 'mic-menu';
  const close = () => { menu.remove(); document.removeEventListener('pointerdown', away, true); };
  const away = (e) => { if (!menu.contains(e.target) && e.target !== anchor) close(); };
  for (const [key, md] of Object.entries(MIC_MODES)) {
    const b = document.createElement('button');
    b.className = `mm${voice.mode === key ? ' sel' : ''}`;
    b.innerHTML = `<span class="mi">${md.icon}</span><span class="mt"><b>${md.name}</b><small>${md.desc}</small></span><span class="ck">${voice.mode === key ? '✓' : ''}</span>`;
    b.addEventListener('click', () => { close(); setMicMode(key); });
    menu.appendChild(b);
  }
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect(), mh = menu.offsetHeight, mw = menu.offsetWidth;
  menu.style.left = `${Math.max(6, Math.min(innerWidth - mw - 6, r.right - mw))}px`;
  menu.style.top = `${r.top - mh - 6 > 6 ? r.top - mh - 6 : Math.min(innerHeight - mh - 6, r.bottom + 6)}px`;
  setTimeout(() => document.addEventListener('pointerdown', away, true), 0);
}
// ───────────── голос с ботом: распознавание речи → текст → ответ Лисы письменно ─────────────
const speech = { rec: null, on: false };
function stopSpeech() {
  speech.on = false;
  try { speech.rec?.stop(); } catch { /* ok */ }
  speech.rec = null;
  $('#speech-live').classList.add('hidden');
  updateMicButtons();
}
function toggleSpeech() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { toast('Распознавание речи не поддерживается этим браузером. В Chrome/Edge и Safari работает; в части приложений — нет. Пишите в чат.', { err: true, ttl: 7000 }); return; }
  if (!canTalk()) { toast('Вы немой: говорить нельзя 🤐 — показывайте жестами.'); return; }
  if (speech.on) { stopSpeech(); return; }
  const rec = new SR();
  rec.lang = 'ru-RU'; rec.continuous = true; rec.interimResults = true;
  const live = $('#speech-live');
  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) { const t = r[0].transcript.trim(); if (t) send('chat', { text: t, voice: true }); interim = ''; }
      else interim += r[0].transcript;
    }
    live.textContent = interim ? `🎤 ${interim}` : '🎤 слушаю…';
  };
  rec.onerror = (e) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { toast('Нет доступа к микрофону. Разрешите его в настройках браузера (нужен HTTPS).', { err: true }); stopSpeech(); }
  };
  rec.onend = () => { if (speech.on && speech.rec === rec) { try { rec.start(); } catch { /* перезапуск */ } } };
  try { rec.start(); } catch { toast('Не удалось включить микрофон', { err: true }); return; }
  speech.rec = rec; speech.on = true;
  live.textContent = '🎤 слушаю…'; live.classList.remove('hidden');
  updateMicButtons();
}
const micClick = (e) => openMicMenu(e.currentTarget);
// поворот головы: шлём камеру игрока остальным в комнате
let lastLook = { yaw: 9, pitch: 9 };
setInterval(() => {
  if (!S.game || S.result || !S.stage?.getLook) return;
  const l = S.stage.getLook();
  if (Math.abs(l.yaw - lastLook.yaw) + Math.abs(l.pitch - lastLook.pitch) < 0.02) return;
  lastLook = l; send('look', { yaw: +l.yaw.toFixed(3), pitch: +l.pitch.toFixed(3) });
}, 120);
$('#btn-mic').addEventListener('click', micClick);
$('#btn-mic2').addEventListener('click', micClick);
updateMicButtons();

// ───────────── старт ─────────────
$('#chat-toggle').addEventListener('click', () => {}, { passive: true });
setMode('login');
await initOauth();

// возврат из OAuth Яндекса: токен приходит в #hash
const hashParams = new URLSearchParams(location.hash.slice(1));
if (hashParams.get('access_token')) {
  const tok = hashParams.get('access_token');
  history.replaceState(null, '', location.pathname + location.search);
  await oauth('yandex', { access_token: tok });
} else if (new URLSearchParams(location.search).get('code') && new URLSearchParams(location.search).get('device_id')) {
  // возврат из VK ID: код приходит в ?query, проверяем его на сервере
  const qs = new URLSearchParams(location.search);
  let p = {}; try { p = JSON.parse(sessionStorage.getItem('vk:pkce') || '{}'); sessionStorage.removeItem('vk:pkce'); } catch { /* ignore */ }
  history.replaceState(null, '', location.pathname);
  if (p.state && p.state === qs.get('state')) {
    await oauth('vk', { code: qs.get('code'), code_verifier: p.verifier, device_id: qs.get('device_id'), state: qs.get('state'), redirect_uri: `${location.origin}/` });
  } else { $('#auth-error').textContent = 'Вход через VK не удался: устаревшая ссылка. Нажмите ещё раз.'; route(); }
} else if (S.token) {
  connect();
  setTimeout(() => { if (!S.me) route(); }, 4000);
} else {
  route();
}

// горизонтальный режим: пробуем зафиксировать (работает в APK/PWA/полноэкранном режиме)
// Автоповорот в горизонтальное положение. Браузер разрешает его только после касания пользователя и в полноэкранном
// режиме: на первом же касании входим в полный экран и блокируем ландшафт (Android Chrome/Яндекс). В APK и
// установленном PWA блокировка работает сразу. iPhone (Safari) блокировку не поддерживает: там остаётся подсказка «Поверните».
let landscapeLocked = false;
async function goLandscape() {
  if (landscapeLocked || !screen.orientation?.lock) return;
  try {
    try { await screen.orientation.lock('landscape'); landscapeLocked = true; return; } catch { /* нужен полный экран */ }
    const el = document.documentElement;
    if (!document.fullscreenElement && el.requestFullscreen) await el.requestFullscreen({ navigationUI: 'hide' });
    await screen.orientation.lock('landscape');
    landscapeLocked = true;
  } catch { /* не поддерживается — остаётся подсказка о повороте */ }
}
addEventListener('pointerup', () => { goLandscape(); }, { passive: true });
$('#rotate').addEventListener('click', goLandscape);
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) landscapeLocked = false; });

// ───────────── качество графики и FPS ─────────────
const QNAMES = { auto: 'Авто', 0: 'Низкое', 1: 'Среднее', 2: 'Высокое', 3: 'Ультра' };
let qpref = localStorage.getItem('quality') || 'auto';
$$('.q-btn').forEach((b) => b.addEventListener('click', () => {
  const order = ['auto', '0', '1', '2', '3'];
  qpref = order[(order.indexOf(qpref) + 1) % order.length];
  Scenes?.setQualityPref(qpref);
  S.stage?.setPref(qpref);
  toast(`Графика: ${QNAMES[qpref]}${qpref === 'auto' ? ' (подстраивается под устройство)' : ''}`);
  syncSettings();
}));
Scenes?.setFpsHook((fps, level, auto) => { $('#fps').textContent = `${Math.round(fps)} FPS · ${auto ? 'авто: ' : ''}${QNAMES[level]}`; });

// ───────────── сюжетный режим ─────────────
var Story = null;
if (StoryMod) {
  Story = StoryMod.createStoryUI({ $, $$, h, S, send, toast, sfx, Scenes, show, route, disposeStage, ensureStage });
  $('#btn-story').addEventListener('click', () => Story.open());
} else $('#btn-story').classList.add('hidden');

// ───────────── HUD-меню с категориями ─────────────
const HUD = {
  play: { subs: [['Игра', 'modes'], ['Войти по ID', 'join']] },
  friends: { subs: [['Мои друзья', 'friends', 'list'], ['Заявки', 'friends', 'req'], ['Добавить друга', 'addfriend']] },
  rooms: { subs: [['Список комнат', 'roomlist'], ['Создать комнату', 'roomnew']], tab: 'rooms' },
  profile: { subs: [['Мой ID', 'myid'], ['Аккаунт', 'account']] },
  settings: { subs: [['Графика', 'gfx'], ['Звук и музыка', 'snd'], ['Управление', 'ctl'], ['Как играть', 'help']] },
};
let hudCat = null;
function hudPane(p, ft) {
  $$('#hud-panel .hp').forEach((x) => x.classList.toggle('hidden', x.dataset.p !== p));
  if (ft) setFtab(ft);
}
function hudOpen(cat, idx = 0) {
  if (cat === 'exit') { $('#btn-logout').click(); return; }
  const c = HUD[cat]; if (!c) return;
  hudCat = cat;
  $$('#hud-cats button').forEach((b) => b.classList.toggle('active', b.dataset.cat === cat));
  setMenuTab(c.tab || 'play');
  const box = $('#hud-subs'); box.innerHTML = '';
  c.subs.forEach((sub, i) => {
    const b = document.createElement('button');
    b.innerHTML = `<i>${String(i + 1).padStart(3, '0')}</i>${sub[0]}`;
    b.addEventListener('click', () => { $$('#hud-subs button').forEach((x) => x.classList.toggle('active', x === b)); hudPane(sub[1], sub[2]); document.body.classList.add('hud-deep'); });
    box.appendChild(b);
  });
  box.children[idx].click();
  document.body.classList.remove('hud-deep');
}
$$('#hud-cats button').forEach((b) => b.addEventListener('click', () => hudOpen(b.dataset.cat)));
$('#hud-back').addEventListener('click', () => document.body.classList.remove('hud-deep'));
window.__hudOpen = hudOpen;
hudOpen('play');
const hudBadge = () => { const n = ($('#cnt-req').textContent || '').trim(); const e = $('#hb-friends'); e.textContent = n; e.style.display = n ? '' : 'none'; };
new MutationObserver(hudBadge).observe($('#cnt-req'), { childList: true, characterData: true, subtree: true });

// ───────────── настройки ─────────────
const onoff = (v) => (v === '1' ? 'Вкл' : 'Выкл');
const CAMN = { chase: 'Сзади (3-е лицо)', hood: 'Капот', cockpit: 'Из салона (1-е лицо)' };
function syncSettings() {
  $('.q-btn[data-label]').textContent = QNAMES[qpref];
  $('#set-shadows').textContent = onoff(prefs.get('shadows', '1'));
  $('#set-fx').textContent = onoff(prefs.get('fx', '1'));
  $('#set-opt').textContent = { 0: 'Выкл', 1: 'Умная', 2: 'Макс' }[prefs.get('opt', '0')] || 'Выкл';
  const cap = prefs.get('fpscap', '0'); $('#set-fps').textContent = cap === '0' ? 'Без лимита' : `${cap} FPS`;
  $('#set-showfps').textContent = onoff(prefs.get('showfps', '1'));
  $('#fps').style.display = prefs.get('showfps', '1') === '1' ? '' : 'none';
  $('#set-music').value = music.vol;
  let cm = 'chase'; try { cm = localStorage.getItem('drive:cam') || 'chase'; } catch { /* ok */ }
  $('#set-cam').textContent = CAMN[cm] || CAMN.chase;
  $('#set-assist').textContent = onoff(prefs.get('assist', '1'));
}
const reGfx = () => { S.stage?.setPref?.(qpref); syncSettings(); };
$('#set-shadows').addEventListener('click', () => { prefs.set('shadows', prefs.get('shadows', '1') === '1' ? '0' : '1'); reGfx(); });
$('#set-opt').addEventListener('click', () => { prefs.set('opt', String((Number(prefs.get('opt', '0')) + 1) % 3)); reGfx(); });
$('#set-fx').addEventListener('click', () => { prefs.set('fx', prefs.get('fx', '1') === '1' ? '0' : '1'); reGfx(); });
$('#set-fps').addEventListener('click', () => { const o = ['0', '30', '45', '60']; prefs.set('fpscap', o[(o.indexOf(prefs.get('fpscap', '0')) + 1) % o.length]); syncSettings(); });
$('#set-showfps').addEventListener('click', () => { prefs.set('showfps', prefs.get('showfps', '1') === '1' ? '0' : '1'); syncSettings(); });
$('#set-music').addEventListener('input', (e) => { sfx.init(); music.setVol(+e.target.value); musicRoute(); });
$('#set-cam').addEventListener('click', () => { const o = ['chase', 'hood', 'cockpit']; let cm = 'chase'; try { cm = localStorage.getItem('drive:cam') || 'chase'; localStorage.setItem('drive:cam', o[(o.indexOf(cm) + 1) % 3]); } catch { /* ok */ } syncSettings(); });
$('#set-assist').addEventListener('click', () => { const v = prefs.get('assist', '1') === '1' ? '0' : '1'; prefs.set('assist', v); try { localStorage.setItem('drive:easy', v); } catch { /* ok */ } syncSettings(); });
syncSettings();

// секретное меню разработчика: 7 быстрых нажатий на логотип
{
  let taps = [];
  document.addEventListener('click', (e) => {
    if (!e.target.closest?.('.hud-logo, .logo, #logo')) return;
    const n = Date.now(); taps = taps.filter((t) => n - t < 3500); taps.push(n);
    if (taps.length >= 7) { taps = []; if (Story?.dev) Story.dev(); }
  });
  window.__dev = () => Story?.dev?.();
}
