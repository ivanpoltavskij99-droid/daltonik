// 3D-сцены на Three.js: меню, рабочее место сапёра (бомба) и штаб разведчика (бумажка).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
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
  { name: 'Низкое', pr: 0.75, bloom: false, shadow: false, msaa: 0, smap: 512 },
  { name: 'Среднее', pr: 1.25, bloom: true, shadow: true, msaa: 0, smap: 512 },
  { name: 'Высокое', pr: 2, bloom: true, shadow: true, msaa: 4, smap: 1024 },
];
let fpsHook = null;
export function setFpsHook(fn) { fpsHook = fn; }
export function setQualityPref(p) { try { localStorage.setItem('quality', p); } catch { /* ok */ } }
const isMobile = () => window.matchMedia('(pointer: coarse)').matches;

// ───────────── базовый класс сцены ─────────────
class Stage {
  constructor(container, { bloom = 0.55 } = {}) {
    this.container = container;
    this.disposed = false;
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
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
      const raw = this.clock.getDelta();
      const dt = Math.min(raw, 0.05);
      if (!this._qReady) { this._qReady = true; this.initQuality(); }
      this.trackFps(raw);
      this.update(dt, this.clock.elapsedTime);
      if (this.shake > 0.001) {
        this.world.position.set((Math.random() - 0.5) * this.shake * 0.25, (Math.random() - 0.5) * this.shake * 0.25, 0);
        this.shake *= Math.exp(-dt * 3);
      } else if (this.world.position.x !== 0 || this.world.position.y !== 0) this.world.position.set(0, 0, 0);
      this.frame += 1;
      this.renderer.shadowMap.needsUpdate = this.shadowDirty > 0 || this.needShadow(this.frame);
      if (this.shadowDirty > 0) this.shadowDirty -= 1;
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
    this.bloomPass.setSize(Math.max(2, Math.floor(w * pr * 0.5)), Math.max(2, Math.floor(h * pr * 0.5)));
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.onResize?.(w, h);
  }

  needShadow(f) { return f < 3; }

  initQuality() {
    let pref = 'auto';
    try { pref = localStorage.getItem('quality') || 'auto'; } catch { /* ok */ }
    this.auto = pref === 'auto';
    this.maxLevel = 2;
    this.level = this.auto ? (isMobile() ? 1 : 2) : Number(pref);
    this.maxFps = 0; this.lowCount = 0; this.highCount = 0;
    this.startT = performance.now(); this.lastChange = this.startT;
    this.applyQuality(this.level);
  }

  setPref(pref) {
    this.auto = pref === 'auto';
    this.lastChange = performance.now(); this.startT = this.lastChange; this.maxLevel = 2;
    this.applyQuality(this.auto ? (isMobile() ? 1 : 2) : Number(pref));
  }

  applyQuality(level) {
    const q = QUALITY[level];
    this.level = level;
    const pr = Math.min(q.pr, window.devicePixelRatio || 1);
    this.renderer.setPixelRatio(pr);
    this.composer.setPixelRatio(pr);
    for (const rt of [this.composer.renderTarget1, this.composer.renderTarget2]) { rt.samples = q.msaa; rt.dispose(); }
    this.resize();
    this.bloomPass.enabled = q.bloom;
    for (const l of this.shadowLights) {
      l.castShadow = q.shadow;
      if (l.shadow.mapSize.x !== q.smap) { l.shadow.mapSize.set(q.smap, q.smap); l.shadow.map?.dispose(); l.shadow.map = null; }
    }
    this.shadowDirty = 4;
  }

  /** Замер FPS и автоподстройка: при просадке качество падает, при запасе — растёт. */
  trackFps(raw) {
    this._acc = (this._acc || 0) + raw; this._n = (this._n || 0) + 1;
    if (this._acc < 0.5) return;
    const fps = this._n / this._acc;
    this._acc = 0; this._n = 0;
    fpsHook?.(fps, this.level, this.auto);
    if (!this.auto) return;
    const now = performance.now();
    if (now - this.startT < 3000) return; // прогрев: компиляция шейдеров и загрузка текстур
    this.maxFps = Math.max(fps, this.maxFps * 0.97);
    if (fps < 48 && this.level > 0 && now - this.lastChange > 1500) {
      this.lowCount += 1;
      if (this.lowCount >= 2) { this.maxLevel = this.level - 1; this.applyQuality(this.level - 1); this.lastChange = now; this.lowCount = 0; }
    } else this.lowCount = 0;
    if (now - this.lastChange > 45000) this.maxLevel = 2; // после долгой стабильности пробуем поднять качество снова
    if (fps >= Math.max(55, this.maxFps * 0.95) && this.level < this.maxLevel && now - this.lastChange > 12000) {
      this.highCount += 1;
      if (this.highCount >= 6) { this.applyQuality(this.level + 1); this.lastChange = now; this.highCount = 0; }
    } else this.highCount = 0;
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
  burst(pos, { count = 80, speed = 4, size = 0.1, color = 0xffd9a0, life = 1.2, gravity = 6 } = {}) {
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
export class DefuserStage extends Stage {
  constructor(container, wiresData) {
    super(container, { bloom: 0.55 });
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
  constructor(container) {
    super(container, { bloom: 0.6 });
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

  update(dt, t) {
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
