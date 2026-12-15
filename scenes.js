// 3D-сцены на Three.js: меню, рабочее место сапёра (бомба) и штаб разведчика (бумажка).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const SRGB = THREE.SRGBColorSpace;

// ───────────── вспомогательные функции ─────────────
function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}
function canvasTex(c) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = SRGB;
  t.anisotropy = 8;
  return t;
}
function noiseTex(size, base, amp, repeat = [1, 1]) {
  const [c, x] = makeCanvas(size, size);
  x.fillStyle = base; x.fillRect(0, 0, size, size);
  const img = x.getImageData(0, 0, size, size);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * amp;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  x.putImageData(img, 0, 0);
  for (let i = 0; i < size / 3; i++) {
    x.fillStyle = `rgba(0,0,0,${Math.random() * 0.07})`;
    x.beginPath();
    x.arc(Math.random() * size, Math.random() * size, Math.random() * size / 9 + 4, 0, Math.PI * 2);
    x.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat[0], repeat[1]);
  t.colorSpace = SRGB;
  t.anisotropy = 8;
  return t;
}
function std(color, o = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.2, envMapIntensity: 0.7, ...o });
}
function tagTexture(symbol) {
  const [c, x] = makeCanvas(128, 128);
  x.fillStyle = '#dcd9cb'; x.fillRect(0, 0, 128, 128);
  x.strokeStyle = '#6a685f'; x.lineWidth = 6; x.strokeRect(3, 3, 122, 122);
  x.fillStyle = '#15171b';
  x.beginPath();
  if (symbol === 'circle') x.arc(64, 64, 34, 0, Math.PI * 2);
  else if (symbol === 'triangle') { x.moveTo(64, 26); x.lineTo(102, 98); x.lineTo(26, 98); x.closePath(); }
  else x.rect(31, 31, 66, 66);
  x.fill();
  return canvasTex(c);
}

// ───────────── качество графики ─────────────
const QUALITY = [
  { name: 'Низкое', pr: 1, bloom: false, shadow: false, msaa: 2, smap: 512 },
  { name: 'Среднее', pr: 1.5, bloom: true, shadow: true, msaa: 2, smap: 1024 },
  { name: 'Высокое', pr: 2, bloom: true, shadow: true, msaa: 4, smap: 1024 },
  { name: 'Ультра', pr: 2.5, bloom: true, shadow: true, msaa: 4, smap: 2048 },
];
const perfPref = (k, d) => { try { const v = localStorage.getItem('pref:' + k); return v === null ? d : v; } catch { return d; } };
let fpsHook = null;
export function setFpsHook(fn) { fpsHook = fn; }
export function setQualityPref(p) { try { localStorage.setItem('quality', p); } catch { /* ok */ } }
const isMobile = () => window.matchMedia('(pointer: coarse)').matches;

