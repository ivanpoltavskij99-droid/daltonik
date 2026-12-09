// «Дальтоник»: сюжетный режим — логика без графики (профиль, деньги, магазин, миссии, допросы, генерация полей и города).
// Здесь нет DOM и Three.js, поэтому всё это проверяется обычными тестами (node test.js).

// ───────────── генератор случайных чисел ─────────────
export function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ───────────── косметика (видна другим игрокам в онлайн-режимах) ─────────────
export const COSMETICS = [
  { id: 'hat_cap', slot: 'hat', name: 'Фуражка', cost: 0 },
  { id: 'hat_beret', slot: 'hat', name: 'Синий берет', cost: 3 },
  { id: 'hat_beanie', slot: 'hat', name: 'Вязаная шапка', cost: 3 },
  { id: 'hat_cowboy', slot: 'hat', name: 'Ковбойская шляпа', cost: 5 },
  { id: 'hat_helmet', slot: 'hat', name: 'Шлем спецназа', cost: 6 },
  { id: 'hat_top', slot: 'hat', name: 'Цилиндр', cost: 8 },
  { id: 'gl_none', slot: 'glasses', name: 'Без очков', cost: 0 },
  { id: 'gl_shades', slot: 'glasses', name: 'Тёмные очки', cost: 3 },
  { id: 'gl_round', slot: 'glasses', name: 'Круглые очки', cost: 3 },
  { id: 'gl_visor', slot: 'glasses', name: 'Тактический визор', cost: 5 },
  { id: 'un_navy', slot: 'uniform', name: 'Синяя форма', cost: 0 },
  { id: 'un_black', slot: 'uniform', name: 'Чёрная форма СОБР', cost: 5 },
  { id: 'un_desert', slot: 'uniform', name: 'Пустынный камуфляж', cost: 4 },
  { id: 'un_forest', slot: 'uniform', name: 'Лесной камуфляж', cost: 4 },
  { id: 'un_crimson', slot: 'uniform', name: 'Бордовая форма', cost: 6 },
];
export const COS_BY_ID = Object.fromEntries(COSMETICS.map((c) => [c.id, c]));
export const DEFAULT_EQUIP = { hat: 'hat_cap', glasses: 'gl_none', uniform: 'un_navy' };
export const UNIFORM_COLOR = { un_navy: 0x1c2a44, un_black: 0x15171b, un_desert: 0x9a8454, un_forest: 0x39502f, un_crimson: 0x5a1626 };

/** Проверяет надетое: только известные ID нужных ячеек. Возвращает безопасный объект. */
export function sanitizeEquip(e) {
  const out = { ...DEFAULT_EQUIP };
  if (e && typeof e === 'object') for (const slot of Object.keys(DEFAULT_EQUIP)) { const c = COS_BY_ID[e[slot]]; if (c && c.slot === slot) out[slot] = c.id; }
  return out;
}

// ───────────── предметы для сюжета ─────────────
export const ITEMS = [
  { id: 'det2', name: 'Металлоискатель II', desc: 'Слышит предметы с 3 метров вместо 2,2', cost: 800, requires: null },
  { id: 'det3', name: 'Металлоискатель PRO', desc: 'Слышит с 4 метров и различает монеты по тону', cost: 2000, requires: 'det2' },
  { id: 'shovel2', name: 'Сапёрная лопатка', desc: 'Копаете почти вдвое быстрее', cost: 600, requires: null },
  { id: 'engine2', name: 'Форсированный мотор', desc: 'Машина быстрее на 18%', cost: 1200, requires: null },
  { id: 'liedet', name: 'Детектор лжи', desc: 'На допросе подсвечивает ложные ответы', cost: 1500, requires: null },
  { id: 'vest', name: 'Бронежилет', desc: 'Допрос: прощается один неверный довод. При взрыве бомбы сохраняете 25% награды', cost: 900, requires: null },
  { id: 'mask', name: 'Защитная маска', desc: 'При взрыве бомбы вы выживаете и сохраняете ещё 25% награды', cost: 700, requires: null },
  { id: 'pliers', name: 'Щипцы-кусачки', desc: 'Провод перекусывается за 0,4 с. Без щипцов — вручную, около 7 секунд, а таймер идёт', cost: 500, requires: null },
  { id: 'probe', name: 'Сапёрный щуп', desc: 'На раскопках показывает, что под землёй: бомба, монета или мусор', cost: 800, requires: null },
  { id: 'gps', name: 'Навигатор', desc: 'На вызовах показывает стрелку и карту до цели', cost: 600, requires: null },
];
export const ITEM_BY_ID = Object.fromEntries(ITEMS.map((i) => [i.id, i]));
// БТокин — «твёрдая» валюта: стоит дороже сюжетных ₽ (1 БТ = 1000 ₽). Косметика продаётся только за БТ.
export const MONEY_PER_BT = 1000;

