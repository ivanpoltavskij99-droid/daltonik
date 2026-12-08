// Офлайн-режим: «сервер» игры с Лисой, работающий прямо в браузере.
// Повторяет протокол настоящего сервера (те же сообщения), поэтому клиент не знает, где он.
import { genPuzzle, colorById } from './puzzle.js';
import { BOT_NICK, describeWires, parseLayout, parsePick, solveFromLayout, cannedReply } from './bot.js';

const ME = 'me';
const BOT = 'bot';
const TIMES = [180, 300, 480];
const STATS_KEY = 'daltonik_local_stats';

function loadStats() {
  try { const s = JSON.parse(localStorage.getItem(STATS_KEY)); if (s && Number.isFinite(s.games) && Number.isFinite(s.wins)) return s; } catch { /* нет данных */ }
  return { games: 0, wins: 0 };
}

export function createLocalServer(emit) {
  let stats = loadStats();
  const nick = `Гость${Math.floor(1000 + Math.random() * 9000)}`;
  let room = null;
  let dead = false;
  const timers = new Set();

  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); if (!dead) fn(); }, ms); timers.add(id); return id; };
  const out = (m) => later(() => emit(m), 0);
  const meOf = () => ({ id: ME, nick, email: null, guest: true, stats: { ...stats }, providers: [] });

  const snapshot = () => ({
    code: 'LOCAL', host: ME, phase: room.phase, round: room.round, bot: true,
    settings: room.settings, stats: room.stats,
    players: [{ id: ME, nick, online: true, bot: false }, { id: BOT, nick: `${BOT_NICK} (ИИ)`, online: true, bot: true }],
    serverNow: Date.now(),
  });

  function rolePayload() {
    const g = room.game; const p = g.puz;
    const base = { t: 'game.start', round: room.round, endsAt: g.endsAt, now: Date.now(), partner: `${BOT_NICK} (ИИ)` };
    if (g.defuserId === ME) return { ...base, role: 'defuser', wires: p.col.map((_, i) => ({ pos: i, symbol: p.sym[i], shade: p.shades[i] })) };
    const t = colorById(p.target);
    return { ...base, role: 'intel', intel: { colors: p.colors.map((c) => ({ name: c.name, hex: c.hex })), target: { name: t.name, hex: t.hex }, riddles: p.clues.map((c) => c.text) } };
  }

  // ── Лиса ──
  function say(text, minDelay = 500) {
    room.botQueue = room.botQueue.then(async () => {
      if (dead || !room) return;
      out({ t: 'typing', on: true });
      await new Promise((r) => later(r, Math.min(2600, minDelay + text.length * 16)));
      if (dead || !room) return;
      const msg = { from: BOT, nick: BOT_NICK, text, ts: Date.now(), bot: true };
      room.chat.push(msg);
      if (room.chat.length > 100) room.chat.shift();
      out({ t: 'typing', on: false });
      out({ t: 'chat', msg });
    });
  }

  function botRoundStart() {
    const g = room.game; const p = g.puz;
    room.botLayout = null;
    clearTimeout(room.pending?.timer); room.pending = null;
    if (g.defuserId === BOT) say(`Я у бомбы. Бирки слева направо: ${describeWires(p)}. Цвета не различаю — дальтоник. Что на бумажке? Скажи, какой по счёту резать.`);
    else say(`Я на связи, бумажка у меня: резать нужно ${colorById(p.target).name} провод. Что висит на проводах слева направо? Назови бирки: круг, квадрат, треугольник.`);
  }

  function botOnChat(text) {
    const g = room.game;
    const playing = g && !g.done && room.phase === 'playing';
    if (!playing) { say(cannedReply({ role: 'lobby', text })); return; }
    const p = g.puz;
    if (g.defuserId !== BOT) {
      const lay = parseLayout(text);
      if (lay?.layout) {
        room.botLayout = lay.layout;
        const sol = solveFromLayout(p, lay.layout);
        if (sol.pos !== undefined) say(`Сложила с загадками: ${colorById(p.target).name} провод — №${sol.pos + 1} слева. Режь его!`);
        else say('Не сходится: с такими бирками ни один порядок цветов не подходит к моим загадкам. Проверь бирки слева направо ещё раз.');
        return;
      }
      if (lay?.ambiguous || lay?.partial) { say('Не уловила порядок. Скажи просто: слева направо — круг, квадрат, треугольник.'); return; }
      say(cannedReply({ role: 'intel', text, puz: p }));
      return;
    }
    const pk = parsePick(text);
    if (room.pending && pk?.cancel) { clearTimeout(room.pending.timer); room.pending = null; say('Ок, стою. Назови номер провода ещё раз.'); return; }
    if (pk?.idx !== undefined) {
      clearTimeout(room.pending?.timer);
      const idx = pk.idx;
      say(`Режу провод №${idx + 1} через 3 секунды. Скажи «стоп», если не так.`, 200);
      const timer = later(() => { room.pending = null; if (room.game === g && !g.done) finish(idx === g.puz.targetPos ? 'defused' : 'exploded', idx); }, 3800);
      room.pending = { idx, timer };
      return;
    }
    if (pk?.ambiguous) { say('Не поняла, какой именно резать. Назови номер слева: первый, второй или третий.'); return; }
    say(cannedReply({ role: 'defuser', text, puz: p }));
  }

  // ── раунды ──
  function startRound() {
    room.round += 1;
    const puz = genPuzzle();
    const defuserId = !room.lastDefuser ? (Math.random() < 0.5 ? ME : BOT) : (room.lastDefuser === ME ? BOT : ME);
    room.lastDefuser = defuserId;
    const dur = room.settings.time * 1000;
    room.phase = 'playing';
    room.game = { puz, defuserId, endsAt: Date.now() + dur, done: false, timer: later(() => finish('timeout', null), dur) };
    out({ t: 'room', room: snapshot() });
    out(rolePayload());
    botRoundStart();
  }

  function finish(outcome, cutIndex) {
    const g = room?.game;
    if (!g || g.done) return;
    g.done = true;
    clearTimeout(g.timer); clearTimeout(room.pending?.timer); room.pending = null;
    room.phase = 'result';
    if (outcome === 'defused') room.stats.defused += 1; else room.stats.exploded += 1;
    stats = { games: stats.games + 1, wins: stats.wins + (outcome === 'defused' ? 1 : 0) };
    try { localStorage.setItem(STATS_KEY, JSON.stringify(stats)); } catch { /* ok */ }
    const t = colorById(g.puz.target);
    const reveal = {
      wires: g.puz.col.map((c, i) => ({ pos: i, color: { name: colorById(c).name, hex: colorById(c).hex }, symbol: g.puz.sym[i] })),
      targetPos: g.puz.targetPos, target: t.name,
    };
    out({ t: 'game.result', outcome, cutIndex, reveal, stats: room.stats, me: meOf() });
    out({ t: 'room', room: snapshot() });
    say(outcome === 'defused' ? 'Есть! Бомба обезврежена. Следующий раунд? Роли поменяются.' : outcome === 'timeout' ? 'Время вышло… Ничего, в следующий раз быстрее.' : 'Бум… Разберёмся, что пошло не так, и ещё раз.');
  }

  const H = {
    'room.bot'() {
      room = { phase: 'lobby', round: 0, settings: { time: 300 }, stats: { defused: 0, exploded: 0 }, chat: [], game: null, lastDefuser: null, botQueue: Promise.resolve(), botLayout: null, pending: null };
      out({ t: 'room', room: snapshot() });
      out({ t: 'chat.history', list: [] });
      say('Привет! Я Лиса, буду твоим напарником. Нажми «Начать». Со мной можно говорить голосом (🎤) или писать — я отвечаю текстом.');
    },
    'room.start'() { if (room?.phase === 'lobby') startRound(); },
    'room.next'() { if (room?.phase === 'result') startRound(); },
    'room.lobby'() { if (room?.phase === 'result') { room.phase = 'lobby'; room.game = null; out({ t: 'room', room: snapshot() }); } },
    'room.settings'(m) { if (room?.phase === 'lobby' && TIMES.includes(Number(m.time))) { room.settings.time = Number(m.time); out({ t: 'room', room: snapshot() }); } },
    'room.leave'() {
      if (!room) return;
      for (const id of timers) clearTimeout(id);
      timers.clear();
      room.botQueue = Promise.resolve();
      room = null;
      out({ t: 'room.gone' });
    },
    chat(m) {
      const text = String(m.text || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300);
      if (!room || !text) return;
      const msg = { from: ME, nick, text, ts: Date.now(), voice: !!m.voice };
      room.chat.push(msg);
      if (room.chat.length > 100) room.chat.shift();
      out({ t: 'chat', msg });
      botOnChat(text);
    },
    'game.cut'(m) {
      const g = room?.game;
      if (!g || g.done || room.phase !== 'playing' || g.defuserId !== ME) return;
      const idx = Number(m.index);
      if (![0, 1, 2].includes(idx)) return;
      finish(idx === g.puz.targetPos ? 'defused' : 'exploded', idx);
    },
  };

  return {
    nick,
    start() { out({ t: 'hello', me: meOf(), friends: [], incoming: [], outgoing: [], serverNow: Date.now() }); },
    send(t, o = {}) { if (!dead) H[t]?.(o); },
    destroy() { dead = true; for (const id of timers) clearTimeout(id); timers.clear(); room = null; },
  };
}
