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
  dmWith: null, dmCache: {}, dmUnread: {}, mode: 'login', ftab: 'list', joinedFromUrl: false,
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
      renderMe(); renderFriends(); route();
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
    case 'error': toast(m.msg, { err: true }); break;
    case 'dm': onDm(m.msg); break;
    case 'dm.history': S.dmCache[m.with] = m.list; if (S.dmWith?.id === m.with) renderDm(); break;
    case 'invite':
      sfx.tone(880, 0.12, 'triangle', 0.08);
      toast(`${m.from.nick} зовёт вас в игру`, { ttl: 30000, actions: [{ label: 'Принять', fn: () => send('room.join', { code: m.code }) }] });
      break;
    case 'room': onRoom(m.room); break;
    case 'room.gone': S.room = null; S.game = null; S.result = null; S.chat = []; S.typing = false; stopVoice(); stopSpeech(); route(); break;
    case 'room.partner_left': toast(`${m.nick} покинул(а) комнату`); voiceReset(); break;
    case 'typing': S.typing = !!m.on; renderChat(); break;
    case 'chat.history': S.chat = m.list || []; renderChat(); break;
    case 'chat': addChat(m.msg); break;
    case 'game.start': onGameStart(m); break;
    case 'game.result': onResult(m); break;
    case 'rtc': onRtc(m.data); break;
    default: break;
  }
}

// ───────────── маршрутизация экранов и сцен ─────────────
function show(id) {
  for (const s of $$('.screen')) s.classList.toggle('hidden', s.id !== `screen-${id}`);
}
function disposeStage() { try { S.stage?.dispose(); } catch (e) { console.error(e); } S.stage = null; S.stageKey = ''; }

function ensureStage(kind, key = '') {
  const want = `${kind}:${key}`;
  if (S.stageKey === want && (S.stage || !Scenes)) return;
  disposeStage();
  S.stageKey = want;
  S.sel = -1;
  const host = $('#stage');
  host.classList.toggle('gray', kind === 'defuser');
  if (!Scenes) return;
  try {
    if (kind === 'menu') S.stage = new Scenes.MenuStage(host);
    else if (kind === 'defuser') { S.stage = new Scenes.DefuserStage(host, S.game.wires); S.stage.onSelect = onWireSelect; }
    else if (kind === 'intel') { S.stage = new Scenes.IntelStage(host); S.stage.onPaper = openPaper; }
  } catch (e) {
    console.error(e);
    S.stage = null;
    toast('Не удалось запустить 3D (WebGL). Игра работает без картинки.', { err: true });
  }
}

function route() {
  $('#loading').classList.add('hidden');
  if (!S.me) { show('auth'); ensureStage('menu'); return; }
  const r = S.room;
  if (!r) { show('menu'); ensureStage('menu'); closeOverlays(); return; }
  const inGame = (r.phase === 'playing' || r.phase === 'result') && S.game && S.game.round === r.round;
  if (inGame) {
    show('game');
    ensureStage(S.game.role, String(S.game.round));
    return;
  }
  show('room'); ensureStage('menu'); renderRoom();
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
async function initOauth() {
  if (!SERVER) { document.body.classList.add('no-server'); return; }
  try { S.cfg = await api('/api/config'); } catch { S.cfg = {}; }
  if (S.cfg.google) {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = () => {
      window.google?.accounts.id.initialize({ client_id: S.cfg.google, callback: (r) => oauth('google', { credential: r.credential }) });
      window.google?.accounts.id.renderButton($('#google-btn'), { theme: 'filled_black', size: 'large', text: 'continue_with', locale: 'ru', width: 300 });
    };
    document.head.append(s);
  }
  if (S.cfg.yandex) {
    const a = $('#yandex-btn'); a.classList.remove('hidden');
    a.href = `https://oauth.yandex.ru/authorize?response_type=token&client_id=${encodeURIComponent(S.cfg.yandex)}&redirect_uri=${encodeURIComponent(`${location.origin}/`)}`;
  }
  if (!S.cfg.google && !S.cfg.yandex) $('#oauth-none').classList.remove('hidden');
}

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
  if (S.local) { S.local.destroy(); S.local = null; document.body.classList.remove('offline'); S.typing = false; stopSpeech(); }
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
  $('#btn-upgrade').classList.toggle('hidden', !S.me.guest);
  $('#me-stats').textContent = `${S.me.stats.wins} побед из ${S.me.stats.games} игр`;
}