// ───────────── профиль ─────────────
export function newProfile() {
  return { v: 1, t: 0, money: 150, bt: 0, items: [], cosOwned: ['hat_cap', 'gl_none', 'un_navy'], equip: { ...DEFAULT_EQUIP }, done: [], free: 0, stats: { bombs: 0, coins: 0, arrests: 0, calls: 0 } };
}
export function sanitizeProfile(p) {
  const base = newProfile();
  if (!p || typeof p !== 'object') return base;
  const num = (x, d) => (Number.isFinite(x) && x >= 0 ? Math.min(Math.floor(x), 1e9) : d);
  const out = {
    v: 1, t: num(p.t, 0), money: num(p.money, base.money), bt: num(p.bt, 0),
    items: Array.isArray(p.items) ? [...new Set(p.items.filter((i) => ITEM_BY_ID[i]))] : [],
    cosOwned: [...new Set([...base.cosOwned, ...(Array.isArray(p.cosOwned) ? p.cosOwned.filter((i) => COS_BY_ID[i]) : [])])],
    done: Array.isArray(p.done) ? [...new Set(p.done.filter((i) => typeof i === 'string' && i.length < 24))].slice(0, 60) : [],
    free: num(p.free, 0),
    stats: { ...base.stats },
  };
  for (const k of Object.keys(base.stats)) out.stats[k] = num(p.stats?.[k], 0);
  out.equip = sanitizeEquip(p.equip);
  for (const slot of Object.keys(out.equip)) if (!out.cosOwned.includes(out.equip[slot])) out.equip[slot] = DEFAULT_EQUIP[slot];
  return out;
}
export const hasItem = (p, id) => p.items.includes(id);

export function buyItem(p, id) {
  const it = ITEM_BY_ID[id];
  if (!it) return { ok: false, msg: 'Нет такого предмета.' };
  if (hasItem(p, id)) return { ok: false, msg: 'Уже куплено.' };
  if (it.requires && !hasItem(p, it.requires)) return { ok: false, msg: `Сначала купите «${ITEM_BY_ID[it.requires].name}».` };
  if (p.money < it.cost) return { ok: false, msg: `Не хватает ${it.cost - p.money} ₽.` };
  p.money -= it.cost; p.items.push(id); p.t += 1;
  return { ok: true, msg: `Куплено: ${it.name}` };
}
export function exchange(p, bt) {
  bt = Math.floor(bt);
  if (!(bt >= 1)) return { ok: false, msg: 'Минимум 1 БТокин.' };
  const cost = bt * MONEY_PER_BT;
  if (p.money < cost) return { ok: false, msg: `Нужно ${cost} ₽, у вас ${p.money}.` };
  p.money -= cost; p.bt += bt; p.t += 1;
  return { ok: true, msg: `Обменяно: ${cost} ₽ → ${bt} БТ` };
}
export function buyCosmetic(p, id) {
  const c = COS_BY_ID[id];
  if (!c) return { ok: false, msg: 'Нет такого предмета.' };
  if (p.cosOwned.includes(id)) return { ok: false, msg: 'Уже есть.' };
  if (p.bt < c.cost) return { ok: false, msg: `Не хватает ${c.cost - p.bt} БТ.` };
  p.bt -= c.cost; p.cosOwned.push(id); p.t += 1;
  return { ok: true, msg: `Куплено: ${c.name}` };
}
export function equip(p, id) {
  const c = COS_BY_ID[id];
  if (!c || !p.cosOwned.includes(id)) return { ok: false, msg: 'Сначала купите.' };
  p.equip[c.slot] = id; p.t += 1;
  return { ok: true, msg: `Надето: ${c.name}` };
}

