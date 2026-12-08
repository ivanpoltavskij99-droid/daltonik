// Генератор загадок для игры «Дальтоник».
//
// Модель: 3 провода слева направо (позиции 0,1,2). У каждого провода есть
//   - цвет (его знает только «Разведчик» — игрок с бумажкой),
//   - бирка-символ: круг / треугольник / квадрат (её видит только «Сапёр» — игрок у бомбы).
// Загадки на бумажке связывают цвета, бирки и положение проводов.
// Разведчик сам решить их не может (не знает расположение бирок),
// сапёр сам тоже (не знает цветов). Вместе — решают однозначно.

export const COLORS = [
  { id: 'red', name: 'красный', hex: '#d62828' },
  { id: 'green', name: 'зелёный', hex: '#2a9d3f' },
  { id: 'blue', name: 'синий', hex: '#2563eb' },
  { id: 'yellow', name: 'жёлтый', hex: '#f2c200' },
  { id: 'purple', name: 'фиолетовый', hex: '#8e44ad' },
  { id: 'orange', name: 'оранжевый', hex: '#f07c00' },
];

export const SYMBOLS = [
  { id: 'circle', name: 'круг' },
  { id: 'triangle', name: 'треугольник' },
  { id: 'square', name: 'квадрат' },
];

const SYM_IDS = SYMBOLS.map((s) => s.id);
const PERMS3 = [
  [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
];

const colorById = (id) => COLORS.find((c) => c.id === id);
const symName = (id) => SYMBOLS.find((s) => s.id === id).name;

function shuffle(arr, rnd) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Гипотеза h = { col: [цвет на позиции 0,1,2], sym: [бирка на позиции 0,1,2] }
export function holds(cl, h) {
  const pc = (c) => h.col.indexOf(c);
  const ps = (s) => h.sym.indexOf(s);
  switch (cl.k) {
    case 'notSym': return pc(cl.c) !== ps(cl.s);
    case 'isSym': return pc(cl.c) === ps(cl.s);
    case 'left': return pc(cl.c) < ps(cl.s);
    case 'right': return pc(cl.c) > ps(cl.s);
    case 'mid': return pc(cl.c) === 1;
    case 'edge': return pc(cl.c) !== 1;
    case 'first': return pc(cl.c) === 0;
    case 'last': return pc(cl.c) === 2;
    case 'notFirst': return pc(cl.c) !== 0;
    case 'notLast': return pc(cl.c) !== 2;
    case 'adj': return Math.abs(pc(cl.a) - pc(cl.b)) === 1;
    case 'notAdj': return Math.abs(pc(cl.a) - pc(cl.b)) === 2;
    case 'leftC': return pc(cl.a) < pc(cl.b);
    default: return false;
  }
}

function clueText(cl) {
  const C = (id) => colorById(id).name;
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  const tag = (s) => `«${symName(s)}»`;
  switch (cl.k) {
    case 'notSym': return `${cap(C(cl.c))} провод — не тот, на котором бирка ${tag(cl.s)}.`;
    case 'isSym': return `${cap(C(cl.c))} провод — именно тот, на котором бирка ${tag(cl.s)}.`;
    case 'left': return `${cap(C(cl.c))} провод висит левее провода с биркой ${tag(cl.s)}.`;
    case 'right': return `${cap(C(cl.c))} провод висит правее провода с биркой ${tag(cl.s)}.`;
    case 'mid': return `${cap(C(cl.c))} провод — ровно посередине.`;
    case 'edge': return `${cap(C(cl.c))} провод — один из крайних.`;
    case 'first': return `${cap(C(cl.c))} провод — самый левый.`;
    case 'last': return `${cap(C(cl.c))} провод — самый правый.`;
    case 'notFirst': return `${cap(C(cl.c))} провод — не самый левый.`;
    case 'notLast': return `${cap(C(cl.c))} провод — не самый правый.`;
    case 'adj': return `${cap(C(cl.a))} и ${C(cl.b)} провода — соседи.`;
    case 'notAdj': return `${cap(C(cl.a))} и ${C(cl.b)} провода — не соседи (между ними есть третий).`;
    case 'leftC': return `${cap(C(cl.a))} провод стоит левее, чем ${C(cl.b)}.`;
    default: return '';
  }
}

function clueKey(cl) {
  return [cl.k, cl.c || '', cl.s || '', cl.a || '', cl.b || ''].join(':');
}

function allTrueClues(truth, cs) {
  const out = [];
  for (const c of cs) {
    const p = truth.col.indexOf(c);
    for (const s of SYM_IDS) {
      const sp = truth.sym.indexOf(s);
      out.push(p === sp ? { k: 'isSym', c, s } : { k: 'notSym', c, s });
      if (p < sp) out.push({ k: 'left', c, s });
      if (p > sp) out.push({ k: 'right', c, s });
    }
    out.push(p === 1 ? { k: 'mid', c } : { k: 'edge', c });
    if (p === 0) out.push({ k: 'first', c });
    if (p === 2) out.push({ k: 'last', c });
    if (p !== 0) out.push({ k: 'notFirst', c });
    if (p !== 2) out.push({ k: 'notLast', c });
  }
  for (let i = 0; i < cs.length; i++) {
    for (let j = i + 1; j < cs.length; j++) {
      const a = cs[i];
      const b = cs[j];
      const d = Math.abs(truth.col.indexOf(a) - truth.col.indexOf(b));
      out.push(d === 1 ? { k: 'adj', a, b } : { k: 'notAdj', a, b });
      if (truth.col.indexOf(a) < truth.col.indexOf(b)) out.push({ k: 'leftC', a, b });
      else out.push({ k: 'leftC', a: b, b: a });
    }
  }
  return out;
}

// Все гипотезы: 6 раскрасок × 6 раскладок бирок
function allHypotheses(cs) {
  const hs = [];
  for (const pc of PERMS3) {
    for (const ps of PERMS3) {
      hs.push({ col: pc.map((i) => cs[i]), sym: ps.map((i) => SYM_IDS[i]) });
    }
  }
  return hs;
}

/** Раскраски, совместимые с загадками, если расположение бирок известно. */
export function solveWithLayout(clues, cs, symLayout) {
  return allHypotheses(cs)
    .filter((h) => h.sym.join() === symLayout.join())
    .filter((h) => clues.every((cl) => holds(cl, h)))
    .map((h) => h.col);
}

/** Позиции целевого цвета, которые возможны, если расположение бирок НЕ известно. */
export function blindTargetPositions(clues, cs, target) {
  const set = new Set();
  for (const h of allHypotheses(cs)) {
    if (clues.every((cl) => holds(cl, h))) set.add(h.col.indexOf(target));
  }
  return [...set];
}

function grayOf(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const v = Math.round(60 + (l / 255) * 150);
  const h = v.toString(16).padStart(2, '0');
  return `#${h}${h}${h}`;
}

export function genPuzzle(rnd = Math.random) {
  const cs = shuffle(COLORS.map((c) => c.id), rnd).slice(0, 3);
  const truth = { col: shuffle(cs, rnd), sym: shuffle(SYM_IDS, rnd) };
  const target = cs[Math.floor(rnd() * 3)];
  const targetPos = truth.col.indexOf(target);
  const pool = allTrueClues(truth, cs);

  let chosen = null;
  for (let attempt = 0; attempt < 20000 && !chosen; attempt++) {
    const pick = shuffle(pool, rnd).slice(0, 5);
    const keys = new Set(pick.map(clueKey));
    if (keys.size < 5) continue;
    if (pick.filter((c) => c.k === 'isSym').length > 1) continue;
    if (pick.filter((c) => c.k === 'first' || c.k === 'last').length > 1) continue;
    // 1) С известным расположением бирок решение единственно
    if (solveWithLayout(pick, cs, truth.sym).length !== 1) continue;
    // 2) Без знания бирок разведчик не может определить позицию цели
    if (blindTargetPositions(pick, cs, target).length < 2) continue;
    chosen = pick;
  }
  if (!chosen) return genPuzzle(rnd); // крайне маловероятно

  const clues = chosen.map((cl) => ({ ...cl, text: clueText(cl) }));
  return {
    colors: cs.map(colorById),
    col: truth.col,
    sym: truth.sym,
    target,
    targetPos,
    clues,
    shades: truth.col.map((c) => grayOf(colorById(c).hex)),
  };
}

export { colorById };