// ───────────── друзья ─────────────
function renderFriends() {
  const { friends, incoming, outgoing } = S.friends;
  const online = friends.filter((f) => f.online).length;
  $('#cnt-friends').textContent = online ? String(online) : '';
  $('#cnt-req').textContent = incoming.length ? String(incoming.length) : '';

  const list = $('#ft-list'); list.replaceChildren();
  if (!friends.length) list.append(h('div', { class: 'empty' }, 'Пока никого. Найдите друга по нику на вкладке «Поиск».'));
  for (const f of friends) {
    const un = S.dmUnread[f.id] || 0;
    list.append(h('div', { class: 'frow' },
      h('span', { class: `dot${f.online ? ' on' : ''}` }),
      h('span', { class: 'nm' }, f.nick, h('div', { class: 'st' }, f.online ? (f.inRoom ? 'в комнате' : 'в сети') : 'не в сети')),
      h('button', { class: 'icon-btn', title: 'Написать', onclick: () => openDm(f) }, '💬', un ? h('span', { class: 'badge' }, un) : null),
      h('button', { class: 'icon-btn', title: 'Пригласить в игру', disabled: !f.online || f.inRoom ? 'disabled' : false, onclick: () => send('room.invite', { friendId: f.id }) }, '🎮'),
      h('button', { class: 'icon-btn', title: 'Удалить из друзей', onclick: () => { if (confirm(`Удалить ${f.nick} из друзей?`)) send('friend.remove', { id: f.id }); } }, '✕'),
    ));
  }
  const req = $('#ft-req'); req.replaceChildren();
  if (!incoming.length && !outgoing.length) req.append(h('div', { class: 'empty' }, 'Заявок нет.'));
  for (const f of incoming) {
    req.append(h('div', { class: 'frow' }, h('span', { class: 'nm' }, f.nick, h('div', { class: 'st' }, 'хочет дружить')),
      h('button', { class: 'btn small primary', onclick: () => send('friend.accept', { id: f.id }) }, 'Принять'),
      h('button', { class: 'btn small', onclick: () => send('friend.decline', { id: f.id }) }, 'Отклонить')));
  }
  for (const f of outgoing) {
    req.append(h('div', { class: 'frow' }, h('span', { class: 'nm' }, f.nick, h('div', { class: 'st' }, 'заявка отправлена')),
      h('button', { class: 'btn small', onclick: () => send('friend.cancel', { id: f.id }) }, 'Отменить')));
  }
}
function setFtab(t) {
  S.ftab = t;
  $$('#friend-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.ft === t));
  for (const id of ['list', 'req', 'find']) $(`#ft-${id}`).classList.toggle('hidden', id !== t);
}
$$('#friend-tabs button').forEach((b) => b.addEventListener('click', () => setFtab(b.dataset.ft)));
$('#find-form').addEventListener('submit', (e) => { e.preventDefault(); send('friend.search', { q: $('#find-q').value }); });
function renderFindResults(list) {
  const box = $('#find-results'); box.replaceChildren();
  if (!list.length) { box.append(h('div', { class: 'empty' }, 'Ничего не найдено (введите минимум 2 буквы ника).')); return; }
  for (const u of list) {
    let action;
    if (u.rel === 'friend') action = h('span', { class: 'muted small' }, 'уже друг');
    else if (u.rel === 'outgoing') action = h('span', { class: 'muted small' }, 'заявка отправлена');
    else action = h('button', { class: 'btn small primary', onclick: (ev) => { send('friend.add', { id: u.id }); ev.target.disabled = true; ev.target.textContent = 'Отправлено'; } }, u.rel === 'incoming' ? 'Принять' : 'Добавить');
    box.append(h('div', { class: 'frow' }, h('span', { class: 'nm' }, u.nick), action));
  }
}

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
$('#btn-join').addEventListener('click', () => { const c = $('#join-code').value.trim(); if (c) send('room.join', { code: c }); });
$('#join-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btn-join').click(); });
$('#btn-leave').addEventListener('click', () => { stopSpeech(); send('room.leave'); });
$('#btn-leave2').addEventListener('click', () => { if (confirm('Выйти из игры? Раунд будет прерван для обоих.')) send('room.leave'); });
$('#btn-copy').textContent = 'Скопировать ссылку-приглашение';
$('#btn-copy').addEventListener('click', async () => {
  const link = `${SERVER}/?room=${S.room.code}`;
  try { await navigator.clipboard.writeText(link); toast('Ссылка скопирована — отправьте её другу'); } catch { prompt('Скопируйте ссылку:', link); }
});
$('#set-time').addEventListener('change', (e) => send('room.settings', { time: Number(e.target.value) }));
$('#btn-start').addEventListener('click', () => send(S.room?.phase === 'result' ? 'room.next' : 'room.start'));