// ───────────── характеристики от купленных предметов ─────────────
export const detectorRange = (p) => (hasItem(p, 'det3') ? 4 : hasItem(p, 'det2') ? 3 : 2.2);
export const digSeconds = (p) => (hasItem(p, 'shovel2') ? 0.9 : 1.6);
export const carSpeed = (p) => (hasItem(p, 'engine2') ? 1.18 : 1);
/** Сколько секунд занимает перерезание провода: со щипцами почти мгновенно, без — долго (таймер идёт). */
export const cutSeconds = (p) => (hasItem(p, 'pliers') ? 0.4 : 7);
/** Доля награды, которую вы сохраняете, если бомба взорвалась. */
export const explosionShare = (p) => (hasItem(p, 'vest') ? 0.25 : 0) + (hasItem(p, 'mask') ? 0.25 : 0);

// ───────────── поле для металлоискателя ─────────────
export const FIELD = { size: 76, spawn: [0, 31] };
export function genField(seed, { bombs = 1, coins = 6, junk = 10 } = {}) {
  const r = rng(seed);
  const half = FIELD.size / 2 - 4;
  const items = [];
  const place = (type, extra) => {
    for (let tries = 0; tries < 200; tries++) {
      const x = (r() * 2 - 1) * half, z = (r() * 2 - 1) * half;
      if (Math.hypot(x - FIELD.spawn[0], z - FIELD.spawn[1]) < 9) continue;
      if (items.some((o) => Math.hypot(o.x - x, o.z - z) < 4.5)) continue;
      items.push({ id: items.length, type, x, z, found: false, ...extra }); return;
    }
  };
  for (let i = 0; i < bombs; i++) place('bomb', { value: 0 });
  const JUNK = ['Ржавая банка', 'Гвозди', 'Подкова', 'Колпачок от фляги', 'Крышка от бочки', 'Обрезок арматуры', 'Пряжка', 'Старый ключ'];
  for (let i = 0; i < coins; i++) place('coin', { value: [20, 20, 40, 60, 100][Math.floor(r() * 5)] });
  for (let i = 0; i < junk; i++) place('junk', { name: JUNK[Math.floor(r() * JUNK.length)], value: 0 });
  const rocks = [], trees = [];
  for (let i = 0; i < 26; i++) rocks.push({ x: (r() * 2 - 1) * (half + 2), z: (r() * 2 - 1) * (half + 2), s: 0.4 + r() * 0.9 });
  for (let i = 0; i < 12; i++) trees.push({ x: (r() * 2 - 1) * (half + 2), z: (r() * 2 - 1) * (half + 2), s: 0.8 + r() * 0.6 });
  const clear = (o) => Math.hypot(o.x - FIELD.spawn[0], o.z - FIELD.spawn[1]) > 6;
  return { seed, items, rocks: rocks.filter(clear), trees: trees.filter(clear) };
}
/** Сигнал металлоискателя: сила 0..1 и ближайший предмет в радиусе. */
export function detect(field, x, z, range) {
  let best = null, bd = Infinity;
  for (const o of field.items) {
    if (o.found) continue;
    const d = Math.hypot(o.x - x, o.z - z);
    if (d < bd) { bd = d; best = o; }
  }
  if (!best || bd > range) return { strength: 0, item: null, dist: bd };
  return { strength: Math.pow(1 - bd / range, 1.4), item: best, dist: bd };
}

