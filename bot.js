// Бот «Лиса»: разбор фраз игрока (текст или распознанный голос), решение загадок
// и ответы через ИИ (Anthropic API), если задан ANTHROPIC_API_KEY. Без ключа работают
// встроенные реплики — игра с ботом всё равно полностью проходима.
import { solveWithLayout } from './puzzle.js';

export const BOT_ID = 'bot';
export const BOT_NICK = 'Лиса';
export const SYM_NAME = { circle: 'круг', triangle: 'треугольник', square: 'квадрат' };

const env = () => (typeof process !== 'undefined' && process.env) || {};

export function tokenize(text) {
  return String(text).toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
}

function symOfToken(t) {
  if (/^кру(г|ж)/.test(t)) return 'circle';
  if (/^треугол/.test(t)) return 'triangle';
  if (/^квадрат/.test(t)) return 'square';
  return null;
}

function posOfToken(t) {
  if (t === '1' || t === '1й' || t === 'один' || t === 'одна' || t.startsWith('перв') || t.startsWith('лев')) return 0;
  if (t === '2' || t === '2й' || t === 'два' || t === 'две' || t.startsWith('втор') || t.startsWith('средн') || t.startsWith('центр') || t.startsWith('серед')) return 1;
  if (t === '3' || t === '3й' || t === 'три' || t.startsWith('трет') || (t.startsWith('прав') && !t.startsWith('правил'))) return 2;
  return -1;
}

function assign(first, poss, style) {
  const layout = [];
  const used = new Set();
  for (const x of first) {
    let best = null;
    for (const p of poss) {
      const d = style === 'before' ? x.i - p.i : p.i - x.i;
      if (d >= 1 && d <= 2 && (!best || d < best.d)) best = { p: p.p, d };
    }
    if (!best || used.has(best.p)) return null;
    used.add(best.p);
    layout[best.p] = x.s;
  }
  return used.size === 3 ? layout : null;
}

/** Из фразы «слева круг, квадрат, треугольник» / «1 — круг, 2 — …» достаёт порядок бирок. */
export function parseLayout(text) {
  const toks = tokenize(text);
  const syms = [];
  const poss = [];
  toks.forEach((t, i) => {
    const s = symOfToken(t); if (s) syms.push({ i, s });
    const p = posOfToken(t); if (p >= 0) poss.push({ i, p });
  });
  const distinct = new Set(syms.map((x) => x.s));
  if (!distinct.size) return null;
  if (distinct.size < 3) return { partial: true };
  const first = [];
  for (const x of syms) if (!first.find((f) => f.s === x.s)) first.push(x);
  if (poss.length >= 3) {
    for (const style of ['before', 'after']) {
      const lay = assign(first, poss, style);
      if (lay) return { layout: lay };
    }
    return { ambiguous: true };
  }
  return { layout: first.map((f) => f.s) };
}

/** «режь второй», «давай средний», «стоп»… */
export function parsePick(text) {
  const toks = tokenize(text);
  if (toks.some((t) => ['стоп', 'подожди', 'погоди', 'отмена', 'отмени', 'стой', 'нет'].includes(t))) return { cancel: true };
  const poss = [...new Set(toks.map(posOfToken).filter((p) => p >= 0))];
  if (!poss.length) return null;
  const verb = toks.some((t) => /^(реж|перерез|резат|кус|рез|выбир|давай|тян)/.test(t));
  const hasWire = toks.some((t) => t.startsWith('провод') || t === 'номер');
  if (!(verb || hasWire || toks.length <= 2)) return null;
  if (toks.some((t) => t === 'не' || t === 'нельзя' || t === 'ни')) return { ambiguous: true };
  if (poss.length > 1) return { ambiguous: true };
  return { idx: poss[0] };
}

export function solveFromLayout(puz, layout) {
  const sols = solveWithLayout(puz.clues, puz.colors.map((c) => c.id), layout);
  if (sols.length !== 1) return { none: true, count: sols.length };
  return { pos: sols[0].indexOf(puz.target) };
}

export const describeWires = (puz) => puz.sym.map((s, i) => `${i + 1}) ${SYM_NAME[s]}`).join(', ');

// ───────── ИИ ─────────
export const llmEnabled = () => !!env().ANTHROPIC_API_KEY;