function onRoom(room) {
  const prev = S.room;
  S.room = room;
  S.serverOffset = room.serverNow - Date.now();
  if (room.phase === 'lobby') { S.game = null; S.result = null; }
  if (prev && prev.players.length === 2 && room.players.length < 2) voiceReset();
  if (!prev || prev.code !== room.code) { S.chat = []; S.unread = 0; renderChat(); }
  route();
  renderRoom();
  if (voice.ready) maybeStartCall();
}

function renderRoom() {
  const r = S.room;
  if (!r || !S.me) return;
  $('#room-code').textContent = r.code;
  $('#btn-mic').textContent = r.bot ? '🎤 Говорить с Лисой' : '🎤 Голос';
  $('#btn-copy').classList.toggle('hidden', !!r.bot);
  const box = $('#room-players'); box.replaceChildren();
  for (const p of r.players) {
    box.append(h('div', { class: 'player' }, h('span', { class: `dot${p.online ? ' on' : ''}` }),
      h('b', {}, p.nick + (p.id === S.me.id ? ' (вы)' : '')), h('span', { class: 'muted small' }, p.id === r.host ? 'хозяин' : '')));
  }
  $('#room-wait').classList.toggle('hidden', r.players.length >= 2);
  const rf = $('#room-friends'); rf.replaceChildren();
  if (r.players.length < 2) {
    for (const f of S.friends.friends.filter((x) => x.online && !x.inRoom)) rf.append(h('button', { class: 'btn small', onclick: () => send('room.invite', { friendId: f.id }) }, `Позвать: ${f.nick}`));
  }
  const isHost = r.host === S.me.id;
  const sel = $('#set-time'); sel.value = String(r.settings.time); sel.disabled = !isHost;
  const start = $('#btn-start');
  if (r.phase === 'result') { start.textContent = '↻ Следующий раунд'; start.disabled = r.players.length < 2; }
  else { start.textContent = isHost ? '▶ Начать' : 'Ждём, пока хозяин начнёт…'; start.disabled = !isHost || r.players.length < 2; }
  $('#room-score').textContent = r.round ? `Раундов сыграно: ${r.round} · обезврежено: ${r.stats.defused} · взрывов: ${r.stats.exploded}` : '';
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
    const box = $(`#${id}`); box.replaceChildren(...S.chat.map(chatLine), ...(S.typing && S.room?.bot ? [h('div', { class: 'msg sys' }, 'Лиса печатает…')] : [])); box.scrollTop = box.scrollHeight;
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
  closeOverlays();
  $('#vignette').className = '';
  route();
  buildHud();
}