// ───────────── город для вызовов ─────────────
export const CITY = { pitch: 60, road: 18, n: 6 };
export function genCity(seed) {
  const r = rng(seed);
  const { pitch, road, n } = CITY;
  const block = pitch - road;
  const buildings = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const cx = (i + 0.5) * pitch, cz = (j + 0.5) * pitch;
      const parts = 1 + Math.floor(r() * 3);
      const gap = 2.5;
      if (parts === 1) buildings.push({ x: cx, z: cz, w: block - gap * 2, d: block - gap * 2, h: 8 + r() * 26 });
      else if (parts === 2) {
        const vertical = r() < 0.5;
        for (const s of [-1, 1]) {
          const w = vertical ? block - gap * 2 : block / 2 - gap * 1.5, d = vertical ? block / 2 - gap * 1.5 : block - gap * 2;
          buildings.push({ x: cx + (vertical ? 0 : s * (block / 4)), z: cz + (vertical ? s * (block / 4) : 0), w, d, h: 6 + r() * 22 });
        }
      } else {
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
          if (sx === 1 && sz === 1 && r() < 0.5) continue; // иногда пустырь
          buildings.push({ x: cx + sx * block / 4, z: cz + sz * block / 4, w: block / 2 - gap * 1.5, d: block / 2 - gap * 1.5, h: 5 + r() * 16 });
        }
      }
    }
  }
  return { seed, buildings, bounds: [0, 0, n * pitch, n * pitch] };
}
/** Перекрёстки как места вызовов: целая сетка, координаты — центр перекрёстка. */
export function intersection(i, j) { return [i * CITY.pitch, j * CITY.pitch]; }
export function pickCalls(seed, count) {
  const r = rng(seed);
  const n = CITY.n;
  const start = [Math.floor(r() * (n - 1)) + 1, Math.floor(r() * (n - 1)) + 1];
  const pts = [];
  let guard = 0;
  while (pts.length < count && guard++ < 100) {
    const p = [1 + Math.floor(r() * (n - 1)), 1 + Math.floor(r() * (n - 1))];
    const far = Math.abs(p[0] - (pts.at(-1) || start)[0]) + Math.abs(p[1] - (pts.at(-1) || start)[1]);
    if (far >= 3) pts.push(p);
  }
  return { start: intersection(...start), points: pts.map((p) => intersection(...p)) };
}
/** Точка внутри здания? (для столкновений и проверок) */
export function insideBuilding(city, x, z, pad = 0) {
  return city.buildings.some((b) => Math.abs(x - b.x) < b.w / 2 + pad && Math.abs(z - b.z) < b.d / 2 + pad);
}