export function systemPrompt({ role, puz, layout }) {
  const base = 'Ты — Лиса, напарница-спецназовец в кооперативной игре «Дальтоник» (двое обезвреживают бомбу с тремя проводами разных цветов). '
    + 'Пиши по-русски, коротко (1–3 предложения), живо и с лёгким юмором, как по рации. Не выдумывай фактов об игре и не говори про номер провода, если он не указан ниже. '
    + 'Сообщения партнёра могут быть расшифровкой голоса — в них бывают ошибки распознавания, пойми смысл.';
  if (role === 'intel') {
    return `${base}\nТвоя роль: разведчик. На твоей бумажке нужно перерезать ${puz.colors.find((c) => c.id === puz.target) ? puz.colors.find((c) => c.id === puz.target).name : ''} провод. Цвета на бомбе: ${puz.colors.map((c) => c.name).join(', ')}.\nЗагадки с бумажки:\n${puz.clues.map((c, i) => `${i + 1}. ${c.text}`).join('\n')}\n`
      + `Партнёр — сапёр: он видит бомбу чёрно-белой и бирки на проводах (круг, треугольник, квадрат), но не цвета. ${layout ? 'Он уже назвал бирки.' : 'Попроси назвать бирки слева направо.'} Номер провода по счёту объявляет система, сама его не называй и не гадай.`;
  }
  if (role === 'defuser') {
    return `${base}\nТвоя роль: сапёр у бомбы, ты дальтоник и видишь только бирки слева направо: ${describeWires(puz)}. Цвета не знаешь. Партнёр держит бумажку с цветом и загадками. Резать провод будешь, когда партнёр назовёт номер — сама не решай и не придумывай номер.`;
  }
  return `${base}\nСейчас игра не идёт (лобби или конец раунда). Поддержи разговор, напомни, что можно нажать «Начать» и говорить с тобой голосом (🎤) или писать.`;
}

export async function llmReply({ system, history }) {
  if (!llmEnabled()) return null;
  // роли должны чередоваться и начинаться с user
  const msgs = [];
  for (const m of history) {
    const last = msgs[msgs.length - 1];
    if (last && last.role === m.role) last.content += `\n${m.content}`;
    else msgs.push({ role: m.role, content: m.content });
  }
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return null;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': env().ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: env().BOT_MODEL || 'claude-haiku-5-5', max_tokens: 250, system, messages: msgs }),
      signal: AbortSignal.timeout(12000),
    });
    if (!r.ok) { console.error('LLM', r.status); return null; }
    const data = await r.json();
    const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(' ').trim();
    return text ? text.slice(0, 500) : null;
  } catch (e) {
    console.error('LLM error', e.message);
    return null;
  }
}

// ───────── реплики без ИИ ─────────
export function cannedReply({ role, text, puz }) {
  const toks = tokenize(text);
  const has = (...ws) => toks.some((t) => ws.some((w) => t.startsWith(w)));
  if (has('привет', 'здравств', 'хай', 'здорово')) return 'Привет! Лиса на связи. Работаем.';
  if (has('спасиб', 'молодец', 'умниц')) return 'Всегда рада. Не расслабляемся!';
  if (has('кто', 'ты') && has('кто')) return 'Я Лиса, твоя напарница. Говори со мной голосом (🎤) или пиши — отвечаю текстом.';
  if (role === 'intel') {
    if (has('загадк', 'бумаж', 'услов')) return `Мои загадки:\n${puz.clues.map((c, i) => `${i + 1}. ${c.text}`).join('\n')}`;
    if (has('помог', 'делать', 'как')) return 'Назови бирки на проводах слева направо, например: круг, квадрат, треугольник. Остальное я сложу с загадками.';
    return 'Назови бирки на проводах слева направо: круг, квадрат или треугольник. Тогда я найду нужный провод.';
  }
  if (role === 'defuser') {
    if (has('вижу', 'бирк', 'опиши', 'провод')) return `Вижу бирки слева направо: ${describeWires(puz)}.`;
    if (has('помог', 'делать', 'как')) return 'Прочитай мне загадки и скажи, какой по счёту провод резать. Я вижу только бирки, цветов нет.';
    return `Я у бомбы. Бирки слева направо: ${describeWires(puz)}. Скажи, какой провод резать.`;
  }
  if (has('как', 'играть', 'правил')) return 'Один из нас у бомбы и видит всё чёрно-белым, другой с бумажкой. Мы описываем друг другу, что видим, и находим нужный провод.';
  return 'Нажми «Начать», когда будешь готов. Со мной можно говорить голосом (🎤) или писать.';
}
