// Автотест: генератор загадок + два «игрока» через настоящий WebSocket.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { genPuzzle, solveWithLayout, blindTargetPositions } from './puzzle.js';
import * as bot from './bot.js';

// 1) Генератор: для каждой загадки решение единственно при знании бирок и неоднозначно без них
for (let i = 0; i < 1500; i++) {
  const p = genPuzzle();
  const cs = p.colors.map((c) => c.id);
  assert.equal(p.clues.length, 5);
  const sols = solveWithLayout(p.clues, cs, p.sym);
  assert.equal(sols.length, 1);
  assert.equal(sols[0].indexOf(p.target), p.targetPos);
  assert.ok(blindTargetPositions(p.clues, cs, p.target).length >= 2);
  assert.equal(new Set(p.shades).size >= 1, true);
}
console.log('✓ генератор: 1500 загадок — решение единственное, вслепую неоднозначно');

// 1b) Разбор фраз бота
const L = (t) => bot.parseLayout(t)?.layout?.join();
assert.equal(L('слева направо: круг, квадрат, треугольник'), 'circle,square,triangle');
assert.equal(L('первый квадрат, второй круг, третий треугольник'), 'square,circle,triangle');
assert.equal(L('1) треугольник 2) круг 3) квадрат'), 'triangle,circle,square');
assert.equal(L('треугольник на третьем, круг на первом, квадрат на втором'), 'circle,square,triangle');
assert.equal(L('круг на первом, квадрат на втором, треугольник на третьем'), 'circle,square,triangle');
assert.equal(L('Левый круг, средний квадрат, правый треугольник'), 'circle,square,triangle');
assert.ok(bot.parseLayout('вижу круг и квадрат').partial);
assert.equal(bot.parseLayout('привет'), null);
assert.equal(bot.parsePick('режь второй провод').idx, 1);
assert.equal(bot.parsePick('Режь третий!').idx, 2);
assert.equal(bot.parsePick('средний').idx, 1);
assert.equal(bot.parsePick('давай первый').idx, 0);
assert.ok(bot.parsePick('не режь второй').ambiguous);
assert.ok(bot.parsePick('стоп').cancel);
assert.equal(bot.parsePick('у меня три загадки и они сложные'), null);
console.log('✓ бот: разбор бирок и команд «режь…» / «стоп»');