// ───────────── допросы ─────────────
// q: вопрос; a: ответ; tell: язык тела; lie: ответ ложный; (breaks: какой уликой ломается ложь)
export const CASES = [
  {
    id: 'sklad', title: 'Склад на Вокзальной', guilty: true, need: 2,
    intro: 'Ночью на складе № 4 нашли самодельную бомбу. Камера на воротах «сломалась» за час до закладки. Задержан сторож — Игорь Ржавин, 34 года.',
    suspect: { name: 'Игорь Ржавин', age: 34, skin: 0xd2a183, shirt: 0xd9791c },
    evidence: [
      { id: 'e1', text: 'Журнал охраны: Ржавин сдал смену в 22:00.' },
      { id: 'e2', text: 'Камера у шлагбаума: машина Ржавина въезжает на территорию в 23:40.' },
      { id: 'e3', text: 'Чек с заправки у склада, 23:15: изолента и 2 м провода. Оплата картой Ржавина.' },
      { id: 'e4', text: 'Показания уборщицы: после полуночи на складе кто-то ходил и гремел ящиками.' },
    ],
    questions: [
      { id: 'q1', q: 'Где вы были вечером?', a: 'Сдал смену в десять и поехал домой. Лёг спать, телефон выключил.', tell: 'Отвечает слишком быстро, не моргая.', lie: true },
      { id: 'q2', q: 'Вы знакомы со взрывными устройствами?', a: 'Я охранник, а не сапёр. Слышал по телевизору — и всё.', tell: 'Спокоен, плечи расслаблены.', lie: false },
      { id: 'q3', q: 'У кого были ключи от склада?', a: 'У меня, у директора Ковалёва и у уборщицы тёти Зины. Больше ни у кого.', tell: 'Говорит ровно.', lie: false },
      { id: 'q4', q: 'Вы покупали что-нибудь на заправке рядом со складом?', a: 'Кофе, как обычно. Больше ничего.', tell: 'Трёт ладони о колени.', lie: true },
      { id: 'q5', q: 'Почему не работала камера?', a: 'Она глючит уже месяц. Я два раза писал заявку на ремонт.', tell: 'Пожимает плечами, но не нервничает.', lie: false },
      { id: 'q6', q: 'Есть ли у вас долги?', a: 'Есть, немного. У кого их нет, а?', tell: 'Раздражён, отводит взгляд.', lie: false },
      { id: 'q7', q: 'Вы кого-нибудь видели на складе после смены?', a: 'Никого. Там была мёртвая тишина. Я бы услышал.', tell: 'Голос дрогнул на слове «мёртвая».', lie: true },
      { id: 'q8', q: 'Вам кто-то угрожал или предлагал деньги?', a: 'Нет. Никто. Что вы ко мне прицепились?', tell: 'Напряжённая челюсть.', lie: false },
    ],
    breaks: [
      { q: 'q1', e: 'e2', line: 'Ржавин бледнеет: «Ну… я вернулся за… забыл кошелёк». Одна ложь раскрыта.' },
      { q: 'q4', e: 'e3', line: 'Он сжимает кулаки: «Изолента… для дома!» Вторая ложь раскрыта.' },
      { q: 'q7', e: 'e4', line: 'Ржавин сникает: «Ладно… это был я». Третья ложь раскрыта.' },
    ],
    confession: 'Ржавин признаётся: заряд ему отдал неизвестный за долг в 200 тысяч. Он должен был только отключить камеру.',
  },
  {
    id: 'metro', title: 'Сумка в метро', guilty: false, need: 0,
    intro: 'На станции «Парковая» найден бесхозный рюкзак с муляжом бомбы. Задержана студентка Лена Орлова — сидела рядом. Улики сомнительные.',
    suspect: { name: 'Лена Орлова', age: 22, skin: 0xe2b896, shirt: 0xd9791c },
    evidence: [
      { id: 'e1', text: 'Камера платформы: рюкзак оставил мужчина в серой куртке в 17:05. Орлова пришла в 17:14.' },
      { id: 'e2', text: 'Чек из аптеки у выхода №2: Орлова, 17:09.' },
      { id: 'e3', text: 'В рюкзаке — карта на имя Д. Мельникова, не Орловой.' },
      { id: 'e4', text: 'Метро-карта Орловой: вход на станцию в 17:11.' },
    ],
    questions: [
      { id: 'q1', q: 'Когда вы пришли на платформу?', a: 'Около четверти шестого. Я ехала с пар, зашла в аптеку за пластырем.', tell: 'Спокойно, отвечает прямо.', lie: false },
      { id: 'q2', q: 'Чей это рюкзак?', a: 'Не мой. Он уже лежал на скамейке, когда я села.', tell: 'Смотрит в глаза.', lie: false },
      { id: 'q3', q: 'Вы его открывали?', a: 'Нет! Я даже не трогала. Мне стало не по себе, и я хотела позвать охрану.', tell: 'Голос дрожит от страха, но не от лжи.', lie: false },
      { id: 'q4', q: 'Вы знаете Д. Мельникова?', a: 'Нет. Впервые слышу эту фамилию.', tell: 'Искреннее удивление.', lie: false },
      { id: 'q5', q: 'Почему вы остались рядом с рюкзаком?', a: 'Ждала охрану. Я нажала кнопку вызова на колонне, можно проверить.', tell: 'Кивает.', lie: false },
      { id: 'q6', q: 'У вас есть конфликты с кем-нибудь?', a: 'Только с преподавателем по матану. Это считается?', tell: 'Нервно улыбается.', lie: false },
      { id: 'q7', q: 'Кто-нибудь просил вас присмотреть за вещами?', a: 'Нет. Ко мне никто не подходил.', tell: 'Спокойна.', lie: false },
      { id: 'q8', q: 'Что вы делали с телефоном на платформе?', a: 'Писала подруге. Можете посмотреть переписку.', tell: 'Протягивает телефон.', lie: false },
    ],
    breaks: [],
    confession: 'Орлова невиновна: все её слова совпадают с записями. Настоящий владелец рюкзака — Д. Мельников — объявлен в розыск.',
  },
  {
    id: 'sapper', title: 'Пропавший заряд', guilty: true, need: 2,
    intro: 'С учебного полигона пропал заряд пластида. Подозревается бывший сапёр Артём Кротов, 41 год. Он уверяет, что давно «завязал».',
    suspect: { name: 'Артём Кротов', age: 41, skin: 0xc79a7e, shirt: 0xd9791c },
    evidence: [
      { id: 'e1', text: 'Ведомость полигона: Кротов расписался за вход 3 числа в 10:20.' },
      { id: 'e2', text: 'Телефонная вышка: телефон Кротова был рядом с полигоном 3 числа весь день.' },
      { id: 'e3', text: 'Склад: в ящике с пластидом стоит отпечаток перчатки с нашивкой «К.А.».' },
      { id: 'e4', text: 'Соседка: Кротов вернулся домой 3 числа в сапёрных ботинках в грязи с красной глиной.' },
      { id: 'e5', text: 'Банк: 4 числа Кротов погасил кредит наличными, 150 тысяч.' },
    ],
    questions: [
      { id: 'q1', q: 'Вы были на полигоне в этом месяце?', a: 'Нет, я не появлялся там с увольнения. Три года.', tell: 'Смотрит чуть выше вашего плеча.', lie: true },
      { id: 'q2', q: 'Где был ваш телефон третьего числа?', a: 'Дома. Я никуда не выходил, смотрел кино.', tell: 'Говорит заученно.', lie: true },
      { id: 'q3', q: 'Откуда у вас деньги на погашение кредита?', a: 'Продал гараж и старую машину. Документы покажу.', tell: 'Ровный тон, но пауза перед «гараж».', lie: false },
      { id: 'q4', q: 'Вы храните дома свои старые перчатки или экипировку?', a: 'Всё сдал при увольнении. Ничего не оставил.', tell: 'Почёсывает шею.', lie: true },
      { id: 'q5', q: 'Вы кому-нибудь рассказывали про пластид?', a: 'Что я, дурак? Нет.', tell: 'Расслаблен.', lie: false },
      { id: 'q6', q: 'Что вы делали в день пропажи вечером?', a: 'Ужинал, потом лёг. Моя соседка может подтвердить, что свет горел.', tell: 'Говорит свободно.', lie: false },
      { id: 'q7', q: 'Вы испытываете злость на бывшее начальство?', a: 'Было дело. Но бомбы я не краду.', tell: 'Стиснул зубы.', lie: false },
      { id: 'q8', q: 'Вам знакомо слово «пластид»?', a: 'Конечно. Я с ним десять лет работал. Это не преступление.', tell: 'Слегка усмехается.', lie: false },
    ],
    breaks: [
      { q: 'q1', e: 'e1', line: 'Кротов вздрагивает: «Ну, заходил… по старой памяти». Ложь раскрыта.' },
      { q: 'q2', e: 'e2', line: 'Он морщится: «Телефон я оставил в машине…» Ложь раскрыта.' },
      { q: 'q4', e: 'e3', line: 'Кротов бледнеет: «Перчатки… да, остались». Ложь раскрыта.' },
    ],
    confession: 'Кротов признаётся: заряд он продал за долги человеку по кличке Седой. Сделка назначена на пятницу.',
  },
  {
    id: 'sedoy', title: 'Подрывник «Седой»', guilty: true, need: 3,
    intro: 'Виктор Седой, 52 года — главный подозреваемый в серии взрывов. Адвоката нет, но он опытный: путает следы, мешает правду с ложью. Нужны три надёжных довода.',
    suspect: { name: 'Виктор Седой', age: 52, skin: 0xb98a6e, shirt: 0xd9791c },
    evidence: [
      { id: 'e1', text: 'Билет на поезд: Седой выехал из города 12-го в 06:40, вернулся 14-го.' },
      { id: 'e2', text: 'Видео банкомата: Седой снимает деньги 13-го в 21:10 — в соседнем городе.' },
      { id: 'e3', text: 'Эксперты: в сгоревшем гараже нашли оплавленный таймер с серийным номером Седого.' },
      { id: 'e4', text: 'Свидетель: человек с седыми волосами покупал серу и селитру на рынке на прошлой неделе.' },
      { id: 'e5', text: 'Договор аренды гаража на имя Седого (подписан 1-го числа).' },
      { id: 'e6', text: 'Мобильный оператор: SIM-карта Седого не использовалась с 11-го по 13-е.' },
    ],
    questions: [
      { id: 'q1', q: 'Вы были в городе 13-го числа вечером?', a: 'Конечно. Я не выезжал уже месяц — спина.', tell: 'Говорит с идеальной улыбкой.', lie: true },
      { id: 'q2', q: 'У вас есть гараж?', a: 'Был, продал давно. Ничего не снимаю.', tell: 'Щурится.', lie: true },
      { id: 'q3', q: 'Вы разбираетесь в таймерах и детонаторах?', a: 'Я электрик. Разбираюсь, да. Это не секрет.', tell: 'Спокоен — это правда.', lie: false },
      { id: 'q4', q: 'Вы покупали на рынке химикаты?', a: 'Я? Нет. Огород у меня, максимум — удобрения.', tell: 'Бросает взгляд на дверь.', lie: true },
      { id: 'q5', q: 'Зачем вы выехали на поезде 12-го?', a: 'Не выезжал же. Вы путаете.', tell: 'Постукивает пальцем по столу.', lie: true },
      { id: 'q6', q: 'Был ли у вас с кем-то конфликт?', a: 'Много с кем. Я неудобный человек.', tell: 'Усмехается — это правда.', lie: false },
      { id: 'q7', q: 'Как вы относитесь к взрывам в городе?', a: 'Ужасные трагедии. Надеюсь, вы найдёте виновных.', tell: 'Холоден и собран.', lie: false },
      { id: 'q8', q: 'Телефоном пользуетесь?', a: 'Постоянно. Могу показать звонки.', tell: 'Протягивает руку к карману, но останавливается.', lie: true },
    ],
    breaks: [
      { q: 'q1', e: 'e2', line: 'Седой хмурится: «Банкомат… ладно, я ездил по делам». Первая ложь раскрыта.' },
      { q: 'q2', e: 'e5', line: 'Он тихо: «Гараж… я всё ещё арендую». Вторая ложь раскрыта.' },
      { q: 'q4', e: 'e4', line: 'Седой бледнеет: «Откуда вы…» Третья ложь раскрыта.' },
      { q: 'q5', e: 'e1', line: 'Он молчит и откидывается на спинку. Билет — слишком весомо.' },
      { q: 'q8', e: 'e6', line: 'Седой смеётся: «Да я его выключал». Ложь раскрыта.' },
    ],
    confession: 'Седой признаётся: серия взрывов — его работа, заказчик — человек из мэрии. Передан материал для следствия.',
  },
];
export const CASE_BY_ID = Object.fromEntries(CASES.map((c) => [c.id, c]));