function buildHud() {
  const g = S.game;
  const acts = $('#hud-actions'); acts.replaceChildren();
  $('#chat-panel').classList.add('hidden');
  const hint = $('#hint-toast'); hint.classList.remove('fade');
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

function onWireSelect(i) {
  S.sel = i;
  const b = $('#btn-cut');
  if (!b) return;
  b.classList.toggle('hidden', i < 0);
  b.textContent = `✂ Перерезать провод №${i + 1}`;
}
function doCut() {
  if (S.sel < 0 || S.result) return;
  sfx.snip();
  send('game.cut', { index: S.sel });
  $('#btn-cut').disabled = true;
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
  $('#paper-overlay').classList.add('hidden');
  $('#btn-cut')?.classList.add('hidden');
  if (S.me) { S.me = m.me; renderMe(); }
  if (S.game.role === 'defuser') S.stage?.playResult?.(m.outcome, m.cutIndex);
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
}
$('#btn-next').addEventListener('click', () => send('room.next'));
$('#btn-tolobby').addEventListener('click', () => send('room.lobby'));

// ───────────── звук/кнопки ─────────────
function syncMute() { $('#btn-mute').textContent = sfx.muted ? '🔇' : '🔊'; }
$('#btn-mute').addEventListener('click', () => { sfx.muted = !sfx.muted; localStorage.setItem('muted', sfx.muted ? '1' : '0'); syncMute(); });
syncMute();

// ───────────── голос (WebRTC, сигналинг через наш сервер) ─────────────
const voice = { stream: null, pc: null, ready: false, partnerReady: false, pending: [] };
const isHost = () => !!S.room && S.room.host === S.me?.id;

function updateMicButtons() { for (const id of ['btn-mic', 'btn-mic2']) $(`#${id}`).classList.toggle('on', voice.ready || speech.on); }
function closePc() { try { voice.pc?.close(); } catch { /* ok */ } voice.pc = null; voice.pending = []; }
function voiceReset() { closePc(); voice.partnerReady = false; }
function stopVoice() {
  if (voice.ready) send('rtc', { data: { kind: 'bye' } });
  voice.stream?.getTracks().forEach((t) => t.stop());
  voice.stream = null; voice.ready = false; voiceReset(); updateMicButtons();
}
async function toggleMic() {
  sfx.init();
  if (voice.ready) { stopVoice(); toast('Микрофон выключен'); return; }
  try { voice.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
  catch { toast('Нет доступа к микрофону. Нужны разрешение и защищённое соединение (HTTPS).', { err: true }); return; }
  voice.ready = true; updateMicButtons();
  send('rtc', { data: { kind: 'ready' } });
  toast(S.room?.players.length === 2 ? 'Микрофон включён. Голос заработает, когда партнёр тоже включит 🎤.' : 'Микрофон включён. Подключится, когда придёт партнёр.');
  maybeStartCall();
}
async function makePc() {
  closePc();
  const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
  voice.pc = pc;
  voice.stream.getTracks().forEach((t) => pc.addTrack(t, voice.stream));
  pc.onicecandidate = (e) => { if (e.candidate) send('rtc', { data: { kind: 'ice', candidate: e.candidate } }); };
  pc.ontrack = (e) => { const a = $('#remote-audio'); a.srcObject = e.streams[0]; a.play?.().catch(() => {}); toast('🎤 Голосовая связь установлена'); };
  return pc;
}
async function maybeStartCall() {
  if (voice.pc || !voice.ready || !voice.partnerReady || !isHost() || S.room?.players.length < 2) return;
  const pc = await makePc();
  await pc.setLocalDescription(await pc.createOffer());
  send('rtc', { data: { kind: 'offer', sdp: pc.localDescription } });
}
async function flushIce() { for (const c of voice.pending) { try { await voice.pc.addIceCandidate(c); } catch { /* ok */ } } voice.pending = []; }
async function onRtc(d) {
  try {
    if (d.kind === 'ready') { voice.partnerReady = true; if (voice.ready) { if (isHost()) { closePc(); await maybeStartCall(); } else send('rtc', { data: { kind: 'ready' } }); } }
    else if (d.kind === 'bye') { voice.partnerReady = false; closePc(); }
    else if (d.kind === 'offer' && voice.ready) {
      const pc = await makePc();
      await pc.setRemoteDescription(d.sdp);
      await flushIce();
      await pc.setLocalDescription(await pc.createAnswer());
      send('rtc', { data: { kind: 'answer', sdp: pc.localDescription } });
    } else if (d.kind === 'answer' && voice.pc) { await voice.pc.setRemoteDescription(d.sdp); await flushIce(); }
    else if (d.kind === 'ice' && d.candidate) {
      if (voice.pc?.remoteDescription) { try { await voice.pc.addIceCandidate(d.candidate); } catch { /* ok */ } } else voice.pending.push(d.candidate);
    }
  } catch (e) { console.error('rtc', e); }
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
  if (speech.on) { stopSpeech(); toast('Микрофон выключен'); return; }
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
const micClick = () => (S.room?.bot ? toggleSpeech() : toggleMic());
$('#btn-mic').addEventListener('click', micClick);
$('#btn-mic2').addEventListener('click', micClick);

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
} else if (S.token) {
  connect();
  setTimeout(() => { if (!S.me) route(); }, 4000);
} else {
  route();
}

// горизонтальный режим: пробуем зафиксировать (работает в APK/PWA/полноэкранном режиме)
try { screen.orientation?.lock?.('landscape').catch(() => {}); } catch { /* не поддерживается */ }
addEventListener('pointerdown', () => { try { screen.orientation?.lock?.('landscape').catch(() => {}); } catch { /* ok */ } }, { once: true });

// ───────────── качество графики и FPS ─────────────
const QNAMES = { auto: 'Авто', 0: 'Низкое', 1: 'Среднее', 2: 'Высокое' };
let qpref = localStorage.getItem('quality') || 'auto';
$$('.q-btn').forEach((b) => b.addEventListener('click', () => {
  const order = ['auto', '0', '1', '2'];
  qpref = order[(order.indexOf(qpref) + 1) % order.length];
  Scenes?.setQualityPref(qpref);
  S.stage?.setPref(qpref);
  toast(`Графика: ${QNAMES[qpref]}${qpref === 'auto' ? ' (подстраивается под устройство)' : ''}`);
}));
Scenes?.setFpsHook((fps, level, auto) => { $('#fps').textContent = `${Math.round(fps)} FPS · ${auto ? 'авто: ' : ''}${QNAMES[level]}`; });