// 2) Сервер
const PORT = 3900 + Math.floor(Math.random() * 90);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daltonik-'));
const child = spawn('node', ['server.js'], { env: { ...process.env, ANTHROPIC_API_KEY: '', PORT: String(PORT), DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((res) => child.stdout.on('data', (d) => { if (String(d).includes('запущен')) res(); }));
const base = `http://localhost:${PORT}`;

async function post(url, body, token) {
  const r = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}

class Client {
  constructor(token) {
    this.queue = []; this.waiters = []; this.last = {};
    this.ws = new WebSocket(`ws://localhost:${PORT}/ws`);
    this.ready = new Promise((res) => { this.ws.onopen = () => { this.ws.send(JSON.stringify({ t: 'auth', token })); res(); }; });
    this.ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      this.last[m.t] = m;
      const i = this.waiters.findIndex((w) => w.t === m.t && (!w.pred || w.pred(m)));
      if (i >= 0) { const [w] = this.waiters.splice(i, 1); w.res(m); } else this.queue.push(m);
    };
  }
  send(t, o = {}) { this.ws.send(JSON.stringify({ t, ...o })); }
  wait(t, pred, ms = 4000) {
    const qi = this.queue.findIndex((m) => m.t === t && (!pred || pred(m)));
    if (qi >= 0) return Promise.resolve(this.queue.splice(qi, 1)[0]);
    return new Promise((res, rej) => {
      const w = { t, pred, res };
      this.waiters.push(w);
      setTimeout(() => rej(new Error(`таймаут ожидания ${t}`)), ms);
    });
  }
}

try {
  // регистрация / логин / ошибки
  const a = await post('/api/register', { email: 'a@test.ru', nick: 'Alpha', password: 'secret1' });
  const b = await post('/api/register', { email: 'b@test.ru', nick: 'Bravo', password: 'secret2' });
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.equal((await post('/api/register', { email: 'a@test.ru', nick: 'Other', password: 'secret1' })).status, 409);
  assert.equal((await post('/api/register', { email: 'c@test.ru', nick: 'alpha', password: 'secret1' })).status, 409);
  assert.equal((await post('/api/login', { email: 'a@test.ru', password: 'wrong' })).status, 401);
  const login = await post('/api/login', { email: 'a@test.ru', password: 'secret1' });
  assert.equal(login.status, 200);
  assert.equal((await post('/api/auth/google', { credential: 'x' })).status, 501);
  console.log('✓ регистрация, логин, защита от дублей');
  const g = await post('/api/guest', {});
  assert.equal(g.status, 200); assert.equal(g.body.me.guest, true); assert.ok(g.body.me.nick.startsWith('Гость'));
  const G = new Client(g.body.token); await G.ready; assert.equal((await G.wait('hello')).me.guest, true);
  assert.equal((await post('/api/upgrade', { email: 'a@test.ru', password: 'secret1' }, g.body.token)).status, 409);
  const up = await post('/api/upgrade', { email: 'g@test.ru', password: 'secret1' }, g.body.token);
  assert.equal(up.status, 200); assert.equal(up.body.me.guest, false);
  assert.equal((await post('/api/login', { email: 'g@test.ru', password: 'secret1' })).status, 200);
  G.ws.close();
  console.log('✓ гость: вход, игра, превращение в аккаунт');

  const A = new Client(a.body.token);
  const B = new Client(b.body.token);
  await A.ready; await B.ready;
  const helloA = await A.wait('hello'); const helloB = await B.wait('hello');
  assert.equal(helloA.me.nick, 'Alpha');

  // друзья
  A.send('friend.search', { q: 'brav' });
  const res = await A.wait('friend.results');
  assert.equal(res.list.length, 1);
  A.send('friend.add', { id: helloB.me.id });
  const inc = await B.wait('friends', (m) => m.incoming.length === 1);
  assert.equal(inc.incoming[0].nick, 'Alpha');
  B.send('friend.accept', { id: helloA.me.id });
  const fA = await A.wait('friends', (m) => m.friends.length === 1);
  assert.equal(fA.friends[0].online, true);
  console.log('✓ друзья: поиск, заявка, принятие, онлайн-статус');

  // личные сообщения
  A.send('dm', { to: helloB.me.id, text: 'привет' });
  const dm = await B.wait('dm');
  assert.equal(dm.msg.text, 'привет');

  // комната + приглашение
  A.send('room.invite', { friendId: helloB.me.id });
  const inv = await B.wait('invite');
  B.send('room.join', { code: inv.code });
  const roomMsg = await A.wait('room', (m) => m.room.players.length === 2);
  assert.equal(roomMsg.room.players.length, 2);

  // чат
  A.send('chat', { text: 'проверка связи' });
  assert.equal((await B.wait('chat')).msg.text, 'проверка связи');

  // старт раунда
  A.send('room.start');
  const sA = await A.wait('game.start'); const sB = await B.wait('game.start');
  const [def, intel] = sA.role === 'defuser' ? [sA, sB] : [sB, sA];
  const [defC] = sA.role === 'defuser' ? [A] : [B];
  assert.equal(def.role, 'defuser'); assert.equal(intel.role, 'intel');
  assert.equal(def.wires.length, 3);
  assert.equal(intel.intel.riddles.length, 5);
  assert.equal(intel.intel.colors.length, 3);
  // сапёр не должен получить цвета/загадки
  const defStr = JSON.stringify(def);
  assert.ok(!defStr.includes('#d62828') && !defStr.includes('riddles') && !defStr.includes('target') && !defStr.includes('hex'));
  assert.ok(def.wires.every((w) => /^#[0-9a-f]{2}\1\1$/i.test(w.shade) || w.shade.slice(1, 3) === w.shade.slice(3, 5)));
  console.log('✓ раунд: роли выданы, сапёр не получает цветов и загадок');

  // разведчик не может резать
  const intelC = defC === A ? B : A;
  intelC.send('game.cut', { index: 0 });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(A.queue.concat(B.queue).filter((m) => m.t === 'game.result').length, 0);

  // сапёр режет
  defC.send('game.cut', { index: 0 });
  const rA = await A.wait('game.result'); const rB = await B.wait('game.result');
  assert.equal(rA.reveal.wires.length, 3);
  assert.equal(rA.outcome, rA.reveal.targetPos === 0 ? 'defused' : 'exploded');
  assert.equal(rB.outcome, rA.outcome);
  console.log(`✓ результат: ${rA.outcome} (цель была ${rA.reveal.target}, позиция ${rA.reveal.targetPos + 1})`);

  // следующий раунд — роли меняются
  A.send('room.next');
  const n1 = await A.wait('game.start'); await B.wait('game.start');
  assert.notEqual(n1.role, sA.role);
  console.log('✓ следующий раунд: роли поменялись');

  // переподключение: тот же токен
  const A2 = new Client(a.body.token);
  await A2.ready;
  const re = await A2.wait('game.start');
  assert.equal(re.role, n1.role);
  console.log('✓ переподключение: игра восстановилась');

  // защита: неавторизованный WS
  const bad = new Client('bad-token');
  await bad.ready;
  await bad.wait('auth.fail');
  console.log('✓ плохой токен отклонён');

  // ───── режим с ботом ─────
  const H1 = new Client(login.body.token); // Alpha
  A.ws.close(); A2.ws.close(); B.ws.close();
  await H1.ready; await H1.wait('hello');
  H1.send('room.bot');
  const rm = await H1.wait('room', (m) => m.room.bot);
  assert.equal(rm.room.players.length, 2);
  assert.ok(rm.room.players.some((p) => p.bot));
  const greet = await H1.wait('chat', (m) => m.msg.bot, 6000);
  assert.ok(greet.msg.text.includes('Лиса'));
  for (let round = 1; round <= 2; round++) {
    H1.send(round === 1 ? 'room.start' : 'room.next');
    const st = await H1.wait('game.start', (m) => m.partner.includes('Лиса'), 6000);
    const first = await H1.wait('chat', (m) => m.msg.bot, 6000);
    if (st.role === 'defuser') {
      // человек у бомбы: называет бирки голосом, бот-разведчик отвечает номером
      assert.ok(first.msg.text.includes('бумажка'));
      const words = { circle: 'круг', triangle: 'треугольник', square: 'квадрат' };
      H1.send('chat', { text: `слева направо: ${st.wires.map((w) => words[w.symbol]).join(', ')}`, voice: true });
      const ans = await H1.wait('chat', (m) => m.msg.bot && /№\d/.test(m.msg.text), 8000);
      const n = Number(/№(\d)/.exec(ans.msg.text)[1]);
      H1.send('game.cut', { index: n - 1 });
      const res = await H1.wait('game.result');
      assert.equal(res.outcome, 'defused');
      console.log(`✓ бот-разведчик (раунд ${round}): по бирокам нашёл провод №${n} — обезврежено`);
    } else {
      // человек — разведчик: бот у бомбы режет по команде и даёт время на «стоп»
      assert.ok(first.msg.text.includes('Бирки слева направо'));
      H1.send('chat', { text: 'режь второй провод' });
      await H1.wait('chat', (m) => m.msg.bot && m.msg.text.includes('№2'), 6000);
      H1.send('chat', { text: 'стоп' });
      await H1.wait('chat', (m) => m.msg.bot && m.msg.text.includes('стою'), 6000);
      H1.send('chat', { text: 'давай третий' });
      await H1.wait('chat', (m) => m.msg.bot && m.msg.text.includes('№3'), 6000);
      const res = await H1.wait('game.result', null, 8000);
      assert.equal(res.cutIndex, 2);
      assert.equal(res.outcome, res.reveal.targetPos === 2 ? 'defused' : 'exploded');
      console.log(`✓ бот-сапёр (раунд ${round}): «стоп» остановил резку, затем перерезал провод №3`);
    }
    await H1.wait('chat', (m) => m.msg.bot, 6000); // реплика бота после результата
  }
  console.log('✓ режим с ботом: оба распределения ролей');

  console.log('\nВСЕ ТЕСТЫ ПРОЙДЕНЫ');
} catch (e) {
  console.error('ТЕСТ УПАЛ:', e);
  process.exitCode = 1;
} finally {
  child.kill();
  setTimeout(() => process.exit(process.exitCode || 0), 200);
}