export function newInterrogation(caseId, { liedet = false, vest = false } = {}) {
  const c = CASE_BY_ID[caseId];
  return { caseId, asked: [], broken: [], strikes: 0, maxStrikes: 3 + (vest ? 1 : 0), liedet, left: 6, log: [], done: false, c };
}
export function ask(st, qid) {
  if (st.done) return { ok: false, msg: 'Допрос окончен.' };
  if (st.asked.includes(qid)) return { ok: false, msg: 'Этот вопрос уже задан.' };
  if (st.left <= 0) return { ok: false, msg: 'Вопросов не осталось — выносите вердикт или предъявляйте улики.' };
  const q = st.c.questions.find((x) => x.id === qid);
  if (!q) return { ok: false, msg: 'Нет такого вопроса.' };
  st.asked.push(qid); st.left -= 1;
  const out = { ok: true, q: q.q, a: q.a, tell: q.tell, flag: st.liedet ? (q.lie ? 'lie' : 'ok') : null };
  st.log.push(out);
  return out;
}
/** Предъявить улику против ответа на вопрос qid. */
export function present(st, qid, eid) {
  if (st.done) return { ok: false, msg: 'Допрос окончен.' };
  if (!st.asked.includes(qid)) return { ok: false, msg: 'Сначала задайте этот вопрос.' };
  if (st.broken.includes(qid)) return { ok: false, msg: 'Этот ответ уже опровергнут.' };
  const hit = st.c.breaks.find((b) => b.q === qid && b.e === eid);
  if (hit) { st.broken.push(qid); return { ok: true, hit: true, msg: hit.line }; }
  st.strikes += 1;
  const q = st.c.questions.find((x) => x.id === qid);
  const msg = q?.lie ? 'Подозреваемый ухмыляется: эта улика не опровергает его слова.' : 'Подозреваемый спокойно разводит руками: «Вы меня ни в чём не уличили».';
  return { ok: true, hit: false, msg, over: st.strikes >= st.maxStrikes };
}
export const confessed = (st) => st.c.guilty && st.broken.length >= st.c.need;
/** Итог: вердикт «виновен»/«невиновен». Награда в долях от базовой. */
export function verdict(st, guilty) {
  st.done = true;
  const c = st.c;
  if (guilty !== c.guilty) return { ok: false, share: 0, text: guilty ? 'Вы обвинили невиновного. Дело развалилось в суде, награды нет.' : 'Преступник вышел на свободу. Награды нет.' };
  if (!c.guilty) return { ok: true, share: st.strikes === 0 ? 1 : 0.7, text: c.confession };
  if (confessed(st)) return { ok: true, share: Math.max(0.6, 1 - st.strikes * 0.15), text: c.confession };
  return { ok: true, share: 0.45, text: 'Вердикт верный, но признания нет — доказательств хватило лишь на малый срок.' };
}