// ───────────── базовый класс сцены ─────────────
const GRADE_SHADER = {
  uniforms: { tDiffuse: { value: null }, time: { value: 0 }, blur: { value: 0 }, vig: { value: 0.42 }, grain: { value: 0.035 }, sat: { value: 1.1 }, con: { value: 1.06 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float time, blur, vig, grain, sat, con; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)) + time) * 43758.5453); }
    void main(){
      vec2 d = vUv - 0.5; float r = dot(d, d);
      vec2 off = d * r * 0.006;                       // лёгкая хроматическая аберрация по краям
      vec3 c = vec3(texture2D(tDiffuse, vUv + off).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - off).b);
      if (blur > 0.0005) { // радиальное размытие скорости к краям кадра
        vec3 acc = c; for (int i = 1; i < 6; i++) { float k = float(i) / 5.0; acc += texture2D(tDiffuse, vUv - d * blur * k * smoothstep(0.02, 0.35, r * 2.0)).rgb; }
        c = acc / 6.0;
      }
      float l = dot(c, vec3(0.299, 0.587, 0.114));
      c = mix(vec3(l), c, sat);
      c = (c - 0.5) * con + 0.5;
      c *= 1.0 - vig * smoothstep(0.1, 0.62, r * 1.6);
      c += (h(vUv * 1000.0) - 0.5) * grain;
      gl_FragColor = vec4(max(c, 0.0), 1.0);
    }`,
};


/** Модельки бросаемых предметов (собираются из примитивов). */
const TRAIL_GEO = new THREE.SphereGeometry(0.035, 6, 6);
function makeThrowItem(kind, sc = 1.6) {
  const g = new THREE.Group(), mat = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.6, ...o });
  if (kind === 'chips') {
    const bag = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.3, 0.07), mat(0xf3b51b)); g.add(bag);
    const st = new THREE.Mesh(new THREE.BoxGeometry(0.205, 0.08, 0.075), mat(0xc0392b)); st.position.y = 0.02; g.add(st);
    const top = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.025, 0.09), mat(0xd9a014)); top.position.y = 0.155; g.add(top);
  } else if (kind === 'soda') {
    const can = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.14, 14), mat(0xc9102a, { metalness: 0.7, roughness: 0.3 })); g.add(can);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.045, 0.01, 14), mat(0xcfd4da, { metalness: 0.9, roughness: 0.2 })); cap.position.y = 0.075; g.add(cap);
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.046, 0.04, 14), mat(0xffffff)); g.add(band);
  } else if (kind === 'pizza') {
    const sl = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.025, 3), mat(0xe2b366)); sl.rotation.y = 0.5; g.add(sl);
    const top = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.012, 3), mat(0xc0392b)); top.rotation.y = 0.5; top.position.y = 0.017; g.add(top);
    for (let i = 0; i < 3; i++) { const pp = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.01, 10), mat(0x7a1d1d)); pp.position.set(i * 0.05 - 0.05, 0.026, (i % 2) * 0.04 - 0.02); g.add(pp); }
  } else if (kind === 'tomato') {
    const t = new THREE.Mesh(new THREE.SphereGeometry(0.07, 14, 12), mat(0xd62c1a, { roughness: 0.35 })); t.scale.y = 0.88; g.add(t);
    const l = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.02, 5), mat(0x2e7d32)); l.position.y = 0.06; g.add(l);
  } else if (kind === 'donut') {
    const d = new THREE.Mesh(new THREE.TorusGeometry(0.07, 0.035, 10, 18), mat(0xd7a86e)); g.add(d);
    const ic = new THREE.Mesh(new THREE.TorusGeometry(0.07, 0.03, 10, 18), mat(0xf06292)); ic.position.z = 0.012; ic.scale.z = 0.7; g.add(ic);
  } else {
    const p = new THREE.Mesh(new THREE.IcosahedronGeometry(0.07, 0), mat(0xf4f4f0, { roughness: 0.95 })); g.add(p);
  }
  g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  g.scale.setScalar(sc);
  return g;
}

class Stage {
  constructor(container, { bloom = 0.55 } = {}) {
    this.container = container;
    this.disposed = false;
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false; // тени статичных сцен считаем только при необходимости
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.domElement.style.touchAction = 'none';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.world = new THREE.Group();
    this.scene.add(this.world);
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);

    const pm = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    pm.dispose();

    const rt = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, samples: 0 });
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(256, 256), bloom, 0.55, 0.9);
    this.baseBloom = bloom;
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());
    // финальная «киношная» цветокоррекция: виньетка, лёгкое зерно, насыщенность и контраст
    this.gradePass = new ShaderPass(GRADE_SHADER);
    this.composer.addPass(this.gradePass);

    this.clock = new THREE.Clock();
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.shake = 0;
    this.fxList = [];

    this.shadowLights = [];
    this.shadowDirty = 4;
    this.frame = 0;
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.ro = new ResizeObserver(this._onResize);
    this.ro.observe(container);
    this.resize();
    this._loop = () => {
      if (this.disposed) return;
      this.raf = requestAnimationFrame(this._loop);
      if (this.optEff() >= 1 && !this.container.getClientRects().length) return; // сцена скрыта за экраном — не рисуем
      const cap = +perfPref('fpscap', 0) || this.optCap();
      if (cap) { const nw = performance.now(); if (nw - (this._lastF || 0) < 1000 / cap - 2) return; this._lastF = nw; }
      const raw = this.clock.getDelta();
      const dt = Math.min(raw, 0.05);
      if (!this._qReady) { this._qReady = true; this.initQuality(); }
      this.trackFps(raw);
      this.update(dt, this.clock.elapsedTime);
      this.updateThrows?.(dt);
      if (this.hitKick > 0.01) { const k = this.hitKick; this.camera.rotateZ(Math.sin(this.clock.elapsedTime * 45) * 0.07 * k); this.camera.rotateX(-0.09 * k + Math.sin(this.clock.elapsedTime * 37) * 0.03 * k); this.hitKick *= Math.exp(-dt * 3.2); }
      if (this.shake > 0.001) {
        this.world.position.set((Math.random() - 0.5) * this.shake * 0.25, (Math.random() - 0.5) * this.shake * 0.25, 0);
        this.shake *= Math.exp(-dt * 3);
      } else if (this.world.position.x !== 0 || this.world.position.y !== 0) this.world.position.set(0, 0, 0);
      this.frame += 1;
      this.renderer.shadowMap.needsUpdate = this.shadowDirty > 0 || this.needShadowOpt(this.frame);
      if (this.shadowDirty > 0) this.shadowDirty -= 1;
      if (this.sky) this.sky.position.copy(this.camera.position);
      this.gradePass.uniforms.time.value = this.clock.elapsedTime;
      this.composer.render();
    };
    this.raf = requestAnimationFrame(this._loop);
  }

  resize() {
    const w = Math.max(this.container.clientWidth, 2);
    const h = Math.max(this.container.clientHeight, 2);
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    const pr = this.renderer.getPixelRatio();
    this.bloomPass.setSize(Math.max(2, Math.floor(w * pr * (this.bloomRes || 0.5))), Math.max(2, Math.floor(h * pr * (this.bloomRes || 0.5))));
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.onResize?.(w, h);
  }

  needShadow(f) { return f < 3; }

  // ───── киносцены: скриптовая камера, субтитры, чёрные полосы (делает UI через onCine/onCineText) ─────
  playCine(shots, { onDone, physics = false } = {}) {
    if (!shots?.length) { onDone?.(); return; }
    this.cine = { shots, i: 0, t: 0, onDone, physics };
    this.onCine?.(true, shots[0].text || ''); this.onCineText?.(shots[0].text || '');
  }
  skipCine() { const c = this.cine; if (!c) return; this.cine = null; this.cam?.copy?.(this.camera.position); this.onCine?.(false, ''); c.onDone?.(); }
  updateCine(dt) {
    const c = this.cine; if (!c) return false;
    const sh = c.shots[c.i]; c.t += dt;
    const u = Math.min(1, c.t / sh.dur), e = u * u * (3 - 2 * u);
    const f = sh.at(e, this);
    this.camera.position.set(f.pos[0], f.pos[1], f.pos[2]); this.camera.lookAt(f.look[0], f.look[1], f.look[2]);
    if (f.fov && Math.abs(this.camera.fov - f.fov) > 0.01) { this.camera.fov = f.fov; this.camera.updateProjectionMatrix(); }
    if (c.t >= sh.dur) {
      c.i += 1; c.t = 0;
      if (c.i >= c.shots.length) { this.cine = null; this.cam?.copy?.(this.camera.position); this.onCine?.(false, ''); c.onDone?.(); }
      else this.onCineText?.(c.shots[c.i].text || '');
    }
    return true;
  }


  // ───── режим «Оптимизация» (в настройках): снижает нагрузку БЕЗ падения чёткости картинки ─────
  /** 0 — выкл; 1 — лёгкая; 2 — максимальная. «Умная» включает ступени только когда не хватает FPS. */
  optEff() { const p = this._optP ?? (this._optP = perfPref('opt', '0')); return p === '2' ? 2 : p === '1' ? (this.extra || 0) : 0; }
  get heavyScene() { const n = this.constructor.name; return n === 'DriveStage' || n === 'DigStage' || n === 'InterrogationStage'; }
  /** Спокойные сцены (меню, бомба, шкаф) не требуют 60 кадров — экономим батарею и нагрев. */
  optCap() { const e = this.optEff(); if (!e || this.heavyScene) return 0; return e >= 2 ? 40 : 50; }
  /** Тени статичных сцен перерисовываем реже; в машинах — только на максимальном режиме. */
  needShadowOpt(f) {
    const n = this.needShadow(f), e = this.optEff();
    if (!e || f < 8 || !n) return n;
    if (this.heavyScene && e < 2) return n;
    return f % (e >= 2 ? 6 : 3) === 0;
  }

  initQuality() {
    let pref = 'auto', saved = null;
    try { pref = localStorage.getItem('quality') || 'auto'; saved = JSON.parse(localStorage.getItem('autoq') || 'null'); } catch { /* ok */ }
    this.auto = pref === 'auto';
    this.maxLevel = isMobile() ? 2 : 3; this.dynScale = 1; this.failed = 99; this.badStreak = 0; this.goodStreak = 0;
    // автонастройка помнит найденный уровень между запусками; без истории на телефоне стартуем осторожно
    if (this.auto) { this.level = saved && saved.l >= 0 ? Math.min(saved.l, this.maxLevel) : (isMobile() ? 1 : 2); this.dynScale = saved ? Math.max(0.75, Math.min(1, saved.d || 1)) : 1; }
    else this.level = Number(pref);
    this.maxFps = 0; this.lowCount = 0; this.highCount = 0;
    this.startT = performance.now(); this.lastChange = this.startT; this.lastSave = this.startT;
    this.applyQuality(this.level);
  }

  setPref(pref) {
    this.extra = 0;
    this.auto = pref === 'auto';
    this.lastChange = performance.now(); this.startT = this.lastChange; this.maxLevel = isMobile() ? 2 : 3; this.dynScale = 1; this.failed = 99; this.badStreak = 0; this.goodStreak = 0;
    if (this.auto) { let sv = null; try { sv = JSON.parse(localStorage.getItem('autoq') || 'null'); } catch { /* ok */ } this.level = sv ? Math.min(sv.l, this.maxLevel) : (isMobile() ? 1 : 2); this.dynScale = sv ? Math.max(0.75, sv.d) : 1; }
    this.applyQuality(this.auto ? this.level : Number(pref));
  }

  applyQuality(level) {
    this._optP = perfPref('opt', '0');
    const q = QUALITY[level];
    this.level = level;
    const pr = Math.max(0.75, Math.min(q.pr, window.devicePixelRatio || 1) * (this.dynScale || 1));
    this.renderer.setPixelRatio(pr);
    this.composer.setPixelRatio(pr);
    const oe = this.optEff();
    const ms = oe >= 1 ? Math.min(q.msaa, 2) : q.msaa; // MSAA 4× → 2×: заметно легче, картинка всё так же гладкая
    for (const rt of [this.composer.renderTarget1, this.composer.renderTarget2]) { rt.samples = ms; rt.dispose(); }
    this.bloomRes = oe >= 1 ? 0.25 : 0.5;
    this.resize();
    this.bloomPass.enabled = q.bloom && oe < 2 && perfPref('fx', '1') === '1';
    this.gradePass.enabled = perfPref('fx', '1') === '1';
    for (const l of this.shadowLights) {
      l.castShadow = q.shadow && perfPref('shadows', '1') === '1';
      const sm = oe >= 1 ? Math.min(q.smap, 1024) : q.smap;
      if (l.shadow.mapSize.x !== sm) { l.shadow.mapSize.set(sm, sm); l.shadow.map?.dispose(); l.shadow.map = null; }
    }
    this.shadowDirty = 4;
  }

  /** Замер FPS и автоподстройка: при просадке качество падает, при запасе — растёт. */
  /** Автонастройка: быстро снижает нагрузку при просадках, осторожно поднимает при запасе, запоминает результат. */
  trackFps(raw) {
    // всплеск: один очень долгий кадр (компиляция, GC) не считаем — но серия долгих кадров = лаги
    if (raw > 0.11) this._slow = (this._slow || 0) + 1; else this._slow = Math.max(0, (this._slow || 0) - 0.05);
    this._acc = (this._acc || 0) + raw; this._n = (this._n || 0) + 1;
    if (this._acc < 0.5) return;
    const fps = this._n / this._acc, slow = this._slow || 0;
    this._acc = 0; this._n = 0;
    fpsHook?.(fps, this.level, this.auto);
    if (!this.auto) return;
    const now = performance.now();
    if (now - this.startT < 1800) return; // короткий прогрев: шейдеры и текстуры
    this.maxFps = Math.max(fps, this.maxFps * 0.98);
    const bad = fps < 44 || slow >= 4, good = fps >= Math.max(55, this.maxFps * 0.93) && slow < 1;
    if (bad) { this.badStreak += (fps < 28 ? 2 : 1); this.goodStreak = 0; } else if (good) { this.goodStreak += 1; this.badStreak = 0; } else { this.badStreak = Math.max(0, this.badStreak - 1); this.goodStreak = 0; }
    if (this.badStreak >= 2) { // ~1 с плохого fps → ступенька вниз
      this.badStreak = 0;
      if (this._optP === '1' && (this.extra || 0) < 2) { this.extra = (this.extra || 0) + 1; this.lastChange = now; this.applyQuality(this.level); this._slow = 0; return; } // «Умная оптимизация»: сперва лёгкие меры, разрешение не трогаем
      if (this.dynScale > 0.76 && this.level >= 1) this.dynScale = Math.max(0.75, this.dynScale - 0.1); // сначала разрешение
      else if (this.level > 0) { this.failed = this.level; this.level -= 1; this.dynScale = 0.9; this.maxFps = 0; }
      else if (this.dynScale > 0.6) this.dynScale = Math.max(0.6, this.dynScale - 0.1); // самое низкое качество — ещё режем разрешение
      else { this._noTarget = true; return; }
      this.lastChange = now; this.applyQuality(this.level); this._slow = 0; this.save(now, true); return;
    }
    if (this.goodStreak >= 14 && now - this.lastChange > 6000) { // ~7 с запаса → ступенька вверх
      this.goodStreak = 0;
      if (this.dynScale < 1) this.dynScale = Math.min(1, this.dynScale + 0.1);
      else if (this._optP === '1' && (this.extra || 0) > 0) this.extra -= 1;
      else if (this.level < this.maxLevel && this.level + 1 < this.failed) this.level += 1;
      else { this.save(now); return; }
      this.lastChange = now; this.applyQuality(this.level); this.save(now, true);
    } else this.save(now);
  }
  save(now, force) {
    if (!force && now - this.lastSave < 15000) return;
    this.lastSave = now;
    try { localStorage.setItem('autoq', JSON.stringify({ l: this.level, d: Math.round(this.dynScale * 100) / 100 })); } catch { /* ok */ }
  }



  /** Друг за столом (режим «на двоих»). Вызывается после создания сцены. */
  setPartner(p) {
    if (!p || this.partnerCop) return;
    const isIntel = this instanceof IntelStage;
    const mat = new THREE.MeshStandardMaterial({ color: isIntel ? 0x3b4a3a : 0x2a2f36, roughness: 1 });
    const extra = [];
    let spec;
    if (isIntel) {
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.7, 0.9), mat); box.position.set(2.2, -1.25, 0.9); box.castShadow = true; extra.push(box);
      spec = { role: 'defuser', pos: [3.0, -1.75, 0.4], yaw: -1.25, extra };
    } else {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.8, 0.08), mat); wall.position.set(3.0, -0.6, -1.05); wall.castShadow = true; extra.push(wall);
      spec = { role: 'intel', pos: [3.0, -2.05, -1.9], yaw: -0.9, extra };
    }
    seatPartner(this, p, spec);
    this.partnerCop.group.scale.setScalar(1.3);
    this.shadowDirty = 6;
  }

  // ───── бросаемые предметы (чипсы, газировка и т.п.) ─────
  /** Мировая точка, куда летит предмет: id игрока или 'me' (камера). Переопределяется сценами. */
  throwTarget(id, out) {
    if (id === 'me' || id === this.meId) { out.copy(this.camera.position); out.y -= 0.25; return out; }
    if (this.partnerCop && (id === this.partnerId || id === undefined)) { this.partnerCop.head.getWorldPosition(out); return out; }
    const c = this.cops?.get?.(id); if (c) { c.head.getWorldPosition(out); return out; }
    return null;
  }
  setRemoteLook(id, yaw, pitch) { const c = this.copOf(id); if (c) { c.ty = yaw; c.tx = pitch; } }
  throwReact(id) { const c = (this.partnerCop && id === this.partnerId) ? this.partnerCop : this.cops?.get?.(id); if (c) c.hit = 1; }
  setSpeaking(id, on) { if (this.partnerCop && id === this.partnerId) this.partnerCop.speaking = !!on; }
  copOf(id) { return (this.partnerCop && id === this.partnerId) ? this.partnerCop : this.cops?.get?.(id); }
  isMe(id) { return id === 'me' || id === this.meId; }
  /** Бросок: замах бросающего, затем предмет летит дугой со шлейфом. */
  throwItem(kind, fromId, toId) {
    const cop = this.isMe(fromId) ? null : this.copOf(fromId);
    if (!this.isMe(fromId) && !cop) return;
    if (cop) cop.throwT = 1;
    (this.fx ||= []).push({ type: 'wind', t: 0, delay: cop ? 0.3 : 0.05, kind, from: fromId, to: toId });
    this.sfxThrow?.();
  }
  _launch(kind, fromId, toId) {
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    if (!this.throwTarget(toId, b)) return;
    if (this.isMe(fromId)) {
      this.camera.updateMatrixWorld();
      a.set(0.45, -0.45, -0.7).applyMatrix4(this.camera.matrixWorld);
    } else {
      if (!this.throwTarget(fromId, a)) return;
      a.y -= 0.35;
    }
    if (this.isMe(toId)) b.add(new THREE.Vector3((Math.random() - 0.5) * 0.3, -0.05, 0));
    const m = makeThrowItem(kind, this.throwScale || 2);
    m.position.copy(a); this.world.add(m);
    const d = a.distanceTo(b);
    this.fx.push({ type: 'proj', m, a, b, t: 0, dur: 0.9 + d * 0.07, h: 0.6 + d * 0.15, kind, to: toId, tr: 0, spin: new THREE.Vector3(Math.random() * 10 - 5, Math.random() * 10 - 5, Math.random() * 10 - 5) });
  }
  hitBurst(p, kind) {
    const cols = { chips: [0xf3c623, 0xe9a812, 0xd98b0a], soda: [0xdff3ff, 0x9fd8ff, 0xc9102a], pizza: [0xd8a35a, 0xc0392b, 0xf2d27a], tomato: [0xc81e1e, 0xe74c3c, 0x8b1111], paper: [0xffffff, 0xe6e6e6], donut: [0xf48fb1, 0xd7a86e, 0xfff0f5] }[kind] || [0xffffff];
    for (let i = 0; i < 16; i++) {
      const m = new THREE.Mesh(kind === 'soda' ? new THREE.SphereGeometry(0.035, 6, 6) : new THREE.BoxGeometry(0.06, 0.03, 0.06), new THREE.MeshStandardMaterial({ color: cols[i % cols.length], roughness: 0.7 }));
      m.position.copy(p); this.world.add(m);
      (this.fx ||= []).push({ type: 'part', m, v: new THREE.Vector3((Math.random() - 0.5) * 2.4, Math.random() * 2 + 0.6, (Math.random() - 0.5) * 2.4), life: 0.9 + Math.random() * 0.5, age: 0 });
    }
  }
  updateThrows(dt) {
    if (!this.fx?.length) return;
    for (let i = this.fx.length - 1; i >= 0; i--) {
      const f = this.fx[i];
      if (f.type === 'wind') { f.t += dt; if (f.t >= f.delay) { this.fx.splice(i, 1); this._launch(f.kind, f.from, f.to); } continue; }
      if (f.type === 'trail') { f.age += dt; const l = 1 - f.age / 0.4; f.m.scale.setScalar(Math.max(0.01, l)); if (l <= 0) { this.world.remove(f.m); f.m.material.dispose(); this.fx.splice(i, 1); } continue; }
      if (f.type === 'proj') {
        f.t += dt; const k = Math.min(1, f.t / f.dur);
        f.m.position.lerpVectors(f.a, f.b, k); f.m.position.y += Math.sin(k * Math.PI) * f.h;
        f.tr -= dt; if (f.tr <= 0 && k < 1) { f.tr = 0.03; const tm = new THREE.Mesh(TRAIL_GEO, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55 })); tm.position.copy(f.m.position); this.world.add(tm); this.fx.push({ type: 'trail', m: tm, age: 0 }); }
        f.m.rotation.x += f.spin.x * dt; f.m.rotation.y += f.spin.y * dt; f.m.rotation.z += f.spin.z * dt;
        if (k >= 1) { this.hitBurst(f.b, f.kind); this.throwReact(f.to); this.sfxHit?.(); this.onHitMe?.(f.kind, f.to); this.world.remove(f.m); f.m.traverse?.((o) => { o.geometry?.dispose?.(); }); this.fx.splice(i, 1); if (f.to === 'me' || f.to === this.meId) { this.shake = Math.max(this.shake || 0, 1.8); this.hitKick = 1; } }
      } else {
        f.age += dt; f.v.y -= 6 * dt; f.m.position.addScaledVector(f.v, dt); f.m.rotation.x += 5 * dt; f.m.rotation.z += 4 * dt;
        const left = 1 - f.age / f.life; f.m.scale.setScalar(Math.max(0.01, left));
        if (f.age >= f.life) { this.world.remove(f.m); f.m.geometry.dispose(); f.m.material.dispose(); this.fx.splice(i, 1); }
      }
    }
  }
  update() {}

  /** Клик (а не перетаскивание) по канве. */
  onTap(cb) {
    const el = this.renderer.domElement;
    let down = null;
    el.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
    el.addEventListener('pointerup', (e) => {
      if (!down) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      const dt = performance.now() - down.t;
      down = null;
      if (moved < 8 && dt < 600) cb(e);
    });
  }

  ray(e, objects) {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    return this.raycaster.intersectObjects(objects, false);
  }

  /** Частицы-искры/дым. */
  burst(pos, { count: cnt = 80, speed = 4, size = 0.1, color = 0xffd9a0, life = 1.2, gravity = 6 } = {}) {
    const oe = this.optEff(); const count = Math.max(6, Math.round(cnt * (oe >= 2 ? 0.4 : oe >= 1 ? 0.65 : 1)));
    const geo = new THREE.BufferGeometry();
    const p = new Float32Array(count * 3);
    const v = [];
    for (let i = 0; i < count; i++) {
      p[i * 3] = pos.x; p[i * 3 + 1] = pos.y; p[i * 3 + 2] = pos.z;
      const d = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.2).normalize().multiplyScalar(speed * (0.3 + Math.random()));
      v.push(d);
    }
    geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
    const mat = new THREE.PointsMaterial({ color, size, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    this.world.add(pts);
    this.fxList.push({ pts, v, t: 0, life, gravity });
  }

  updateFx(dt) {
    for (let i = this.fxList.length - 1; i >= 0; i--) {
      const f = this.fxList[i];
      f.t += dt;
      const pos = f.pts.geometry.attributes.position;
      for (let k = 0; k < f.v.length; k++) {
        f.v[k].y -= f.gravity * dt;
        pos.setXYZ(k, pos.getX(k) + f.v[k].x * dt, pos.getY(k) + f.v[k].y * dt, pos.getZ(k) + f.v[k].z * dt);
      }
      pos.needsUpdate = true;
      f.pts.material.opacity = Math.max(0, 1 - f.t / f.life);
      if (f.t >= f.life) {
        this.world.remove(f.pts);
        f.pts.geometry.dispose(); f.pts.material.dispose();
        this.fxList.splice(i, 1);
      }
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this._onResize);
    this.ro.disconnect();
    this.scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          for (const k of Object.keys(m)) if (m[k] && m[k].isTexture) m[k].dispose();
          m.dispose();
        }
      }
    });
    this.scene.environment?.dispose();
    this.composer.dispose?.();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
}

// ───────────── бомба ─────────────
const WIRE_X = [-0.8, 0, 0.8];
function wireCurve(x, i) {
  const s = (i % 2 ? 1 : -1) * (0.12 + 0.05 * i);
  return new THREE.CatmullRomCurve3([
    new THREE.Vector3(x, 0.5, 0.4),
    new THREE.Vector3(x + s * 0.4, 0.3, 0.52),
    new THREE.Vector3(x + s, 0.0, 0.57),
    new THREE.Vector3(x - s * 0.5, -0.4, 0.54),
    new THREE.Vector3(x, -0.78, 0.4),
  ]);
}

function buildBomb(wires) {
  const g = new THREE.Group();
  const caseTex = noiseTex(256, '#505848', 26, [2, 2]);
  const body = new THREE.Mesh(new RoundedBoxGeometry(3.4, 2.6, 0.7, 5, 0.1), std(0xffffff, { map: caseTex, bumpMap: caseTex, bumpScale: 0.6, roughness: 0.5, metalness: 0.55 }));
  body.castShadow = true; body.receiveShadow = true;
  g.add(body);

  const plate = new THREE.Mesh(new RoundedBoxGeometry(3.05, 2.25, 0.08, 3, 0.04), std(0x15181c, { roughness: 0.8, metalness: 0.4 }));
  plate.position.z = 0.34; plate.receiveShadow = true;
  g.add(plate);

  // экран таймера
  const [dc, dx] = makeCanvas(512, 160);
  const dtex = canvasTex(dc);
  const drawDisplay = (text, tone = '#ff4d3a') => {
    dx.fillStyle = '#060303'; dx.fillRect(0, 0, 512, 160);
    dx.shadowColor = tone; dx.shadowBlur = 24;
    dx.fillStyle = tone;
    dx.font = 'bold 118px "Courier New", monospace';
    dx.textAlign = 'center'; dx.textBaseline = 'middle';
    dx.fillText(text, 256, 84);
    dx.shadowBlur = 0;
    dtex.needsUpdate = true;
  };
  drawDisplay('--:--');
  const frame = new THREE.Mesh(new RoundedBoxGeometry(1.9, 0.66, 0.08, 2, 0.02), std(0x0c0d0f, { roughness: 0.4, metalness: 0.7 }));
  frame.position.set(0, 0.98, 0.4);
  g.add(frame);
  const display = new THREE.Mesh(new THREE.PlaneGeometry(1.72, 0.54), new THREE.MeshBasicMaterial({ map: dtex, toneMapped: false }));
  display.position.set(0, 0.98, 0.445);
  g.add(display);

  // клеммные колодки
  const termMat = std(0x2a2d33, { roughness: 0.5, metalness: 0.8 });
  for (const y of [0.52, -0.82]) {
    const blk = new THREE.Mesh(new RoundedBoxGeometry(2.7, 0.22, 0.2, 2, 0.03), termMat);
    blk.position.set(0, y, 0.4); blk.castShadow = true;
    g.add(blk);
    for (const x of WIRE_X) {
      const screw = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.04, 16), std(0xb9bcc2, { metalness: 1, roughness: 0.3 }));
      screw.rotation.x = Math.PI / 2; screw.position.set(x, y, 0.51);
      g.add(screw);
    }
  }

  // провода + бирки + невидимые «хит-трубки» для касаний
  const wireObjs = [];
  wires.forEach((w, i) => {
    const curve = wireCurve(WIRE_X[i], i);
    const mat = new THREE.MeshPhysicalMaterial({ color: w.color, roughness: 0.35, clearcoat: 0.7, clearcoatRoughness: 0.25, envMapIntensity: 0.9, emissive: w.color, emissiveIntensity: 0 });
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 72, 0.036, 12, false), mat);
    tube.castShadow = true;
    const hit = new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.12, 6, false), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }));
    hit.userData.wireIndex = i;
    const tagPos = curve.getPoint(0.36);
    const tag = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.025), [
      std(0x888888), std(0x888888), std(0x888888), std(0x888888),
      new THREE.MeshStandardMaterial({ map: tagTexture(w.symbol), roughness: 0.7, metalness: 0.1, envMapIntensity: 0.5 }),
      std(0x777777),
    ]);
    tag.position.copy(tagPos); tag.position.z += 0.045; tag.castShadow = true;
    const grp = new THREE.Group();
    grp.add(tube, tag);
    g.add(grp, hit);
    wireObjs.push({ curve, tube, hit, tag, group: grp, mat, cut: false });
  });

  // декор: батареи слева, замок и антенна справа
  for (let k = 0; k < 3; k++) {
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.8, 20), std(k % 2 ? 0x9a9488 : 0x6f7a8a, { metalness: 0.8, roughness: 0.35 }));
    cap.position.set(-1.45, -0.3 + k * 0.0, 0.5 + k * 0.0);
    cap.position.set(-1.43, 0.35 - k * 0.5, 0.48);
    cap.castShadow = true;
    g.add(cap);
  }
  const lock = new THREE.Mesh(new RoundedBoxGeometry(0.34, 0.5, 0.12, 2, 0.02), std(0x2d3138, { metalness: 0.7, roughness: 0.4 }));
  lock.position.set(1.43, 0.2, 0.44);
  g.add(lock);
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.045, 16, 16), new THREE.MeshBasicMaterial({ color: 0xff3b2f, toneMapped: false }));
  led.position.set(1.43, 0.34, 0.52);
  g.add(led);
  const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.02, 0.9, 8), std(0x111111, { metalness: 0.9 }));
  ant.position.set(1.55, 1.7, 0.2);
  g.add(ant);
  for (const [sx, sy] of [[-1.55, 1.15], [1.55, 1.15], [-1.55, -1.15], [1.55, -1.15]]) {
    const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.05, 6), std(0xaaaaaa, { metalness: 1, roughness: 0.3 }));
    bolt.rotation.x = Math.PI / 2; bolt.position.set(sx, sy, 0.37);
    g.add(bolt);
  }
  const handle = new THREE.Mesh(new THREE.TorusGeometry(0.4, 0.04, 8, 24, Math.PI), std(0x1b1d21, { metalness: 0.8, roughness: 0.4 }));
  handle.position.set(0, 1.3, 0);
  g.add(handle);

  return { group: g, wires: wireObjs, led, drawDisplay, ledMat: led.material };
}

// ───────────── окружение для сцен ─────────────
function addBunker(stage) {
  const { world, scene } = stage;
  scene.background = new THREE.Color(0x07090c);
  scene.fog = new THREE.Fog(0x07090c, 9, 24);

  const wallTex = noiseTex(512, '#3a3d40', 40, [5, 2]);
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(30, 11), std(0xffffff, { map: wallTex, bumpMap: wallTex, bumpScale: 1.2, roughness: 0.95, metalness: 0 }));
  wall.position.set(0, 3, -3.6); wall.receiveShadow = true;
  world.add(wall);
  const floorTex = noiseTex(512, '#26282b', 34, [6, 6]);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(30, 20), std(0xffffff, { map: floorTex, roughness: 0.9, metalness: 0.1 }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = -3.0; floor.receiveShadow = true;
  world.add(floor);

  // опасная полоса на стене
  const [hc, hx] = makeCanvas(512, 64);
  hx.fillStyle = '#d8b21d'; hx.fillRect(0, 0, 512, 64);
  hx.fillStyle = '#17181a';
  for (let x = -64; x < 576; x += 64) { hx.beginPath(); hx.moveTo(x, 64); hx.lineTo(x + 32, 64); hx.lineTo(x + 64, 0); hx.lineTo(x + 32, 0); hx.closePath(); hx.fill(); }
  const hz = canvasTex(hc); hz.wrapS = THREE.RepeatWrapping; hz.repeat.set(8, 1);
  const stripe = new THREE.Mesh(new THREE.PlaneGeometry(30, 0.5), new THREE.MeshStandardMaterial({ map: hz, roughness: 0.7, envMapIntensity: 0.4 }));
  stripe.position.set(0, -0.2, -3.58);
  world.add(stripe);

  // балки, ящики, бочки
  for (const x of [-6, -2.5, 2.5, 6]) {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(0.4, 11, 0.4), std(0x2a2e33, { metalness: 0.7, roughness: 0.5 }));
    beam.position.set(x, 3, -3.4); beam.castShadow = true;
    world.add(beam);
  }
  const crateTex = noiseTex(256, '#5a4a32', 40, [1, 1]);
  const crates = [[-4.2, -2.4, -1.8, 1.2], [-3.2, -2.6, -2.6, 0.9], [4.4, -2.4, -2.0, 1.3], [3.3, -2.7, -1.2, 0.7]];
  for (const [x, y, z, s] of crates) {
    const cr = new THREE.Mesh(new THREE.BoxGeometry(s, s, s), std(0xffffff, { map: crateTex, roughness: 0.85, metalness: 0 }));
    cr.position.set(x, y + (s - 1) / 2 + 0.1, z); cr.rotation.y = x * 0.3;
    cr.castShadow = true; cr.receiveShadow = true;
    world.add(cr);
  }
  for (const [x, z] of [[-5.2, -1.2], [5.3, -0.4]]) {
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.1, 24), std(0x2f4a63, { metalness: 0.6, roughness: 0.45 }));
    barrel.position.set(x, -2.35, z); barrel.castShadow = true; barrel.receiveShadow = true;
    world.add(barrel);
  }

  // подвесная лампа
  const lamp = new THREE.Group();
  const shade = new THREE.Mesh(new THREE.ConeGeometry(0.7, 0.5, 24, 1, true), std(0x1d2024, { metalness: 0.8, roughness: 0.4, side: THREE.DoubleSide }));
  shade.position.y = 0.2;
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 16), new THREE.MeshBasicMaterial({ color: 0xfff1cf, toneMapped: false }));
  const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 4, 6), std(0x000000));
  cord.position.y = 2.3;
  lamp.add(shade, bulb, cord);
  lamp.position.set(1.8, 2.6, 0.6);
  world.add(lamp);
  bunkerDetails(stage);
}

function addDust(stage, area = [8, 5, 6], n = 220) {
  const geo = new THREE.BufferGeometry();
  const p = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { p[i * 3] = (Math.random() - 0.5) * area[0]; p[i * 3 + 1] = Math.random() * area[1] - 2; p[i * 3 + 2] = (Math.random() - 0.5) * area[2]; }
  geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
  const pts = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xcfd8e6, size: 0.025, transparent: true, opacity: 0.45, depthWrite: false, sizeAttenuation: true }));
  pts.frustumCulled = false;
  stage.world.add(pts);
  return pts;
}

// ───────────── сцена: сапёр ─────────────

/** Друг за столом (режим «на двоих»): модель сидит рядом, но бомбы не видит. */
function seatPartner(stage, partner, spec) {
  if (!partner) return;
  const cop = makeCop(spec.role, partner.nick || 'Друг', partner.cos);
  cop.hit = 0;
  cop.group.position.set(spec.pos[0], spec.pos[1], spec.pos[2]);
  cop.group.rotation.y = spec.yaw; cop.baseY = spec.pos[1]; cop.baseYaw = spec.yaw;
  stage.world.add(cop.group);
  stage.partnerCop = cop; stage.partnerId = partner.id;
  for (const o of spec.extra || []) stage.world.add(o);
}

/** Тело и бросок: корпус следует за взглядом, рука замахивается. */
function animateCopBody(c, dt, t) {
  c.throwT = Math.max(0, (c.throwT || 0) - dt * 1.8);
  const sw = Math.sin((1 - c.throwT) * Math.PI);
  if (c.throwT > 0 && c.arms[1]) c.arms[1].rotation.x = -2.4 * sw; else if (c.arms[1]) c.arms[1].rotation.x += (0 - c.arms[1].rotation.x) * Math.min(1, dt * 8);
  const base = c.baseYaw || 0;
  c.group.rotation.y = base + (c.yaw || 0) * 0.35 + (c.throwT > 0 ? -0.25 * sw : 0);
  c.group.rotation.x = -(c.pitch || 0) * 0.18 + (c.throwT > 0 ? -0.2 * sw : 0);
}

function animatePartner(stage, dt, t) {
  const c = stage.partnerCop; if (!c) return;
  const k = 1 - Math.exp(-dt * 10);
  c.yaw += (c.ty - c.yaw) * k; c.pitch += (c.tx - c.pitch) * k;
  c.talk = c.speaking ? 0.5 + 0.5 * Math.sin(t * 18) : 0;
  c.mouth.scale.y = 1 + c.talk * 3;
  c.hit = Math.max(0, (c.hit || 0) - dt * 1.6);
  c.group.position.y = c.baseY + (c.speaking ? Math.abs(Math.sin(t * 9)) * 0.012 : 0) + Math.sin(t * 1.3) * 0.004;
  c.head.rotation.x = -c.pitch - 0.25 * c.hit;
  c.head.rotation.y = c.yaw + (c.hit ? Math.sin(t * 40) * 0.12 * c.hit : 0);
  animateCopBody(c, dt, t);
  c.group.rotation.z = Math.sin(c.hit * 8) * 0.08 * c.hit;
}

export class DefuserStage extends Stage {
  constructor(container, wiresData, opts = {}) {
    super(container, { bloom: 0.55 });
    this.meId = opts.me; this.throwScale = 1.6; this.partnerOpt = opts.partner || null;
    this.onSelect = null;
    this.selected = -1;
    this.hover = -1;
    this.cutDone = false;
    this.debris = [];
    this.flash = 0;
    this.pieces = [];

    addBunker(this);
    this.dust = addDust(this);

    // стол
    const tableTex = noiseTex(512, '#4b4f55', 30, [3, 2]);
    const table = new THREE.Mesh(new THREE.BoxGeometry(9, 0.22, 4.5), std(0xffffff, { map: tableTex, bumpMap: tableTex, bumpScale: 0.4, metalness: 0.8, roughness: 0.45 }));
    table.position.set(0, -1.42, 0.5); table.receiveShadow = true; table.castShadow = true;
    this.world.add(table);
    for (const [x, z] of [[-4.2, -1.5], [4.2, -1.5], [-4.2, 2.3], [4.2, 2.3]]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.25, 1.7, 0.25), std(0x22262b, { metalness: 0.8 }));
      leg.position.set(x, -2.3, z); leg.castShadow = true;
      this.world.add(leg);
    }
    // инструменты на столе
    const cutter = new THREE.Group();
    for (const s of [-1, 1]) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.02, 0.7), std(0xb7bcc4, { metalness: 1, roughness: 0.25 }));
      blade.position.set(s * 0.06, 0, -0.3); blade.rotation.y = s * 0.12;
      const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.75, 12), std(0x7a1d1d, { roughness: 0.6 }));
      handle.rotation.x = Math.PI / 2; handle.position.set(s * 0.12, 0, 0.4); handle.rotation.y = s * 0.14;
      cutter.add(blade, handle);
    }
    cutter.position.set(2.5, -1.29, 1.4); cutter.rotation.y = -0.5;
    cutter.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    this.world.add(cutter);

    // бомба
    this.bomb = buildBomb(wiresData.map((w) => ({ color: w.shade, symbol: w.symbol })));
    this.bomb.group.position.set(0, -0.1, 0);
    this.bomb.group.rotation.x = -0.06;
    this.world.add(this.bomb.group);
    // подставки
    for (const x of [-1.2, 1.2]) {
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.18, 0.9), std(0x22262b, { metalness: 0.8 }));
      foot.position.set(x, -1.28, 0); foot.castShadow = true;
      this.world.add(foot);
    }

    // свет
    const key = new THREE.SpotLight(0xfff0d8, 260, 14, 0.62, 0.55, 2);
    key.position.set(1.8, 2.5, 3.2); key.target.position.set(0, 0, 0.3);
    key.castShadow = true; key.shadow.mapSize.set(1024, 1024); key.shadow.bias = -0.0004; key.shadow.normalBias = 0.02;
    this.world.add(key, key.target);
    this.shadowLights.push(key);
    const fill = new THREE.PointLight(0x7fa6ff, 22, 12, 2); fill.position.set(-3.5, 1, 3);
    const rim = new THREE.PointLight(0xffb27a, 30, 10, 2); rim.position.set(0, 2.2, -1.6);
    this.world.add(fill, rim);
    this.flashLight = new THREE.PointLight(0xffffff, 0, 30, 2);
    this.flashLight.position.set(0, 0.2, 1.5);
    this.world.add(this.flashLight);

    // камера + управление
    this.camera.position.set(0, 0.15, 6);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 0, 0.4);
    this.controls.enableDamping = true;
    this.controls.enablePan = false;
    this.controls.minAzimuthAngle = -0.85; this.controls.maxAzimuthAngle = 0.85;
    this.controls.minPolarAngle = 1.1; this.controls.maxPolarAngle = 1.8;
    this.controls.rotateSpeed = 0.6;
    this.onResize = () => this.fitCamera();
    this.fitCamera();

    this.renderer.domElement.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse' || this.cutDone) return;
      const h = this.ray(e, this.bomb.wires.filter((w) => !w.cut).map((w) => w.hit))[0];
      const idx = h ? h.object.userData.wireIndex : -1;
      if (idx !== this.hover) { this.hover = idx; this.renderer.domElement.style.cursor = idx >= 0 ? 'pointer' : 'grab'; }
    });
    this.onTap((e) => {
      if (this.cutDone) return;
      const h = this.ray(e, this.bomb.wires.filter((w) => !w.cut).map((w) => w.hit))[0];
      this.select(h ? h.object.userData.wireIndex : -1);
    });

    // стрелка-указатель над выбранным проводом
    const [ac, ax] = makeCanvas(64, 64);
    ax.fillStyle = '#fff'; ax.beginPath(); ax.moveTo(8, 10); ax.lineTo(56, 10); ax.lineTo(32, 56); ax.closePath(); ax.fill();
    this.marker = new THREE.Sprite(new THREE.SpriteMaterial({ map: canvasTex(ac), transparent: true, depthTest: false, toneMapped: false }));
    this.marker.scale.set(0.28, 0.28, 1); this.marker.visible = false; this.marker.renderOrder = 10;
    this.bomb.group.add(this.marker);
  }

  fitCamera() {
    const a = this.camera.aspect;
    const dist = Math.max(4.1, 5.3 / a) * 1.02;
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.camera.position.copy(this.controls.target).addScaledVector(dir, dist);
    this.controls.minDistance = dist * 0.6;
    this.controls.maxDistance = dist * 1.25;
  }

  select(i) {
    this.selected = i;
    this.marker.visible = i >= 0;
    if (i >= 0) this.marker.position.set(WIRE_X[i], 0.85, 0.65);
    this.onSelect?.(i);
  }

  setTime(text) { if (this.cutDone) return; if (text !== this._lastText) { this._lastText = text; this.bomb.drawDisplay(text, this.cutDone ? this._tone : '#ff4d3a'); } }

  /** Анимация перерезания; результат определяет сервер. */
  playResult(outcome, index) {
    this.cutDone = true;
    this.marker.visible = false;
    if (index !== null && index !== undefined && index >= 0) this.cutWire(index);
    if (outcome === 'defused') {
      this._tone = '#6dff9a';
      this.bomb.drawDisplay('SAFE', '#6dff9a');
      this.bomb.ledMat.color.set(0x6dff9a);
      this.flash = 0.35;
      this.burst(new THREE.Vector3(0, 0.3, 0.7), { count: 60, speed: 2, size: 0.06, color: 0xcfffe0, life: 1.6, gravity: 1 });
    } else {
      this._tone = '#ff4d3a';
      this.bomb.drawDisplay(outcome === 'timeout' ? '00:00' : 'BOOM', '#ff4d3a');
      setTimeout(() => this.explode(), outcome === 'timeout' ? 150 : 450);
    }
  }

  cutWire(i) {
    const w = this.bomb.wires[i];
    if (!w || w.cut) return;
    w.cut = true;
    const T = 0.62;
    const part = (t0, t1, pivot) => {
      const pts = [];
      for (let k = 0; k <= 20; k++) pts.push(w.curve.getPoint(t0 + (t1 - t0) * (k / 20)).clone().sub(pivot));
      const g = new THREE.Group();
      g.position.copy(pivot);
      g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 32, 0.036, 12, false), w.mat));
      this.bomb.group.add(g);
      return g;
    };
    const top = part(0, T, w.curve.getPoint(0));
    const bot = part(T, 1, w.curve.getPoint(1));
    // бирка остаётся на верхней половине
    const topPivot = w.curve.getPoint(0);
    w.group.remove(w.tag);
    w.tag.position.sub(topPivot);
    top.add(w.tag);
    w.group.visible = false;
    w.hit.visible = false;
    this.pieces.push({ g: top, vz: 0, ang: 0, dir: -1 }, { g: bot, vz: 0, ang: 0, dir: 1 });
    const cutPos = w.curve.getPoint(T).clone();
    this.burst(this.bomb.group.localToWorld(cutPos), { count: 70, speed: 3.2, size: 0.07, color: 0xffe2a8, life: 0.9, gravity: 7 });
    this.flash = Math.max(this.flash, 0.25);
  }

  explode() {
    this.flash = 1.6;
    this.shake = 2.2;
    this.bomb.group.visible = false;
    const center = new THREE.Vector3(0, 0, 0.5);
    this.burst(center, { count: 260, speed: 9, size: 0.18, color: 0xffb060, life: 1.8, gravity: 3 });
    this.burst(center, { count: 160, speed: 5, size: 0.3, color: 0x666666, life: 2.6, gravity: -0.5 });
    for (let k = 0; k < 16; k++) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.15 + Math.random() * 0.3, 0.1 + Math.random() * 0.25, 0.05 + Math.random() * 0.1), std(0x3a3f35, { metalness: 0.7, roughness: 0.5 }));
      m.position.copy(center);
      m.castShadow = true;
      this.world.add(m);
      this.debris.push({ m, v: new THREE.Vector3((Math.random() - 0.5) * 8, Math.random() * 5 + 1, Math.random() * 6 - 1), r: new THREE.Vector3(Math.random() * 8, Math.random() * 8, Math.random() * 8) });
    }
  }

  needShadow() { return this.cutDone || this.frame < 4; }

  update(dt, t) {
    animatePartner(this, dt, t);
    if (this.alarm) { const on = Math.sin(t * 4) > 0.2; this.alarm.material.color.setHex(on ? 0xff2a1a : 0x4a0d08); this.alarmL.intensity = on ? 14 : 0; }
    this.controls.update();
    this.updateFx(dt);
    this.dust.rotation.y += dt * 0.01;
    this.dust.position.y = Math.sin(t * 0.2) * 0.1;

    // подсветка выбранного/наведённого провода
    this.bomb.wires.forEach((w, i) => {
      if (w.cut) return;
      const pulse = 0.45 + 0.35 * Math.sin(t * 6);
      w.mat.emissiveIntensity = i === this.selected ? pulse : i === this.hover ? 0.25 : 0;
    });
    if (this.marker.visible) this.marker.position.y = 0.85 + Math.sin(t * 6) * 0.04;
    this.bomb.ledMat.color.setHex(this.cutDone ? this.bomb.ledMat.color.getHex() : (Math.sin(t * 5) > 0 ? 0xff3b2f : 0x4a0e0a));

    // анимация разрезанных проводов
    for (const p of this.pieces) {
      p.vz += dt * 9;
      p.ang = Math.min(p.ang + p.vz * dt * 0.35, 1.25);
      p.g.rotation.z = p.dir * p.ang * 0.6;
      p.g.rotation.x = p.dir > 0 ? p.ang * 0.5 : -p.ang * 0.2;
    }
    for (const d of this.debris) {
      d.v.y -= 9 * dt;
      d.m.position.addScaledVector(d.v, dt);
      d.m.rotation.x += d.r.x * dt; d.m.rotation.y += d.r.y * dt; d.m.rotation.z += d.r.z * dt;
      if (d.m.position.y < -1.3) { d.m.position.y = -1.3; d.v.y *= -0.3; d.v.x *= 0.7; d.v.z *= 0.7; }
    }
    this.flash *= Math.exp(-dt * 2.4);
    this.flashLight.intensity = this.flash * 900;
    this.bloomPass.strength = this.baseBloom + this.flash * 1.2;
  }
}

// ───────────── сцена: разведчик ─────────────
export class IntelStage extends Stage {
  constructor(container, opts = {}) {
    super(container, { bloom: 0.6 });
    this.meId = opts.me; this.throwScale = 1.2;
    this.onPaper = null;
    this.hoverPaper = false;
    this.flash = 0;
    this.statics = [];
    this.px = 0; this.py = 0;
    this.result = null;

    const { world, scene } = this;
    scene.background = new THREE.Color(0x05070a);
    scene.fog = new THREE.Fog(0x05070a, 8, 22);

    // стены/пол
    const wallTex = noiseTex(512, '#23282f', 26, [4, 2]);
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(24, 9), std(0xffffff, { map: wallTex, bumpMap: wallTex, bumpScale: 0.8, roughness: 0.95, metalness: 0 }));
    wall.position.set(0, 2.2, -3.6); wall.receiveShadow = true;
    world.add(wall);
    const floorTex = noiseTex(512, '#17191d', 22, [5, 5]);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(24, 16), std(0xffffff, { map: floorTex, roughness: 0.8 }));
    floor.rotation.x = -Math.PI / 2; floor.position.y = -2.6; floor.receiveShadow = true;
    world.add(floor);

    // стена мониторов (бомбу видеть нельзя!)
    const mkScreen = (w, h, x, y, label, noisy) => {
      const [c, cx] = makeCanvas(256, Math.round(256 * h / w));
      const tex = canvasTex(c);
      const draw = (t) => {
        cx.fillStyle = '#04070a'; cx.fillRect(0, 0, c.width, c.height);
        if (noisy) {
          const img = cx.getImageData(0, 0, c.width, c.height);
          for (let i = 0; i < img.data.length; i += 4) { const v = Math.random() * 70; img.data[i] = v; img.data[i + 1] = v; img.data[i + 2] = v + 6; img.data[i + 3] = 255; }
          cx.putImageData(img, 0, 0);
        }
        cx.fillStyle = 'rgba(255,255,255,0.88)';
        cx.font = `bold ${Math.round(c.width / 14)}px "Courier New", monospace`;
        cx.textAlign = 'center'; cx.textBaseline = 'middle';
        const lines = label.split('\n');
        lines.forEach((ln, k) => cx.fillText(ln, c.width / 2, c.height / 2 + (k - (lines.length - 1) / 2) * c.width / 11));
        if (Math.floor(t * 2) % 2 === 0) { cx.fillStyle = '#ff5b4a'; cx.beginPath(); cx.arc(14, 14, 5, 0, 7); cx.fill(); }
        tex.needsUpdate = true;
      };
      draw(0);
      const bezel = new THREE.Mesh(new RoundedBoxGeometry(w + 0.12, h + 0.12, 0.1, 2, 0.02), std(0x0e1013, { metalness: 0.6, roughness: 0.5 }));
      bezel.position.set(x, y, -3.45);
      const scr = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
      scr.position.set(x, y, -3.39);
      world.add(bezel, scr);
      this.statics.push({ draw, noisy, tex, t: 0 });
      return { draw };
    };
    mkScreen(1.9, 1.15, -2.2, 1.9, 'CAM 01\nНЕТ СИГНАЛА', true);
    this.mainScreen = mkScreen(2.8, 1.65, 0, 1.75, 'ВИДЕО С БОМБЫ\nНЕДОСТУПНО', true);
    mkScreen(1.9, 1.15, 2.2, 1.9, 'CAM 03\nНЕТ СИГНАЛА', true);
    mkScreen(1.9, 1.0, -2.2, 0.55, 'СВЯЗЬ: ОК', false);
    mkScreen(1.9, 1.0, 2.2, 0.55, 'ТАЙМЕР: ЗАПУЩЕН', false);

    // стол
    const deskTex = noiseTex(512, '#5b4430', 46, [2, 1]);
    const desk = new THREE.Mesh(new RoundedBoxGeometry(6.2, 0.16, 2.6, 3, 0.03), std(0xffffff, { map: deskTex, bumpMap: deskTex, bumpScale: 0.5, roughness: 0.55, metalness: 0.05 }));
    desk.position.set(0, -1.0, 0.6); desk.castShadow = true; desk.receiveShadow = true;
    world.add(desk);
    for (const [x, z] of [[-2.9, -0.5], [2.9, -0.5], [-2.9, 1.7], [2.9, 1.7]]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.7, 0.16), std(0x1a1c20, { metalness: 0.8 }));
      leg.position.set(x, -1.9, z); leg.castShadow = true;
      world.add(leg);
    }

    // бумажка на планшете
    this.paperGroup = new THREE.Group();
    const board = new THREE.Mesh(new RoundedBoxGeometry(1.15, 1.5, 0.05, 2, 0.02), std(0x2a2118, { roughness: 0.7 }));
    board.castShadow = true;
    const [pc, px] = makeCanvas(512, 680);
    px.fillStyle = '#efe7cf'; px.fillRect(0, 0, 512, 680);
    for (let i = 0; i < 1800; i++) { px.fillStyle = `rgba(90,70,40,${Math.random() * 0.05})`; px.fillRect(Math.random() * 512, Math.random() * 680, 2, 2); }
    px.fillStyle = '#9d1d1d'; px.font = 'bold 56px "Courier New", monospace'; px.textAlign = 'center';
    px.save(); px.translate(256, 100); px.rotate(-0.08); px.strokeStyle = '#9d1d1d'; px.lineWidth = 5; px.strokeRect(-190, -52, 380, 80); px.fillText('СЕКРЕТНО', 0, 0); px.restore();
    px.fillStyle = '#2b2b2b'; px.font = '28px "Courier New", monospace'; px.textAlign = 'left';
    px.fillText('ЗАДАНИЕ №', 50, 190);
    px.fillStyle = '#555';
    for (let i = 0; i < 9; i++) { px.fillRect(50, 235 + i * 42, 300 + Math.random() * 110, 6); }
    px.fillStyle = '#9d1d1d'; px.font = 'bold 30px "Courier New", monospace';
    px.fillText('→ ОТКРЫТЬ', 50, 640);
    this.paperTex = canvasTex(pc);
    this.paperMat = new THREE.MeshStandardMaterial({ map: this.paperTex, roughness: 0.9, emissive: 0xfff0c0, emissiveIntensity: 0, emissiveMap: this.paperTex });
    this.paper = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 1.33), this.paperMat);
    this.paper.position.z = 0.03; this.paper.receiveShadow = true;
    this.paperGroup.add(board, this.paper);
    this.paperGroup.position.set(-0.1, -0.37, 0.75);
    this.paperGroup.rotation.set(-0.8, 0, 0.1);
    world.add(this.paperGroup);

    // ноутбук
    const lap = new THREE.Group();
    const lbase = new THREE.Mesh(new RoundedBoxGeometry(1.5, 0.06, 1.0, 2, 0.02), std(0x2a2d33, { metalness: 0.9, roughness: 0.35 }));
    const [lc, lx] = makeCanvas(512, 320);
    lx.fillStyle = '#071018'; lx.fillRect(0, 0, 512, 320);
    lx.fillStyle = '#35e08a'; lx.font = '22px "Courier New", monospace';
    ['> связь с сапёром: установлена', '> бомба: 3 провода', '> задание: найти нужный', '> ждите сигнала..._'].forEach((s, i) => lx.fillText(s, 24, 50 + i * 36));
    const lscreen = new THREE.Mesh(new THREE.PlaneGeometry(1.36, 0.85), new THREE.MeshBasicMaterial({ map: canvasTex(lc), toneMapped: false }));
    const lback = new THREE.Mesh(new RoundedBoxGeometry(1.5, 0.95, 0.04, 2, 0.02), std(0x2a2d33, { metalness: 0.9, roughness: 0.35 }));
    const lid = new THREE.Group();
    lid.add(lback); lscreen.position.z = 0.025; lid.add(lscreen);
    lid.position.set(0, 0.48, -0.5); lid.rotation.x = -0.25;
    lap.add(lbase, lid);
    lap.position.set(1.7, -0.89, 0.5); lap.rotation.y = -0.3;
    lap.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    world.add(lap);

    // кружка, карандаш, рация
    const mug = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.12, 0.28, 24), std(0xe9e4d8, { roughness: 0.4 }));
    mug.position.set(0.75, -0.78, 0.9); mug.castShadow = true;
    const handle = new THREE.Mesh(new THREE.TorusGeometry(0.08, 0.02, 8, 16, Math.PI), std(0xe9e4d8, { roughness: 0.4 }));
    handle.position.set(0.16, 0, 0); handle.rotation.z = -Math.PI / 2;
    mug.add(handle);
    world.add(mug);
    const pencil = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.5, 8), std(0xd9a21b));
    pencil.rotation.set(Math.PI / 2, 0, 0.9); pencil.position.set(0.5, -0.9, 1.3);
    world.add(pencil);
    const radio = new THREE.Mesh(new RoundedBoxGeometry(0.55, 0.9, 0.3, 3, 0.05), std(0x2f3a2b, { roughness: 0.6, metalness: 0.4 }));
    radio.position.set(-2.1, -0.5, 0.3); radio.castShadow = true;
    const rled = new THREE.Mesh(new THREE.SphereGeometry(0.035, 12, 12), new THREE.MeshBasicMaterial({ color: 0x66ff88, toneMapped: false }));
    rled.position.set(0.15, 0.3, 0.16);
    const rant = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.012, 0.9, 6), std(0x111111));
    rant.position.set(0.2, 0.85, 0);
    radio.add(rled, rant);
    this.rled = rled;
    world.add(radio);

    // настольная лампа
    const lampG = new THREE.Group();
    const lb = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, 0.06, 24), std(0x1d2024, { metalness: 0.8 }));
    const arm1 = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.1, 8), std(0x1d2024, { metalness: 0.8 }));
    arm1.position.set(0, 0.55, 0); arm1.rotation.z = 0.25;
    const arm2 = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.9, 8), std(0x1d2024, { metalness: 0.8 }));
    arm2.position.set(0.45, 1.1, 0); arm2.rotation.z = -1.1;
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.34, 24, 1, true), std(0x23272c, { metalness: 0.8, side: THREE.DoubleSide }));
    head.position.set(0.8, 1.2, 0); head.rotation.z = 0.5;
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 12), new THREE.MeshBasicMaterial({ color: 0xfff1cf, toneMapped: false }));
    bulb.position.set(0.82, 1.12, 0);
    lampG.add(lb, arm1, arm2, head, bulb);
    lampG.position.set(-0.9, -0.9, 0.05);
    lampG.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    world.add(lampG);

    // свет
    const spot = new THREE.SpotLight(0xffe2b0, 150, 10, 0.55, 0.6, 2);
    spot.position.set(-0.1, 0.5, 0.9); spot.target.position.set(-0.1, -0.37, 0.75);
    spot.castShadow = true; spot.shadow.mapSize.set(1024, 1024); spot.shadow.bias = -0.0004; spot.shadow.normalBias = 0.02;
    world.add(spot, spot.target);
    this.shadowLights.push(spot);
    const screenGlow = new THREE.PointLight(0x7fb2ff, 26, 10, 2); screenGlow.position.set(0, 1.4, -2.4);
    const warm = new THREE.PointLight(0xffb27a, 12, 9, 2); warm.position.set(2.5, 1, 2);
    world.add(screenGlow, warm);
    this.flashLight = new THREE.PointLight(0xffffff, 0, 30, 2); this.flashLight.position.set(0, 1, 1);
    world.add(this.flashLight);

    this.dust = addDust(this, [6, 3.5, 4], 160);
    this.dust.position.set(-0.3, -0.2, 0.8);

    this.camera.position.set(0, 0.55, 4.3);
    this.camLook = new THREE.Vector3(0, -0.15, 0);
    this.onResize = () => { this.baseZ = Math.max(4.0, 4.8 / Math.max(this.camera.aspect, 0.4) * 0.95); };
    this.baseZ = 4.3;
    this.onResize();

    this.onTap((e) => { if (this.ray(e, [this.paper])[0]) this.onPaper?.(); });
    this.renderer.domElement.addEventListener('pointermove', (e) => {
      const r = this.renderer.domElement.getBoundingClientRect();
      this.px = ((e.clientX - r.left) / r.width) * 2 - 1;
      this.py = ((e.clientY - r.top) / r.height) * 2 - 1;
      if (e.pointerType === 'mouse') {
        const on = !!this.ray(e, [this.paper])[0];
        if (on !== this.hoverPaper) { this.hoverPaper = on; this.renderer.domElement.style.cursor = on ? 'pointer' : 'default'; }
      }
    });
  }

  playResult(outcome) {
    this.result = outcome;
    const label = outcome === 'defused' ? 'БОМБА\nОБЕЗВРЕЖЕНА' : outcome === 'timeout' ? 'ВРЕМЯ\nВЫШЛО' : 'ВЗРЫВ';
    this.statics[1].draw = (t) => {
      const c = this.statics[1].tex.image; const cx = c.getContext('2d');
      cx.fillStyle = outcome === 'defused' ? '#04180c' : '#220505'; cx.fillRect(0, 0, c.width, c.height);
      cx.fillStyle = outcome === 'defused' ? '#6dff9a' : '#ff5b4a';
      cx.font = `bold ${Math.round(c.width / 9)}px "Courier New", monospace`; cx.textAlign = 'center'; cx.textBaseline = 'middle';
      label.split('\n').forEach((ln, k, arr) => cx.fillText(ln, c.width / 2, c.height / 2 + (k - (arr.length - 1) / 2) * c.width / 8));
      this.statics[1].tex.needsUpdate = true;
    };
    this.statics[1].draw(0);
    this.statics[1].noisy = false;
    if (outcome === 'defused') { this.flash = 0.3; this.flashLight.color.set(0x7dffa8); }
    else { this.flash = 1.5; this.shake = 1.6; this.flashLight.color.set(0xff8a5a); }
  }

  needShadow() { return this.frame < 4; }

  getLook() { return { yaw: -this.px * 0.9, pitch: -this.py * 0.4 }; }

  update(dt, t) {
    animatePartner(this, dt, t);
    this.updateFx(dt);
    // лёгкий параллакс по движению пальца/мыши
    const tx = this.px * 0.35; const ty = -this.py * 0.18;
    this.camera.position.x += (tx - this.camera.position.x) * Math.min(1, dt * 3);
    this.camera.position.y += (0.55 + ty - this.camera.position.y) * Math.min(1, dt * 3);
    this.camera.position.z += (this.baseZ - this.camera.position.z) * Math.min(1, dt * 3);
    this.camera.lookAt(this.camLook);

    for (const s of this.statics) {
      s.t += dt;
      if (s.t > 0.09) { s.t = 0; if (s.noisy) s.draw(t); }
    }
    this.dust.rotation.y += dt * 0.02;
    this.rled.material.color.setHex(Math.sin(t * 3) > 0 ? 0x66ff88 : 0x1b4a28);

    const pulse = 0.5 + 0.5 * Math.sin(t * 3);
    this.paperMat.emissiveIntensity = (this.hoverPaper ? 0.35 : 0.08 + pulse * 0.1) * (this.result ? 0 : 1);
    this.paperGroup.position.y = -0.37;

    this.flash *= Math.exp(-dt * 2.4);
    this.flashLight.intensity = this.flash * 500;
    this.bloomPass.strength = this.baseBloom + this.flash * 0.9;
  }
}

// ───────────── сцена: меню ─────────────
export class MenuStage extends Stage {
  constructor(container) {
    super(container, { bloom: 0.7 });
    const { world, scene } = this;
    scene.background = new THREE.Color(0x06080b);
    scene.fog = new THREE.Fog(0x06080b, 7, 18);

    const floorTex = noiseTex(512, '#1b1d21', 22, [4, 4]);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(9, 64), std(0xffffff, { map: floorTex, roughness: 0.55, metalness: 0.5 }));
    floor.rotation.x = -Math.PI / 2; floor.position.y = -1.6; floor.receiveShadow = true;
    world.add(floor);

    const demo = [{ color: '#d62828', symbol: 'circle' }, { color: '#2563eb', symbol: 'triangle' }, { color: '#2a9d3f', symbol: 'square' }];
    this.bomb = buildBomb(demo);
    this.bomb.drawDisplay('05:00');
    this.bomb.group.scale.setScalar(0.95);
    world.add(this.bomb.group);
    const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(1.8, 2.0, 0.3, 48), std(0x22262b, { metalness: 0.9, roughness: 0.3 }));
    pedestal.position.y = -1.45; pedestal.receiveShadow = true; pedestal.castShadow = true;
    world.add(pedestal);

    const key = new THREE.SpotLight(0xfff0d8, 240, 14, 0.7, 0.6, 2);
    key.position.set(2.5, 4, 4); key.target.position.set(0, 0, 0);
    key.castShadow = true; key.shadow.mapSize.set(1024, 1024); key.shadow.bias = -0.0004;
    world.add(key, key.target);
    this.shadowLights.push(key);
    const cyan = new THREE.PointLight(0x38c8ff, 60, 12, 2); cyan.position.set(-4, 1, 1.5);
    const orange = new THREE.PointLight(0xff7a3a, 70, 12, 2); orange.position.set(3.8, 0.5, -2);
    world.add(cyan, orange);
    this.dust = addDust(this, [9, 6, 9], 260);

    this.camera.position.set(0, 0.7, 6.6);
    this.camera.lookAt(0, -0.1, 0);
    this.onResize = () => { this.camDist = Math.max(6.6, 8.2 / Math.max(this.camera.aspect, 0.35)); };
    this.camDist = 6.6; this.onResize();
    this.px = 0;
    this.renderer.domElement.addEventListener('pointermove', (e) => { this.px = (e.clientX / window.innerWidth) * 2 - 1; });
  }

  needShadow(f) { return f % 2 === 0; }

  update(dt, t) {
    this.bomb.group.rotation.y = Math.sin(t * 0.35) * 0.6 + this.px * 0.25;
    this.bomb.group.position.y = Math.sin(t * 0.8) * 0.05;
    this.bomb.ledMat.color.setHex(Math.sin(t * 5) > 0 ? 0xff3b2f : 0x4a0e0a);
    this.dust.rotation.y += dt * 0.03;
    const a = t * 0.12;
    this.camera.position.set(Math.sin(a) * 1.2, 0.7, this.camDist);
    this.camera.lookAt(0, -0.1, 0);
  }
}

// ───────────── сцена: комната полицейских (режим на троих) ─────────────
// Дальтоник сидит спереди, глухой и немой — за столом напротив. Бомбу видит (и режет) только дальтоник.
// Головы полицейских поворачиваются так же, как камеры их игроков; немой поднимает руку с пальцами.
const SEATS = {
  defuser: { pos: [0, 4.4], face: Math.PI },
  intel: { pos: [-2.1, -2.4], face: 0 },
  mute: { pos: [2.1, -2.4], face: 0 },
};
const SEAT_Y = -2.05;
const COP_SCALE = 1.3;

function nameSprite(text) {
  const [c, x] = makeCanvas(256, 64);
  x.fillStyle = 'rgba(0,0,0,0.6)'; x.fillRect(0, 8, 256, 48);
  x.fillStyle = '#fff'; x.font = 'bold 28px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText(String(text).slice(0, 14), 128, 33);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: canvasTex(c), transparent: true, depthTest: false, toneMapped: false }));
  sp.scale.set(0.9, 0.225, 1); sp.renderOrder = 11;
  return sp;
}

const UNI_COLOR = { un_navy: 0x1c2a44, un_black: 0x15171b, un_desert: 0x9a8454, un_forest: 0x39502f, un_crimson: 0x5a1626 };
function makeCop(role, nick, cos) {
  const g = new THREE.Group();
  const navy = std(cos?.uniformColor ?? UNI_COLOR[cos?.uniform] ?? 0x1c2a44, { roughness: 0.7 });
  const skin = std(cos?.skin ?? 0xd9a98a, { roughness: 0.8 });
  const dark = std(0x111418, { roughness: 0.6 });
  const box = (w, h, d, m, x, y, z, parent = g) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); o.castShadow = true; parent.add(o); return o; };
  // стул, ноги, торс
  box(0.7, 0.08, 0.6, dark, 0, -0.06, 0.05);
  box(0.7, 0.55, 0.06, dark, 0, 0.25, -0.3);
  for (const s of [-1, 1]) {
    box(0.2, 0.18, 0.62, navy, s * 0.15, 0.06, 0.3);
    box(0.19, 0.6, 0.19, navy, s * 0.15, -0.25, 0.58);
    box(0.22, 0.1, 0.32, dark, s * 0.15, -0.58, 0.68);
  }
  box(0.56, 0.72, 0.32, navy, 0, 0.42, 0);
  box(0.4, 0.4, 0.02, dark, 0, 0.5, 0.17); // бронежилет
  box(0.1, 0.1, 0.02, std(0xe8c14a, { metalness: 0.8, roughness: 0.3 }), 0.14, 0.62, 0.185); // значок
  // голова
  const head = new THREE.Group(); head.position.y = 0.86;
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.17, 20, 16), skin); skull.position.y = 0.17; skull.castShadow = true; head.add(skull);
  for (const s of [-1, 1]) box(0.035, 0.035, 0.03, dark, s * 0.065, 0.2, 0.155, head); // глаза
  const mouth = box(0.07, 0.02, 0.03, dark, 0, 0.09, 0.16, head);
  const hat = cos?.hat || 'hat_cap';
  if (cos?.hair !== undefined) { // причёска подозреваемого
    const hm = std(cos.hair, { roughness: 0.95 }), st = cos.hairStyle || 'short';
    const mesh0 = (geo, x, y, z) => { const o = new THREE.Mesh(geo, hm); o.position.set(x, y, z); o.castShadow = true; head.add(o); return o; };
    if (st !== 'bald') mesh0(new THREE.SphereGeometry(0.182, 18, 12, 0, Math.PI * 2, 0, st === 'short' ? Math.PI * 0.46 : Math.PI * 0.55), 0, 0.185, -0.005);
    if (st === 'long') { box(0.38, 0.34, 0.07, hm, 0, 0.08, -0.14, head); for (const s of [-1, 1]) box(0.05, 0.3, 0.13, hm, s * 0.17, 0.08, -0.04, head); }
    if (st === 'bun') mesh0(new THREE.SphereGeometry(0.07, 10, 8), 0, 0.34, -0.1);
  }
  if (cos?.beard) box(0.22, 0.09, 0.05, std(cos.hair ?? 0x2a2018, { roughness: 1 }), 0, 0.05, 0.145, head);
  const mesh = (geo, m, x, y, z, parent = head) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = true; parent.add(o); return o; };
  if (hat === 'hat_cap') {
    const capTop = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.2, 0.11, 20), navy); capTop.position.y = 0.34; head.add(capTop);
    box(0.26, 0.02, 0.14, dark, 0, 0.3, 0.2, head); // козырёк
    box(0.05, 0.05, 0.02, std(0xe8c14a, { metalness: 0.8 }), 0, 0.35, 0.2, head);
  } else if (hat === 'hat_beret') {
    const b = mesh(new THREE.SphereGeometry(0.2, 18, 10), std(0x1d3b8c, { roughness: 0.9 }), 0.02, 0.33, 0); b.scale.set(1.1, 0.35, 1.05);
  } else if (hat === 'hat_beanie') {
    mesh(new THREE.SphereGeometry(0.19, 18, 12, 0, Math.PI * 2, 0, Math.PI / 2), std(0xb33a3a, { roughness: 1 }), 0, 0.24, 0);
    mesh(new THREE.SphereGeometry(0.045, 10, 8), std(0xf0f0f0, { roughness: 1 }), 0, 0.44, 0);
  } else if (hat === 'hat_cowboy') {
    const brown = std(0x6a4627, { roughness: 0.85 });
    mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.02, 24), brown, 0, 0.31, 0);
    mesh(new THREE.CylinderGeometry(0.14, 0.17, 0.17, 18), brown, 0, 0.4, 0);
  } else if (hat === 'hat_helmet') {
    mesh(new THREE.SphereGeometry(0.21, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.58), std(0x2d3a2a, { roughness: 0.5, metalness: 0.3 }), 0, 0.2, 0);
    box(0.3, 0.03, 0.06, dark, 0, 0.29, 0.19, head);
  } else if (hat === 'hat_top') {
    const black = std(0x0b0b0d, { roughness: 0.4 });
    mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.02, 22), black, 0, 0.31, 0);
    mesh(new THREE.CylinderGeometry(0.14, 0.15, 0.3, 18), black, 0, 0.46, 0);
    mesh(new THREE.CylinderGeometry(0.152, 0.152, 0.05, 18), std(0xb02a2a), 0, 0.38, 0);
  }
  const gl = cos?.glasses === true ? 'gl_round' : (cos?.glasses || 'gl_none');
  if (gl === 'gl_shades') { box(0.31, 0.06, 0.04, std(0x050506, { roughness: 0.15, metalness: 0.6 }), 0, 0.2, 0.15, head); }
  else if (gl === 'gl_round') { for (const sx of [-1, 1]) { const r = mesh(new THREE.TorusGeometry(0.048, 0.01, 6, 16), std(0xd6b04a, { metalness: 0.9, roughness: 0.3 }), sx * 0.07, 0.2, 0.165); r.castShadow = false; } box(0.05, 0.01, 0.01, dark, 0, 0.205, 0.168, head); }
  else if (gl === 'gl_visor') { box(0.33, 0.08, 0.05, std(0x27d6ff, { roughness: 0.1, metalness: 0.4, emissive: 0x0a5566, transparent: true, opacity: 0.75 }), 0, 0.2, 0.155, head); }
  if (role === 'intel') { // глухой — наушники-заглушки на ушах
    for (const s of [-1, 1]) { const m = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.05, 14), std(0xc43b3b)); m.rotation.z = Math.PI / 2; m.position.set(s * 0.18, 0.17, 0); head.add(m); }
  } else if (role === 'mute') { // немой — полоска скотча на рту
    box(0.15, 0.05, 0.03, std(0xb8bcc2), 0, 0.09, 0.165, head); mouth.visible = false;
  } else if (role === 'defuser' && gl === 'gl_none') { // дальтоник — очки
    box(0.3, 0.06, 0.04, std(0x2a6fdb, { metalness: 0.5, roughness: 0.2 }), 0, 0.2, 0.15, head);
  }
  g.add(head);
  // руки: шарнир в плече, рука «висит» вдоль -Y и поворачивается по X
  const arms = [];
  for (const s of [-1, 1]) {
    const arm = new THREE.Group(); arm.position.set(s * 0.36, 0.7, 0.02);
    box(0.14, 0.6, 0.14, navy, 0, -0.3, 0, arm);
    box(0.13, 0.13, 0.13, skin, 0, -0.66, 0, arm);
    arm.rotation.x = -1.0;
    g.add(arm); arms.push(arm);
  }
  // пальцы на «показывающей» руке (cop's right = arms[0], локальный -x)
  const fingers = [];
  for (let i = 0; i < 3; i++) {
    const f = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.16, 8), skin);
    f.position.set((i - 1) * 0.045, -0.78, 0); f.visible = false; arms[0].add(f); fingers.push(f);
  }
  const tag = nameSprite(nick); tag.position.set(0, 1.55, 0); g.add(tag);
  g.scale.setScalar(COP_SCALE);
  return { group: g, head, arms, fingers, mouth, ty: 0, tx: 0, yaw: 0, pitch: 0, talk: 0, speaking: false, arm: 0, armT: 0 };
}

export class PoliceStage extends DefuserStage {
  constructor(container, { role, team, me, wires }) {
    const isDef = role === 'defuser';
    super(container, isDef ? wires : [0, 1, 2].map(() => ({ shade: '#8a8f96', symbol: 'circle' })));
    this.role = role; this.meId = me;
    addPoliceRoom(this);
    this.cops = new Map();
    this.look = { yaw: 0, pitch: 0 };
    this.lookDirty = false;

    for (const p of team) {
      if (p.id === me) continue; // себя изнутри не видно
      const seat = SEATS[p.role];
      const cop = makeCop(p.role, p.nick, p.cos);
      cop.group.position.set(seat.pos[0], SEAT_Y, seat.pos[1]);
      // лицом к столу: θ = atan2(Dx, Dz), D — направление к центру стола
      cop.baseYaw = Math.atan2(-seat.pos[0], 0.4 - seat.pos[1]);
      cop.group.rotation.y = cop.baseYaw;
      this.world.add(cop.group);
      this.cops.set(p.id, cop);
      if (p.role === 'mute') this.muteCop = cop;
    }
    // «своё» место: только для не-дальтоника это камера из-за стола; бомба скрыта брезентом
    if (!isDef) {
      this.controls.dispose();
      this.controls = { update() {}, dispose() {}, target: new THREE.Vector3(0, 0, 0.4) };
      this.cutDone = true; // клики по проводам не нужны
      this.bomb.group.visible = false;
      this.tarp = new THREE.Mesh(new THREE.BoxGeometry(2.7, 1.6, 1.3), std(0x3b4a3a, { roughness: 1 }));
      this.tarp.position.set(0, -0.5, 0.1); this.tarp.castShadow = true;
      this.world.add(this.tarp);
      const s = SEATS[role];
      this.camera.position.set(s.pos[0] * 0.9, -0.45, s.pos[1] + 0.1);
      this.camera.fov = 50; this.camera.updateProjectionMatrix();
      this.camera.lookAt(0, -0.35, 0.4);
      this.baseQ = this.camera.quaternion.clone();
      this.maxYaw = 1.75; this.maxPitch = 0.55;
      this.onResize = () => {};
      this.setupLook();
    }
    this.shadowDirty = 6;
  }

  getLook() { const az = this.controls.getAzimuthalAngle?.() ?? 0, pol = this.controls.getPolarAngle?.() ?? Math.PI / 2; return { yaw: az, pitch: Math.PI / 2 - pol }; }

  setupLook() {
    const el = this.renderer.domElement;
    let drag = null;
    el.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; el.setPointerCapture?.(e.pointerId); });
    el.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const k = 0.005;
      this.look.yaw = Math.max(-this.maxYaw, Math.min(this.maxYaw, this.look.yaw + (e.clientX - drag.x) * k));
      this.look.pitch = Math.max(-this.maxPitch, Math.min(this.maxPitch, this.look.pitch + (e.clientY - drag.y) * k));
      drag = { x: e.clientX, y: e.clientY };
      this.lookDirty = true;
    });
    const up = () => { drag = null; };
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  }

  /** Текущий поворот камеры игрока относительно «взгляда на стол» — уходит на сервер. */
  getLook() {
    if (this.role === 'defuser') {
      const az = this.controls.getAzimuthalAngle?.() ?? 0;
      const pol = this.controls.getPolarAngle?.() ?? Math.PI / 2;
      return { yaw: az, pitch: Math.PI / 2 - pol };
    }
    return { yaw: this.look.yaw, pitch: this.look.pitch };
  }

  needShadow(f) { return (this.role === 'defuser' && this.cutDone) || f < 4 || f % 5 === 0; }

  setRemoteLook(id, yaw, pitch) { const c = this.cops.get(id); if (c) { c.ty = yaw; c.tx = pitch; } }
  setSpeaking(id, on) { const c = this.cops.get(id); if (c) c.speaking = !!on; }
  /** Жест немого: pos -1 — рука опущена, 0..2 — столько пальцев (+1). */
  setGesture(pos) {
    this.gesture = pos;
    const c = this.muteCop; if (!c) return;
    c.armT = pos >= 0 ? -2.9 : -1.0;
    c.fingers.forEach((f, i) => { f.visible = pos >= 0 && i <= pos; });
  }

  update(dt, t) {
    if (this.beacon) {
      const ph = Math.sin(t * 5);
      this.beacon.r.intensity = Math.max(0, ph) * 38; this.beacon.b.intensity = Math.max(0, -ph) * 38;
      this.beaconMesh.material.color.setHex(ph > 0 ? 0xff2a2a : 0x2a5aff);
      this.clockHand.rotation.z = -t * 0.105;
    }
    if (this.role !== 'defuser') {
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.look.pitch, this.look.yaw, 0, 'YXZ'));
      this.camera.quaternion.copy(this.baseQ).multiply(q);
    }
    for (const c of this.cops.values()) {
      const k = 1 - Math.exp(-dt * 10);
      c.yaw += (c.ty - c.yaw) * k; c.pitch += (c.tx - c.pitch) * k;
      c.head.rotation.y = c.yaw;
      c.head.rotation.x = -c.pitch;
      c.arm += (c.armT - c.arm) * k;
      c.arms[0].rotation.x = c.arm;
      c.talk = c.speaking ? 0.5 + 0.5 * Math.sin(t * 18) : 0;
      c.mouth.scale.y = 1 + c.talk * 3;
      c.group.position.y = SEAT_Y + (c.speaking ? Math.abs(Math.sin(t * 9)) * 0.012 : 0);
      c.hit = Math.max(0, (c.hit || 0) - dt * 1.6); c.head.rotation.x -= 0.25 * c.hit;
      animateCopBody(c, dt, t);
    }
    super.update(dt, t);
  }

  playResult(outcome, index) {
    if (this.tarp) { this.tarp.visible = false; this.bomb.group.visible = true; }
    this.cutDone = false; // super выставит сам
    super.playResult(outcome, index);
  }
}

// ═════════════════════════ СЮЖЕТНЫЙ РЕЖИМ ═════════════════════════
// Звук без файлов: всё синтезируется на лету (WebAudio).
class SoundBed {
  constructor() {
    this.ctx = null; this.nodes = [];
  }
  ensure() {
    if (!this.ctx) { try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; } }
    this.ctx.resume?.();
    return this.ctx;
  }
  tone(freq, dur = 0.12, type = 'sine', vol = 0.1) {
    const c = this.ensure(); if (!c) return;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.value = freq;
    const t = c.currentTime;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur + 0.02);
  }
  /** Фоновый шум (ветер/дождь). */
  noise(freq = 600, vol = 0.04) {
    const c = this.ensure(); if (!c) return null;
    const len = c.sampleRate * 2, buf = c.createBuffer(1, len, c.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource(); src.buffer = buf; src.loop = true;
    const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = freq;
    const g = c.createGain(); g.gain.value = vol;
    src.connect(f).connect(g).connect(c.destination); src.start();
    this.nodes.push(src);
    return { f, g };
  }
  /** Непрерывный генератор (мотор, сирена). */
  osc(type = 'sawtooth', freq = 60, vol = 0.03, lp = 400) {
    const c = this.ensure(); if (!c) return null;
    const o = c.createOscillator(), f = c.createBiquadFilter(), g = c.createGain();
    o.type = type; o.frequency.value = freq; f.type = 'lowpass'; f.frequency.value = lp; g.gain.value = vol;
    o.connect(f).connect(g).connect(c.destination); o.start();
    this.nodes.push(o);
    return { o, f, g };
  }
  dispose() { for (const n of this.nodes) { try { n.stop(); } catch { /* ok */ } } this.nodes = []; try { this.ctx?.close(); } catch { /* ok */ } this.ctx = null; }
}

const gY = (x, z) => 0.5 * Math.sin(x * 0.09 + 1.3) * Math.cos(z * 0.07) + 0.22 * Math.sin(x * 0.21 + z * 0.17);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ───────────── поле с металлоискателем (от первого лица) ─────────────
export class DigStage extends Stage {
  constructor(container, { field, range = 2.2, digTime = 1.6, discriminate = false, probe = false, pos = null }) {
    super(container, { bloom: 0.18 });
    this.field = field; this.range = range; this.digTime = digTime; this.discriminate = discriminate; this.probe = probe;
    this.onFind = null;
    this.px = pos?.x ?? 0; this.pz = pos?.z ?? 31;
    this.yaw = pos?.yaw ?? Math.PI; this.pitch = 0;
    this.keys = new Set(); this.joy = { id: null, x0: 0, y0: 0, vx: 0, vy: 0 }; this.lookPtr = { id: null, x: 0, y: 0 };
    this.sweepT = 0; this.bob = 0; this.digging = null; this.nextBeep = 0; this.signal = { strength: 0, item: null }; this.holes = []; this.reveals = [];
    this.sound = new SoundBed();
    this.camera.fov = 72; this.camera.rotation.order = 'YXZ'; this.camera.near = 0.05; this.camera.updateProjectionMatrix();
    this.scene.add(this.camera);

    const sky = 0x8e969d;
    this.scene.background = new THREE.Color(sky);
    this.scene.fog = new THREE.Fog(sky, 14, 62);
    addSky(this, { top: '#52657a', mid: '#8996a1', bottom: '#8e969d', radius: 90 });
    this.scene.environmentIntensity = 0.25;
    this.world.add(new THREE.HemisphereLight(0xd0d7de, 0x3b3a34, 1.0));
    this.sun = new THREE.DirectionalLight(0xfff1dc, 1.35);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024); this.sun.shadow.bias = -0.0006; this.sun.shadow.normalBias = 0.04;
    const sc = this.sun.shadow.camera; sc.left = -16; sc.right = 16; sc.top = 16; sc.bottom = -16; sc.near = 1; sc.far = 60;
    this.world.add(this.sun, this.sun.target);
    this.shadowLights.push(this.sun);

    this.buildTerrain();
    this.buildProps();
    fieldDetails(this, FIELD_SIZE / 2);
    this.buildDetector();
    this.bindInput();
    this.windN = this.sound.noise(500, 0.035);
  }

  buildTerrain() {
    const S = FIELD_SIZE + 70;
    const geo = new THREE.PlaneGeometry(S, S, 110, 110);
    geo.rotateX(-Math.PI / 2);
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) p.setY(i, gY(p.getX(i), p.getZ(i)));
    geo.computeVertexNormals();
    const tex = noiseTex(512, '#55514a', 38, [26, 26]);
    const ground = new THREE.Mesh(geo, std(0xffffff, { map: tex, bumpMap: tex, bumpScale: 1.4, roughness: 1, metalness: 0 }));
    ground.receiveShadow = true;
    this.world.add(ground);
    // тропа от места старта
    const path = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 14), std(0x3e3b35, { roughness: 1, metalness: 0 }));
    path.rotation.x = -Math.PI / 2; path.position.set(0, gY(0, 36) + 0.03, 38);
    this.world.add(path);
  }

  buildProps() {
    const f = this.field;
    this.colliders = [];
    const rockMat = std(0x6b6e72, { roughness: 0.95, metalness: 0 });
    for (const r of f.rocks) {
      const m = new THREE.Mesh(new THREE.DodecahedronGeometry(r.s, 0), rockMat);
      m.position.set(r.x, gY(r.x, r.z) + r.s * 0.35, r.z); m.rotation.set(r.x, r.z, 0); m.scale.y = 0.65;
      m.castShadow = true; m.receiveShadow = true; this.world.add(m);
      this.colliders.push({ x: r.x, z: r.z, r: r.s * 0.8 });
    }
    const bark = std(0x2b2723, { roughness: 1, metalness: 0 });
    for (const t of f.trees) {
      const g = new THREE.Group();
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.1 * t.s, 0.22 * t.s, 4.2 * t.s, 7), bark);
      trunk.position.y = 2.1 * t.s; trunk.castShadow = true; g.add(trunk);
      for (let i = 0; i < 4; i++) {
        const b = new THREE.Mesh(new THREE.CylinderGeometry(0.03 * t.s, 0.07 * t.s, 1.8 * t.s, 5), bark);
        const a = i * 1.7 + t.x;
        b.position.set(Math.cos(a) * 0.55 * t.s, (2.8 + i * 0.35) * t.s, Math.sin(a) * 0.55 * t.s);
        b.rotation.set(Math.sin(a) * 0.9, 0, -Math.cos(a) * 0.9); b.castShadow = true; g.add(b);
      }
      g.position.set(t.x, gY(t.x, t.z), t.z);
      this.world.add(g);
      this.colliders.push({ x: t.x, z: t.z, r: 0.5 * t.s });
    }
    // сухая трава: инстансы тонких конусов
    const N = 2400;
    const blade = new THREE.InstancedMesh(new THREE.ConeGeometry(0.035, 0.5, 4), std(0x6e6a4f, { roughness: 1, metalness: 0 }), N);
    const d = new THREE.Object3D();
    for (let i = 0; i < N; i++) {
      const x = (Math.random() - 0.5) * (FIELD_SIZE + 20), z = (Math.random() - 0.5) * (FIELD_SIZE + 20);
      d.position.set(x, gY(x, z) + 0.2, z); d.rotation.set((Math.random() - 0.5) * 0.4, Math.random() * 6, (Math.random() - 0.5) * 0.4);
      d.scale.setScalar(0.6 + Math.random() * 0.9); d.updateMatrix(); blade.setMatrixAt(i, d.matrix);
    }
    this.world.add(blade);
    // ограждение с лентой по периметру
    const half = FIELD_SIZE / 2;
    const postMat = std(0x34383d, { metalness: 0.7, roughness: 0.5 });
    const tape = std(0xd8b21d, { roughness: 0.8, metalness: 0, side: THREE.DoubleSide });
    const posts = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.05, 0.05, 1.4, 6), postMat, 4 * 20);
    let k = 0;
    for (let side = 0; side < 4; side++) {
      for (let i = 0; i < 20; i++) {
        const u = -half + (i / 19) * FIELD_SIZE;
        const x = side < 2 ? u : (side === 2 ? -half : half), z = side < 2 ? (side === 0 ? -half : half) : u;
        d.position.set(x, gY(x, z) + 0.7, z); d.rotation.set(0, 0, 0); d.scale.setScalar(1); d.updateMatrix(); posts.setMatrixAt(k++, d.matrix);
      }
    }
    this.world.add(posts);
    for (const [x, z, w, ry] of [[0, -half, FIELD_SIZE, 0], [0, half, FIELD_SIZE, 0], [-half, 0, FIELD_SIZE, Math.PI / 2], [half, 0, FIELD_SIZE, Math.PI / 2]]) {
      const t = new THREE.Mesh(new THREE.PlaneGeometry(w, 0.18), tape);
      t.position.set(x, gY(x, z) + 1.15, z); t.rotation.y = ry; this.world.add(t);
    }
    // знак «Опасно: сапёрные работы»
    const [c, x] = makeCanvas(256, 160);
    x.fillStyle = '#d8b21d'; x.fillRect(0, 0, 256, 160); x.fillStyle = '#111'; x.font = 'bold 34px sans-serif'; x.textAlign = 'center';
    x.fillText('ОПАСНО', 128, 62); x.font = 'bold 24px sans-serif'; x.fillText('САПЁРНЫЕ РАБОТЫ', 128, 105);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.94), new THREE.MeshStandardMaterial({ map: canvasTex(c), roughness: 0.6 }));
    sign.position.set(0, gY(0, half) + 1.6, half - 0.2); sign.rotation.y = Math.PI; this.world.add(sign);
    // линии электропередач на горизонте
    for (let i = -3; i <= 3; i++) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 9, 6), bark);
      pole.position.set(i * 24, 4.5 + gY(i * 24, -58), -58); this.world.add(pole);
    }
  }

  buildDetector() {
    const g = new THREE.Group();
    g.position.set(0.26, -0.4, -0.3);
    const metal = std(0x23272c, { metalness: 0.8, roughness: 0.35 });
    const yellow = std(0xd1a21a, { metalness: 0.3, roughness: 0.5 });
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 1.15, 8), metal);
    shaft.rotation.x = Math.PI / 2; shaft.position.z = -0.55; g.add(shaft);
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.22), yellow); grip.position.set(0, 0.02, 0.05); g.add(grip);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.05, 0.3), metal); arm.position.set(0, 0.07, 0.18); g.add(arm);
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.07, 0.14), yellow); box.position.set(0, 0.08, -0.12); g.add(box);
    this.led = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.01, 0.03), new THREE.MeshBasicMaterial({ color: 0x00ff66, toneMapped: false }));
    this.led.position.set(0, 0.12, -0.12); g.add(this.led);
    const coil = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.025, 28), metal);
    coil.position.set(0, -0.06, -1.15); g.add(coil);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.012, 6, 28), yellow); ring.rotation.x = Math.PI / 2; ring.position.set(0, -0.045, -1.15); g.add(ring);
    g.rotation.x = -0.28;
    this.detector = g;
    this.camera.add(g);
    // рука с перчаткой
    const hand = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.09, 0.12), std(0x1a1d20, { roughness: 0.9 }));
    hand.position.set(0, 0.03, 0.06); g.add(hand);
  }

  bindInput() {
    const el = this.renderer.domElement;
    this._kd = (e) => {
      if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
      const k = e.key.toLowerCase();
      if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) { this.keys.add(k); e.preventDefault(); }
      if (k === 'e' || k === ' ') { e.preventDefault(); this.startDig(); }
    };
    this._ku = (e) => this.keys.delete(e.key.toLowerCase());
    addEventListener('keydown', this._kd); addEventListener('keyup', this._ku);
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture?.(e.pointerId);
      const r = el.getBoundingClientRect();
      const rx = (e.clientX - r.left) / r.width, ry = (e.clientY - r.top) / r.height;
      if (e.pointerType !== 'mouse' && rx < 0.4 && ry > 0.3 && this.joy.id === null) this.joy = { id: e.pointerId, x0: e.clientX, y0: e.clientY, vx: 0, vy: 0 };
      else if (this.lookPtr.id === null) this.lookPtr = { id: e.pointerId, x: e.clientX, y: e.clientY };
    });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerId === this.joy.id) {
        const dx = e.clientX - this.joy.x0, dy = e.clientY - this.joy.y0, L = Math.hypot(dx, dy) || 1, m = Math.min(L, 56) / 56;
        this.joy.vx = (dx / L) * m; this.joy.vy = (dy / L) * m;
      } else if (e.pointerId === this.lookPtr.id) {
        this.yaw -= (e.clientX - this.lookPtr.x) * 0.0048;
        this.pitch = clamp(this.pitch - (e.clientY - this.lookPtr.y) * 0.0038, -1.0, 0.9);
        this.lookPtr.x = e.clientX; this.lookPtr.y = e.clientY;
      }
    });
    const end = (e) => {
      if (e.pointerId === this.joy.id) this.joy = { id: null, x0: 0, y0: 0, vx: 0, vy: 0 };
      if (e.pointerId === this.lookPtr.id) this.lookPtr = { id: null, x: 0, y: 0 };
    };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  }

  coilPos() {
    const a = Math.sin(this.sweepT) * 0.35;
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw), rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    const fw = 1.25 * Math.cos(a), sd = -1.25 * Math.sin(a);
    return { x: this.px + fx * fw + rx * sd, z: this.pz + fz * fw + rz * sd, a };
  }

  /** Копать там, где сейчас катушка. */
  startDig() {
    if (this.digging || this.disposed) return false;
    const c = this.coilPos();
    this.digging = { x: c.x, z: c.z, t: 0, burst: 0 };
    this.sound.tone(180, 0.2, 'triangle', 0.08);
    return true;
  }

  finishDig() {
    const d = this.digging; this.digging = null;
    let best = null, bd = 1.05;
    for (const o of this.field.items) { if (o.found) continue; const dist = Math.hypot(o.x - d.x, o.z - d.z); if (dist < bd) { bd = dist; best = o; } }
    const y = gY(d.x, d.z);
    const hole = new THREE.Mesh(new THREE.CircleGeometry(0.42, 14), new THREE.MeshBasicMaterial({ color: 0x14110e }));
    hole.rotation.x = -Math.PI / 2; hole.position.set(d.x, y + 0.025, d.z); this.world.add(hole);
    const mound = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.5, 0.16, 9), std(0x3b2f24, { roughness: 1, metalness: 0 }));
    mound.position.set(d.x + 0.55, y + 0.06, d.z + 0.2); mound.castShadow = true; this.world.add(mound);
    this.holes.push(hole, mound);
    this.burst(new THREE.Vector3(d.x, y + 0.2, d.z), { count: 50, speed: 2.4, size: 0.07, color: 0x6a5a48, life: 1.0, gravity: 8 });
    if (best) {
      best.found = true;
      this.spawnReveal(best, d.x, d.z, y);
      this.sound.tone(best.type === 'coin' ? 1500 : best.type === 'bomb' ? 120 : 300, 0.4, best.type === 'coin' ? 'sine' : 'square', 0.1);
      this.onFind?.(best);
    } else { this.sound.tone(150, 0.2, 'sine', 0.05); this.onFind?.({ type: 'empty' }); }
  }

  spawnReveal(it, x, z, y) {
    let m;
    if (it.type === 'coin') {
      m = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.02, 20), std(0xf2c230, { metalness: 1, roughness: 0.25 }));
      m.position.set(x, y + 0.2, z);
      this.reveals.push({ m, vy: 3.2, y0: y + 0.03, spin: 6, life: 3.2 });
    } else if (it.type === 'junk') {
      m = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.2, 10), std(0x7a4a2c, { metalness: 0.6, roughness: 0.9 }));
      m.rotation.z = Math.PI / 2; m.position.set(x, y + 0.12, z);
      this.reveals.push({ m, vy: 2, y0: y + 0.1, spin: 2, life: 4 });
    } else {
      m = new THREE.Group();
      const crate = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.36, 0.55), std(0x4b5a37, { roughness: 0.8, metalness: 0.2 }));
      const lid = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.04, 0.57), std(0x2c3520, { roughness: 0.8 }));
      lid.position.y = 0.2;
      const disp = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.02, 0.1), new THREE.MeshBasicMaterial({ color: 0xff3b2f, toneMapped: false }));
      disp.position.set(0, 0.23, 0);
      const wire = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.6, 5), std(0xc43b3b)); wire.rotation.z = Math.PI / 2; wire.position.set(0, 0.22, 0.2);
      m.add(crate, lid, disp, wire); m.position.set(x, y + 0.2, z); m.rotation.y = Math.random() * 3;
      m.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      this.reveals.push({ m, vy: 0, y0: y + 0.18, spin: 0, life: Infinity });
    }
    m.traverse?.((o) => { if (o.isMesh) o.castShadow = true; });
    this.world.add(m);
  }

  needShadow(f) { return f % 2 === 0; }

  /** Вступление: пролёт над полем и спуск на место старта. */
  introShots(lines = []) {
    const px = this.px, pz = this.pz, yaw = this.yaw, eye = gY(px, pz) + 1.68;
    const lerp3 = (a, b, e) => [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e, a[2] + (b[2] - a[2]) * e];
    const fwd = [px - Math.sin(yaw) * 10, eye, pz - Math.cos(yaw) * 10];
    return [
      { dur: 4.2, text: lines[0] || '', at: (e) => ({ pos: lerp3([px + 34, 30, pz - 4], [px - 24, 16, pz - 22], e), look: lerp3([0, 0, 0], [0, 0, -2], e), fov: 55 }) },
      { dur: 2.8, text: lines[1] || '', at: (e) => ({ pos: lerp3([px - 8, 9, pz + 10], [px, eye, pz], e), look: lerp3([px, 0.5, pz - 8], fwd, e), fov: 60 + 12 * e }) },
    ];
  }

  update(dt, t) {
    if (this.detector) this.detector.visible = !this.cine;
    if (this.updateCine(dt)) { this.updateFx(dt); return; }
    // движение
    let mx = 0, mz = 0;
    if (this.keys.has('w') || this.keys.has('arrowup')) mz += 1;
    if (this.keys.has('s') || this.keys.has('arrowdown')) mz -= 1;
    if (this.keys.has('d')) mx += 1;
    if (this.keys.has('a')) mx -= 1;
    if (this.keys.has('arrowleft')) this.yaw += dt * 1.8;
    if (this.keys.has('arrowright')) this.yaw -= dt * 1.8;
    mx += this.joy.vx; mz -= this.joy.vy;
    const L = Math.hypot(mx, mz); if (L > 1) { mx /= L; mz /= L; }
    const speed = this.digging ? 0 : 3.1;
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw), rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    let nx = this.px + (fx * mz + rx * mx) * speed * dt, nz = this.pz + (fz * mz + rz * mx) * speed * dt;
    const lim = FIELD_SIZE / 2 - 1.2;
    nx = clamp(nx, -lim, lim); nz = clamp(nz, -lim, lim + 8);
    for (const c of this.colliders) {
      const dx = nx - c.x, dz = nz - c.z, d = Math.hypot(dx, dz), R = c.r + 0.35;
      if (d < R && d > 0.0001) { nx = c.x + (dx / d) * R; nz = c.z + (dz / d) * R; }
    }
    const moved = Math.hypot(nx - this.px, nz - this.pz);
    this.px = nx; this.pz = nz;
    this.bob += moved * 2.6;
    this.sweepT += dt * (this.digging ? 0 : 1.9);

    // камера
    const eye = gY(this.px, this.pz) + 1.68 + Math.sin(this.bob) * 0.035 * Math.min(1, moved / (3.1 * dt + 1e-6));
    this.camera.position.set(this.px, eye, this.pz);
    this.camera.rotation.set(this.pitch - (this.digging ? 0.35 : 0), this.yaw, 0);
    this.detector.rotation.y = this.digging ? 0 : Math.sin(this.sweepT) * 0.35;
    this.detector.rotation.x = -0.28 - (this.digging ? 0.5 : 0);
    this.sun.position.set(this.px + 12, 22, this.pz + 8); this.sun.target.position.set(this.px, 0, this.pz);

    // сигнал металлоискателя
    const c = this.coilPos();
    let best = null, bs = 0;
    for (const o of this.field.items) {
      if (o.found) continue;
      const r = this.range * (o.type === 'bomb' ? 1.5 : o.type === 'coin' ? 0.85 : 1);
      const d = Math.hypot(o.x - c.x, o.z - c.z);
      if (d < r) { const s = Math.pow(1 - d / r, 1.3); if (s > bs) { bs = s; best = o; } }
    }
    this.signal = { strength: bs, item: this.probe ? best : null, type: best?.type || null };
    this.led.material.color.setHex(bs > 0.6 ? 0xff3b2f : bs > 0.05 ? 0xffb020 : 0x00ff66);
    if (bs > 0.03 && !this.digging) {
      this.nextBeep -= dt;
      if (this.nextBeep <= 0) {
        this.nextBeep = 0.9 - bs * 0.78;
        const isCoin = best.type === 'coin';
        const tone = this.discriminate ? (isCoin ? 1700 : best.type === 'bomb' ? 140 : 360) : (isCoin ? 620 + bs * 300 : 200 + bs * 380);
        this.sound.tone(tone, 0.1 + bs * 0.1, isCoin ? 'sine' : best.type === 'bomb' ? 'sawtooth' : 'square', 0.05 + bs * 0.09);
      }
    } else this.nextBeep = 0;

    // копание
    if (this.digging) {
      const d = this.digging; d.t += dt; d.burst -= dt;
      if (d.burst <= 0) { d.burst = 0.22; this.burst(new THREE.Vector3(d.x, gY(d.x, d.z) + 0.1, d.z), { count: 14, speed: 1.8, size: 0.06, color: 0x6a5a48, life: 0.7, gravity: 8 }); this.sound.tone(90 + Math.random() * 40, 0.1, 'triangle', 0.05); }
      if (d.t >= this.digTime) this.finishDig();
    }
    // найденные предметы: подпрыгивают и лежат
    for (let i = this.reveals.length - 1; i >= 0; i--) {
      const r = this.reveals[i];
      if (r.life !== Infinity) { r.life -= dt; if (r.life < 0) { this.world.remove(r.m); this.reveals.splice(i, 1); continue; } r.m.scale.setScalar(Math.min(1, r.life * 2)); }
      r.vy -= 9.8 * dt; r.m.position.y += r.vy * dt;
      if (r.m.position.y < r.y0) { r.m.position.y = r.y0; r.vy = Math.abs(r.vy) > 1 ? -r.vy * 0.4 : 0; }
      r.m.rotation.y += r.spin * dt;
    }
    if (this.windN) this.windN.g.gain.value = 0.03 + 0.012 * Math.sin(t * 0.4);
    this.updateFx(dt);
  }

  dispose() {
    removeEventListener('keydown', this._kd); removeEventListener('keyup', this._ku);
    this.sound.dispose();
    super.dispose();
  }
}
const FIELD_SIZE = 48;

// ───────────── машина: вызовы по городу ─────────────
// ───────────── машины разных типов ─────────────
const CAR_DIM = {
  sedan: { L: 4.3, W: 1.9, bodyH: 0.62, y: 0.62, cabH: 0.55, cabL: 2.1, cabZ: -0.2, wr: 0.38, track: 0.9, zf: 1.4, zr: -1.4 },
  suv: { L: 4.6, W: 2.0, bodyH: 0.8, y: 0.84, cabH: 0.72, cabL: 2.7, cabZ: -0.3, wr: 0.46, track: 0.96, zf: 1.45, zr: -1.45 },
  pickup: { L: 5.0, W: 2.05, bodyH: 0.8, y: 0.9, cabH: 0.7, cabL: 1.7, cabZ: 0.5, wr: 0.52, track: 1.0, zf: 1.6, zr: -1.5 },
  sport: { L: 4.4, W: 1.95, bodyH: 0.48, y: 0.5, cabH: 0.4, cabL: 1.7, cabZ: -0.1, wr: 0.36, track: 0.95, zf: 1.35, zr: -1.3 },
};
function buildCar2(spec, color, police) {
  const D = CAR_DIM[spec.kind] || CAR_DIM.sedan;
  const g = new THREE.Group();
  const paint = new THREE.MeshPhysicalMaterial({ color, metalness: 0.6, roughness: spec.kind === 'sport' ? 0.28 : 0.4, clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 1.2, sheen: 0.2 });
  const glass = std(0x0b0e12, { metalness: 0.9, roughness: 0.12 });
  const body = new THREE.Mesh(new RoundedBoxGeometry(D.W, D.bodyH, D.L, 3, 0.12), paint);
  body.position.y = D.y; body.castShadow = true; g.add(body);
  const cabinY = D.y + D.bodyH / 2 + D.cabH / 2 - 0.05;
  const cabin = new THREE.Mesh(new RoundedBoxGeometry(D.W - 0.3, D.cabH, D.cabL, 3, 0.15), glass);
  cabin.position.set(0, cabinY, D.cabZ); cabin.castShadow = true; g.add(cabin);
  const roof = new THREE.Mesh(new RoundedBoxGeometry(D.W - 0.28, 0.06, D.cabL - 0.4, 2, 0.03), paint);
  roof.position.set(0, cabinY + D.cabH / 2, D.cabZ); g.add(roof);
  // колёса
  const tireM = std(0x0e0f11, { roughness: 0.92, metalness: 0 });
  const wheels = [];
  const wide = spec.kind === 'pickup' || spec.kind === 'suv';
  for (const [sx, z] of [[-1, D.zf], [1, D.zf], [-1, D.zr], [1, D.zr]]) {
    const w = new THREE.Group();
    const tire = new THREE.Mesh(new THREE.CylinderGeometry(D.wr, D.wr, wide ? 0.36 : 0.3, 20), tireM); tire.rotation.z = Math.PI / 2; tire.castShadow = true;
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(D.wr * 0.58, D.wr * 0.58, wide ? 0.38 : 0.32, 12), std(0xaab0b8, { metalness: 1, roughness: 0.28 })); rim.rotation.z = Math.PI / 2;
    w.add(tire, rim);
    if (wide) { const lug = new THREE.Mesh(new THREE.TorusGeometry(D.wr * 0.98, 0.07, 6, 18), tireM); lug.rotation.y = Math.PI / 2; w.add(lug); }
    w.position.set(sx * D.track, D.wr, z); g.add(w); wheels.push(w);
  }
  // фары и стопы
  const hm = new THREE.MeshBasicMaterial({ color: 0xfff4d0, toneMapped: false }), tm = new THREE.MeshBasicMaterial({ color: 0xc41818, toneMapped: false });
  for (const s of [-1, 1]) {
    const hd = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.14, 0.05), hm); hd.position.set(s * (D.W / 2 - 0.3), D.y + 0.08, D.L / 2 + 0.01); g.add(hd);
    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.12, 0.05), tm); tl.position.set(s * (D.W / 2 - 0.3), D.y + 0.1, -D.L / 2 - 0.01); g.add(tl);
  }
  // особенности кузова
  if (spec.kind === 'pickup') {
    const bed = new THREE.Mesh(new THREE.BoxGeometry(D.W - 0.2, 0.34, 1.9), std(0x15171a, { roughness: 0.8 })); bed.position.set(0, D.y + D.bodyH / 2 + 0.05, -1.35); g.add(bed);
    for (const s of [-1, 1]) { const wall = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.36, 1.9), paint); wall.position.set(s * (D.W / 2 - 0.12), D.y + D.bodyH / 2 + 0.2, -1.35); g.add(wall); }
    const bar = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.09, 0.11), std(0x1a1d20, { metalness: 0.8 })); bar.position.set(0, cabinY + D.cabH / 2 + 0.12, D.cabZ + 0.4); g.add(bar);
    for (let i = -2; i <= 2; i++) { const l = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.05, 10), hm); l.rotation.x = Math.PI / 2; l.position.set(i * 0.27, cabinY + D.cabH / 2 + 0.12, D.cabZ + 0.47); g.add(l); }
  } else if (spec.kind === 'suv') {
    const rm = std(0x1a1d20, { metalness: 0.8 });
    for (const x of [-0.75, 0.75]) { const rail = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 2.3), rm); rail.position.set(x, cabinY + D.cabH / 2 + 0.07, D.cabZ); g.add(rail); }
    for (const z of [-0.8, 0.2, 1.0]) { const cb = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.05, 0.06), rm); cb.position.set(0, cabinY + D.cabH / 2 + 0.1, D.cabZ + z * 0.9); g.add(cb); }
  } else if (spec.kind === 'sport') {
    const wm2 = std(0x111316, { metalness: 0.6, roughness: 0.4 });
    const wing = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.05, 0.4), wm2); wing.position.set(0, D.y + 0.62, -D.L / 2 + 0.2); g.add(wing);
    for (const s of [-1, 1]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.3, 0.18), wm2); p.position.set(s * 0.6, D.y + 0.46, -D.L / 2 + 0.25); g.add(p); }
    const split = new THREE.Mesh(new THREE.BoxGeometry(D.W, 0.05, 0.3), wm2); split.position.set(0, 0.22, D.L / 2 - 0.05); g.add(split);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.01, D.L - 0.3), std(0xf2f2f2, { roughness: 0.3 })); stripe.position.set(0, D.y + D.bodyH / 2 + 0.01, 0); g.add(stripe);
  }
  let lights = null;
  if (police) {
    const door = std(0xe8ecef, { metalness: 0.3, roughness: 0.5 });
    for (const s of [-1, 1]) { const d = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.4, 2.2), door); d.position.set(s * (D.W / 2 + 0.01), D.y, -0.1); g.add(d); }
    const red = new THREE.MeshBasicMaterial({ color: 0xff2a2a, toneMapped: false }), blue = new THREE.MeshBasicMaterial({ color: 0x2a5bff, toneMapped: false });
    const ly = cabinY + D.cabH / 2 + 0.1;
    const lr = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.12, 0.2), red); lr.position.set(-0.35, ly, D.cabZ);
    const lb = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.12, 0.2), blue); lb.position.set(0.35, ly, D.cabZ);
    g.add(lr, lb);
    const pr = new THREE.PointLight(0xff2020, 0, 16, 2); pr.position.set(-0.5, ly + 0.5, D.cabZ);
    const pb = new THREE.PointLight(0x2050ff, 0, 16, 2); pb.position.set(0.5, ly + 0.5, D.cabZ);
    g.add(pr, pb);
    lights = { lr, lb, pr, pb, red, blue };
  }
  // «стоп-сигналы» горят при торможении
  g.userData.tail = tm;
  // фара-прожектор для тёмных/снежных условий
  const beam = new THREE.SpotLight(0xfff0d0, 0, 60, 0.5, 0.6, 1.2); beam.position.set(0, D.y + 0.3, D.L / 2 - 0.2); beam.target.position.set(0, 0.2, D.L / 2 + 20);
  g.add(beam, beam.target);
  return { group: g, wheels, lights, beam, dim: D, cabinY, paint };
}
/** Салон для вида от первого лица: приборная панель, руль, стойки, зеркало. Крепится к группе машины. */
function buildCockpit(D, cabinY) {
  const g = new THREE.Group();
  const dark = std(0x15171a, { roughness: 0.85, metalness: 0.1 });
  const dash = new THREE.Mesh(new RoundedBoxGeometry(D.W - 0.25, 0.28, 0.55, 2, 0.06), dark); dash.position.set(0, cabinY - 0.12, D.cabZ + D.cabL / 2 - 0.2); g.add(dash);
  const wheelG = new THREE.Group();
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.19, 0.022, 8, 24), std(0x0a0b0c, { roughness: 0.6 }));
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.03, 10), std(0x2a2d31, { metalness: 0.6 })); hub.rotation.x = Math.PI / 2;
  const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.025, 0.02), dark);
  wheelG.add(ring, hub, spoke);
  wheelG.position.set(0.42, cabinY - 0.05, D.cabZ + D.cabL / 2 - 0.55); wheelG.rotation.x = -0.35;
  g.add(wheelG);
  const clusterM = new THREE.MeshBasicMaterial({ color: 0x35ffa0, toneMapped: false });
  const cl = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.07), clusterM); cl.position.set(0.42, cabinY - 0.05, D.cabZ + D.cabL / 2 - 0.37); cl.rotation.x = -0.5; cl.rotation.y = Math.PI; g.add(cl);
  for (const s of [-1, 1]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.62, 0.09), dark); p.position.set(s * (D.W / 2 - 0.22), cabinY + 0.1, D.cabZ + D.cabL / 2 - 0.05); p.rotation.x = 0.55; g.add(p); }
  const mir = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.09, 0.03), dark); mir.position.set(0, cabinY + 0.2, D.cabZ + D.cabL / 2 - 0.2); g.add(mir);
  g.visible = false;
  return { group: g, wheel: wheelG };
}

const CAR_COLORS = { patrol: 0x1a2030, suv: 0x2f4f3a, pickup: 0x8a3a1c, sport: 0xc41818 };
const ENV_LOOK = {
  city: { sky: ['#4a5766', '#7a8590', '#7a828a'], fog: 0x7a828a, fogR: [50, 230], sun: 0xe9edf2, sunI: 1.1, hemi: [0xc6ced6, 0x2e2f31, 0.9] },
  forest: { sky: ['#5e86b4', '#a9c4d0', '#b7c8c0'], fog: 0xb7c8c0, fogR: [30, 190], sun: 0xfff1cf, sunI: 1.5, hemi: [0xbcd3e8, 0x3a4a2a, 1.0] },
  snow: { sky: ['#8aa0b8', '#cdd7e1', '#d7dee5'], fog: 0xd7dee5, fogR: [18, 120], sun: 0xf4f8ff, sunI: 1.1, hemi: [0xdbe6f2, 0x8fa0b2, 1.15] },
};

export class DriveStage extends Stage {
  constructor(container, o) {
    const { env = 'city', city = null, road = null, start, car = 'patrol', speedMul = 1, calls = [], traffic = 8, route = false, L, easy = true, police = true } = o;
    super(container, { bloom: env === 'city' ? 0.4 : 0.3 });
    this.L = L; this.env = env; this.city = city; this.road = road;
    this.spec = { ...(L.CARS[car] || L.CARS.patrol) }; this.spec.max *= speedMul;
    this.envSurf = L.ENVS[env] || L.ENVS.city;
    this.easy = easy; this.mountain = env !== 'city';
    this.calls = calls.slice(); this.callIdx = 0; this.route = !!route || this.mountain;
    this.onArrive = null; this.onCrash = null;
    this.keys = new Set(); this.input = { steer: 0, gas: 0, brake: 0, hand: 0 };
    this.crashes = 0; this.crashCool = 0; this.siren = police; this.speedKmh = 0; this.gear = 1; this.rpm = 0.2;
    this.ri = 0; this.groundOff = 0; this.pitch = 0; this.roll = 0; this.yBody = 0; this.navT = 0; this.nav = { path: [], hint: { turn: 'straight', text: '', turnDist: 0, total: 0 } };
    this.camMode = 0; this.camNames = ['chase', 'hood', 'cockpit']; this.camLook = new THREE.Vector3();
    if (this.mountain) {
      const p0 = road.path[0], p1 = road.path[1];
      this.car = L.newCar(p0[0], p0[1], Math.atan2(p1[0] - p0[0], p1[1] - p0[1]));
    } else this.car = L.newCar(start[0] + 4, start[1], Math.PI / 2);
    this.cam = new THREE.Vector3(this.car.x - Math.sin(this.car.h) * 9, 4.4, this.car.z - Math.cos(this.car.h) * 9);
    this.sound = new SoundBed();
    this.camera.fov = 62; this.camera.near = 0.3; this.camera.far = 420; this.camera.updateProjectionMatrix();

    const look = ENV_LOOK[env];
    this.scene.background = new THREE.Color(look.fog); this.scene.fog = new THREE.Fog(look.fog, look.fogR[0], look.fogR[1]);
    addSky(this, { top: look.sky[0], mid: look.sky[1], bottom: look.sky[2], radius: 330, clouds: env === 'city' ? 22 : 16, cloud: env === 'snow' ? 'rgba(255,255,255,0.45)' : 'rgba(235,240,245,0.4)' });
    this.scene.environmentIntensity = env === 'city' ? 0.35 : 0.5;
    this.world.add(new THREE.HemisphereLight(look.hemi[0], look.hemi[1], look.hemi[2]));
    this.sun = new THREE.DirectionalLight(look.sun, look.sunI);
    this.sun.castShadow = true; this.sun.shadow.mapSize.set(1024, 1024); this.sun.shadow.bias = -0.0005; this.sun.shadow.normalBias = 0.05;
    const sc = this.sun.shadow.camera; sc.left = -45; sc.right = 45; sc.top = 45; sc.bottom = -45; sc.near = 1; sc.far = 170;
    this.world.add(this.sun, this.sun.target); this.shadowLights.push(this.sun);

    if (this.mountain) this.buildMountain(); else this.buildCity();
    const body = buildCar2(this.spec, CAR_COLORS[car] ?? 0x1a2030, police && !this.mountain && car !== 'sport');
    this.carMesh = body; this.world.add(body.group);
    body.beam.intensity = env === 'city' ? 0 : 90;
    this.cockpit = buildCockpit(body.dim, body.cabinY); body.group.add(this.cockpit.group);
    this.buildSmoke(); this.buildSkids();

    this.ai = [];
    if (!this.mountain) {
      const r = (n) => Math.floor(Math.random() * n);
      const cols = [0x8d9296, 0x5a6068, 0xb5b9bd, 0x3a3f46, 0x6b5a4a, 0x7a2f2f];
      const { pitch, n } = CITY_C;
      for (let i = 0; i < traffic; i++) {
        const horiz = i % 2 === 0, line = 1 + r(n - 1), dir = Math.random() < 0.5 ? 1 : -1;
        const m = buildCar2({ kind: ['sedan', 'suv', 'sedan'][r(3)] }, cols[r(cols.length)], false); this.world.add(m.group);
        this.ai.push({ m, horiz, line: line * pitch + (dir > 0 ? 3.2 : -3.2), dir, pos: Math.random() * n * pitch, speed: 7 + Math.random() * 3 });
      }
    }
    // цель
    this.marker = new THREE.Group();
    const beamM = new THREE.Mesh(new THREE.CylinderGeometry(4.5, 4.5, 60, 24, 1, true), new THREE.MeshBasicMaterial({ color: 0xffb020, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    beamM.position.y = 30;
    const ring = new THREE.Mesh(new THREE.RingGeometry(7, 8.2, 40), new THREE.MeshBasicMaterial({ color: 0xffb020, transparent: true, opacity: 0.8, side: THREE.DoubleSide, toneMapped: false }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.1;
    this.marker.add(beamM, ring); this.world.add(this.marker);
    this.setDestination();
    if (!this.mountain && this.route) this.buildRouteLine(start);
    this.buildWeather();

    this._kd = (e) => {
      if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
      const k = e.key.toLowerCase();
      if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) { this.keys.add(k); e.preventDefault(); }
      if (k === 'f') this.siren = !this.siren;
      if (k === 'c') this.cycleCam();
    };
    this._ku = (e) => this.keys.delete(e.key.toLowerCase());
    addEventListener('keydown', this._kd); addEventListener('keyup', this._ku);
    this.engine = this.sound.osc('sawtooth', 50, 0.045, 420);
    this.engine2 = this.sound.osc('square', 25, 0.02, 260);
    this.sirenOsc = this.sound.osc('triangle', 700, 0.018, 2500);
    this.squeal = this.sound.noise(1700, 0.0);
    this.wind = this.sound.noise(700, 0.0);
    if (env === 'city') this.rainN2 = this.sound.noise(2400, 0.02); else this.windBed = this.sound.noise(450, env === 'snow' ? 0.03 : 0.012);
  }

  needShadow() { return true; } // машина движется — тень обновляется каждый кадр
  cycleCam() { this.camMode = (this.camMode + 1) % this.camNames.length; this.onCam?.(this.camNames[this.camMode]); return this.camNames[this.camMode]; }
  setCam(i) { this.camMode = i % this.camNames.length; this.onCam?.(this.camNames[this.camMode]); }

  // ───── частицы: дым/пыль/снег из-под колёс ─────
  buildSmoke() {
    const N = 260;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(N * 4), 4));
    const c = this.env === 'snow' ? [1, 1, 1] : this.env === 'forest' ? [0.62, 0.52, 0.4] : [0.8, 0.82, 0.85];
    this.smoke = { N, i: 0, pts: new THREE.Points(geo, new THREE.PointsMaterial({ size: 1.5, vertexColors: true, transparent: true, depthWrite: false, sizeAttenuation: true })), life: new Float32Array(N), vel: new Float32Array(N * 3), col: c };
    this.smoke.pts.frustumCulled = false; this.world.add(this.smoke.pts);
    const col = geo.attributes.color; for (let i = 0; i < N; i++) col.setW(i, 0);
  }
  emitSmoke(x, y, z, vx, vz, n = 1) {
    const S = this.smoke, pos = S.pts.geometry.attributes.position;
    for (let k = 0; k < n; k++) {
      const i = S.i = (S.i + 1) % S.N;
      pos.setXYZ(i, x + (Math.random() - 0.5) * 0.4, y + 0.15, z + (Math.random() - 0.5) * 0.4);
      S.vel[i * 3] = vx * 0.12 + (Math.random() - 0.5) * 1.2; S.vel[i * 3 + 1] = 0.8 + Math.random() * 0.8; S.vel[i * 3 + 2] = vz * 0.12 + (Math.random() - 0.5) * 1.2;
      S.life[i] = 1;
    }
  }
  updateSmoke(dt) {
    const S = this.smoke, pos = S.pts.geometry.attributes.position, col = S.pts.geometry.attributes.color;
    for (let i = 0; i < S.N; i++) {
      if (S.life[i] <= 0) continue;
      S.life[i] -= dt * 0.9;
      pos.setXYZ(i, pos.getX(i) + S.vel[i * 3] * dt, pos.getY(i) + S.vel[i * 3 + 1] * dt, pos.getZ(i) + S.vel[i * 3 + 2] * dt);
      col.setXYZW(i, S.col[0], S.col[1], S.col[2], Math.max(0, S.life[i]) * 0.45);
    }
    pos.needsUpdate = true; col.needsUpdate = true;
  }
  // ───── следы шин ─────
  buildSkids() {
    const N = 220;
    const m = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.34, 1.0), new THREE.MeshBasicMaterial({ color: this.env === 'snow' ? 0x8a97a6 : 0x0b0b0c, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }), N);
    m.frustumCulled = false; m.count = N;
    const d = new THREE.Object3D(); d.scale.set(0, 0, 0); d.updateMatrix();
    for (let i = 0; i < N; i++) m.setMatrixAt(i, d.matrix);
    this.skid = { m, N, i: 0, age: new Float32Array(N), data: new Float32Array(N * 4), acc: 0 };
    this.world.add(m);
  }
  addSkid(x, y, z, h) {
    const K = this.skid, i = K.i = (K.i + 1) % K.N;
    K.age[i] = 1; K.data.set([x, y, z, h], i * 4);
  }
  updateSkids(dt) {
    const K = this.skid, d = new THREE.Object3D();
    for (let i = 0; i < K.N; i++) {
      if (K.age[i] <= 0) continue;
      K.age[i] -= dt * 0.08;
      const s = Math.max(0, Math.min(1, K.age[i] * 2));
      d.position.set(K.data[i * 4], K.data[i * 4 + 1], K.data[i * 4 + 2]); d.rotation.set(-Math.PI / 2, 0, K.data[i * 4 + 3] + Math.PI); d.scale.set(s, s, 1); d.updateMatrix();
      K.m.setMatrixAt(i, d.matrix);
    }
    K.m.instanceMatrix.needsUpdate = true;
  }
  buildWeather() {
    if (this.env === 'city') {
      const RN = 260;
      this.rain = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(RN * 6), 3)), new THREE.LineBasicMaterial({ color: 0xb8c4d0, transparent: true, opacity: 0.35 }));
      this.rain.frustumCulled = false; this.rainN = RN; this.rainP = [];
      for (let i = 0; i < RN; i++) this.rainP.push([(Math.random() - 0.5) * 60, Math.random() * 25, (Math.random() - 0.5) * 60]);
      this.scene.add(this.rain);
    } else if (this.env === 'snow') {
      const SN = 700;
      this.snow = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(SN * 3), 3)), new THREE.PointsMaterial({ color: 0xffffff, size: 0.2, transparent: true, opacity: 0.85, depthWrite: false }));
      this.snow.frustumCulled = false; this.snowN = SN; this.snowP = [];
      for (let i = 0; i < SN; i++) this.snowP.push([(Math.random() - 0.5) * 50, Math.random() * 22, (Math.random() - 0.5) * 50, 0.6 + Math.random()]);
      this.scene.add(this.snow);
    }
  }

  // ───── горная трасса: рельеф, лента дороги, деревья, камни, столбики ─────
  buildMountain() {
    const { road, L } = this;
    const P = road.path;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const p of P) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
    const pad = 110; x0 -= pad; x1 += pad; z0 -= pad; z1 += pad;
    const step = 9, nx = Math.ceil((x1 - x0) / step), nz = Math.ceil((z1 - z0) / step);
    const geo = new THREE.PlaneGeometry(nx * step, nz * step, nx, nz);
    geo.rotateX(-Math.PI / 2); geo.translate(x0 + (nx * step) / 2, 0, z0 + (nz * step) / 2);
    const pos = geo.attributes.position, colors = new Float32Array(pos.count * 3);
    const snow = this.env === 'snow';
    const cGrass = new THREE.Color(snow ? 0xeef3f8 : 0x486a35), cRock = new THREE.Color(snow ? 0xb9c4d0 : 0x6e675c), cRoad = new THREE.Color(snow ? 0xdde5ee : 0x7a6244), cDark = new THREE.Color(snow ? 0xd0d9e2 : 0x35502a);
    const tmp = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      const q = L.roadQuery(road, x, z, -1);
      const y = L.mountainHeight(road, x, z, q);
      pos.setY(i, y);
      const hw = road.width / 2;
      const rel = y - q.y; // насколько выше дороги
      tmp.copy(cGrass).lerp(cDark, Math.min(1, Math.abs(Math.sin(x * 0.07) * Math.cos(z * 0.09))));
      if (rel > 9) tmp.lerp(cRock, Math.min(1, (rel - 9) / 9));
      if (q.d < hw + 1.2) tmp.lerp(cRoad, 1 - Math.max(0, (q.d - hw) / 1.2));
      const j = 0.92 + Math.random() * 0.16; colors[i * 3] = tmp.r * j; colors[i * 3 + 1] = tmp.g * j; colors[i * 3 + 2] = tmp.b * j;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3)); geo.computeVertexNormals();
    const ground = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, envMapIntensity: 0.4 }));
    ground.receiveShadow = true; this.world.add(ground);
    // лента дороги с колеями
    const [c, x] = makeCanvas(256, 256);
    x.fillStyle = snow ? '#c9d2dc' : '#6d563c'; x.fillRect(0, 0, 256, 256);
    const img = x.getImageData(0, 0, 256, 256);
    for (let i = 0; i < img.data.length; i += 4) { const nn = (Math.random() - 0.5) * 30; img.data[i] += nn; img.data[i + 1] += nn; img.data[i + 2] += nn; }
    x.putImageData(img, 0, 0);
    x.fillStyle = snow ? 'rgba(90,100,115,0.35)' : 'rgba(30,20,10,0.35)'; x.fillRect(64, 0, 26, 256); x.fillRect(166, 0, 26, 256);
    x.fillStyle = snow ? 'rgba(255,255,255,0.35)' : 'rgba(150,130,90,0.25)'; x.fillRect(118, 0, 20, 256);
    const rt = canvasTex(c); rt.wrapS = rt.wrapT = THREE.RepeatWrapping;
    const rv = [], ruv = [], ri = [];
    const hw = road.width / 2;
    for (let i = 0; i < P.length; i++) {
      const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)];
      let tx = b[0] - a[0], tz = b[1] - a[1]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
      const lx = tz, lz = -tx; // «влево» по ходу
      rv.push(P[i][0] + lx * hw, P[i][2] + 0.06, P[i][1] + lz * hw, P[i][0] - lx * hw, P[i][2] + 0.06, P[i][1] - lz * hw);
      ruv.push(0, i * road.step / 9, 1, i * road.step / 9);
      if (i < P.length - 1) { const k = i * 2; ri.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); }
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.Float32BufferAttribute(rv, 3)); rg.setAttribute('uv', new THREE.Float32BufferAttribute(ruv, 2)); rg.setIndex(ri); rg.computeVertexNormals();
    const rm = new THREE.Mesh(rg, std(0xffffff, { map: rt, roughness: snow ? 0.7 : 0.95, metalness: 0 }));
    rm.receiveShadow = true; this.world.add(rm);
    // деревья (сосны): стволы + два яруса хвои
    const T = road.trees, nT = T.length;
    const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.18, 0.3, 3, 6), std(0x3a2b20, { roughness: 1 }), nT);
    const f1 = new THREE.InstancedMesh(new THREE.ConeGeometry(2.1, 4.2, 8), std(snow ? 0xd9e6e6 : 0x1f4a2c, { roughness: 1, metalness: 0 }), nT);
    const f2 = new THREE.InstancedMesh(new THREE.ConeGeometry(1.5, 3.4, 8), std(snow ? 0xe8f0f0 : 0x255a34, { roughness: 1, metalness: 0 }), nT);
    const d = new THREE.Object3D();
    this.treeGrid = new Map();
    T.forEach((t, i) => {
      const gy = L.mountainHeight(road, t.x, t.z);
      d.rotation.set(0, i, 0);
      d.scale.setScalar(t.s); d.position.set(t.x, gy + 1.5 * t.s, t.z); d.updateMatrix(); trunk.setMatrixAt(i, d.matrix);
      d.position.set(t.x, gy + 4.2 * t.s, t.z); d.updateMatrix(); f1.setMatrixAt(i, d.matrix);
      d.position.set(t.x, gy + 6.4 * t.s, t.z); d.updateMatrix(); f2.setMatrixAt(i, d.matrix);
      const key = `${Math.floor(t.x / 20)},${Math.floor(t.z / 20)}`;
      if (!this.treeGrid.has(key)) this.treeGrid.set(key, []);
      this.treeGrid.get(key).push(t);
    });
    trunk.castShadow = f1.castShadow = f2.castShadow = true; this.world.add(trunk, f1, f2);
    // трава / кустики вдоль трассы
    {
      const nG = Math.min(2600, P.length * 6), gm = new THREE.InstancedMesh(new THREE.ConeGeometry(0.22, 0.8, 4), std(snow ? 0xe3ecec : 0x4f7a3a, { roughness: 1, metalness: 0 }), nG);
      let sd = 11; const rg = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647; };
      for (let q = 0; q < nG; q++) {
        const i = Math.floor(rg() * (P.length - 1)), a = P[i], b = P[i + 1];
        let tx = b[0] - a[0], tz = b[1] - a[1]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
        const off = (road.width / 2 + 1.5 + rg() * 16) * (rg() < 0.5 ? -1 : 1), gx = a[0] + tz * off, gz = a[1] - tx * off, sc = 0.6 + rg() * 1.4;
        d.rotation.set(0, rg() * 6, 0); d.scale.set(sc, sc * (0.7 + rg() * 0.8), sc); d.position.set(gx, L.mountainHeight(road, gx, gz) + 0.3 * sc, gz); d.updateMatrix(); gm.setMatrixAt(q, d.matrix);
      }
      d.scale.set(1, 1, 1); this.world.add(gm);
    }
    // камни у обочины
    const rockM = std(snow ? 0xc5ced8 : 0x6f6a62, { roughness: 1, metalness: 0 });
    for (const r of road.rocks) {
      const a = P[r.i], b = P[Math.min(P.length - 1, r.i + 1)];
      let tx = b[0] - a[0], tz = b[1] - a[1]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
      const rx = a[0] + tz * r.off, rz = a[1] - tx * r.off;
      const m = new THREE.Mesh(new THREE.DodecahedronGeometry(r.s, 0), rockM);
      m.position.set(rx, L.mountainHeight(road, rx, rz) + r.s * 0.3, rz); m.rotation.set(rx, rz, 0); m.scale.y = 0.7; m.castShadow = true; m.receiveShadow = true; this.world.add(m);
      (this.rockColl ||= []).push([rx, rz, r.s * 0.85]);
    }
    // сигнальные столбики по краям дороги
    const posts = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.06, 0.06, 1.4, 6), new THREE.MeshBasicMaterial({ color: snow ? 0xd23b2a : 0xe9e4d2, toneMapped: false }), Math.floor(P.length / 3) * 2);
    let k = 0;
    for (let i = 2; i < P.length - 1; i += 3) {
      const a = P[i - 1], b = P[i + 1]; let tx = b[0] - a[0], tz = b[1] - a[1]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
      for (const s of [-1, 1]) { d.rotation.set(0, 0, 0); d.scale.setScalar(1); d.position.set(P[i][0] + tz * (hw + 0.9) * s, P[i][2] + 0.7, P[i][1] - tx * (hw + 0.9) * s); d.updateMatrix(); posts.setMatrixAt(k++, d.matrix); }
    }
    this.world.add(posts);
    this.addMountainBackdrop();
  }
  addMountainBackdrop() {
    // дальние силуэты гор на горизонте
    const snow = this.env === 'snow';
    const mat = new THREE.MeshBasicMaterial({ color: snow ? 0xb9c6d4 : 0x8aa0a0, fog: true });
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2, r = 380;
      const m = new THREE.Mesh(new THREE.ConeGeometry(70 + Math.random() * 60, 90 + Math.random() * 80, 6), mat);
      m.position.set(this.road.path[Math.floor(this.road.path.length / 2)][0] + Math.cos(a) * r, 20, this.road.path[Math.floor(this.road.path.length / 2)][1] + Math.sin(a) * r);
      this.world.add(m);
    }
  }

  buildCity() {
    const { pitch, road, n } = CITY_C;
    const size = n * pitch;
    // тротуар/бетон под городом
    const base = noiseTex(512, '#4a4d50', 26, [24, 24]);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(size + 400, size + 400), std(0xffffff, { map: base, bumpMap: base, bumpScale: 1.2, roughness: 0.95, metalness: 0 }));
    ground.rotation.x = -Math.PI / 2; ground.position.set(size / 2, -0.02, size / 2); ground.receiveShadow = true; this.world.add(ground);
    // дорожная текстура: асфальт + пунктир
    const [c, x] = makeCanvas(256, 256);
    x.fillStyle = '#27292c'; x.fillRect(0, 0, 256, 256);
    const img = x.getImageData(0, 0, 256, 256);
    for (let i = 0; i < img.data.length; i += 4) { const nn = (Math.random() - 0.5) * 22; img.data[i] += nn; img.data[i + 1] += nn; img.data[i + 2] += nn; }
    x.putImageData(img, 0, 0);
    x.fillStyle = '#c8c4a8'; for (let k = 0; k < 2; k++) x.fillRect(122, k * 128 + 20, 12, 70);
    x.fillStyle = '#5b5f63'; x.fillRect(6, 0, 3, 256); x.fillRect(247, 0, 3, 256);
    const rt = canvasTex(c); rt.wrapS = rt.wrapT = THREE.RepeatWrapping; rt.repeat.set(1, (size + road) / 24);
    const rm = std(0xffffff, { map: rt, bumpMap: rt, bumpScale: 0.9, roughness: 0.5, metalness: 0.15 }); // мокрый асфальт: чуть блестит
    for (let i = 0; i <= n; i++) {
      const v = new THREE.Mesh(new THREE.PlaneGeometry(road, size + road), rm);
      v.rotation.x = -Math.PI / 2; v.position.set(i * pitch, 0.02, size / 2); v.receiveShadow = true; this.world.add(v);
      const rt2 = rt.clone(); rt2.needsUpdate = true; rt2.wrapS = rt2.wrapT = THREE.RepeatWrapping; rt2.repeat.set(1, (size + road) / 24);
      const hm = std(0xffffff, { map: rt2, bumpMap: rt2, bumpScale: 0.9, roughness: 0.5, metalness: 0.15 });
      const hz = new THREE.Mesh(new THREE.PlaneGeometry(road, size + road), hm);
      hz.rotation.set(-Math.PI / 2, 0, Math.PI / 2); hz.position.set(size / 2, 0.03, i * pitch); hz.receiveShadow = true; this.world.add(hz);
    }
    // здания разных типов: магазины, жилые дома, офисы, частные дома, бетонные коробки
    const F = cityFacades();
    const hsh = (b) => Math.abs(Math.floor(b.x * 7.3 + b.z * 13.1 + b.h * 3.7));
    const cornices = [], roofs = [], shopFaces = [[], [], [], [], [], []];
    for (const b of this.city.buildings) {
      const hs = hsh(b);
      let kind;
      if (b.h < 9 && b.w < 22) kind = hs % 3 === 0 ? 'house' : 'shop';
      else if (b.h < 14) kind = hs % 4 === 0 ? 'concrete' : (hs % 3 === 0 ? 'shop' : 'apt');
      else kind = hs % 5 < 2 ? 'office' : hs % 5 === 2 ? 'concrete' : 'apt';
      b.kind = kind;
      const mat = kind === 'office' ? F.office : kind === 'concrete' ? F.concrete[hs % 2] : kind === 'house' ? F.house[hs % 3] : F.apt[hs % 4];
      const geo = new THREE.BoxGeometry(b.w, b.h, b.d);
      const uv = geo.attributes.uv;
      for (let i = 0; i < uv.count; i++) {
        const face = Math.floor(i / 4);
        if (face < 4) { const ww = face < 2 ? b.d : b.w; uv.setXY(i, uv.getX(i) * ww / 8, uv.getY(i) * b.h / 8); } else uv.setXY(i, 0.02, 0.02);
      }
      const m = new THREE.Mesh(geo, mat);
      m.position.set(b.x, b.h / 2, b.z); m.castShadow = true; m.receiveShadow = true; this.world.add(m);
      cornices.push([b.x, b.h + 0.2, b.z, b.w + 0.7, 0.4, b.d + 0.7]);
      if (kind === 'house') roofs.push([b.x, b.h + 1.6, b.z, b.w / 1.414 + 0.3, 3.2, b.d / 1.414 + 0.3]);
      // витрины магазинов (фиксированные секции по 12 м — инстансы)
      const faces = kind === 'shop' ? [0, 1, 2, 3] : kind === 'apt' ? [hs % 4] : [];
      for (const f of faces) {
        const ang = [0, Math.PI / 2, Math.PI, -Math.PI / 2][f], half = f % 2 === 0 ? b.d / 2 : b.w / 2, ww = f % 2 === 0 ? b.w : b.d, cnt = Math.floor((ww - 1) / 12);
        for (let q = 0; q < cnt; q++) {
          const u = (q - (cnt - 1) / 2) * 12, si = (hs + f * 2 + q) % 6, o = half + 0.05;
          shopFaces[si].push({ x: b.x + u * Math.cos(ang) + o * Math.sin(ang), z: b.z - u * Math.sin(ang) + o * Math.cos(ang), ang, ho: half + 0.85, u });
        }
      }
    }
    {
      const dd = new THREE.Object3D(); dd.rotation.order = 'YXZ';
      const cm = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), std(0x7a7d80, { roughness: 0.9 }), cornices.length);
      cornices.forEach((c, i) => { dd.rotation.set(0, 0, 0); dd.position.set(c[0], c[1], c[2]); dd.scale.set(c[3], c[4], c[5]); dd.updateMatrix(); cm.setMatrixAt(i, dd.matrix); });
      cm.castShadow = true; this.world.add(cm);
      if (roofs.length) {
        const rm2 = new THREE.InstancedMesh(new THREE.ConeGeometry(1, 1, 4), std(0x8a4a35, { roughness: 0.85 }), roofs.length);
        roofs.forEach((c, i) => { dd.rotation.set(0, Math.PI / 4, 0); dd.position.set(c[0], c[1], c[2]); dd.scale.set(c[3], c[4], c[5]); dd.updateMatrix(); rm2.setMatrixAt(i, dd.matrix); });
        rm2.castShadow = true; this.world.add(rm2);
      }
      const awn = [], pal = [0xc0392b, 0x2a7fba, 0x2e9e5b, 0xd18b17, 0x7d3c98, 0xe8e2d0];
      shopFaces.forEach((list, si) => {
        if (!list.length) return;
        const im = new THREE.InstancedMesh(new THREE.PlaneGeometry(12, 3.6), F.shop[si], list.length);
        list.forEach((p, i) => { dd.rotation.set(0, p.ang, 0); dd.position.set(p.x, 1.8, p.z); dd.scale.set(1, 1, 1); dd.updateMatrix(); im.setMatrixAt(i, dd.matrix); awn.push({ ...p, c: pal[(si + i) % pal.length] }); });
        im.receiveShadow = true; this.world.add(im);
      });
      const am = new THREE.InstancedMesh(new THREE.BoxGeometry(11.6, 0.09, 1.7), std(0xffffff, { roughness: 0.8, side: THREE.DoubleSide }), Math.max(1, awn.length));
      awn.forEach((p, i) => {
        dd.rotation.set(0.3, p.ang, 0); dd.scale.set(1, 1, 1);
        dd.position.set(p.x + Math.sin(p.ang) * 0.8, 3.9, p.z + Math.cos(p.ang) * 0.8); dd.updateMatrix(); am.setMatrixAt(i, dd.matrix); am.setColorAt(i, new THREE.Color(p.c));
      });
      am.count = awn.length; am.castShadow = true; this.world.add(am);
    }
    // тротуарные плиты кварталов с бордюром
    {
      const dd = new THREE.Object3D(), block = pitch - road;
      const sw = new THREE.InstancedMesh(new THREE.BoxGeometry(block, 0.16, block), std(0x8d9094, { roughness: 0.95 }), n * n);
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { dd.position.set((i + 0.5) * pitch, 0.06, (j + 0.5) * pitch); dd.updateMatrix(); sw.setMatrixAt(i * n + j, dd.matrix); }
      sw.receiveShadow = true; this.world.add(sw);
    }
    // фонари вдоль главных улиц
    const lampGeo = new THREE.CylinderGeometry(0.08, 0.1, 7, 6), bulbGeo = new THREE.SphereGeometry(0.22, 8, 6);
    const poles = new THREE.InstancedMesh(lampGeo, std(0x2a2d31, { metalness: 0.7, roughness: 0.5 }), (n + 1) * 8);
    const bulbs = new THREE.InstancedMesh(bulbGeo, new THREE.MeshBasicMaterial({ color: 0xfff0c8, toneMapped: false }), (n + 1) * 8);
    const d = new THREE.Object3D(); let k = 0;
    for (let i = 0; i <= n; i++) for (let j = 0; j < 8; j++) {
      const z = (j / 8) * size + 10;
      d.position.set(i * pitch + road / 2 + 0.6, 3.5, z); d.updateMatrix(); poles.setMatrixAt(k, d.matrix);
      d.position.y = 7.1; d.updateMatrix(); bulbs.setMatrixAt(k++, d.matrix);
    }
    this.world.add(poles, bulbs);
    this.poles = [];
    for (let i = 0; i <= n; i++) for (let j = 0; j < 8; j++) this.poles.push([i * pitch + road / 2 + 0.6, (j / 8) * size + 10]);
    this.cityDetails();
  }


  /** Детали города: пешеходные переходы, лужи с отражениями, светофоры, крыши с кондиционерами и антеннами. */
  cityDetails() {
    const { pitch, road, n } = CITY_C, world = this.world;
    const d = new THREE.Object3D();
    // зебры
    const [zc, zx] = makeCanvas(128, 64); zx.clearRect(0, 0, 128, 64); zx.fillStyle = 'rgba(235,235,225,0.9)';
    for (let i = 0; i < 8; i++) zx.fillRect(i * 16 + 2, 0, 9, 64);
    const zt = canvasTex(zc);
    const zm = new THREE.MeshStandardMaterial({ map: zt, transparent: true, roughness: 0.6, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, depthWrite: false });
    const cw = new THREE.InstancedMesh(new THREE.PlaneGeometry(road - 2, 3.4), zm, (n + 1) * (n + 1) * 4);
    let k = 0;
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
      for (const s of [-1, 1]) {
        d.rotation.set(-Math.PI / 2, 0, 0); d.position.set(i * pitch, 0.045, j * pitch + s * (road / 2 + 2.4)); d.updateMatrix(); cw.setMatrixAt(k++, d.matrix);
        d.rotation.set(-Math.PI / 2, 0, Math.PI / 2); d.position.set(i * pitch + s * (road / 2 + 2.4), 0.045, j * pitch); d.updateMatrix(); cw.setMatrixAt(k++, d.matrix);
      }
    }
    cw.count = k; cw.receiveShadow = true; world.add(cw);
    // лужи: тёмные зеркальные пятна
    const pm = new THREE.MeshStandardMaterial({ color: 0x0f1316, roughness: 0.04, metalness: 0.85, envMapIntensity: 1.8, transparent: true, opacity: 0.8, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, depthWrite: false });
    const nP = 70, pud = new THREE.InstancedMesh(new THREE.CircleGeometry(1, 20), pm, nP);
    let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let q = 0; q < nP; q++) {
      const line = Math.floor(rnd() * (n + 1)) * pitch, along = rnd() * n * pitch, off = (rnd() - 0.5) * (road - 5), sz = 0.8 + rnd() * 1.8;
      const horiz = q % 2 === 0;
      d.rotation.set(-Math.PI / 2, 0, rnd() * 3); d.scale.set(sz * (1.2 + rnd()), sz, 1);
      d.position.set(horiz ? along : line + off, 0.05, horiz ? line + off : along); d.updateMatrix(); pud.setMatrixAt(q, d.matrix);
    }
    d.scale.set(1, 1, 1); world.add(pud);
    // светофоры
    const poleM = std(0x23262a, { metalness: 0.7, roughness: 0.5 });
    const nT = (n + 1) * (n + 1), tp = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.07, 0.09, 5, 6), poleM, nT), th = new THREE.InstancedMesh(new THREE.BoxGeometry(0.34, 0.95, 0.3), poleM, nT);
    const lr = new THREE.InstancedMesh(new THREE.SphereGeometry(0.1, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff3b30, toneMapped: false }), nT);
    const lg = new THREE.InstancedMesh(new THREE.SphereGeometry(0.1, 8, 6), new THREE.MeshBasicMaterial({ color: 0x35e06a, toneMapped: false }), nT);
    let m = 0;
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
      const x = i * pitch + road / 2 - 0.4, z = j * pitch + road / 2 - 0.4, red = (i + j) % 2 === 0;
      d.rotation.set(0, 0, 0); d.position.set(x, 2.5, z); d.updateMatrix(); tp.setMatrixAt(m, d.matrix);
      d.position.set(x, 5.1, z); d.updateMatrix(); th.setMatrixAt(m, d.matrix);
      d.position.set(x, red ? 5.38 : -50, z - 0.16); d.updateMatrix(); lr.setMatrixAt(m, d.matrix);
      d.position.set(x, red ? -50 : 4.85, z - 0.16); d.updateMatrix(); lg.setMatrixAt(m, d.matrix);
      (this.poles ||= []).push([x, z]); m++;
    }
    tp.castShadow = th.castShadow = true; world.add(tp, th, lr, lg);
    // крыши: кондиционеры и антенны
    const B = this.city.buildings, ac = new THREE.InstancedMesh(new THREE.BoxGeometry(1.6, 0.9, 1.2), std(0x8b9096, { metalness: 0.5, roughness: 0.6 }), B.length * 2), an = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.04, 0.06, 4.5, 5), poleM, B.length);
    B.forEach((b, i) => {
      const r1 = ((b.x * 13 + b.z * 7) % 10) / 10;
      d.rotation.set(0, r1 * 3, 0); d.position.set(b.x + (r1 - 0.5) * b.w * 0.5, b.h + 0.45, b.z + (0.5 - r1) * b.d * 0.4); d.updateMatrix(); ac.setMatrixAt(i * 2, d.matrix);
      d.position.set(b.x - (r1 - 0.5) * b.w * 0.4, b.h + 0.45, b.z - (0.5 - r1) * b.d * 0.3); d.updateMatrix(); ac.setMatrixAt(i * 2 + 1, d.matrix);
      d.rotation.set(0, 0, 0); d.position.set(b.x + b.w * 0.3, b.h + 2.2, b.z - b.d * 0.3); d.updateMatrix(); an.setMatrixAt(i, d.matrix);
    });
    ac.castShadow = an.castShadow = true; world.add(ac, an);
    // уличные деревья и припаркованные машины (с коллизиями)
    {
      const size = n * pitch, trunks = [], crowns = [], cars = [];
      let sd = 5; const rg = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647; };
      const inter = (z) => { const m = ((z % pitch) + pitch) % pitch; return m < road / 2 + 3 || m > pitch - road / 2 - 3; };
      for (let i = 0; i <= n; i++) for (const sdx of [-1, 1]) {
        for (let z = 8 + rg() * 6; z < size; z += 14 + rg() * 6) {
          if (inter(z)) continue;
          trunks.push([i * pitch + sdx * (road / 2 + 1.9), z]);
        }
        for (let z = 12 + rg() * 10; z < size; z += 20 + rg() * 20) {
          if (inter(z - 4) || inter(z + 4) || rg() < 0.35) continue;
          cars.push([i * pitch + sdx * 6.5, z, rg()]);
        }
      }
      const tm = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.1, 0.16, 2.8, 6), std(0x4a3626, { roughness: 1 }), Math.max(1, trunks.length));
      const cr = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1.7, 1), std(0xffffff, { roughness: 0.9, metalness: 0 }), Math.max(1, trunks.length));
      trunks.forEach((p, q) => {
        d.rotation.set(0, 0, 0); d.scale.set(1, 1, 1); d.position.set(p[0], 1.4, p[1]); d.updateMatrix(); tm.setMatrixAt(q, d.matrix);
        const sc = 0.8 + rg() * 0.6; d.scale.set(sc, sc * 1.1, sc); d.position.set(p[0], 3.6 + sc * 0.5, p[1]); d.updateMatrix(); cr.setMatrixAt(q, d.matrix);
        cr.setColorAt(q, new THREE.Color().setHSL(0.25 + rg() * 0.06, 0.45, 0.28 + rg() * 0.12));
        this.poles.push([p[0], p[1], 0.3]);
      });
      tm.castShadow = cr.castShadow = true; world.add(tm, cr);
      const bodyM = new THREE.InstancedMesh(new THREE.BoxGeometry(1.9, 0.75, 4.4), new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0.6, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.08 }), Math.max(1, cars.length));
      const cabM = new THREE.InstancedMesh(new THREE.BoxGeometry(1.65, 0.6, 2.3), std(0x0e1318, { metalness: 0.9, roughness: 0.12 }), Math.max(1, cars.length));
      const pal = [0xc0392b, 0x2c3e50, 0xe6e6e6, 0x1f1f22, 0x2e86c1, 0xd4ac0d, 0x7f8c8d, 0x229954];
      cars.forEach((p, q) => {
        d.scale.set(1, 1, 1); d.rotation.set(0, p[2] < 0.5 ? 0 : Math.PI, 0);
        d.position.set(p[0], 0.62, p[1]); d.updateMatrix(); bodyM.setMatrixAt(q, d.matrix); bodyM.setColorAt(q, new THREE.Color(pal[Math.floor(p[2] * 997) % pal.length]));
        d.position.set(p[0], 1.28, p[1] - 0.1); d.updateMatrix(); cabM.setMatrixAt(q, d.matrix);
        this.poles.push([p[0], p[1] - 1.2, 0.95], [p[0], p[1] + 1.2, 0.95]);
      });
      bodyM.castShadow = cabM.castShadow = true; world.add(bodyM, cabM);
    }
  }

  /** Жёлтая линия маршрута по дороге: от старта через все контрольные точки (поворот — на перекрёстках). */
  buildRouteLine(start) {
    const pts = [[start[0], start[1]], ...this.calls];
    const mat = new THREE.MeshBasicMaterial({ color: 0xffb020, transparent: true, opacity: 0.55, toneMapped: false, depthWrite: false });
    const group = new THREE.Group();
    const seg = (x0, z0, x1, z1) => {
      const len = Math.hypot(x1 - x0, z1 - z0); if (len < 0.1) return;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1.1, len), mat);
      m.rotation.x = -Math.PI / 2; m.rotation.z = Math.atan2(x1 - x0, z1 - z0) + Math.PI; m.position.set((x0 + x1) / 2, 0.09, (z0 + z1) / 2);
      group.add(m);
    };
    for (let i = 1; i < pts.length; i++) seg(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
    this.routeLine = group; this.world.add(group);
    // номера контрольных точек
    this.calls.forEach((c, i) => {
      const [cv, x] = makeCanvas(64, 64);
      x.fillStyle = 'rgba(0,0,0,0.65)'; x.beginPath(); x.arc(32, 32, 30, 0, 7); x.fill(); x.fillStyle = '#ffb020'; x.font = 'bold 38px sans-serif'; x.textAlign = 'center'; x.fillText(String(i + 1), 32, 45);
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: canvasTex(cv), depthTest: false, transparent: true }));
      sp.scale.set(4, 4, 1); sp.position.set(c[0], 5, c[1]); sp.renderOrder = 5; group.add(sp);
    });
  }

  setDestination() {
    const c = this.calls[this.callIdx];
    this.marker.visible = !!c;
    if (c) {
      const y = this.mountain ? this.road.path[c[2] ?? 0][2] : 0;
      this.marker.position.set(c[0], y, c[1]);
    }
  }
  get dest() { return this.calls[this.callIdx] || null; }

  /** Данные для телефона-навигатора. */
  getMap() {
    return { car: this.car, dest: this.dest, size: CITY_C.n * CITY_C.pitch, env: this.env, nav: this.nav, road: this.road, checkpoints: this.mountain ? this.calls : null, cpIdx: this.callIdx, camMode: this.camNames[this.camMode] };
  }
  updateNav(dt) {
    this.navT -= dt; if (this.navT > 0) return; this.navT = 0.25;
    const L = this.L, car = this.car, dst = this.dest;
    if (!dst) { this.nav = { path: [], hint: { turn: 'arrive', text: 'Вы приехали', turnDist: 0, total: 0 } }; return; }
    let path;
    if (this.mountain) {
      const P = this.road.path, to = Math.min(P.length - 1, dst[2] ?? P.length - 1);
      path = [[car.x, car.z]];
      for (let i = Math.max(this.ri + 1, 0); i <= to; i += 3) path.push([P[i][0], P[i][1]]);
      if (path.at(-1)[0] !== P[to][0] || path.at(-1)[1] !== P[to][1]) path.push([P[to][0], P[to][1]]);
    } else path = L.cityNavPath(car, dst);
    this.nav = { path, hint: L.navHint(path, car, { turnMin: this.mountain ? 0.3 : 0.45 }) };
  }

  hAt(x, z) { return this.mountain ? this.L.mountainHeight(this.road, x, z, this.L.roadQuery(this.road, x, z, this.ri)) : 0; }

  /** Три круга вдоль корпуса: нос, центр, корма — настоящий «габарит» машины вместо одной точки. */
  hullCircles() {
    const car = this.car, fx = Math.sin(car.h), fz = Math.cos(car.h);
    const hl = this.spec.hull || 1.45;
    return [[car.x + fx * hl, car.z + fz * hl], [car.x, car.z], [car.x - fx * hl, car.z - fz * hl]];
  }
  /** Столкновение корпуса с неподвижным кругом: вытолкнуть, отразить скорость, закрутить машину от удара. */
  hitCircle(ox, oz, orad, bounce = 0.35, damp = 0.78) {
    const car = this.car, RC = 1.0;
    let hit = false;
    for (const [px, pz] of this.hullCircles()) {
      const dx = px - ox, dz = pz - oz, d = Math.hypot(dx, dz), rr = orad + RC;
      if (d >= rr) continue;
      let nx, nz;
      if (d < 1e-4) { nx = Math.sin(car.h + 1.57); nz = Math.cos(car.h + 1.57); } else { nx = dx / d; nz = dz / d; }
      const push = rr - d; car.x += nx * push; car.z += nz * push;
      const vn = car.vx * nx + car.vz * nz;
      if (vn < 0) {
        car.vx -= (1 + bounce) * vn * nx; car.vz -= (1 + bounce) * vn * nz; car.vx *= damp; car.vz *= damp;
        // момент удара: точка контакта относительно центра → поворот корпуса
        const rx = px - car.x, rz = pz - car.z, tau = rx * (nz * -vn) - rz * (nx * -vn);
        car.h -= Math.max(-0.35, Math.min(0.35, tau * 0.05));
        this.crash(-vn + (orad > 0.9 ? 1 : 0));
        hit = true;
      }
    }
    return hit;
  }
  /** Столкновение с прямоугольным зданием (AABB): круги корпуса против ближайшей точки коробки. */
  hitBox(b) {
    const car = this.car;
    if (Math.abs(car.x - b.x) > b.w / 2 + 6 || Math.abs(car.z - b.z) > b.d / 2 + 6) return;
    for (const [px, pz] of this.hullCircles()) {
      const cx = clamp(px, b.x - b.w / 2, b.x + b.w / 2), cz = clamp(pz, b.z - b.d / 2, b.z + b.d / 2);
      let dx = px - cx, dz = pz - cz, d = Math.hypot(dx, dz);
      if (d >= 1.0) continue;
      if (d < 1e-4) { // центр круга внутри коробки — выталкиваем по ближайшей грани
        const l = px - (b.x - b.w / 2), r = b.x + b.w / 2 - px, t = pz - (b.z - b.d / 2), bt = b.z + b.d / 2 - pz, m = Math.min(l, r, t, bt);
        dx = m === l ? -1 : m === r ? 1 : 0; dz = m === t ? -1 : m === bt ? 1 : 0; d = 1; car.x += dx * (m + 1); car.z += dz * (m + 1);
      } else { car.x += (dx / d) * (1.0 - d); car.z += (dz / d) * (1.0 - d); }
      const nx = dx / d, nz = dz / d, vn = car.vx * nx + car.vz * nz;
      if (vn < 0) {
        car.vx -= 1.25 * vn * nx; car.vz -= 1.25 * vn * nz; car.vx *= 0.82; car.vz *= 0.82;
        const rx = px - car.x, rz = pz - car.z, tau = rx * (nz * -vn) - rz * (nx * -vn);
        car.h -= Math.max(-0.3, Math.min(0.3, tau * 0.05));
        this.crash(-vn);
      }
    }
  }
  collide(dt) {
    const car = this.car;
    if (!this.mountain) {
      for (const b of this.city.buildings) this.hitBox(b);
      for (const p of this.poles || []) { if (Math.abs(car.x - p[0]) < 5 && Math.abs(car.z - p[1]) < 5) this.hitCircle(p[0], p[1], p[2] || 0.22, 0.2, 0.55); }
      for (const a of this.ai) {
        const ax = a.horiz ? a.pos : a.line, az = a.horiz ? a.line : a.pos;
        if (Math.abs(car.x - ax) > 8 || Math.abs(car.z - az) > 8) continue;
        const ux = a.horiz ? a.dir : 0, uz = a.horiz ? 0 : a.dir;
        let hit = false;
        for (const k of [-1.3, 0, 1.3]) { if (this.hitCircle(ax + ux * k, az + uz * k, 0.95, 0.3, 0.7)) hit = true; }
        if (hit) a.stun = 2.2;
      }
      const lim = CITY_C.n * CITY_C.pitch + 12;
      car.x = clamp(car.x, -12, lim); car.z = clamp(car.z, -12, lim);
    } else {
      const cx0 = Math.floor(car.x / 20), cz0 = Math.floor(car.z / 20);
      for (let ix = cx0 - 1; ix <= cx0 + 1; ix++) for (let iz = cz0 - 1; iz <= cz0 + 1; iz++) {
        for (const t of this.treeGrid.get(`${ix},${iz}`) || []) this.hitCircle(t.x, t.z, 0.35 + 0.25 * t.s, 0.2, 0.6);
      }
      for (const r of this.rockColl || []) { if (Math.abs(car.x - r[0]) < 6 && Math.abs(car.z - r[1]) < 6) this.hitCircle(r[0], r[1], r[2], 0.25, 0.65); }
      // склоны: тяжесть вдоль уклона; всё, что круче ~16° или выше борта машины, — твёрдая стена
      {
        const e = 1.3, hc = this.hAt(car.x, car.z), gx = (this.hAt(car.x + e, car.z) - this.hAt(car.x - e, car.z)) / (2 * e), gz = (this.hAt(car.x, car.z + e) - this.hAt(car.x, car.z - e)) / (2 * e), gm = Math.hypot(gx, gz);
        const fx = Math.sin(car.h), fz = Math.cos(car.h), lx = Math.cos(car.h), lz = -Math.sin(car.h);
        // углы кузова: если земля у угла выше центра больше чем на 0.4 м — корпус упёрся в склон
        let wall = gm > 0.3, ux = 0, uz = 0;
        for (const [a, bb] of [[2.3, 1.0], [2.3, -1.0], [-2.2, 1.0], [-2.2, -1.0], [0, 1.1], [0, -1.1]]) {
          const px = car.x + fx * a + lx * bb, pz = car.z + fz * a + lz * bb, hh = this.hAt(px, pz);
          if (hh - hc > 0.4) { wall = true; ux += px - car.x; uz += pz - car.z; }
        }
        if (gm > 0.04 && !wall) {
          const g = Math.min(gm, 0.3) * 9.8 * 0.6 * dt; car.vx -= (gx / gm) * g; car.vz -= (gz / gm) * g;
        }
        if (wall) {
          // нормаль стены: «вверх по склону» (по градиенту) либо в сторону поднявшихся углов
          let nx = gm > 0.05 ? gx / gm : ux, nz = gm > 0.05 ? gz / gm : uz; const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
          const vu = car.vx * nx + car.vz * nz;
          if (vu > 0) { car.vx -= nx * vu * 1.25; car.vz -= nz * vu * 1.25; if (vu > 3) this.crash(vu * 0.7); }
          if (this.safe) { car.x += (this.safe[0] - car.x) * 0.5 - nx * 0.05; car.z += (this.safe[1] - car.z) * 0.5 - nz * 0.05; } else { car.x -= nx * 0.2; car.z -= nz * 0.2; }
        } else this.safe = [car.x, car.z];
      }
      const q = this.L.roadQuery(this.road, car.x, car.z, this.ri);
      const lim = this.road.width / 2 + 7;
      if (q.d > lim) {
        const nx = (car.x - q.px) / q.d, nz = (car.z - q.pz) / q.d;
        car.x = q.px + nx * lim; car.z = q.pz + nz * lim;
        const vn = car.vx * nx + car.vz * nz;
        if (vn > 0) { car.vx -= 1.4 * vn * nx; car.vz -= 1.4 * vn * nz; car.vx *= 0.7; car.vz *= 0.7; this.crash(vn + 2); }
      }
    }
  }
  crash(power) {
    if (this.crashCool > 0 || power < 2) return;
    this.hopA = Math.min(0.18, 0.03 + power * 0.01); this.crashCool = 0.6; this.crashes += 1; this.shake = Math.min(1.2, power / 12);
    this.sound.tone(70, 0.3, 'sawtooth', 0.15); this.sound.tone(160, 0.12, 'square', 0.08);
    this.burst(new THREE.Vector3(this.car.x, this.yBody + 0.8, this.car.z), { count: 30, speed: 4, size: 0.1, color: 0xffd9a0, life: 0.6, gravity: 8 });
    this.onCrash?.(this.crashes);
  }

  /** Ввод игрока + помощь в лёгком режиме (автогаз и удержание полосы на трассе). */
  readInput(dt, surfOn) {
    const k = this.keys, car = this.car, spec = this.spec;
    let steer = clamp(this.input.steer + ((k.has('a') || k.has('arrowleft')) ? 1 : 0) - ((k.has('d') || k.has('arrowright')) ? 1 : 0), -1, 1);
    let gas = clamp(this.input.gas + ((k.has('w') || k.has('arrowup')) ? 1 : 0), 0, 1);
    const brake = clamp(this.input.brake + ((k.has('s') || k.has('arrowdown')) ? 1 : 0), 0, 1);
    const hand = !!(this.input.hand || k.has(' '));
    if (this.autoStop) return { steer: 0, gas: 0, brake: 1, hand: false };
    if (this.easy) {
      if (this.mountain && Math.abs(steer) < 0.12) {
        // помощь удержания полосы
        const q = this.L.roadQuery(this.road, car.x, car.z, this.ri);
        const P = this.road.path, a = P[q.i], b = P[q.i + 1];
        const tang = Math.atan2(b[0] - a[0], b[1] - a[1]);
        const e = this.L.wrapAngle(tang - car.h);
        const off = clamp(q.side / this.road.step / (this.road.width / 2), -1.5, 1.5);
        steer = clamp(e * 1.1 - off * 0.45, -0.7, 0.7) * (Math.abs(car.fv) > 3 ? 1 : 0);
      }
    }
    return { steer, gas, brake, hand };
  }

  update(dt, t) {
    const L = this.L, car = this.car;
    const cinePhys = !!this.cine?.physics;
    if (this.updateCine(dt) && !cinePhys) { this.updateCosmetics(dt, t, true); return; }
    // покрытие под колёсами
    let surf = { grip: this.envSurf.grip, drag: this.envSurf.drag, speedMul: 1 };
    let q = null;
    if (this.mountain) {
      q = L.roadQuery(this.road, car.x, car.z, this.ri); this.ri = q.i;
      if (q.d > this.road.width / 2 + 0.8) {
        const o = this.spec.offroad;
        surf = { grip: this.envSurf.grip * (0.5 + 0.45 * o), drag: this.envSurf.drag + 0.05 + 0.18 * (1 - o), speedMul: 0.45 + 0.5 * o };
      }
    }
    this.updateNav(dt);
    const inp = this.readInput(dt, surf);
    this.inp = inp;
    // подшаги: быстрая машина не «пролетает» сквозь тонкие препятствия
    const sp = Math.hypot(car.vx, car.vz), nSub = Math.max(1, Math.min(6, Math.ceil(sp * dt / 0.5)));
    for (let si = 0; si < nSub; si++) { L.carStep(car, inp, this.spec, surf, dt / nSub); this.collide(dt / nSub); }
    this.crashCool -= dt;
    this.speedKmh = Math.hypot(car.vx, car.vz) * 3.6;
    this.gear = car.gear; this.rpm = car.rpm;

    // машины-«соседи»
    if (!this.mountain) {
      const span = CITY_C.n * CITY_C.pitch + 40;
      for (const a of this.ai) {
        // логика: стоит после удара; тормозит, если впереди игрок или другая машина
        a.stun = Math.max(0, (a.stun || 0) - dt);
        const ux = a.horiz ? a.dir : 0, uz = a.horiz ? 0 : a.dir;
        const ax0 = a.horiz ? a.pos : a.line, az0 = a.horiz ? a.line : a.pos;
        let blocked = a.stun > 0;
        const obs = [[car.x, car.z]]; for (const o of this.ai) if (o !== a) obs.push([o.horiz ? o.pos : o.line, o.horiz ? o.line : o.pos]);
        for (const [ox, oz] of obs) { const fw = (ox - ax0) * ux + (oz - az0) * uz, lt = Math.abs((ox - ax0) * uz - (oz - az0) * ux); if (fw > 0 && fw < 9 && lt < 2.4) { blocked = true; break; } }
        a.cur = (a.cur ?? a.speed) + ((blocked ? 0 : a.speed) - (a.cur ?? a.speed)) * Math.min(1, dt * (blocked ? 5 : 1.2));
        a.pos += a.dir * a.cur * dt;
        if (a.pos > span - 20) a.pos = -20; if (a.pos < -20) a.pos = span - 20;
        const ax = a.horiz ? a.pos : a.line, az = a.horiz ? a.line : a.pos;
        a.m.group.position.set(ax, 0, az);
        a.m.group.rotation.y = a.horiz ? (a.dir > 0 ? Math.PI / 2 : -Math.PI / 2) : (a.dir > 0 ? 0 : Math.PI);
      }
    }
    this.updateCosmetics(dt, t, false);

    // цель
    const dst = this.dest;
    if (dst) {
      this.marker.children[1].rotation.z += dt * 0.6;
      const near = Math.hypot(car.x - dst[0], car.z - dst[1]) < (this.mountain ? 14 : this.route ? 12 : 9);
      if (near && (this.route || this.speedKmh < 28)) {
        this.callIdx += 1; this.setDestination(); this.navT = 0;
        this.sound.tone(880, 0.25, 'triangle', 0.12); this.sound.tone(1320, 0.35, 'triangle', 0.1);
        this.onArrive?.(this.callIdx, !this.dest);
      }
    }
    this.sun.position.set(car.x + 30, 55, car.z + 20); this.sun.target.position.set(car.x, 0, car.z);
    this.updateWeather(dt);
  }

  /** Визуальная часть: посадка на рельеф, крен/клевок, колёса, дым, следы, звук, камера. */
  updateCosmetics(dt, t, frozen) {
    const L = this.L, car = this.car, g = this.carMesh.group, spec = this.spec;
    const inp = frozen ? { steer: 0, gas: 0, brake: 0, hand: false } : (this.inp || { steer: 0, gas: 0, brake: 0 });
    // рельеф: высота в 4 точках колёс → тангаж и крен
    const fx = Math.sin(car.h), fz = Math.cos(car.h), lx = Math.cos(car.h), lz = -Math.sin(car.h);
    let y = 0, pitchT = 0, rollT = 0;
    if (this.mountain) {
      const hf = this.hAt(car.x + fx * 1.6, car.z + fz * 1.6), hb = this.hAt(car.x - fx * 1.6, car.z - fz * 1.6);
      const hl = this.hAt(car.x + lx * 0.9, car.z + lz * 0.9), hr = this.hAt(car.x - lx * 0.9, car.z - lz * 0.9);
      y = (hf + hb + hl + hr) / 4; pitchT = Math.atan2(hb - hf, 3.2); rollT = Math.atan2(hr - hl, 1.8);
    }
    const k = 1 - Math.exp(-dt * 12);
    this.yBody += (y - this.yBody) * k; this.pitch += (pitchT - this.pitch) * k; this.roll += (rollT - this.roll) * k;
    // динамика кузова: крен от бокового ускорения, клевок от разгона/торможения
    const dynRoll = -clamp(car.yaw * car.fv * 0.0045, -0.12, 0.12) + clamp(car.lv * 0.01, -0.08, 0.08);
    const dynPitch = clamp(car.accelLong * 0.006, -0.06, 0.06);
    this.dynRoll = (this.dynRoll || 0) + (dynRoll - (this.dynRoll || 0)) * k; this.dynPitch = (this.dynPitch || 0) + (dynPitch - (this.dynPitch || 0)) * k;
    this.hopA = (this.hopA || 0) * Math.exp(-dt * 5);
    const bump = (this.mountain ? Math.sin(t * 31 + car.x) * Math.min(0.03, this.speedKmh * 0.0006) : 0) + Math.abs(Math.sin(t * 22)) * this.hopA;
    const sb = frozen ? 0 : Math.max(0, (this.speedKmh - 55) / 150);
    const bu = this.gradePass?.uniforms?.blur; if (bu) bu.value += (Math.min(0.06, sb * 0.06) - bu.value) * Math.min(1, dt * 4);
    g.position.set(car.x, this.yBody + bump, car.z);
    g.rotation.set(0, 0, 0);
    g.rotation.order = 'YXZ'; g.rotation.y = car.h; g.rotation.x = -this.pitch + this.dynPitch; g.rotation.z = this.roll + this.dynRoll + Math.sin(t * 27) * this.hopA * 0.9;
    this.carMesh.wheels.forEach((w, i) => { if (i < 2) w.rotation.y = car.steer * 1.3; w.children[0].rotation.x += car.fv * dt * 2.4; w.children[1].rotation.x = w.children[0].rotation.x; });
    this.cockpit.wheel.rotation.z = -car.steer * 2.6;
    this.carMesh.group.userData.tail.color.setHex(inp.brake > 0 || (this.easy && false) ? 0xff3a2a : 0x8f1616);
    const Lp = this.carMesh.lights;
    if (Lp) {
      const ph = Math.floor(t * 6) % 2;
      Lp.pr.intensity = this.siren && ph ? 60 : 0; Lp.pb.intensity = this.siren && !ph ? 60 : 0;
      Lp.lr.scale.y = ph ? 1.6 : 0.5; Lp.lb.scale.y = ph ? 0.5 : 1.6;
    }
    // дым и следы при заносе/торможении
    const slideAmt = Math.min(1, car.slip / 4);
    const hardBrake = inp.brake > 0.5 && car.fv > 14;
    if (!frozen && (car.drift || hardBrake || (inp.gas > 0.9 && car.fv < 6 && car.fv > 0.5 && spec.accel > 20))) {
      this.skid.acc += dt;
      const D = this.carMesh.dim;
      if (this.skid.acc > 0.035) {
        this.skid.acc = 0;
        for (const s of [-1, 1]) {
          const wx = car.x + lx * s * D.track + fx * D.zr, wz = car.z + lz * s * D.track + fz * D.zr;
          if (this.env !== 'snow' || Math.random() < 0.5) this.addSkid(wx, this.yBody + 0.06, wz, Math.atan2(car.vx, car.vz));
          this.emitSmoke(wx, this.yBody, wz, car.vx, car.vz, 1);
        }
      }
    }
    if (!frozen && this.mountain && this.speedKmh > 25 && this.env === 'forest' && Math.random() < 0.5) {
      const D = this.carMesh.dim; this.emitSmoke(car.x + fx * D.zr, this.yBody, car.z + fz * D.zr, car.vx, car.vz, 1);
    }
    this.updateSmoke(dt); this.updateSkids(dt);

    // звук: обороты, переключения, визг шин, ветер
    if (this.engine) {
      const rpmHz = 34 + this.rpm * 96 + (inp.gas ? 10 : 0);
      if (this.lastGear && this.lastGear !== this.gear) this.shiftT = 0.16;
      this.lastGear = this.gear; this.shiftT = Math.max(0, (this.shiftT || 0) - dt);
      const f = rpmHz * (this.shiftT > 0 ? 0.78 : 1);
      this.engine.o.frequency.value = f; this.engine2.o.frequency.value = f * 0.5; this.engine.f.frequency.value = 240 + this.rpm * 700;
    }
    if (this.sirenOsc) { this.sirenOsc.o.frequency.value = 650 + 350 * (0.5 + 0.5 * Math.sin(t * 5.2)); this.sirenOsc.g.gain.value = this.siren ? 0.016 : 0; }
    if (this.squeal) { this.squeal.g.gain.value = (car.drift || hardBrake) ? Math.min(0.06, 0.02 + slideAmt * 0.04) : 0; this.squeal.f.frequency.value = 1300 + car.slip * 150; }
    if (this.wind) this.wind.g.gain.value = Math.min(0.05, this.speedKmh * 0.0006);

    this.updateCamera(dt, t, frozen);
  }

  updateCamera(dt, t, frozen) {
    if (this.cine) return; // камеру ведёт кинорежиссёр
    const car = this.car, mode = this.camNames[this.camMode], g = this.carMesh.group, D = this.carMesh.dim;
    this.cockpit.group.visible = mode === 'cockpit';
    const fx = Math.sin(car.h), fz = Math.cos(car.h);
    const drift = clamp(car.lv * 0.05, -0.5, 0.5);
    if (mode === 'chase') {
      const back = 9.5 + this.speedKmh * 0.02;
      const tx = car.x - fx * back, tz = car.z - fz * back, ty = this.yBody + 4.2 + this.speedKmh * 0.008;
      const kk = 1 - Math.exp(-dt * 5);
      this.cam.x += (tx - this.cam.x) * kk; this.cam.y += (ty - this.cam.y) * kk; this.cam.z += (tz - this.cam.z) * kk;
      this.camera.position.copy(this.cam);
      const lookH = Math.sin(car.h + drift * 0.6) * 6, lookZ = Math.cos(car.h + drift * 0.6) * 6;
      this.camera.lookAt(car.x + lookH, this.yBody + 1.4, car.z + lookZ);
      this.camera.fov = 62 + Math.min(20, this.speedKmh * 0.13);
    } else {
      // «капот» и «салон»: камера жёстко привязана к кузову (с мягким люфтом)
      const local = mode === 'hood' ? new THREE.Vector3(0, D.y + D.bodyH / 2 + 0.95, D.L / 2 - 0.9) : new THREE.Vector3(0.42, D.y + D.bodyH / 2 + 0.78, D.cabZ + D.cabL / 2 - 0.62);
      g.updateMatrixWorld(true);
      const wp = g.localToWorld(local);
      this.camera.position.copy(wp);
      const q = new THREE.Quaternion().copy(g.quaternion).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI));
      this.camera.quaternion.copy(q);
      // немного поворачиваем взгляд по рулю: чувствуется поворот
      this.camera.rotateY(-car.steer * 0.25 + drift * 0.15);
      this.camera.fov = (mode === 'hood' ? 70 : 76) + Math.min(14, this.speedKmh * 0.09);
    }
    this.camera.updateProjectionMatrix();
    if (this.shake > 0.01) { this.camera.position.x += (Math.random() - 0.5) * this.shake; this.camera.position.y += (Math.random() - 0.5) * this.shake * 0.6; this.shake *= Math.exp(-dt * 6); }
    // тряска на грунте
    if (this.mountain && this.speedKmh > 20 && mode !== 'chase') this.camera.position.y += Math.sin(t * 37) * 0.012 * Math.min(1, this.speedKmh / 60);
  }
  updateWeather(dt) {
    if (this.rain) {
      const rp = this.rain.geometry.attributes.position;
      for (let i = 0; i < this.rainN; i++) {
        const p = this.rainP[i]; p[1] -= 28 * dt; if (p[1] < 0) p[1] = 25;
        const x0 = this.camera.position.x + p[0], z0 = this.camera.position.z + p[2];
        rp.setXYZ(i * 2, x0, p[1], z0); rp.setXYZ(i * 2 + 1, x0 - 0.05, p[1] - 0.7, z0);
      }
      rp.needsUpdate = true;
    }
    if (this.snow) {
      const sp = this.snow.geometry.attributes.position, c = this.camera.position;
      for (let i = 0; i < this.snowN; i++) {
        const p = this.snowP[i]; p[1] -= p[3] * 2.4 * dt; p[0] += Math.sin(p[1] * 0.7 + i) * 0.5 * dt - this.car.vx * dt * 0.1;
        if (p[1] < c.y - 6) p[1] = c.y + 14;
        sp.setXYZ(i, c.x + p[0], p[1], c.z + p[2]);
      }
      sp.needsUpdate = true;
    }
  }
  needShadow(f) { return f % 2 === 0; }

  // ───── киносцены ─────
  /** Вступительный пролёт: высоко над трассой → вниз за машину → облёт кабины. */
  introShots(lines = []) {
    const c = this.car, f = [Math.sin(c.h), Math.cos(c.h)], l = [f[1], -f[0]];
    const P = (b, u, s) => [c.x + f[0] * b + l[0] * s, this.yBody + u, c.z + f[1] * b + l[1] * s];
    const lookCar = () => [c.x, this.yBody + 1.1, c.z];
    const lerp3 = (a, b, e) => [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e, a[2] + (b[2] - a[2]) * e];
    const orbit = (a0, a1, R, H, e) => { const a = a0 + (a1 - a0) * e; return [c.x + Math.sin(c.h + a) * R, this.yBody + H, c.z + Math.cos(c.h + a) * R]; };
    const sh = (a, e, k = 1) => [Math.sin(e * 47 + a) * 0.025 * k, Math.cos(e * 39 + a) * 0.02 * k, 0];
    return [
      { dur: 3.4, text: lines[0] || '', at: (e) => ({ pos: lerp3(P(-90, 110, 40), P(-26, 16, 8), e), look: lookCar(), fov: 54 - 8 * e }) },
      { dur: 1.7, text: '', at: (e) => { const p = P(3.2 - e * 2.6, 0.32, 1.9 - e * 0.4); const j = sh(1, e, 2); return { pos: [p[0] + j[0], p[1] + j[1], p[2]], look: P(1.4, 0.45, 0.95), fov: 66 }; } },
      { dur: 1.9, text: lines[1] || '', at: (e) => ({ pos: lerp3(P(-1.5, 0.9, 5.2), P(4.5, 1.1, 5.2), e), look: [c.x, this.yBody + 0.9, c.z], fov: 38 }) },
      { dur: 2.0, text: '', at: (e) => ({ pos: orbit(2.4, 0.7, 6.8, 1.5 + e * 0.7, e), look: lookCar(), fov: 44 }) },
      { dur: 1.3, text: lines[2] || '', at: (e) => { const j = sh(3, e, 1.5); return { pos: [P(0.4, 1.15, 0.45)[0] + j[0], this.yBody + 1.15 + j[1], P(0.4, 1.15, 0.45)[2]], look: [c.x + f[0] * 12, this.yBody + 1.0, c.z + f[1] * 12], fov: 62 + 6 * e }; } },
      { dur: 1.5, text: '', at: (e) => ({ pos: lerp3(P(-2.5, 1.0, 3.4), P(-11, 4.6, 0), e * e), look: [c.x + f[0] * 6, this.yBody + 1.2, c.z + f[1] * 6], fov: 50 + 18 * e }) },
    ];
  }
  /** Финал: облёт остановившейся машины. */
  outroShots(lines = []) {
    const c = this.car;
    const look = () => [c.x, this.yBody + 1.1, c.z];
    const orbit = (a0, a1, R, H, e) => { const a = a0 + (a1 - a0) * e; return [c.x + Math.sin(a) * R, this.yBody + H, c.z + Math.cos(a) * R]; };
    const h0 = c.h + Math.PI;
    const f = () => [Math.sin(c.h), Math.cos(c.h)];
    return [
      { dur: 2.2, text: lines[0] || '', at: (e) => { const q = f(); return { pos: [c.x + q[0] * (14 - e * 6) + q[1] * 2.5, this.yBody + 0.5 + e * 0.5, c.z + q[1] * (14 - e * 6) - q[0] * 2.5], look: look(), fov: 30 + 6 * e }; } },
      { dur: 3.0, text: lines[1] || '', at: (e) => ({ pos: orbit(h0 - 0.9, h0 + 1.0, 8 - e * 2.2, 1.0 + e * 1.4, e), look: look(), fov: 44 }) },
      { dur: 2.4, text: lines[2] || '', at: (e) => ({ pos: orbit(h0 + 1.0, h0 + 1.6, 9 + e * 12, 2.6 + e * 16, e), look: look(), fov: 50 + 8 * e }) },
    ];
  }
  dispose() { removeEventListener('keydown', this._kd); removeEventListener('keyup', this._ku); this.sound.dispose(); super.dispose(); }
}
const CITY_C = { pitch: 60, road: 18, n: 6 };
/** Текстуры фасадов города: рисуются кодом (8×8 м на плитку). */
function cityFacades() {
  const mk = (draw, o = {}) => { const [c, x] = makeCanvas(256, 256); draw(x); const t = canvasTex(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; return std(0xffffff, { map: t, ...o }); };
  const win = (x, px, py, w, h, lit) => { const g = x.createLinearGradient(0, py, 0, py + h); g.addColorStop(0, lit ? '#f3d68a' : '#4d6478'); g.addColorStop(1, lit ? '#d9a84a' : '#1c2733'); x.fillStyle = '#e8e4da'; x.fillRect(px - 3, py - 3, w + 6, h + 6); x.fillStyle = g; x.fillRect(px, py, w, h); x.fillStyle = 'rgba(255,255,255,.18)'; x.fillRect(px, py, w / 3, h); x.fillStyle = '#e8e4da'; x.fillRect(px + w / 2 - 1, py, 2, h); };
  const apt = ['#a65a43', '#b8a07e', '#8f9ca8', '#c7b8a0'].map((col, k) => mk((x) => {
    x.fillStyle = col; x.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 4000; i++) { x.fillStyle = `rgba(${k === 0 ? '60,25,15' : '0,0,0'},${Math.random() * 0.06})`; x.fillRect(Math.random() * 256, Math.random() * 256, 6 + Math.random() * 10, 3); }
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      win(x, c * 85 + 20, r * 85 + 14, 44, 52, Math.random() < 0.18);
      if (r > 0 || true) { x.fillStyle = 'rgba(40,40,44,.9)'; x.fillRect(c * 85 + 12, r * 85 + 70, 60, 5); x.fillStyle = 'rgba(40,40,44,.55)'; x.fillRect(c * 85 + 12, r * 85 + 74, 60, 8); }
    }
  }, { roughness: 0.88, metalness: 0.02 }));
  const office = mk((x) => {
    x.fillStyle = '#2f4658'; x.fillRect(0, 0, 256, 256);
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) { const g = x.createLinearGradient(c * 32, r * 32, c * 32 + 32, r * 32 + 32); g.addColorStop(0, `rgb(${70 + Math.random() * 40},${110 + Math.random() * 40},${140 + Math.random() * 40})`); g.addColorStop(1, '#1d2d3a'); x.fillStyle = g; x.fillRect(c * 32 + 1.5, r * 32 + 1.5, 29, 29); if (Math.random() < 0.1) { x.fillStyle = 'rgba(255,230,160,.55)'; x.fillRect(c * 32 + 3, r * 32 + 3, 26, 26); } }
  }, { roughness: 0.15, metalness: 0.7, envMapIntensity: 1.5 });
  const concrete = ['#bbb8b0', '#a9aaa8'].map((col) => mk((x) => {
    x.fillStyle = col; x.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 3000; i++) { x.fillStyle = `rgba(0,0,0,${Math.random() * 0.05})`; x.fillRect(Math.random() * 256, Math.random() * 256, 3, 3); }
    for (let r = 0; r < 4; r++) { x.fillStyle = '#26323d'; x.fillRect(8, r * 64 + 14, 240, 30); x.fillStyle = 'rgba(255,255,255,.14)'; x.fillRect(8, r * 64 + 14, 240, 8); for (let c = 1; c < 6; c++) { x.fillStyle = col; x.fillRect(c * 40, r * 64 + 14, 3, 30); } }
  }, { roughness: 0.9 }));
  const house = ['#e3d2b0', '#c9d6c0', '#d9b6a0'].map((col) => mk((x) => {
    x.fillStyle = col; x.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 2500; i++) { x.fillStyle = `rgba(0,0,0,${Math.random() * 0.04})`; x.fillRect(Math.random() * 256, Math.random() * 256, 2, 2); }
    for (let c = 0; c < 2; c++) { win(x, c * 128 + 36, 40, 52, 70, Math.random() < 0.3); x.fillStyle = '#5b3f2c'; x.fillRect(c * 128 + 30, 150, 64, 106); }
  }, { roughness: 0.92 }));
  const names = [['АПТЕКА', '#2e9e5b'], ['МАГАЗИН', '#c0392b'], ['КАФЕ', '#d18b17'], ['ПЕКАРНЯ', '#a0522d'], ['БАНК', '#2a7fba'], ['ОДЕЖДА', '#7d3c98']];
  const shop = names.map(([nm, col]) => {
    const [c, x] = makeCanvas(512, 154);
    x.fillStyle = '#d8d4c8'; x.fillRect(0, 0, 512, 154);
    x.fillStyle = col; x.fillRect(0, 0, 512, 46); x.fillStyle = '#fff'; x.font = 'bold 34px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(nm, 256, 25);
    for (const px of [18, 196, 356]) { const g = x.createLinearGradient(0, 56, 0, 150); g.addColorStop(0, '#6f8da3'); g.addColorStop(0.5, '#27394a'); g.addColorStop(1, '#17212b'); x.fillStyle = g; x.fillRect(px, 58, px === 196 ? 120 : 140, 92); x.fillStyle = 'rgba(255,230,170,.35)'; x.fillRect(px + 8, 100, (px === 196 ? 120 : 140) - 16, 40); }
    x.fillStyle = '#3a2d25'; x.fillRect(166, 58, 26, 96);
    const t = canvasTex(c);
    return new THREE.MeshStandardMaterial({ map: t, roughness: 0.35, metalness: 0.2, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: 0.22, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  });
  return { apt, office, concrete, house, shop };
}



// ───────────── допросная ─────────────
export class InterrogationStage extends Stage {
  constructor(container, { suspect }) {
    super(container, { bloom: 0.6 });
    this.mood = 'calm'; this.moodT = 0; this.flashT = 0; this.sound = new SoundBed();
    this.scene.background = new THREE.Color(0x0a0c0e); this.scene.fog = new THREE.Fog(0x0a0c0e, 4, 12);
    this.scene.environmentIntensity = 0.15;
    const wallTex = noiseTex(512, '#4a4e52', 34, [3, 2]);
    const wallMat = std(0xffffff, { map: wallTex, bumpMap: wallTex, bumpScale: 1.1, roughness: 0.95, metalness: 0 });
    const room = (w, h, x, y, z, ry = 0) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), wallMat); m.position.set(x, y, z); m.rotation.y = ry; m.receiveShadow = true; this.world.add(m); return m; };
    room(9, 3.4, 0, 1.7, -3.2); room(7, 3.4, -4.5, 1.7, 0, Math.PI / 2); room(7, 3.4, 4.5, 1.7, 0, -Math.PI / 2);
    const floorTex = noiseTex(512, '#2b2d30', 28, [4, 4]);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(9, 7), std(0xffffff, { map: floorTex, roughness: 0.6, metalness: 0.1 }));
    floor.rotation.x = -Math.PI / 2; floor.position.set(0, 0, 0); floor.receiveShadow = true; this.world.add(floor);
    const ceil = new THREE.Mesh(new THREE.PlaneGeometry(9, 7), std(0x1b1d20, { roughness: 1 })); ceil.rotation.x = Math.PI / 2; ceil.position.set(0, 3.4, 0); this.world.add(ceil);
    // односторонее зеркало
    const mirror = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.4, 0.06), std(0x0c1014, { metalness: 1, roughness: 0.04 }));
    mirror.position.set(-4.45, 1.9, -0.6); mirror.rotation.y = Math.PI / 2; this.world.add(mirror);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(2.8, 1.6, 0.04), std(0x25282c, { metalness: 0.7 })); frame.position.set(-4.47, 1.9, -0.6); frame.rotation.y = Math.PI / 2; this.world.add(frame);
    // стол
    const tableMat = std(0x5b6168, { metalness: 0.8, roughness: 0.4 });
    const top = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.08, 1.1), tableMat); top.position.set(0, 0.8, -0.5); top.castShadow = true; top.receiveShadow = true; this.world.add(top);
    for (const [x, z] of [[-1.1, -0.9], [1.1, -0.9], [-1.1, -0.1], [1.1, -0.1]]) { const l = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.8, 0.07), tableMat); l.position.set(x, 0.4, z); l.castShadow = true; this.world.add(l); }
    // папка и лампа на столе, наручники
    const folder = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.03, 0.36), std(0xc7b377, { roughness: 0.8 })); folder.position.set(0.5, 0.86, -0.25); folder.rotation.y = 0.2; this.world.add(folder);
    const cuffs = new THREE.Mesh(new THREE.TorusGeometry(0.07, 0.012, 6, 16), std(0xc4c8cc, { metalness: 1, roughness: 0.25 })); cuffs.rotation.x = Math.PI / 2; cuffs.position.set(-0.4, 0.86, -0.3); this.world.add(cuffs);
    // подозреваемый
    const sus = makeCop('plain', '', { uniformColor: suspect?.shirt ?? 0xd9791c, skin: suspect?.skin, hair: suspect?.hair, hairStyle: suspect?.hairStyle, beard: suspect?.beard, glasses: suspect?.glasses, hat: 'hat_none' });
    sus.group.position.set(0, 0.72, -1.6); sus.group.rotation.y = 0; sus.group.scale.setScalar(1.15);
    this.world.add(sus.group);
    sus.group.traverse((o) => { if (o.isSprite) o.visible = false; });
    this.sus = sus;
    // подвесная лампа
    this.lamp = new THREE.Group(); this.lamp.position.set(0, 3.4, -0.5);
    const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.9, 5), std(0x000000)); cord.position.y = -0.45; this.lamp.add(cord);
    const shade = new THREE.Mesh(new THREE.ConeGeometry(0.35, 0.26, 20, 1, true), std(0x1d2024, { metalness: 0.8, roughness: 0.4, side: THREE.DoubleSide })); shade.position.y = -0.95; this.lamp.add(shade);
    this.bulb = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 10), new THREE.MeshBasicMaterial({ color: 0xfff1cf, toneMapped: false })); this.bulb.position.y = -1.0; this.lamp.add(this.bulb);
    this.spot = new THREE.SpotLight(0xffe9c2, 120, 9, 0.8, 0.6, 2); this.spot.position.set(0, -1.0, 0); this.spot.target.position.set(0, -2.6, -0.1); this.spot.castShadow = true;
    this.spot.shadow.mapSize.set(1024, 1024); this.spot.shadow.bias = -0.0005; this.lamp.add(this.spot, this.spot.target);
    this.shadowLights.push(this.spot);
    this.world.add(this.lamp);
    const cold = new THREE.PointLight(0x6d8fb0, 6, 9, 2); cold.position.set(-3, 1.9, 0.5); this.world.add(cold);
    // камера: следователь сидит напротив
    this.camera.position.set(0, 1.7, 2.1); this.camera.fov = 48; this.camera.updateProjectionMatrix();
    this.camBase = new THREE.Vector3(0, 1.7, 2.1);
    this.hum = this.sound.osc('sine', 60, 0.012, 200);
    interrogationDetails(this);
  }
  setMood(m) { this.mood = m; this.moodT = 0; if (m === 'nervous') this.sound.tone(110, 0.3, 'sine', 0.05); if (m === 'broken') { this.flashT = 1; this.sound.tone(70, 0.6, 'sawtooth', 0.08); } }
  flash() { this.flashT = 0.8; this.sound.tone(200, 0.12, 'square', 0.06); }
  needShadow(f) { return f % 4 === 0 || f < 4; }
  introShots(lines = []) {
    const lerp3 = (a, b, e) => [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e, a[2] + (b[2] - a[2]) * e];
    return [
      { dur: 3.4, text: lines[0] || '', at: (e) => ({ pos: lerp3([3.6, 2.9, 2.8], [1.4, 1.9, 2.4], e), look: lerp3([0, 1.0, -1.2], [0, 1.45, -1.6], e), fov: 52 }) },
      { dur: 2.2, text: lines[1] || '', at: (e) => ({ pos: lerp3([1.4, 1.9, 2.4], this.camBase.toArray(), e), look: [0, 1.5, -1.5], fov: 52 - 4 * e }) },
    ];
  }
  update(dt, t) {
    if (this.updateCine(dt)) { this.updateFx(dt); return; }
    this.moodT += dt;
    const sw = Math.sin(t * 0.9) * 0.08;
    this.lamp.rotation.z = sw * 0.12 + (this.flashT > 0 ? Math.sin(t * 40) * 0.05 * this.flashT : 0);
    this.lamp.rotation.x = Math.cos(t * 0.7) * 0.02;
    const flick = this.flashT > 0 ? (Math.sin(t * 60) > 0 ? 1 : 0.15) : 1;
    this.spot.intensity = 120 * flick; this.bulb.material.color.setHex(flick > 0.5 ? 0xfff1cf : 0x3a342a);
    this.flashT = Math.max(0, this.flashT - dt);
    if (this.recLed) this.recLed.visible = Math.sin(t * 3) > -0.2;
    if (this.recLed2) this.recLed2.visible = Math.sin(t * 2.2) > -0.3;
    if (this.dust) { const a = this.dust.arr; for (let i = 0; i < this.dust.v.length; i++) { a[i * 3 + 1] -= this.dust.v[i] * dt; a[i * 3] += Math.sin(t * 0.6 + i) * 0.003; if (a[i * 3 + 1] < 0.9) a[i * 3 + 1] = 3.2; } this.dust.pts.geometry.attributes.position.needsUpdate = true; }
    const s = this.sus;
    let ty = 0, tx = 0, shake = 0;
    if (this.mood === 'calm') { ty = Math.sin(t * 0.5) * 0.12; tx = 0; }
    else if (this.mood === 'nervous') { ty = Math.sin(t * 1.7) * 0.5; tx = 0.1; shake = 0.012; }
    else if (this.mood === 'broken') { ty = 0; tx = -0.5; shake = 0.006; }
    s.ty += (ty - s.ty) * Math.min(1, dt * 3); s.tx += (tx - s.tx) * Math.min(1, dt * 3);
    s.head.rotation.y = s.ty; s.head.rotation.x = -s.tx;
    s.head.position.y = 0.86 + (shake ? Math.sin(t * 30) * shake : 0) + (this.mood === 'broken' ? -0.04 : 0);
    s.mouth.scale.y = this.mood === 'calm' ? 1 : 1 + Math.abs(Math.sin(t * 9)) * 1.5;
    for (const a of s.arms) a.rotation.x += (-1.1 - a.rotation.x) * Math.min(1, dt * 2);
    this.push = (this.push || 0) + (((this.mood === 'nervous') ? 0.22 : this.mood === 'broken' ? 0.35 : 0) - (this.push || 0)) * Math.min(1, dt * 1.2);
    this.camera.position.set(this.camBase.x + Math.sin(t * 0.4) * 0.03, this.camBase.y + Math.sin(t * 0.8) * 0.012 - this.push * 0.12, this.camBase.z - this.push);
    this.camera.lookAt(0, 1.55, -1.5);
    this.updateFx(dt);
  }
  dispose() { this.sound.dispose(); super.dispose(); }
}

// ───────────── гардероб (предпросмотр полицейского) ─────────────
export class WardrobeStage extends Stage {
  constructor(container, { cos, nick = 'Вы' }) {
    super(container, { bloom: 0.35 });
    this.nick = nick; this.spin = 0.5; this.drag = null; this.copObj = null;
    this.scene.background = new THREE.Color(0x0b0e12); this.scene.fog = new THREE.Fog(0x0b0e12, 6, 14);
    const pl = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.2, 0.12, 40), std(0x2a2e33, { metalness: 0.8, roughness: 0.35 }));
    pl.position.y = -0.1; pl.receiveShadow = true; this.world.add(pl);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.1, 0.02, 8, 48), new THREE.MeshBasicMaterial({ color: 0xffb020, toneMapped: false })); ring.rotation.x = Math.PI / 2; ring.position.y = -0.03; this.world.add(ring);
    const key = new THREE.SpotLight(0xfff0d8, 160, 12, 0.6, 0.5, 2); key.position.set(2.5, 4, 3.5); key.target.position.set(0, 1.5, 0); key.castShadow = true; key.shadow.mapSize.set(1024, 1024);
    this.world.add(key, key.target); this.shadowLights.push(key);
    const rim = new THREE.PointLight(0x5f8fff, 30, 10, 2); rim.position.set(-2.5, 2, -2.5); this.world.add(rim);
    this.pivot = new THREE.Group(); this.world.add(this.pivot);
    this.setCos(cos);
    this.camera.position.set(0, 2.0, 5.6); this.camera.lookAt(0, 1.55, 0); this.camera.fov = 40; this.camera.updateProjectionMatrix();
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', (e) => { this.drag = e.clientX; el.setPointerCapture?.(e.pointerId); });
    el.addEventListener('pointermove', (e) => { if (this.drag !== null) { this.spin += (e.clientX - this.drag) * 0.01; this.drag = e.clientX; } });
    el.addEventListener('pointerup', () => { this.drag = null; });
  }
  setCos(cos) {
    if (this.copObj) { this.pivot.remove(this.copObj.group); this.copObj.group.traverse((o) => { o.geometry?.dispose?.(); }); }
    this.copObj = makeCop('plain', this.nick, cos);
    this.copObj.group.position.y = 0.87;
    this.copObj.group.scale.setScalar(1.45);
    this.copObj.group.traverse((o) => { if (o.isSprite) o.visible = false; });
    this.pivot.add(this.copObj.group);
    this.shadowDirty = 4;
  }
  needShadow(f) { return f % 3 === 0; }
  update(dt, t) {
    if (this.drag === null) this.spin += dt * 0.35;
    this.pivot.rotation.y = this.spin;
    this.copObj.head.rotation.y = Math.sin(t * 0.6) * 0.15;
    this.updateFx(dt);
  }
}

// ═════════════════════════ УЛУЧШЕНИЯ ГРАФИКИ ═════════════════════════
/** Небесный купол с градиентом и облаками; двигается вместе с камерой (см. цикл Stage). */
function addSky(stage, { top = '#56687c', mid = '#8e9ba6', bottom = '#8e969d', radius = 90, clouds = 14, cloud = 'rgba(235,240,245,0.35)' } = {}) {
  const [c, x] = makeCanvas(1024, 256);
  const g = x.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, top); g.addColorStop(0.5, mid); g.addColorStop(0.5 + 0.0001, mid); g.addColorStop(1, bottom);
  x.fillStyle = g; x.fillRect(0, 0, 1024, 256);
  for (let i = 0; i < clouds; i++) {
    const cx = Math.random() * 1024, cy = 30 + Math.random() * 90, w = 80 + Math.random() * 140;
    for (let k = 0; k < 7; k++) {
      const gx = cx + (Math.random() - 0.5) * w, gy = cy + (Math.random() - 0.5) * 18, rr = 24 + Math.random() * 40;
      const rg = x.createRadialGradient(gx, gy, 2, gx, gy, rr);
      rg.addColorStop(0, cloud); rg.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = rg; x.fillRect(gx - rr, gy - rr, rr * 2, rr * 2);
    }
  }
  const tex = canvasTex(c); tex.wrapS = THREE.RepeatWrapping;
  const dome = new THREE.Mesh(new THREE.SphereGeometry(radius, 32, 16), new THREE.MeshBasicMaterial({ map: tex, side: THREE.BackSide, fog: false, depthWrite: false, toneMapped: false }));
  dome.renderOrder = -10; dome.frustumCulled = false;
  stage.scene.add(dome);
  stage.sky = dome;
  return dome;
}

/** Холодная светодиодная лента/панели и лампы дневного света. */
function ceilingPanels(stage, y, xs, zs, color = 0xeaf4ff, size = [1.9, 0.5]) {
  const mat = new THREE.MeshBasicMaterial({ color, toneMapped: false });
  const frame = std(0x1a1d20, { roughness: 0.6 });
  for (const x of xs) for (const z of zs) {
    const p = new THREE.Mesh(new THREE.BoxGeometry(size[0], 0.06, size[1]), mat); p.position.set(x, y - 0.02, z);
    const f = new THREE.Mesh(new THREE.BoxGeometry(size[0] + 0.12, 0.05, size[1] + 0.12), frame); f.position.set(x, y + 0.02, z);
    stage.world.add(f, p);
  }
}

/** Доска улик с фото, красными нитями, стикерами и пометками (рисуется канвасом). */
function evidenceBoardTexture() {
  const [c, x] = makeCanvas(1024, 512);
  x.fillStyle = '#9b7a52'; x.fillRect(0, 0, 1024, 512);
  const img = x.getImageData(0, 0, 1024, 512);
  for (let i = 0; i < img.data.length; i += 4) { const n = (Math.random() - 0.5) * 38; img.data[i] += n; img.data[i + 1] += n * 0.8; img.data[i + 2] += n * 0.5; }
  x.putImageData(img, 0, 0);
  const pts = [];
  const cols = ['#4b5563', '#6b7280', '#3f4a58', '#71675a'];
  for (let i = 0; i < 9; i++) {
    const px = 60 + (i % 5) * 190 + (Math.random() - 0.5) * 30, py = 50 + Math.floor(i / 5) * 210 + (Math.random() - 0.5) * 40, rot = (Math.random() - 0.5) * 0.3;
    x.save(); x.translate(px + 70, py + 80); x.rotate(rot);
    x.fillStyle = 'rgba(0,0,0,0.3)'; x.fillRect(-66, -76, 140, 160);
    x.fillStyle = '#efeadb'; x.fillRect(-70, -80, 140, 160);
    x.fillStyle = cols[i % cols.length]; x.fillRect(-60, -70, 120, 110);
    x.fillStyle = 'rgba(0,0,0,0.5)'; x.beginPath(); x.arc(0, -22, 22, 0, 7); x.fill(); x.fillRect(-32, 0, 64, 40);
    x.fillStyle = '#222'; x.font = '14px "Courier New", monospace'; x.fillText(`№${100 + i * 7}`, -52, 66);
    x.fillStyle = '#c1121f'; x.beginPath(); x.arc(0, -76, 6, 0, 7); x.fill();
    x.restore(); pts.push([px + 70, py + 4]);
  }
  x.strokeStyle = 'rgba(190,20,30,0.9)'; x.lineWidth = 3;
  const order = [0, 2, 4, 1, 3, 6, 8, 5, 7, 0];
  x.beginPath(); order.forEach((k, i) => { const [a, b] = pts[k]; i ? x.lineTo(a, b) : x.moveTo(a, b); }); x.stroke();
  for (let i = 0; i < 5; i++) {
    x.save(); x.translate(80 + Math.random() * 860, 30 + Math.random() * 440); x.rotate((Math.random() - 0.5) * 0.4);
    x.fillStyle = ['#f4e04d', '#7fd6c2', '#f5a3b7'][i % 3]; x.fillRect(0, 0, 64, 56);
    x.fillStyle = '#222'; x.font = '12px sans-serif'; x.fillText('ПРОВЕРИТЬ', 5, 22); x.fillText('ПРОВОДА!', 5, 40); x.restore();
  }
  return canvasTex(c);
}

function wallTexture(w, h, lower = '#2d4a47', upper = '#a7b0a8') {
  const [c, x] = makeCanvas(w, h);
  x.fillStyle = upper; x.fillRect(0, 0, w, h);
  x.fillStyle = lower; x.fillRect(0, h * 0.58, w, h * 0.42);
  const img = x.getImageData(0, 0, w, h);
  for (let i = 0; i < img.data.length; i += 4) { const n = (Math.random() - 0.5) * 16; img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n; }
  x.putImageData(img, 0, 0);
  x.fillStyle = '#d9d6c8'; x.fillRect(0, h * 0.58 - 5, w, 8); // планка-раздел
  x.fillStyle = 'rgba(0,0,0,0.25)'; x.fillRect(0, h * 0.58 + 3, w, 3);
  for (let i = 0; i < 24; i++) { x.fillStyle = `rgba(0,0,0,${Math.random() * 0.05})`; x.fillRect(Math.random() * w, 0, 2 + Math.random() * 14, h); }
  const t = canvasTex(c); t.wrapS = THREE.RepeatWrapping; return t;
}

/** Полноценный полицейский штаб вокруг стола: стены, потолок, окно, доска улик, шкафы, дверь, мигалка. */
function addPoliceRoom(stage) {
  const { world, scene } = stage;
  scene.background = new THREE.Color(0x0e1216);
  scene.fog = new THREE.Fog(0x10151a, 16, 44);
  stage.scene.environmentIntensity = 0.55;
  const box = (w, h, d, m, x, y, z, cast = true) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); o.castShadow = cast; o.receiveShadow = true; world.add(o); return o; };

  const FLOOR = -3.0, CEIL = 4.3, X = 10, ZB = -3.55, ZF = 9;
  const H = CEIL - FLOOR;
  // пол: плитка
  const [fc, fx] = makeCanvas(256, 256);
  fx.fillStyle = '#23272b'; fx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { fx.fillStyle = (i + j) % 2 ? '#2b3035' : '#252a2e'; fx.fillRect(i * 64 + 2, j * 64 + 2, 60, 60); }
  const ft = canvasTex(fc); ft.wrapS = ft.wrapT = THREE.RepeatWrapping; ft.repeat.set(10, 7);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(X * 2, ZF - ZB), std(0xffffff, { map: ft, roughness: 0.38, metalness: 0.35 }));
  floor.rotation.x = -Math.PI / 2; floor.position.set(0, FLOOR + 0.012, (ZF + ZB) / 2); floor.receiveShadow = true; world.add(floor);
  // ковёр под столом
  const rug = new THREE.Mesh(new THREE.PlaneGeometry(11, 7), std(0x3a1f22, { roughness: 1, metalness: 0 }));
  rug.rotation.x = -Math.PI / 2; rug.position.set(0, FLOOR + 0.02, 0.6); rug.receiveShadow = true; world.add(rug);
  // стены
  const wt = wallTexture(512, 256); wt.repeat.set(4, 1);
  const wallM = std(0xffffff, { map: wt, roughness: 0.92, metalness: 0 });
  const mkWall = (w, x, z, ry) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, H), wallM); m.position.set(x, FLOOR + H / 2, z); m.rotation.y = ry; m.receiveShadow = true; world.add(m); return m; };
  mkWall(X * 2, 0, ZB + 0.03, 0);               // задняя (за спинами полицейских)
  mkWall(ZF - ZB, -X, (ZF + ZB) / 2, Math.PI / 2);  // левая
  mkWall(ZF - ZB, X, (ZF + ZB) / 2, -Math.PI / 2);  // правая
  mkWall(X * 2, 0, ZF, Math.PI);                // передняя
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(X * 2, ZF - ZB), std(0x30353a, { roughness: 1, metalness: 0 }));
  ceil.rotation.x = Math.PI / 2; ceil.position.set(0, CEIL, (ZF + ZB) / 2); world.add(ceil);
  ceilingPanels(stage, CEIL - 0.03, [-5, 0, 5], [-1, 3.5, 7]);
  // мягкий общий свет (без теней) + холодный верх
  const top1 = new THREE.PointLight(0xcfe2ff, 45, 22, 1.6); top1.position.set(0, 3.2, 1.2);
  const top2 = new THREE.PointLight(0xcfe2ff, 28, 18, 1.6); top2.position.set(0, 3.2, 6.5);
  world.add(top1, top2, new THREE.HemisphereLight(0x9fb4c8, 0x2a2420, 0.45));

  // доска улик над головами полицейских
  const board = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 3.2), std(0xffffff, { map: evidenceBoardTexture(), roughness: 0.95, metalness: 0 }));
  board.position.set(0, 1.25, ZB + 0.06); world.add(board);
  const bf = box(6.6, 3.4, 0.08, std(0x4b3524, { roughness: 0.7 }), 0, 1.25, ZB + 0.03, false);
  // часы
  const [cc, cx] = makeCanvas(128, 128);
  cx.fillStyle = '#f2efe6'; cx.beginPath(); cx.arc(64, 64, 62, 0, 7); cx.fill(); cx.strokeStyle = '#111'; cx.lineWidth = 5; cx.stroke();
  cx.lineWidth = 3; for (let i = 0; i < 12; i++) { const a = i * Math.PI / 6; cx.beginPath(); cx.moveTo(64 + Math.sin(a) * 50, 64 - Math.cos(a) * 50); cx.lineTo(64 + Math.sin(a) * 58, 64 - Math.cos(a) * 58); cx.stroke(); }
  const clock = new THREE.Mesh(new THREE.CircleGeometry(0.55, 32), new THREE.MeshStandardMaterial({ map: canvasTex(cc), roughness: 0.5 }));
  clock.position.set(4.6, 2.5, ZB + 0.06); world.add(clock);
  stage.clockHand = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.42, 0.01), new THREE.MeshBasicMaterial({ color: 0xb00000 }));
  stage.clockHand.geometry.translate(0, 0.21, 0); stage.clockHand.position.set(4.6, 2.5, ZB + 0.08); world.add(stage.clockHand);

  // окно с жалюзи в левой стене + «свет с улицы»
  const [wc, wx] = makeCanvas(256, 256);
  const wg = wx.createLinearGradient(0, 0, 0, 256); wg.addColorStop(0, '#1d2f4f'); wg.addColorStop(1, '#5c6f8a');
  wx.fillStyle = wg; wx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 18; i++) { wx.fillStyle = 'rgba(255,230,160,0.8)'; wx.fillRect(Math.random() * 240, 150 + Math.random() * 90, 6, 8); }
  wx.fillStyle = '#c9ccc4'; for (let y = 0; y < 256; y += 20) { wx.fillRect(0, y, 256, 13); wx.fillStyle = '#9da09a'; wx.fillRect(0, y + 13, 256, 3); wx.fillStyle = '#c9ccc4'; }
  const win = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 3.2), new THREE.MeshBasicMaterial({ map: canvasTex(wc), toneMapped: false }));
  win.position.set(-X + 0.05, 1.3, 2.4); win.rotation.y = Math.PI / 2; world.add(win);
  box(0.1, 3.4, 0.14, std(0x24282c), -X + 0.07, 1.3, 0.25, false); box(0.1, 3.4, 0.14, std(0x24282c), -X + 0.07, 1.3, 4.55, false);
  box(0.1, 0.14, 4.4, std(0x24282c), -X + 0.07, 2.95, 2.4, false); box(0.1, 0.14, 4.4, std(0x24282c), -X + 0.07, -0.35, 2.4, false);
  const wl = new THREE.PointLight(0x7da2ff, 22, 14, 1.8); wl.position.set(-X + 1.4, 1.3, 2.4); world.add(wl);

  // дверь с матовым стеклом (передняя стена, за спиной сапёра)
  box(2.4, 5.3, 0.12, std(0x3a2a1f, { roughness: 0.6 }), 4, FLOOR + 2.65, ZF - 0.07, false);
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 2.2), new THREE.MeshBasicMaterial({ color: 0xb8d2e6, toneMapped: false }));
  glass.position.set(4, 1.1, ZF - 0.14); glass.rotation.y = Math.PI; world.add(glass);
  box(0.1, 0.4, 0.1, std(0xc7ccd1, { metalness: 1, roughness: 0.2 }), 3.1, -0.3, ZF - 0.18, false);

  // картотека и шкафы вдоль правой стены
  for (let i = 0; i < 4; i++) {
    const z = -1.6 + i * 1.5, gm = std(0x6f7b86, { metalness: 0.7, roughness: 0.45 });
    box(1.1, 3.4, 1.3, gm, X - 0.7, FLOOR + 1.7, z, true);
    for (let d = 0; d < 4; d++) { box(0.02, 0.62, 1.05, std(0x4d5760, { metalness: 0.7 }), X - 1.26, FLOOR + 0.6 + d * 0.8, z, false); box(0.04, 0.06, 0.4, std(0xd1d5d9, { metalness: 1, roughness: 0.2 }), X - 1.29, FLOOR + 0.7 + d * 0.8, z, false); }
  }
  // полки с папками на левой стене
  for (let r = 0; r < 3; r++) {
    box(0.45, 0.07, 4.2, std(0x4b3524), -X + 0.3, -0.6 + r * 1.05, -0.2, true);
    for (let k = 0; k < 14; k++) box(0.34, 0.5 + Math.random() * 0.2, 0.1, std([0x6b7a8f, 0x8f6b6b, 0x6b8f7a, 0xb09a5c][k % 4], { roughness: 0.8 }), -X + 0.32, -0.3 + r * 1.05, -2.2 + k * 0.3, false);
  }
  // розыск на стенах
  for (let i = 0; i < 3; i++) {
    const [pc, px] = makeCanvas(128, 176);
    px.fillStyle = '#d8cfae'; px.fillRect(0, 0, 128, 176); px.fillStyle = '#7b1111'; px.font = 'bold 26px sans-serif'; px.textAlign = 'center'; px.fillText('РОЗЫСК', 64, 34);
    px.fillStyle = '#555'; px.fillRect(24, 48, 80, 80); px.fillStyle = '#222'; px.beginPath(); px.arc(64, 78, 18, 0, 7); px.fill(); px.fillRect(40, 96, 48, 32);
    px.fillStyle = '#111'; px.font = '14px sans-serif'; px.fillText('ДАЛЬТОНИК-' + (i + 3), 64, 152);
    const poster = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 1.25), new THREE.MeshStandardMaterial({ map: canvasTex(pc), roughness: 0.9 }));
    poster.position.set(X - 0.04, 1.2, 4.8 + i * 1.3 - 4 * 0); poster.rotation.y = -Math.PI / 2; world.add(poster);
  }
  // кулер и растение
  box(0.6, 1.4, 0.6, std(0xdfe6ea, { roughness: 0.4 }), -7.5, FLOOR + 0.7, 6.8, true);
  const jug = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.7, 20), new THREE.MeshStandardMaterial({ color: 0x8cc8ff, transparent: true, opacity: 0.55, roughness: 0.1 }));
  jug.position.set(-7.5, FLOOR + 1.75, 6.8); world.add(jug);
  const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.22, 0.5, 14), std(0x6a4a34)); pot.position.set(8, FLOOR + 0.25, 7.6); world.add(pot);
  for (let i = 0; i < 9; i++) { const l = new THREE.Mesh(new THREE.ConeGeometry(0.1, 1.1, 5), std(0x2f6a3a, { roughness: 0.8 })); l.position.set(8 + Math.cos(i) * 0.2, FLOOR + 0.9, 7.6 + Math.sin(i) * 0.2); l.rotation.set(Math.sin(i) * 0.5, 0, Math.cos(i) * 0.5); world.add(l); }
  // кружка и стопка бумаг на столе (по краям)
  const mug = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.1, 0.2, 14), std(0xe8e8e8, { roughness: 0.4 })); mug.position.set(-3.1, -1.21, 1.9); mug.castShadow = true; world.add(mug);
  box(0.7, 0.12, 0.5, std(0xe6dfc6, { roughness: 0.9 }), -3.4, -1.25, 0.8, true);

  // мигалка на шкафу: красный/синий
  stage.beacon = { r: new THREE.PointLight(0xff2a2a, 0, 14, 2), b: new THREE.PointLight(0x2a5aff, 0, 14, 2) };
  stage.beacon.r.position.set(X - 1.2, 0.8, 3.0); stage.beacon.b.position.set(X - 1.2, 0.8, 3.0);
  world.add(stage.beacon.r, stage.beacon.b);
  const lampBase = box(0.35, 0.12, 0.35, std(0x222), X - 0.7, FLOOR + 3.46, 3.0, false);
  stage.beaconMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.24, 16), new THREE.MeshBasicMaterial({ color: 0xff2a2a, toneMapped: false }));
  stage.beaconMesh.position.set(X - 0.7, FLOOR + 3.64, 3.0); world.add(stage.beaconMesh);
}

/** Трубы, кабели, мониторы и лампы в бункере сапёра (комнаты на двоих). */
function bunkerDetails(stage) {
  const { world } = stage;
  const pipeM = std(0x4a5560, { metalness: 0.85, roughness: 0.4 });
  for (const [y, r] of [[4.6, 0.16], [4.05, 0.1]]) {
    const p = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 28, 16), pipeM); p.rotation.z = Math.PI / 2; p.position.set(0, y, -3.2); p.castShadow = true; world.add(p);
    for (let x = -12; x <= 12; x += 4) { const b = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.35, r * 1.35, 0.14, 16), std(0x2a3036, { metalness: 0.8 })); b.rotation.z = Math.PI / 2; b.position.set(x, y, -3.2); world.add(b); }
  }
  const cab = std(0x0d0f11, { roughness: 0.7, metalness: 0.1 });
  for (let i = 0; i < 4; i++) {
    const pts = []; for (let k = 0; k <= 8; k++) pts.push(new THREE.Vector3(-9 + k * 2.2, 3.4 - Math.sin(k * 0.8 + i) * 0.35 - i * 0.12, -3.3));
    world.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 40, 0.035, 6), cab));
  }
  // стойка мониторов слева
  const [mc, mx] = makeCanvas(256, 160);
  mx.fillStyle = '#031208'; mx.fillRect(0, 0, 256, 160); mx.strokeStyle = '#2cff7a'; mx.lineWidth = 2; mx.globalAlpha = 0.8;
  mx.beginPath(); for (let i = 0; i < 256; i += 4) { const y = 80 + Math.sin(i * 0.09) * 26 * Math.sin(i * 0.013) + (Math.random() - 0.5) * 8; i ? mx.lineTo(i, y) : mx.moveTo(i, y); } mx.stroke();
  mx.globalAlpha = 0.25; for (let y = 0; y < 160; y += 16) { mx.beginPath(); mx.moveTo(0, y); mx.lineTo(256, y); mx.stroke(); }
  const mTex = canvasTex(mc);
  for (const [x, y] of [[-6.4, 0.9], [-5.1, 0.9], [-5.75, 2.0]]) {
    const frame = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.8, 0.12), std(0x1c2024, { metalness: 0.6 })); frame.position.set(x, y, -3.3); world.add(frame);
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.64), new THREE.MeshBasicMaterial({ map: mTex, toneMapped: false })); scr.position.set(x, y, -3.23); world.add(scr);
  }
  const g = new THREE.PointLight(0x2cff7a, 9, 7, 2); g.position.set(-5.75, 1.3, -2.6); world.add(g);
  // аварийная лампа
  stage.alarm = new THREE.Mesh(new THREE.SphereGeometry(0.17, 14, 10), new THREE.MeshBasicMaterial({ color: 0xff2a1a, toneMapped: false }));
  stage.alarm.position.set(7, 2.2, -3.3); world.add(stage.alarm);
  const cage = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.4, 10, 1, true), new THREE.MeshStandardMaterial({ color: 0x222, wireframe: true })); cage.position.copy(stage.alarm.position); world.add(cage);
  stage.alarmL = new THREE.PointLight(0xff2a1a, 0, 9, 2); stage.alarmL.position.set(7, 2.2, -2.7); world.add(stage.alarmL);
}

/** Дополнительные детали допросной: плитка, дверь, часы, камера, таблица роста, световой конус. */
function interrogationDetails(stage) {
  const { world } = stage;
  const [hc, hx] = makeCanvas(256, 512);
  hx.fillStyle = '#d7d9d2'; hx.fillRect(0, 0, 256, 512);
  hx.fillStyle = '#111'; hx.font = '16px sans-serif';
  for (let i = 0; i <= 12; i++) { const y = 480 - i * 36; hx.fillRect(0, y, i % 2 ? 40 : 70, 3); if (i % 2 === 0) hx.fillText(`${150 + i * 5}`, 80, y + 5); }
  hx.fillStyle = 'rgba(180,0,0,0.5)'; hx.fillRect(0, 0, 256, 6);
  const chart = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 3.0), new THREE.MeshStandardMaterial({ map: canvasTex(hc), roughness: 0.9 }));
  chart.position.set(0, 1.55, -3.17); world.add(chart);
  // плитка на полу поверх бетона
  const [fc, fx] = makeCanvas(128, 128); fx.fillStyle = '#383c40'; fx.fillRect(0, 0, 128, 128);
  fx.strokeStyle = '#1c1f22'; fx.lineWidth = 3; fx.strokeRect(0, 0, 128, 128);
  const ft = canvasTex(fc); ft.wrapS = ft.wrapT = THREE.RepeatWrapping; ft.repeat.set(9, 7);
  const tiles = new THREE.Mesh(new THREE.PlaneGeometry(9, 7), std(0xffffff, { map: ft, roughness: 0.3, metalness: 0.25 }));
  tiles.rotation.x = -Math.PI / 2; tiles.position.y = 0.006; tiles.receiveShadow = true; world.add(tiles);
  // дверь (правая стена)
  const door = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.5, 1.1), std(0x30363b, { metalness: 0.7, roughness: 0.5 })); door.position.set(4.46, 1.25, 1.6); world.add(door);
  const bar = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.06, 0.5), std(0xcfd3d7, { metalness: 1, roughness: 0.2 })); bar.position.set(4.4, 1.1, 1.2); world.add(bar);
  // камера наблюдения с мигающим светодиодом
  const cam = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, 0.45), std(0x15181b, { metalness: 0.5 })); cam.position.set(3.9, 3.1, -2.6); cam.rotation.y = 0.7; cam.rotation.x = 0.35; world.add(cam);
  stage.recLed = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 8), new THREE.MeshBasicMaterial({ color: 0xff2020, toneMapped: false }));
  stage.recLed.position.set(3.78, 3.04, -2.4); world.add(stage.recLed);
  // часы
  const [cc, cx] = makeCanvas(128, 128);
  cx.fillStyle = '#e8e5db'; cx.beginPath(); cx.arc(64, 64, 62, 0, 7); cx.fill(); cx.strokeStyle = '#111'; cx.lineWidth = 6; cx.stroke();
  cx.lineWidth = 4; cx.beginPath(); cx.moveTo(64, 64); cx.lineTo(64, 24); cx.moveTo(64, 64); cx.lineTo(92, 74); cx.stroke();
  const clock = new THREE.Mesh(new THREE.CircleGeometry(0.28, 28), new THREE.MeshStandardMaterial({ map: canvasTex(cc), roughness: 0.5 })); clock.position.set(-2.6, 2.7, -3.16); world.add(clock);
  // видимый конус света лампы
  const cone = new THREE.Mesh(new THREE.ConeGeometry(1.7, 2.6, 28, 1, true), new THREE.MeshBasicMaterial({ color: 0xffe3b0, transparent: true, opacity: 0.07, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
  cone.position.y = -2.3; cone.rotation.x = Math.PI; stage.lamp.add(cone);
  // пылинки в луче лампы
  const nD = 140, dp = new Float32Array(nD * 3), dv = [];
  for (let i = 0; i < nD; i++) { const a = Math.random() * 6.283, r = Math.sqrt(Math.random()) * 1.2; dp[i * 3] = Math.cos(a) * r; dp[i * 3 + 1] = 0.9 + Math.random() * 2.4; dp[i * 3 + 2] = -0.5 + Math.sin(a) * r; dv.push(0.02 + Math.random() * 0.05); }
  const dg = new THREE.BufferGeometry(); dg.setAttribute('position', new THREE.BufferAttribute(dp, 3));
  const dust = new THREE.Points(dg, new THREE.PointsMaterial({ color: 0xfff1d0, size: 0.014, transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false }));
  world.add(dust); stage.dust = { pts: dust, v: dv, arr: dp };
  // диктофон со светодиодом, стакан воды, пепельница
  const rec = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.035, 0.09), std(0x1a1c1f, { metalness: 0.5, roughness: 0.5 })); rec.position.set(-0.7, 0.865, -0.35); rec.rotation.y = 0.4; rec.castShadow = true; world.add(rec);
  stage.recLed2 = new THREE.Mesh(new THREE.SphereGeometry(0.008, 6, 6), new THREE.MeshBasicMaterial({ color: 0xff2020, toneMapped: false })); stage.recLed2.position.set(-0.66, 0.89, -0.36); world.add(stage.recLed2);
  const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.034, 0.1, 14), new THREE.MeshPhysicalMaterial({ color: 0xcfe6ee, transparent: true, opacity: 0.35, roughness: 0.05, metalness: 0, transmission: 0.6 })); glass.position.set(0.95, 0.89, -0.4); glass.castShadow = true; world.add(glass);
  const ash = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.06, 0.025, 14), std(0x2d3135, { metalness: 0.6, roughness: 0.4 })); ash.position.set(-1.0, 0.855, -0.7); ash.castShadow = true; world.add(ash);
  // холодные полосы света от жалюзи на левой стене
  for (let i = 0; i < 6; i++) { const st = new THREE.Mesh(new THREE.PlaneGeometry(0.09, 2.4), new THREE.MeshBasicMaterial({ color: 0x7fa8d0, transparent: true, opacity: 0.1, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false })); st.position.set(-4.46, 1.7, -2.4 + i * 0.28); st.rotation.y = Math.PI / 2; world.add(st); }
  // стул следователя спиной к камере
  const chm = std(0x15181b, { roughness: 0.6 });
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.07, 0.5), chm); seat.position.set(0, 0.5, 1.0); seat.castShadow = true; world.add(seat);
  const back = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.6, 0.06), chm); back.position.set(0, 0.85, 1.25); back.castShadow = true; world.add(back);
  for (const [x, z] of [[-0.23, 0.8], [0.23, 0.8], [-0.23, 1.2], [0.23, 1.2]]) { const l = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.5, 6), chm); l.position.set(x, 0.25, z); world.add(l); }
}

/** Кусты, шины, бочки и мешки с песком на сюжетном поле. */
function fieldDetails(stage, half) {
  const { world } = stage;
  const bushM = std(0x4d5a3d, { roughness: 1, metalness: 0 });
  const bushes = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.6, 0), bushM, 70);
  const d = new THREE.Object3D();
  for (let i = 0; i < 70; i++) {
    const a = Math.random() * 6.283, r = half + 3 + Math.random() * 22;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    d.position.set(x, gY(x, z) + 0.3, z); d.rotation.set(Math.random(), Math.random() * 6, 0); d.scale.set(0.8 + Math.random() * 1.5, 0.6 + Math.random() * 0.9, 0.8 + Math.random() * 1.5); d.updateMatrix(); bushes.setMatrixAt(i, d.matrix);
  }
  bushes.castShadow = true; world.add(bushes);
  const barrelM = std(0x6e3b2a, { metalness: 0.6, roughness: 0.65 });
  for (const [x, z] of [[-half - 2.5, half - 4], [half + 3, -3], [-half - 4, -8]]) {
    const b = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.0, 14), barrelM); b.position.set(x, gY(x, z) + 0.5, z); b.castShadow = true; world.add(b);
  }
  const tireM = std(0x0d0e10, { roughness: 0.95, metalness: 0 });
  for (const [x, z] of [[half + 4, 6], [half + 4.7, 7.2], [-half - 3, 3]]) {
    const t = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.2, 8, 16), tireM); t.position.set(x, gY(x, z) + 0.25, z); t.rotation.x = Math.PI / 2 + (Math.random() - 0.5) * 0.3; t.castShadow = true; world.add(t);
  }
  const sandM = std(0xa8977a, { roughness: 1, metalness: 0 });
  for (let i = 0; i < 6; i++) for (let k = 0; k < (i < 3 ? 2 : 1); k++) {
    const x = -2.4 + (i % 3) * 0.9 + k * 0.45, z = half + 2.2; const sb = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.28, 0.4), sandM);
    sb.position.set(x, gY(x, z) + 0.16 + k * 0.27, z + (i > 2 ? 0.45 : 0)); sb.castShadow = true; world.add(sb);
  }
}
