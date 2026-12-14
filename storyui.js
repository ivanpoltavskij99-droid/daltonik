// «Дальтоник»: сюжетный режим — экраны (штаб, магазин, гардероб, HUD поля/вызова, допрос) и ход миссий.
// Логика и данные — в story.js (L). Здесь DOM и связь с 3D-сценами и с игрой «обезвредить бомбу с ботом».
import * as L from './story.js';

export function createStoryUI(ctx) {
  const { $, $$, h, S, send, toast, sfx } = ctx;
  let P = L.newProfile();
  let run = null;          // текущая миссия {m, i, share}
  let tab = 'missions';
  let saveTimer = null;
  const timers = new Set();
  const intervals = new Set();
  const defaultResultLabels = { next: '', lobby: '' };

  // ───────────── сохранение ─────────────
  const keyOf = () => (S.local ? 'story:local' : S.me?.guest ? 'story:guest' : `story:${S.me?.id || 'x'}`);
  const cosMsg = () => ({ hat: P.equip.hat, glasses: P.equip.glasses, uniform: P.equip.uniform });
  function load(serverBlob) {
    let local = null, srv = null;
    try { local = JSON.parse(localStorage.getItem(keyOf())); } catch { /* пусто */ }
    try { srv = serverBlob ? JSON.parse(serverBlob) : null; } catch { /* пусто */ }
    const a = local ? L.sanitizeProfile(local) : null, b = srv ? L.sanitizeProfile(srv) : null;
    P = a && b ? (b.t > a.t ? b : a) : (a || b || L.newProfile());
    renderWallet();
    if (!S.local) send('cosmetic', cosMsg());
  }
  function save() {
    P.t += 1;
    try { localStorage.setItem(keyOf(), JSON.stringify(P)); } catch { /* ok */ }
    renderWallet();
    if (S.local) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => send('story.save', { data: JSON.stringify(P) }), 800);
  }
  function renderWallet() {
    $('#st-money').textContent = `${P.money} ₽`;
    $('#st-bt').textContent = `${P.bt} БТ`;
  }
  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); return id; };
  const every = (fn, ms) => { const id = setInterval(fn, ms); intervals.add(id); return id; };
  function stopTimers() { for (const t of timers) clearTimeout(t); for (const t of intervals) clearInterval(t); timers.clear(); intervals.clear(); }

  // ───────────── сцены ─────────────
  function mount(kind, opts) {
    ctx.disposeStage();
    S.stageKey = `story:${kind}`;
    $('#stage').classList.remove('gray');
    if (!ctx.Scenes) return null;
    try { S.stage = new ctx.Scenes[kind]($('#stage'), opts); return S.stage; }
    catch (e) { console.error(e); S.stage = null; toast('Не удалось запустить 3D (WebGL).', { err: true }); return null; }
  }

  // ───────────── модальное окно ─────────────
  function modal(title, body, buttons) {
    const box = $('#story-modal-body');
    box.replaceChildren(
      h('h2', {}, title),
      ...(Array.isArray(body) ? body : [body]).map((x) => (typeof x === 'string' ? h('p', {}, x) : x)),
      h('div', { class: 'st-btns' }, buttons.map((b) => h('button', { class: `btn ${b.cls || ''}`, onclick: () => { hideModal(); b.fn?.(); } }, b.label))),
    );
    $('#story-modal').classList.remove('hidden');
  }
  function hideModal() { $('#story-modal').classList.add('hidden'); }

  // ───────────── штаб ─────────────
  const ICON = { bomb: '💣 Бомба', dig: '📡 Поле', drive: '🚓 Вызов', route: '🛣 Маршрут', mountain: '⛰ Перевал', interrogate: '🕵 Допрос' };
  function open() {
    stopTimers(); hideModal(); run = null;
    S.storyScreen = 'story'; S.storyPending = null;
    ctx.show('story');
    renderWallet();
    renderTab();
  }
  function close() {
    stopTimers(); hideModal(); run = null;
    S.storyScreen = null; S.storyPending = null;
    ctx.route();
  }
  function renderTab() {
    $$('#st-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.st === tab));
    const pane = $('#st-pane'); pane.replaceChildren();
    $('#screen-story').classList.toggle('wardrobe', tab === 'wardrobe');
    if (tab === 'wardrobe') { mount('WardrobeStage', { cos: P.equip, nick: S.me?.nick || 'Вы' }); renderWardrobe(pane); return; }
    if (S.stageKey !== 'menu:') { ctx.disposeStage(); ctx.ensureStage('menu'); }
    if (tab === 'shop') renderShop(pane); else renderMissions(pane);
  }
  $$('#st-tabs button').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.st; renderTab(); }));
  $('#st-back').addEventListener('click', close);

  function stepsLine(m) { return m.steps.map((s) => ICON[s.type]).join('  →  '); }
  function renderMissions(pane) {
    const s = P.stats;
    pane.append(h('div', { class: 'st-stats' }, `Вызовов: ${s.calls} · Бомб найдено: ${s.bombs} · Монет: ${s.coins} · Арестов: ${s.arrests}`));
    const list = h('div', { class: 'mission-list' });
    for (const m of L.MISSIONS) {
      const done = P.done.includes(m.id), open_ = L.isUnlocked(P, m);
      list.append(h('div', { class: `mission${done ? ' done' : ''}${open_ ? '' : ' locked'}` },
        h('div', { class: 'mi-head' }, h('b', {}, `${done ? '✅' : open_ ? '▶' : '🔒'} ${m.title}`), h('span', { class: 'reward' }, `${m.reward} ₽${m.bt ? ` + ${m.bt} БТ` : ''}`)),
        h('div', { class: 'st' }, stepsLine(m)),
        open_ ? h('button', { class: 'btn small primary', onclick: () => brief(m) }, done ? 'Повторить' : 'Начать') : h('div', { class: 'st' }, 'Пройдите предыдущую миссию')));
    }
    if (P.done.length) {
      list.append(h('div', { class: 'mission free' },
        h('div', { class: 'mi-head' }, h('b', {}, '🎲 Свободный вызов'), h('span', { class: 'reward' }, 'новый каждый раз')),
        h('div', { class: 'st' }, 'Случайное поле, вызов или допрос. Чем больше выполнено, тем выше награда.'),
        h('button', { class: 'btn small', onclick: () => brief(L.freeMission(P)) }, 'Взять вызов')));
    }
    pane.append(list);
  }
  function brief(m) {
    const needs = [];
    if (m.steps.some((s) => s.type === 'bomb') && !L.hasItem(P, 'pliers')) needs.push('Без щипцов-кусачек провод перекусывается около 7 секунд — таймер при этом идёт.');
    modal(m.title, [m.brief, h('div', { class: 'st' }, `Этапы: ${stepsLine(m)}`), h('div', { class: 'st' }, `Награда: ${m.reward} ₽${m.bt ? ` и ${m.bt} БТ за чистое прохождение` : ''}`), needs.length ? h('div', { class: 'warn' }, needs.join(' ')) : null],
      [{ label: 'Отмена' }, { label: '🚀 Выехать', cls: 'primary', fn: () => startMission(m) }]);
  }

  // ───────────── магазин ─────────────
  function renderShop(pane) {
    pane.append(h('div', { class: 'exchange' },
      h('div', {}, h('b', {}, '💱 Обмен: '), `1 БТокин = ${L.MONEY_PER_BT} ₽. БТокины нужны для косметики в гардеробе (видна в онлайн-играх).`),
      h('div', { class: 'ex-row' },
        h('input', { id: 'ex-n', type: 'number', min: '1', value: '1', class: 'ex-input' }),
        h('button', { class: 'btn small primary', onclick: () => { const r = L.exchange(P, Number($('#ex-n').value)); toast(r.msg, { err: !r.ok }); if (r.ok) { save(); renderTab(); } } }, 'Обменять'))));
    const grid = h('div', { class: 'shop-grid' });
    for (const it of L.ITEMS) {
      const own = L.hasItem(P, it.id), locked = it.requires && !L.hasItem(P, it.requires);
      grid.append(h('div', { class: `shop-item${own ? ' own' : ''}` },
        h('b', {}, it.name), h('div', { class: 'st' }, it.desc),
        own ? h('div', { class: 'owned' }, '✔ Куплено')
          : h('button', { class: 'btn small primary', disabled: P.money < it.cost || locked ? 'disabled' : false, onclick: () => { const r = L.buyItem(P, it.id); toast(r.msg, { err: !r.ok }); if (r.ok) { sfx.win?.(); save(); renderTab(); } } }, locked ? `Нужно: ${L.ITEM_BY_ID[it.requires].name}` : `${it.cost} ₽`)));
    }
    pane.append(grid);
  }

  // ───────────── гардероб ─────────────
  function renderWardrobe(pane) {
    const groups = [['hat', '🎩 Шапки'], ['glasses', '🕶 Очки'], ['uniform', '👮 Форма']];
    pane.append(h('div', { class: 'st' }, 'Надетое видят другие игроки в онлайн-режимах. Покупки — за БТокины (обмен в магазине).'));
    for (const [slot, title] of groups) {
      pane.append(h('h4', {}, title));
      const row = h('div', { class: 'cos-row' });
      for (const c of L.COSMETICS.filter((x) => x.slot === slot)) {
        const own = P.cosOwned.includes(c.id), on = P.equip[slot] === c.id;
        row.append(h('button', {
          class: `cos${on ? ' on' : ''}${own ? '' : ' buy'}`,
          onclick: () => {
            if (!own) { const r = L.buyCosmetic(P, c.id); toast(r.msg, { err: !r.ok }); if (!r.ok) return; }
            L.equip(P, c.id); save(); send('cosmetic', cosMsg()); S.stage?.setCos?.(P.equip); renderTab();
          },
        }, h('span', {}, c.name), h('small', {}, on ? 'надето' : own ? 'надеть' : `${c.cost} БТ`)));
      }
      pane.append(row);
    }
  }

  // ───────────── ход миссии ─────────────
  function startMission(m) {
    run = { m, i: 0, share: 1, paid: 0 };
    runStep();
  }
  function runStep() {
    const st = run.m.steps[run.i];
    hideModal(); stopTimers();
    if (st.type === 'bomb') startDefuse((ok, outcome) => finishStep(ok, ok ? 1 : L.explosionShare(P), ok ? '' : (outcome === 'timeout' ? 'Время вышло.' : 'Бомба взорвалась.')), 'Бомба! Работаете в паре с ботом Лисой: она на связи в чате.');
    else if (st.type === 'dig') startDig(st);
    else if (st.type === 'drive' || st.type === 'route' || st.type === 'mountain') startDrive(st);
    else startQuiz(st);
  }
  function finishStep(ok, share, note = '') {
    if (!run) return;
    stopTimers(); ctx.disposeStage();
    S.storyScreen = 'story'; ctx.show('story');
    if (!ok) {
      const pay = Math.round(run.m.reward * Math.max(0, share) * 0.5);
      if (pay) { P.money += pay; }
      save();
      modal('Миссия провалена', [note || 'Не получилось.', pay ? `Вы сохранили часть награды: ${pay} ₽.` : 'Награды нет. Купите снаряжение в магазине и повторите.'], [{ label: 'В штаб', cls: 'primary', fn: () => { run = null; open(); } }]);
      return;
    }
    run.share *= share;
    if (run.i + 1 < run.m.steps.length) {
      run.i += 1;
      modal('Этап выполнен', [note || 'Отлично! Едем дальше.', h('div', { class: 'st' }, `Дальше: ${ICON[run.m.steps[run.i].type]}`)], [{ label: '▶ Продолжить', cls: 'primary', fn: runStep }]);
      return;
    }
    const r = L.completeMission(P, run.m, run.share);
    save();
    const m = run.m; run = null;
    modal(`«${m.title}» выполнена!`, [note, `Награда: +${r.pay} ₽${r.bt ? ` и +${r.bt} БТ` : ''}.`].filter(Boolean), [{ label: 'В штаб', cls: 'primary', fn: open }]);
  }
  function abort() {
    modal('Прервать миссию?', 'Прогресс этапа будет потерян, награды не будет.', [{ label: 'Продолжить' }, { label: 'Прервать', cls: 'danger', fn: () => { stopTimers(); ctx.disposeStage(); S.storyScreen = 'story'; run = null; open(); } }]);
  }
  $('#fd-exit').addEventListener('click', abort);
  $('#dr-exit').addEventListener('click', abort);

  // ───────────── обезвреживание бомбы с ботом (обычная игра на двоих) ─────────────
  function startDefuse(after, text) {
    ctx.disposeStage();
    S.storyPending = { after, started: false };
    S.storyScreen = null;
    toast(`💣 ${text}`, { ttl: 6000 });
    if (!S.stageKey) ctx.ensureStage('menu');
    send('room.bot');
  }
  /** Вызывается клиентом, когда пришла комната: сразу стартуем раунд. */
  function onRoom(room) {
    const p = S.storyPending;
    if (!p || p.started || !room?.bot) return;
    if (room.phase === 'lobby') { p.started = true; send('room.start'); }
  }
  function decorateResult(m) {
    const next = $('#btn-next'), lob = $('#btn-tolobby');
    if (!defaultResultLabels.next) { defaultResultLabels.next = next.textContent; defaultResultLabels.lobby = lob.textContent; }
    const p = S.storyPending;
    if (!p) { next.textContent = defaultResultLabels.next; lob.textContent = defaultResultLabels.lobby; lob.classList.remove('hidden'); return; }
    next.textContent = '➡ Вернуться к сюжету'; lob.classList.add('hidden');
    const share = m.outcome === 'defused' ? 'Бомба обезврежена — этап засчитан.' : L.explosionShare(P) ? `Взрыв! Броня спасла: сохраните ${Math.round(L.explosionShare(P) * 100)}% награды.` : 'Взрыв! Этап провален. Маска и бронежилет смягчают исход.';
    $('#res-sub').textContent = `${share} ${$('#res-sub').textContent}`;
  }
  /** Кнопка «Вернуться к сюжету». Возвращает true, если это был сюжет. */
  function afterDefuse() {
    const p = S.storyPending; if (!p) return false;
    const m = S.result;
    S.storyPending = null; S.storyScreen = 'story';
    $('#result-overlay').classList.add('hidden');
    send('room.leave');
    const ok = m?.outcome === 'defused';
    if (ok) { P.stats.bombs += 1; save(); }
    p.after(ok, m?.outcome);
    return true;
  }
  /** Перерезание провода занимает время — зависит от щипцов. */
  const cutDelay = () => L.cutSeconds(P);
  const pendingBomb = () => !!S.storyPending;

  // ───────────── металлоискатель ─────────────
  function startDig(step, resume) {
    const d = resume || { field: L.genField((Math.random() * 1e6) | 0 || 1, step), bombsLeft: step.bombs, end: Date.now() + step.time * 1000, pos: null, coins: 0 };
    d.leftMs = d.leftMs ?? 0;
    run.dig = d;
    if (resume) d.end = Date.now() + resume.leftMs;
    S.storyScreen = 'field'; ctx.show('field');
    const stage = mount('DigStage', { field: d.field, range: L.detectorRange(P), digTime: L.digSeconds(P), discriminate: L.hasItem(P, 'det3'), probe: L.hasItem(P, 'probe'), pos: d.pos });
    if (!stage) { later(() => finishStep(true, 0.5, 'Без 3D поле пропущено: награда урезана.'), 300); return; }
    $('#fd-hint').classList.remove('hidden');
    later(() => $('#fd-hint').classList.add('hidden'), 9000);
    stage.onFind = (it) => onFind(it, stage);
    if (!resume) {
      d.end = Date.now() + (step.time + 12) * 1000;
      hookCine(stage, () => { d.end = Date.now() + step.time * 1000; });
      stage.playCine(stage.introShots(['Заброшенное поле. Где-то здесь закладка.', 'Металлоискатель включён. Идите медленно.']));
    }
    const hud = () => {
      const left = Math.max(0, Math.ceil((d.end - Date.now()) / 1000));
      $('#fd-timer').textContent = `${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`;
      $('#fd-timer').classList.toggle('low', left < 30);
      $('#fd-info').textContent = `💣 ${d.bombsLeft} · 🪙 +${d.coins} ₽`;
      const sg = stage.signal || { strength: 0 };
      $('#fd-meter').style.width = `${Math.round(sg.strength * 100)}%`;
      $('#fd-meter').style.background = sg.strength > 0.6 ? '#ff4b32' : sg.strength > 0.15 ? '#ffb020' : '#4be08a';
      $('#fd-probe').textContent = L.hasItem(P, 'probe') && sg.type ? ({ bomb: '💣 крупный металл', coin: '🪙 мелкий металл', junk: '🗑 железо' })[sg.type] : '';
      if (left <= 0) { stopTimers(); finishStep(false, 0, 'Время на раскопки вышло.'); }
    };
    hud(); every(hud, 200);
  }
  $('#fd-dig').addEventListener('click', () => S.stage?.startDig?.());
  function onFind(it, stage) {
    const d = run?.dig; if (!d) return;
    if (it.type === 'empty') toast('Пусто… только земля.', { ttl: 1800 });
    else if (it.type === 'junk') toast(`🗑 ${it.name} — мусор.`, { ttl: 2200 });
    else if (it.type === 'coin') { d.coins += it.value; P.money += it.value; P.stats.coins += 1; save(); toast(`🪙 Монета! +${it.value} ₽`, { ttl: 2200 }); sfx.win?.(); }
    else if (it.type === 'bomb') {
      d.bombsLeft -= 1;
      d.pos = { x: stage.px, z: stage.pz, yaw: stage.yaw };
      d.leftMs = Math.max(0, d.end - Date.now());
      stopTimers();
      modal('💣 Нашли закладку!', 'Это настоящая бомба. Вызываем Лису — обезвредите её вместе.', [{ label: 'К бомбе', cls: 'primary', fn: () => startDefuse((ok, outcome) => {
        if (!ok) { finishStep(false, L.explosionShare(P), outcome === 'timeout' ? 'Время вышло.' : 'Бомба взорвалась на поле.'); return; }
        if (d.bombsLeft > 0) { S.storyScreen = 'field'; modal('Бомба обезврежена', `На поле осталось закладок: ${d.bombsLeft}. Продолжаем поиск.`, [{ label: 'Дальше', cls: 'primary', fn: () => startDig(run.m.steps[run.i], d) }]); }
        else finishStep(true, 1, `Все закладки найдены. Монеты на раскопках: +${d.coins} ₽.`);
      }, 'Обезвреживание закладки с ботом Лисой.') }]);
    }
  }

  // ───────────── киновставки: чёрные полосы, субтитры, пропуск ─────────────
  function cineUI(on, text) {
    $('#cine').classList.toggle('hidden', !on);
    if (on) $('#cine-text').textContent = text || '';
    document.body.classList.toggle('cinema', !!on);
  }
  function hookCine(stage, onStart) {
    stage.onCine = (on, text) => { cineUI(on, text); if (!on) onStart?.(); };
    stage.onCineText = (text) => { const el = $('#cine-text'); el.classList.remove('show'); void el.offsetWidth; el.textContent = text || ''; el.classList.add('show'); };
  }
  $('#cine-skip').addEventListener('click', () => S.stage?.skipCine?.());

  // ───────────── вызовы и трассы на машине ─────────────
  const ARROW = { left: '↰', right: '↱', straight: '↑', uturn: '↩', arrive: '🏁' };
  function startDrive(step) {
    const seed = (Math.random() * 1e6) | 0 || 1;
    const isMountain = step.type === 'mountain', isRoute = step.type === 'route' || isMountain;
    const env = step.env || 'city', carId = step.car || (isMountain ? 'suv' : 'patrol');
    let city = null, road = null, start = [0, 0], points;
    if (isMountain) { road = L.genMountain(seed, { length: step.length, env, checkpoints: step.checkpoints }); points = road.checkpoints; }
    else { city = L.genCity(seed); ({ start, points } = isRoute ? L.pickRoute(seed, step.legs) : L.pickCalls(seed, step.calls)); }
    const d = { city, road, points, crashes: 0, idx: 0, started: false, end: Date.now() + (step.time + 40) * 1000 };
    run.drive = d;
    let easy = true; try { easy = localStorage.getItem('drive:easy') !== '0'; } catch { /* ok */ }
    S.storyScreen = 'drive'; ctx.show('drive');
    const stage = mount('DriveStage', { env, city, road, start, car: carId, speedMul: L.carSpeed(P), calls: points, route: isRoute, L, easy, police: !isMountain && carId === 'patrol' });
    if (!stage) { later(() => finishStep(true, 0.5, 'Без 3D поездка пропущена: награда урезана.'), 300); return; }
    const spec = L.CARS[carId];
    const gps = L.hasItem(P, 'gps');
    stage.onCrash = (n) => { d.crashes = n; toast('💥 Авария! Аккуратнее.', { ttl: 1500, err: true }); };
    stage.onCam = (name) => { try { localStorage.setItem('drive:cam', name); } catch { /* ok */ } $('#dr-cam').textContent = ({ chase: '👁 Сзади', hood: '👁 Капот', cockpit: '👁 Салон' })[name]; };
    stage.onCam('chase');
    const syncMode = () => { $('#dr-mode').textContent = stage.easy ? '🅰 Помощь' : '🅼 Сам'; $('#dr-mode').title = stage.easy ? 'Помощь удержания полосы' : 'Без помощи'; };
    syncMode();
    $('#dr-mode').onclick = () => { stage.easy = !stage.easy; try { localStorage.setItem('drive:easy', stage.easy ? '1' : '0'); } catch { /* ok */ } syncMode(); toast(stage.easy ? 'Помощь включена: машина мягко держится полосы. Газ и тормоз — только вы.' : 'Помощь выключена: полностью сам.', { ttl: 2800 }); };
    try { const cm = localStorage.getItem('drive:cam'); if (cm) for (let i = 0; i < 3 && stage.camNames[stage.camMode] !== cm; i++) stage.cycleCam(); } catch { /* ok */ }
    $('#dr-cam').onclick = () => stage.cycleCam();
    $('#dr-phone').classList.toggle('big', gps);
    const cityLines = [`Диспетчер: «${run.m.title}. Все патрули — по местам.»`, `${spec.name}. Условия: ${L.ENVS[env].name}.`, 'Поехали!'];
    const mtLines = [env === 'snow' ? 'Метель на перевале. Видимость — двадцать метров.' : 'Лесной перевал. Грунтовка после дождя.', `${spec.name}. Условия: ${L.ENVS[env].name}.`, 'Держитесь трассы. Вперёд!'];
    hookCine(stage, () => { if (!d.started) { d.started = true; d.end = Date.now() + step.time * 1000; } });
    stage.playCine(stage.introShots(isMountain ? mtLines : cityLines));
    stage.onArrive = (i, last) => {
      d.idx = i;
      if (last) {
        const share = Math.max(0.6, 1 - d.crashes * 0.07);
        const note = d.crashes ? `Аварий: ${d.crashes} — награда снижена.` : 'Приехали без единой царапины!';
        stopTimers(); stage.autoStop = true;
        stage.playCine(stage.outroShots(['Маршрут пройден.', isMountain ? 'Перевал позади.' : 'Диспетчер: «Отличная работа».']), { physics: true, onDone: () => finishStep(true, share, note) });
      } else toast(isRoute ? `🏁 Точка ${i}/${points.length}` : `📍 Адрес ${i}/${points.length}. Едем к следующему.`, { ttl: 1800 });
    };
    // ввод: кнопки, руль-ползунок, газ/тормоз/ручник
    const bind = (el, down, up) => {
      const on = (e) => { e.preventDefault(); down(); }, off = (e) => { e.preventDefault(); up(); };
      el.onpointerdown = on; el.onpointerup = off; el.onpointerleave = off; el.onpointercancel = off;
    };
    bind($('#dr-l'), () => { stage.input.steer = 1; }, () => { stage.input.steer = 0; });
    bind($('#dr-r'), () => { stage.input.steer = -1; }, () => { stage.input.steer = 0; });
    bind($('#dr-gas'), () => { stage.input.gas = 1; }, () => { stage.input.gas = 0; });
    bind($('#dr-brake'), () => { stage.input.brake = 1; }, () => { stage.input.brake = 0; });
    bind($('#dr-hand'), () => { stage.input.hand = 1; }, () => { stage.input.hand = 0; });
    $('#dr-siren').onclick = () => { stage.siren = !stage.siren; };
    const wheel = $('#dr-wheel'); let wp = null;
    const setWheel = (e) => {
      const r = wheel.getBoundingClientRect(), v = Math.max(-1, Math.min(1, (e.clientX - (r.left + r.width / 2)) / (r.width / 2 * 0.85)));
      stage.input.steer = -v; wheel.firstElementChild.style.transform = `rotate(${v * 100}deg)`;
    };
    wheel.onpointerdown = (e) => { e.preventDefault(); wp = e.pointerId; wheel.setPointerCapture?.(wp); setWheel(e); };
    wheel.onpointermove = (e) => { if (wp === e.pointerId) setWheel(e); };
    const wheelUp = (e) => { if (wp !== e.pointerId) return; wp = null; stage.input.steer = 0; wheel.firstElementChild.style.transform = 'rotate(0deg)'; };
    wheel.onpointerup = wheelUp; wheel.onpointercancel = wheelUp;
    const useWheel = () => false;
    const syncCtl = () => { const w = useWheel(); $('#dr-wheel').classList.toggle('hidden', !w); $('#dr-steerbtns').classList.toggle('hidden', w); $('#dr-ctl').textContent = w ? '🎡 Руль' : '◀▶ Кнопки'; };
    $('#dr-ctl').onclick = () => { try { localStorage.setItem('drive:ctl', useWheel() ? 'btn' : 'wheel'); } catch { /* ok */ } syncCtl(); };
    syncCtl(); $('#dr-ctl').classList.add('hidden');
    const cv = $('#dr-canvas'), cx = cv.getContext('2d');
    const hud = () => {
      const left = Math.max(0, Math.ceil((d.end - Date.now()) / 1000));
      $('#dr-timer').textContent = `${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`;
      $('#dr-timer').classList.toggle('low', left < 20 && d.started);
      $('#dr-info').textContent = `📍 ${Math.min(d.idx + 1, points.length)}/${points.length} · 💥 ${d.crashes}`;
      $('#dr-speed').textContent = `${Math.round(stage.speedKmh)}`;
      $('#dr-gear').textContent = stage.speedKmh < 1 ? 'N' : `${stage.gear}`;
      $('#dr-rpm').style.width = `${Math.round((stage.rpm || 0) * 100)}%`;
      $('#dr-rpm').style.background = stage.rpm > 0.88 ? '#ff4b32' : '#4be08a';
      const map = stage.getMap(), hint = map.nav?.hint || { turn: 'straight', text: '', turnDist: 0, total: 0 };
      $('#ph-arrow').textContent = ARROW[hint.turn] || '↑';
      $('#ph-dist').textContent = hint.turn === 'arrive' ? 'Финиш' : hint.turn === 'straight' ? `${Math.round(hint.total / 10) * 10} м` : `${Math.max(5, Math.round(hint.turnDist / 5) * 5)} м`;
      $('#ph-text').textContent = hint.text;
      const mps = Math.max(8, stage.speedKmh / 3.6);
      const eta = Math.round(hint.total / mps);
      $('#ph-eta').textContent = `Осталось ${Math.round(hint.total)} м · ${Math.floor(eta / 60)}:${String(eta % 60).padStart(2, '0')}`;
      drawNav(cx, cv, map, gps);
      if (d.started && left <= 0) { stopTimers(); finishStep(false, 0, 'Вы не успели.'); }
    };
    hud(); every(hud, 70);
  }
  /** Экран навигатора: карта «по курсу» (вверху — направление движения), маршрут жёлтым, контрольные точки. */
  function drawNav(cx, cv, map, gps) {
    const W = cv.width, H = cv.height, car = map.car, c = Math.cos(car.h), s = Math.sin(car.h);
    const R = (map.env === 'city' ? (gps ? 170 : 120) : (gps ? 240 : 170)) * (1 + Math.min(0.5, Math.hypot(car.vx, car.vz) / 80));
    const sc = W / (2 * R), ox = W / 2, oy = H * 0.7;
    const P = (x, z) => { const dx = x - car.x, dz = z - car.z; return [ox - (dx * c - dz * s) * sc, oy - (dx * s + dz * c) * sc]; };
    cx.clearRect(0, 0, W, H);
    cx.fillStyle = map.env === 'snow' ? '#27323d' : '#161a20'; cx.fillRect(0, 0, W, H);
    cx.lineCap = 'round'; cx.lineJoin = 'round';
    if (map.env === 'city') {
      const pitch = L.CITY.pitch, rw = 18 * sc;
      cx.strokeStyle = '#3a414a'; cx.lineWidth = Math.max(3, rw);
      const x0 = Math.floor((car.x - R * 1.4) / pitch), x1 = Math.ceil((car.x + R * 1.4) / pitch);
      for (let i = x0; i <= x1; i++) { if (i < 0 || i > L.CITY.n) continue; const a = P(i * pitch, car.z - R * 1.6), b = P(i * pitch, car.z + R * 1.6); cx.beginPath(); cx.moveTo(...a); cx.lineTo(...b); cx.stroke(); }
      const z0 = Math.floor((car.z - R * 1.4) / pitch), z1 = Math.ceil((car.z + R * 1.4) / pitch);
      for (let j = z0; j <= z1; j++) { if (j < 0 || j > L.CITY.n) continue; const a = P(car.x - R * 1.6, j * pitch), b = P(car.x + R * 1.6, j * pitch); cx.beginPath(); cx.moveTo(...a); cx.lineTo(...b); cx.stroke(); }
    } else if (map.road) {
      const Pt = map.road.path; const hw = map.road.width;
      cx.strokeStyle = '#444c56'; cx.lineWidth = Math.max(4, hw * sc * 1.1);
      cx.beginPath(); let started = false;
      for (let i = 0; i < Pt.length; i++) { if (Math.hypot(Pt[i][0] - car.x, Pt[i][1] - car.z) > R * 1.8) { started = false; continue; } const p = P(Pt[i][0], Pt[i][1]); if (!started) { cx.moveTo(...p); started = true; } else cx.lineTo(...p); }
      cx.stroke();
    }
    // маршрут
    const path = map.nav?.path || [];
    if (path.length > 1) {
      cx.strokeStyle = '#ffb020'; cx.lineWidth = Math.max(3, 5); cx.shadowColor = '#ffb020'; cx.shadowBlur = 6;
      cx.beginPath(); path.forEach((q, i) => { const p = P(q[0], q[1]); if (i) cx.lineTo(...p); else cx.moveTo(...p); }); cx.stroke(); cx.shadowBlur = 0;
    }
    // цели
    const flags = map.checkpoints ? map.checkpoints.slice(map.cpIdx) : (map.dest ? [map.dest] : []);
    flags.forEach((q, i) => {
      const p = P(q[0], q[1]); const pulse = i === 0 ? 1 + 0.25 * Math.sin(Date.now() / 200) : 0.7;
      cx.fillStyle = i === 0 ? '#ffb020' : '#7a8896'; cx.beginPath(); cx.arc(Math.max(8, Math.min(W - 8, p[0])), Math.max(8, Math.min(H - 8, p[1])), 7 * pulse, 0, 7); cx.fill();
      cx.fillStyle = '#10141a'; cx.font = 'bold 9px sans-serif'; cx.textAlign = 'center'; cx.fillText(String(map.cpIdx + i + 1), Math.max(8, Math.min(W - 8, p[0])), Math.max(8, Math.min(H - 8, p[1])) + 3);
    });
    // машина (всегда стрелка вверх)
    cx.fillStyle = '#3aa0ff'; cx.strokeStyle = '#fff'; cx.lineWidth = 2;
    cx.beginPath(); cx.moveTo(ox, oy - 11); cx.lineTo(ox + 8, oy + 9); cx.lineTo(ox, oy + 4); cx.lineTo(ox - 8, oy + 9); cx.closePath(); cx.fill(); cx.stroke();
  }

  // ───────────── допрос ─────────────
  let qz = null;
  function startQuiz(step) {
    const cid = step.caseId || L.pickCase(P, step.pool || 'any'); save();
    const c = L.CASE_BY_ID[cid];
    qz = { st: L.newInterrogation(cid, { liedet: L.hasItem(P, 'liedet'), vest: L.hasItem(P, 'vest') }), selQ: null, selE: null, tab: 'ask', c };
    S.storyScreen = 'quiz'; ctx.show('quiz');
    const qs = mount('InterrogationStage', { suspect: c.suspect });
    renderQuiz();
    const intro = () => modal(`Дело: ${c.title}`, [c.intro, h('div', { class: 'st' }, `Подозреваемый: ${c.suspect.name}, ${c.suspect.age}. Вопросов: 6. Ловите ложь уликами. Три неверных довода — допрос сорван.`)], [{ label: 'Войти в допросную', cls: 'primary' }]);
    if (qs?.playCine) { hookCine(qs, intro); qs.playCine(qs.introShots(['Допросная. Лампа бьёт прямо в лицо.', 'Время задавать вопросы.'])); } else intro();
  }
  function mood(m, back = 3000) { S.stage?.setMood?.(m); if (m !== 'calm') later(() => S.stage?.setMood?.(L.confessed(qz.st) ? 'broken' : 'calm'), back); }
  function renderQuiz() {
    const root = $('#quiz-root'), st = qz.st, c = qz.c;
    const log = h('div', { class: 'qz-log', id: 'qz-log' });
    for (const e of st.log) {
      if (e.sys) { log.append(h('div', { class: `bubble sys${e.hit ? ' hit' : ''}` }, e.text)); continue; }
      log.append(h('div', { class: 'bubble q' }, `— ${e.q}`), h('div', { class: `bubble a${e.flag === 'lie' ? ' lie' : ''}` }, `«${e.a}»`, h('i', {}, e.tell), e.flag ? h('span', { class: 'flag' }, e.flag === 'lie' ? '🔴 ложь' : '🟢 правда') : null));
    }
    if (!st.log.length) log.append(h('div', { class: 'st' }, 'Задайте первый вопрос. Следите за языком тела.'));
    const asked = c.questions.filter((q) => st.asked.includes(q.id));
    const left = c.questions.filter((q) => !st.asked.includes(q.id));
    const dis = st.done ? 'disabled' : false;
    const QICON = ['🕐', '🧰', '🔑', '💬', '📍', '💳', '👥', '❔'];
    const ask = h('div', { class: 'qz-grid' }, left.length ? left.map((q, i) => h('button', { class: 'qb', disabled: st.left <= 0 || st.done ? 'disabled' : false, onclick: () => doAsk(q.id) }, h('i', {}, QICON[c.questions.indexOf(q) % QICON.length]), h('span', {}, q.q))) : h('div', { class: 'st' }, 'Все вопросы заданы.'));
    const selA = asked.find((q) => q.id === qz.selQ);
    const ev = h('div', { class: 'qz-evwrap' }, h('div', { class: 'qz-scroll' },
      h('div', { class: 'qz-step' }, h('b', {}, '1'), ' Ответ'),
      asked.length ? h('div', { class: 'qz-grid' }, asked.map((q) => h('button', { class: `qb${qz.selQ === q.id ? ' sel' : ''}${st.broken.includes(q.id) ? ' done' : ''}`, onclick: () => { qz.selQ = q.id; renderQuiz(); } }, h('i', {}, st.broken.includes(q.id) ? '✅' : '💬'), h('span', {}, `«${q.a.slice(0, 60)}${q.a.length > 60 ? '…' : ''}»`)))) : h('div', { class: 'st' }, 'Сначала задайте вопрос.'),
      h('div', { class: 'qz-step' }, h('b', {}, '2'), ' Улика'),
      h('div', { class: 'qz-grid' }, c.evidence.map((e, i) => h('button', { class: `qb ev${qz.selE === e.id ? ' sel' : ''}`, onclick: () => { qz.selE = e.id; renderQuiz(); } }, h('i', {}, ['📄', '🎥', '🧾', '🗣', '💳'][i % 5]), h('span', {}, e.text)))),
      ), h('button', { class: 'btn primary qz-present', disabled: !(qz.selQ && qz.selE) || st.done ? 'disabled' : false, onclick: doPresent }, selA && qz.selE ? '📎 Предъявить улику' : '📎 Выберите ответ и улику'));
    const info = h('div', { class: 'qz-info' },
      h('div', { class: 'st' }, h('b', {}, c.suspect.name), `, ${c.suspect.age} лет`), h('p', {}, c.intro),
      h('div', { class: 'st' }, `Ошибок: ${st.strikes}/${st.maxStrikes}. Осталось вопросов: ${st.left}.${c.guilty ? '' : ' Возможно, он невиновен.'}`));
    root.replaceChildren(
      h('div', { class: 'qz-top' },
        h('b', {}, `🕵 ${c.title}`), h('span', { class: 'pill' }, `Вопросов: ${st.left}`), h('span', { class: 'pill' }, `Ошибок: ${st.strikes}/${st.maxStrikes}`), h('span', { class: 'pill' }, `Опровергнуто: ${st.broken.length}${c.guilty ? `/${c.need}` : ''}`),
        h('span', { class: 'qz-grow' }),
        h('button', { class: 'btn small danger', onclick: () => confirmVerdict(true) }, '⚖ Виновен'), h('button', { class: 'btn small', onclick: () => confirmVerdict(false) }, '⚖ Невиновен'),
        h('button', { class: 'btn small', title: 'Свернуть/развернуть меню', onclick: () => { qz.fold = !qz.fold; renderQuiz(); } }, qz.fold ? '▴ Меню' : '▾ Скрыть'),
        h('button', { class: 'btn small', onclick: abort }, '✕')),
      h('div', { class: 'qz-body' },
        h('div', { class: 'qz-col' }, log),
        h('div', { class: `qz-col qz-act${qz.fold ? ' hidden' : ''}` },
          h('div', { class: 'seg' }, h('button', { class: qz.tab === 'ask' ? 'active' : '', onclick: () => { qz.tab = 'ask'; renderQuiz(); } }, `❓ Вопросы ${st.left}`), h('button', { class: qz.tab === 'ev' ? 'active' : '', onclick: () => { qz.tab = 'ev'; renderQuiz(); } }, `📎 Улики ${c.evidence.length}`), h('button', { class: qz.tab === 'info' ? 'active' : '', onclick: () => { qz.tab = 'info'; renderQuiz(); } }, '📋 Дело')),
          qz.tab === 'ask' ? ask : qz.tab === 'info' ? info : ev)));
    const lg = $('#qz-log'); if (lg) lg.scrollTop = lg.scrollHeight;
  }
  function doAsk(qid) {
    const r = L.ask(qz.st, qid);
    if (!r.ok) { toast(r.msg, { err: true }); return; }
    mood(L.CASE_BY_ID[qz.st.caseId].questions.find((q) => q.id === qid).lie ? 'nervous' : 'calm');
    sfx.click?.();
    renderQuiz();
  }
  function doPresent() {
    const r = L.present(qz.st, qz.selQ, qz.selE);
    qz.selQ = null; qz.selE = null;
    if (!r.ok) { toast(r.msg, { err: true }); return; }
    qz.st.log.push({ sys: true, hit: r.hit, text: r.msg });
    if (r.hit) { S.stage?.setMood?.(L.confessed(qz.st) ? 'broken' : 'nervous'); later(() => S.stage?.setMood?.(L.confessed(qz.st) ? 'broken' : 'calm'), 3000); sfx.win?.(); }
    else S.stage?.flash?.();
    renderQuiz();
    if (r.over) { qz.st.done = true; later(() => finishQuiz({ ok: false, share: 0, text: 'Подозреваемый потребовал адвоката. Допрос сорван.' }), 900); }
    else if (r.hit && L.confessed(qz.st)) toast('Признание получено! Можно выносить вердикт.', { ttl: 4000 });
  }
  function confirmVerdict(guilty) {
    modal('Вынести вердикт?', guilty ? 'Вы объявляете подозреваемого ВИНОВНЫМ.' : 'Вы объявляете подозреваемого НЕВИНОВНЫМ.', [{ label: 'Ещё подумаю' }, { label: 'Да', cls: 'primary', fn: () => finishQuiz(L.verdict(qz.st, guilty)) }]);
  }
  function finishQuiz(r) {
    if (!run) return;
    if (r.ok && qz.c.guilty) { P.stats.arrests += 1; save(); }
    const text = `${r.text}${r.ok ? ` Награда этапа: ${Math.round(r.share * 100)}%.` : ''}`;
    finishStep(r.ok, r.share, text);
  }


  // ───────────── секретное меню разработчика ─────────────
  function dev() {
    $('#dev-overlay')?.remove();
    const act = (label, fn) => h('button', { class: 'btn small', onclick: () => { fn(); save(); status(); toast(`✔ ${label}`, { ttl: 1800 }); } }, label);
    const info = h('div', { class: 'st', id: 'dev-info' });
    const status = () => { info.textContent = `₽ ${P.money} · БТ ${P.bt} · пройдено миссий: ${P.done.length}/${L.MISSIONS.filter((m) => !m.free).length} · предметов: ${P.items.length} · косметики: ${P.cosOwned.length}`; };
    const row = (title, ...btns) => h('div', { class: 'dev-row' }, h('b', {}, title), h('div', { class: 'dev-btns' }, btns));
    const cases = L.CASES.map((c) => act(`${c.guilty ? '🔴' : '🟢'} ${c.title}`, () => { $('#dev-overlay')?.remove(); close(); run = { m: { id: 'dev', title: 'Тест допроса', reward: 0, steps: [{ type: 'interrogate', caseId: c.id }] }, i: 0, share: 1 }; startQuiz({ type: 'interrogate', caseId: c.id }); }));
    const plot = () => { for (const m of L.MISSIONS) if (!m.free && !P.done.includes(m.id)) { P.done.push(m.id); P.money += m.reward || 0; P.bt += m.bt || 0; } P.stats.bombs += 5; P.stats.arrests += 3; };
    const CMDS = {
      plot: ['пройти весь сюжет', () => { plot(); return 'Сюжет пройден.'; }],
      money: ['money N — дать N ₽', (a) => { const n = parseInt(a[0], 10); if (!Number.isFinite(n)) return 'Нужно число: money 5000'; P.money = Math.max(0, P.money + n); return `₽ ${P.money}`; }],
      bt: ['bt N — дать N БТокинов', (a) => { const n = parseInt(a[0], 10); if (!Number.isFinite(n)) return 'Нужно число: bt 50'; P.bt = Math.max(0, P.bt + n); return `БТ ${P.bt}`; }],
      items: ['выдать все предметы', () => { P.items = L.ITEMS.map((i) => i.id); return 'Все предметы выданы.'; }],
      cosmetics: ['выдать всю косметику', () => { P.cosOwned = L.COSMETICS.map((c) => c.id); return 'Вся косметика выдана.'; }],
      all: ['plot + items + cosmetics + 100000 ₽ + 100 БТ', () => { plot(); P.items = L.ITEMS.map((i) => i.id); P.cosOwned = L.COSMETICS.map((c) => c.id); P.money += 100000; P.bt += 100; return 'Всё выдано.'; }],
      unlock: ['открыть следующую миссию', () => { const m = L.MISSIONS.find((x) => !x.free && !P.done.includes(x.id)); if (!m) return 'Все миссии уже пройдены.'; P.done.push(m.id); return `Пройдена: ${m.title}`; }],
      reset: ['сбросить сюжет', () => { P.done = []; P.seen = []; return 'Сюжет сброшен.'; }],
      wipe: ['wipe — стереть весь профиль (деньги, предметы, сюжет)', () => { const t = P.t; P = L.newProfile(); P.t = t; return 'Профиль сброшен.'; }],
      case: ['case id — запустить допрос (id: ' + L.CASES.map((c) => c.id).join(', ') + ')', (a) => { const c = L.CASE_BY_ID[a[0]]; if (!c) return 'Нет такого дела. Список: ' + L.CASES.map((x) => x.id).join(', '); $('#dev-overlay')?.remove(); close(); run = { m: { id: 'dev', title: 'Тест допроса', reward: 0, steps: [{ type: 'interrogate', caseId: c.id }] }, i: 0, share: 1 }; startQuiz({ type: 'interrogate', caseId: c.id }); return ''; }],
      help: ['список команд', () => Object.entries(CMDS).map(([k, v]) => `${k} — ${v[0]}`).join('\n')],
    };
    const out = h('pre', { class: 'dev-out' }, 'Введите команду и нажмите Enter. help — список команд.');
    const runCmd = (txt) => {
      const [name, ...args] = String(txt).trim().replace(/^\//, '').split(/\s+/); if (!name) return;
      const c = CMDS[name.toLowerCase()];
      if (!c) { out.textContent = `Неизвестная команда «${name}». Введите help.`; return; }
      const res = c[1](args); save(); status(); out.textContent = res || 'ОК';
    };
    const inp = h('input', { class: 'dev-in', placeholder: 'команда: plot, money 5000, bt 10, all, help…', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { runCmd(inp.value); inp.value = ''; } });
    const ov = h('div', { id: 'dev-overlay' }, h('div', { class: 'dev-box' },
      h('div', { class: 'dev-head' }, h('h2', {}, '🛠 Меню разработчика'), h('button', { class: 'btn small', onclick: () => ov.remove() }, '✕ Закрыть')),
      info,
      h('div', { class: 'dev-cmd' }, inp, h('button', { class: 'btn small primary', onclick: () => { runCmd(inp.value); inp.value = ''; } }, '▶')), out,
      row('Деньги ₽', act('+1 000', () => { P.money += 1000; }), act('+10 000', () => { P.money += 10000; }), act('+100 000', () => { P.money += 100000; }), act('+1 000 000', () => { P.money += 1000000; }), act('Обнулить', () => { P.money = 0; })),
      row('БТокины', act('+10 БТ', () => { P.bt += 10; }), act('+100 БТ', () => { P.bt += 100; }), act('+1000 БТ', () => { P.bt += 1000; }), act('Обнулить', () => { P.bt = 0; })),
      row('Сюжет', act('Пройти весь сюжет', () => { for (const m of L.MISSIONS) if (!m.free && !P.done.includes(m.id)) { P.done.push(m.id); P.money += m.reward || 0; P.bt += m.bt || 0; } P.stats.bombs += 5; P.stats.arrests += 3; }), act('Открыть следующую миссию', () => { const m = L.MISSIONS.find((x) => !x.free && !P.done.includes(x.id)); if (m) P.done.push(m.id); }), act('Сбросить сюжет', () => { P.done = []; P.seen = []; })),
      row('Снаряжение', act('Все предметы', () => { P.items = L.ITEMS.map((i) => i.id); }), act('Вся косметика', () => { P.cosOwned = L.COSMETICS.map((c) => c.id); }), act('Забрать всё', () => { P.items = []; P.cosOwned = ['hat_cap', 'gl_none', 'un_navy']; })),
      row('Допросы (запустить дело)', ...cases),
    ));
    document.body.append(ov); status();
  }

  return { dev, open, close, load, save, onRoom, decorateResult, afterDefuse, pendingBomb, cutDelay, profile: () => P, reset() { stopTimers(); run = null; qz = null; S.storyPending = null; S.storyScreen = null; } };
}