// ───────────── миссии ─────────────
// Шаги: bomb (обезвреживание с ботом), dig (металлоискатель), drive (вызов на машине), interrogate (допрос)
export const MISSIONS = [
  { id: 'm1', title: 'Первый вызов', brief: 'Учебный вызов: сапёр-стажёр Лиса уже у бомбы. Работайте в паре и обезвредьте устройство.', reward: 300, steps: [{ type: 'bomb' }] },
  { id: 'm2', title: 'Северное поле', brief: 'На заброшенном поле нашли обломки взрывателей. Прочешите металлоискателем и найдите закладку. Монеты — ваши.', reward: 400, steps: [{ type: 'dig', bombs: 1, coins: 6, junk: 9, time: 420 }] },
  { id: 'm3', title: 'Допрос: склад', brief: 'Сторож склада № 4 уверяет, что спал. Задайте вопросы и поймайте его на лжи уликами.', reward: 350, steps: [{ type: 'interrogate', caseId: 'sklad' }] },
  { id: 'm4', title: 'Вызов 17: сигнализация', brief: 'Срочный вызов: на оптовой базе сработала сигнализация. Доедьте до места и разберитесь с бомбой.', reward: 500, steps: [{ type: 'drive', calls: 1, time: 110 }, { type: 'bomb' }] },
  { id: 'm5', bt: 1, title: 'Сухое поле', brief: 'Две закладки на большом поле. Сигнал слабее, мусора больше.', reward: 650, steps: [{ type: 'dig', bombs: 2, coins: 7, junk: 14, time: 540 }] },
  { id: 'm6', title: 'Допрос: сумка в метро', brief: 'Задержана студентка. Улики шаткие. Решите: виновна или нет.', reward: 400, steps: [{ type: 'interrogate', caseId: 'metro' }] },
  { id: 'm7', bt: 2, title: 'Ночной вызов', brief: 'Три адреса за ночь. Сначала доезжайте, потом допрашивайте бывшего сапёра.', reward: 800, steps: [{ type: 'drive', calls: 3, time: 220 }, { type: 'interrogate', caseId: 'sapper' }] },
  { id: 'm8', bt: 4, title: 'Финал: «Седой»', brief: 'Вызов, поле, бомба и допрос главного подрывника. Последнее дело.', reward: 1500, steps: [{ type: 'drive', calls: 2, time: 170 }, { type: 'dig', bombs: 2, coins: 6, junk: 12, time: 480 }, { type: 'bomb' }, { type: 'interrogate', caseId: 'sedoy' }] },
];
export const MISSION_BY_ID = Object.fromEntries(MISSIONS.map((m) => [m.id, m]));
export function isUnlocked(p, m) { const i = MISSIONS.indexOf(m); return i === 0 || p.done.includes(MISSIONS[i - 1].id); }

/** Случайный свободный вызов после кампании (или в любой момент): масштабируется с числом выполненных. */
export function freeMission(p, seed = Date.now()) {
  const r = rng(seed);
  const lvl = Math.min(6, 1 + Math.floor(p.free / 2));
  const kinds = [
    () => ({ title: 'Свободный вызов: поле', brief: 'Патрульный нашёл подозрительный металл. Проверьте участок.', reward: 250 + lvl * 80, steps: [{ type: 'dig', bombs: 1 + (lvl > 3 ? 1 : 0), coins: 5, junk: 8 + lvl, time: 420 }] }),
    () => ({ title: 'Свободный вызов: бомба', brief: 'Ещё одно устройство. Лиса на связи.', reward: 280 + lvl * 70, steps: [{ type: 'drive', calls: 1, time: 100 }, { type: 'bomb' }] }),
    () => { const c = CASES[Math.floor(r() * CASES.length)]; return { title: `Повторный допрос: ${c.title}`, brief: 'Новые показания — можно сыграть заново.', reward: 220 + lvl * 50, steps: [{ type: 'interrogate', caseId: c.id }] }; },
  ];
  const m = kinds[Math.floor(r() * kinds.length)]();
  return { id: `free${p.free}`, free: true, seed, ...m };
}

export function completeMission(p, m, share = 1) {
  const pay = Math.round(m.reward * share);
  const bt = share >= 0.99 && m.bt ? m.bt : 0; // БТокины — только за идеальное прохождение главы
  p.money += pay; p.bt += bt; p.t += 1;
  if (m.free) p.free += 1; else if (!p.done.includes(m.id)) p.done.push(m.id);
  p.stats.calls += 1;
  return { pay, bt };
}
