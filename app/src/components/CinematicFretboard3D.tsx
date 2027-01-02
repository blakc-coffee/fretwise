import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import * as THREE from 'three';
import {
  boardWidth, cameraFocus, cinematicCamera, fingerX, fretX, handPoseAt, LAST_FRET, planHand, SCALE_CM, segmentFor, shapeAt,
  stepAt, stringStates, stringY, stringZ, TICKS_PER_BEAT,
  type HandPlan, type HandPose3d, type PoseNote, type PoseTimeline, type StringState, type Vec3,
} from '../music/handPose3d.ts';

// The same unions as lib/skins.ts and lib/themes.ts, so the app's own values can be passed straight in.
export type Skin = 'electric' | 'acoustic';
export type DotLabel = 'finger' | 'fret' | 'note';
export type ThemeId = 'amber' | 'teal' | 'violet' | 'graphite';

export interface CinematicFretboard3DProps {
  /** The app's `Timeline`. Capo and tuning come from it. */
  timeline: PoseTimeline;
  /** The shared clock, in ticks, read once per frame. Wins over `currentTick`. */
  positionRef?: { readonly current: number };
  /** The same clock as a plain value, for stills and for callers that re-render. */
  currentTick?: number;
  /** Sounding tempo, including the practice speed. Motion windows are in seconds, so they need it. */
  bpm: number;
  leftHanded?: boolean;
  skin?: Skin;
  theme?: ThemeId;
  labels?: DotLabel;
  /** Defaults to the system setting. */
  reducedMotion?: boolean;
  showHand?: boolean;
  showTab?: boolean;
  className?: string;
  style?: CSSProperties;
}

interface Palette { accent: string; pale: string; deep: string; ink: string; bg: string }
const PALETTES: Record<ThemeId, Palette> = {
  amber: { accent: '#ffc45e', pale: '#ffe2a6', deep: '#ff9d2e', ink: '#1b1103', bg: '#0b0a0c' },
  teal: { accent: '#5fe3d2', pale: '#c4fff5', deep: '#16b3a4', ink: '#03201d', bg: '#070d10' },
  violet: { accent: '#bda4ff', pale: '#e6dcff', deep: '#8759ff', ink: '#150a30', bg: '#0c0913' },
  graphite: { accent: '#c3dcf2', pale: '#f0f8ff', deep: '#7aa7d0', ink: '#0b151e', bg: '#0a0b0d' },
};

const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
/** Flat names for flat chords and for the minor chords of flat keys. */
const pitchName = (midi: number, chord?: string | null) => (chord && /^([A-G]b|F(?!#)|[CDG]m(?!aj))/.test(chord) ? FLATS : SHARPS)[((Math.round(midi) % 12) + 12) % 12];

function dotText(mode: DotLabel, n: Pick<PoseNote, 'row' | 'fret' | 'finger'> & { pitch?: number }, timeline: PoseTimeline, chord?: string | null): string {
  if (mode === 'finger') return n.fret === 0 ? 'O' : n.finger;
  if (mode === 'fret') return String(Math.round(n.fret));
  return pitchName(n.pitch ?? timeline.tuning[n.row] + timeline.capo + Math.round(n.fret), chord);
}

/* ---------- Scene ---------- */

interface View { leftHanded: boolean; palette: Palette; labels: DotLabel; reduced: boolean; hand: boolean }
interface CinematicScene {
  render(plan: HandPlan, tick: number, bpm: number, view: View): void;
  dispose(): void;
}

const V = (p: Vec3) => new THREE.Vector3(p[0], p[1], p[2]);

/** A tube whose centre line and radii can change every frame without new geometry. */
class DynamicTube {
  readonly geometry = new THREE.BufferGeometry();
  readonly mesh: THREE.Mesh;
  private readonly position: THREE.BufferAttribute;
  private readonly normal: THREE.BufferAttribute;
  private readonly uv: THREE.BufferAttribute;
  private readonly rings: number;
  private readonly sides: number;

  constructor(rings: number, sides: number, material: THREE.Material) {
    this.rings = rings;
    this.sides = sides;
    const count = rings * (sides + 1), index: number[] = [];
    for (let i = 0; i < rings - 1; i++) for (let j = 0; j < sides; j++) {
      const a = i * (sides + 1) + j, b = a + sides + 1;
      index.push(a, a + 1, b, b, a + 1, b + 1);
    }
    this.position = new THREE.BufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.normal = new THREE.BufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.uv = new THREE.BufferAttribute(new Float32Array(count * 2), 2).setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.position);
    this.geometry.setAttribute('normal', this.normal);
    this.geometry.setAttribute('uv', this.uv);
    this.geometry.setIndex(index);
    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.frustumCulled = false;
  }

  /** `along` is the texture coordinate of each ring; it defaults to 0..1. */
  update(points: THREE.Vector3[], radius: (i: number) => number, along?: (i: number) => number) {
    const tangent = new THREE.Vector3(), side = new THREE.Vector3(0, 0, 1), up = new THREE.Vector3(), n = new THREE.Vector3();
    for (let i = 0; i < this.rings; i++) {
      tangent.subVectors(points[Math.min(i + 1, this.rings - 1)], points[Math.max(0, i - 1)]).normalize();
      // Carry the previous ring's frame along, so the surface never twists.
      side.addScaledVector(tangent, -side.dot(tangent));
      if (side.lengthSq() < 1e-6) side.set(tangent.y, -tangent.x, 0.01);
      side.normalize();
      up.crossVectors(tangent, side);
      const r = radius(i), slope = (radius(Math.max(0, i - 1)) - radius(Math.min(this.rings - 1, i + 1))) / Math.max(1e-4, points[Math.min(i + 1, this.rings - 1)].distanceTo(points[Math.max(0, i - 1)]));
      for (let j = 0; j <= this.sides; j++) {
        const a = (j / this.sides) * Math.PI * 2, k = i * (this.sides + 1) + j;
        n.set(0, 0, 0).addScaledVector(side, Math.cos(a)).addScaledVector(up, Math.sin(a));
        this.position.setXYZ(k, points[i].x + n.x * r, points[i].y + n.y * r, points[i].z + n.z * r);
        n.addScaledVector(tangent, slope).normalize();
        this.normal.setXYZ(k, n.x, n.y, n.z);
        this.uv.setXY(k, along ? along(i) : i / (this.rings - 1), j / this.sides);
      }
    }
    this.position.needsUpdate = this.normal.needsUpdate = this.uv.needsUpdate = true;
  }
}

function paint(w: number, h: number, draw: (g: CanvasRenderingContext2D, w: number, h: number) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  draw(canvas.getContext('2d')!, w, h);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Parametric grid surface. */
function surface(fn: (u: number, v: number) => Vec3, nu: number, nv: number) {
  const pos: number[] = [], uv: number[] = [], index: number[] = [];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    pos.push(...fn(i / nu, j / nv));
    uv.push(i / nu, j / nv);
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = j * (nu + 1) + i, b = a + nu + 1;
    index.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

function grain(base: string, dark: string, light: string, seed: number) {
  const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  return paint(2048, 256, (g, w, h) => {
    g.fillStyle = base;
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 420; i++) {
      const y = rand() * h, drift = (rand() - 0.5) * 14;
      g.globalAlpha = 0.06 + rand() * 0.22;
      g.strokeStyle = rand() > 0.35 ? dark : light;
      g.lineWidth = 0.5 + rand() * 2;
      g.beginPath();
      g.moveTo(0, y);
      g.bezierCurveTo(w * 0.3, y + drift, w * 0.65, y - drift, w, y + drift * 0.5);
      g.stroke();
    }
    g.globalAlpha = 0.3;
    g.fillStyle = dark;
    for (let i = 0; i < 900; i++) g.fillRect(rand() * w, rand() * h, 4 + rand() * 22, 1);
  });
}

type BadgeKind = 'now' | 'hold' | 'next' | 'ring' | 'plain' | 'tech' | 'mute';
const LAST_X = fretX(LAST_FRET) + 0.8;
const BRIDGE_X = SCALE_CM;
const STRING_RINGS = 44;
const FINGER_RINGS = 30;
const PALM_RINGS = 15;
const PALM_SIDES = 28;

function createScene(canvas: HTMLCanvasElement, skin: Skin, rows: number, capo: number): CinematicScene {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const scene = new THREE.Scene(), root = new THREE.Group(), handGroup = new THREE.Group();
  const background = new THREE.Color(), fog = new THREE.Fog('#000', 40, 130);
  scene.background = background;
  scene.fog = fog;
  scene.add(root);
  root.add(handGroup);
  const camera = new THREE.PerspectiveCamera(28, 2, 1, 400);
  const acoustic = skin === 'acoustic';

  /* Light: a studio drawn on a canvas, so nothing is ever downloaded. */
  const env = paint(512, 256, (g, w, h) => {
    const sky = g.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#4a474a');
    sky.addColorStop(0.5, '#1b1a1e');
    sky.addColorStop(1, '#070708');
    g.fillStyle = sky;
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#fff8ec';
    g.fillRect(70, 30, 150, 24);
    g.fillStyle = '#ffd6a0';
    g.fillRect(320, 55, 90, 18);
  });
  env.mapping = THREE.EquirectangularReflectionMapping;
  scene.environment = env;
  scene.add(new THREE.HemisphereLight('#e9edf5', '#2a1a12', 0.75));
  const key = new THREE.DirectionalLight('#fff1dc', 2.4);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.bias = -0.0015;
  key.shadow.normalBias = 0.05;
  Object.assign(key.shadow.camera, { left: -26, right: 26, top: 20, bottom: -20, near: 1, far: 90 });
  const rim = new THREE.DirectionalLight('#b9cdf0', 0.9);
  scene.add(key, key.target, rim, rim.target);
  const glow = new THREE.PointLight('#ffb648', 0, 14, 2);
  root.add(glow);

  /* Materials */
  const std = (o: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(o);
  const wood = grain('#4a2b1f', '#160906', '#a06242', 1973);
  wood.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const rosewood = std({ map: wood, roughness: 0.5, side: THREE.DoubleSide });
  const neckWood = std({ color: acoustic ? '#7d4a2b' : '#a8743f', roughness: 0.42, side: THREE.DoubleSide });
  const metal = std({ color: '#d8d8d5', metalness: 1, roughness: 0.24 });
  const dark = std({ color: '#121114', roughness: 0.45 });
  const bone = std({ color: '#e9dfc6', roughness: 0.5 });
  const pearl = std({ color: '#e4e6df', roughness: 0.22, metalness: 0.15 });
  /* One winding per texture repeat: a bright crown and a dark gap. */
  const winding = paint(16, 4, (g, w, h) => {
    const a = g.createLinearGradient(0, 0, w, 0);
    a.addColorStop(0, '#857868');
    a.addColorStop(0.5, '#ffffff');
    a.addColorStop(1, '#857868');
    g.fillStyle = a;
    g.fillRect(0, 0, w, h);
  });
  winding.wrapS = winding.wrapT = THREE.RepeatWrapping;
  winding.anisotropy = wood.anisotropy;
  const wound = std({ color: acoustic ? '#d29a5c' : '#c9c3b8', map: winding, bumpMap: winding, bumpScale: 1.5, metalness: 1, roughness: 0.32 });
  const isWound = (row: number) => rows < 6 || row >= (acoustic ? 2 : 3);

  const mesh = (geometry: THREE.BufferGeometry, material: THREE.Material, parent: THREE.Object3D = root) => {
    const m = new THREE.Mesh(geometry, material);
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  const at = (m: THREE.Object3D, x: number, y: number, z: number) => (m.position.set(x, y, z), m);
  const UP = new THREE.Vector3(0, 1, 0);
  const rod = (a: Vec3, b: Vec3, r: number, material: THREE.Material) => {
    const d = V(b).sub(V(a)), m = mesh(new THREE.CylinderGeometry(r, r, d.length(), 10), material);
    m.position.copy(V(a)).addScaledVector(d, 0.5);
    m.quaternion.setFromUnitVectors(UP, d.normalize());
    return m;
  };

  /* Fretboard, neck and headstock */
  mesh(surface((u, v) => { const x = u * LAST_X, z = (v - 0.5) * boardWidth(x); return [x, (-z * z) / 61, z]; }, 60, 12), rosewood);
  for (const sign of [-1, 1]) mesh(surface((u, v) => { const x = u * LAST_X; return [x, -0.07 - v * 0.6, (sign * boardWidth(x)) / 2]; }, 30, 1), rosewood);
  mesh(surface((u, v) => { const x = u * LAST_X, a = v * Math.PI; return [x, -0.67 - 1.65 * Math.sin(a), (Math.cos(a) * boardWidth(x)) / 2]; }, 30, 20), neckWood);
  const headY = (x: number) => -0.75 - ((-x - 0.55) / 13) * 0.9;
  const headHalf = (u: number) => 2.1 + 1.3 * Math.min(1, u * 3) ** 2;
  const headTop = acoustic ? rosewood : neckWood;
  mesh(surface((u, v) => { const x = -0.55 - u * 13; return [x, headY(x), (v - 0.5) * 2 * headHalf(u)]; }, 30, 2), headTop);
  for (const sign of [-1, 1]) mesh(surface((u, v) => { const x = -0.55 - u * 13; return [x, headY(x) - v * 1.3, sign * headHalf(u)]; }, 30, 1), neckWood);
  mesh(surface((u, v) => [-13.55, headY(-13.55) - v * 1.3, (u - 0.5) * 2 * headHalf(1)], 1, 1), neckWood);
  at(mesh(new THREE.BoxGeometry(0.5, 0.55, 4.2), bone), -0.25, 0, 0);

  const fretGeometry = new THREE.CylinderGeometry(0.11, 0.11, 1, 12).rotateX(Math.PI / 2);
  const frets = new THREE.InstancedMesh(fretGeometry, metal, LAST_FRET), matrix = new THREE.Matrix4();
  for (let n = 1; n <= LAST_FRET; n++) {
    matrix.makeScale(1, 0.9, boardWidth(fretX(n)) - 0.06).setPosition(fretX(n), -0.01, 0);
    frets.setMatrixAt(n - 1, matrix);
  }
  frets.frustumCulled = false;
  root.add(frets);
  const inlay = new THREE.CircleGeometry(0.32, 32).rotateX(-Math.PI / 2);
  for (const n of [3, 5, 7, 9, 12, 15, 17, 19, 21, 24]) for (const z of n % 12 === 0 ? [-1.1, 1.1] : [0]) at(mesh(inlay, pearl), (fretX(n - 1) + fretX(n)) / 2, (-z * z) / 61 + 0.014, z);

  /* Body: only its edge is usually in the picture. */
  const outline = new THREE.Shape();
  const joint = fretX(acoustic ? 14 : 17);
  outline.moveTo(joint, -2.6);
  outline.bezierCurveTo(joint - (acoustic ? 0 : 7), -11, joint + 4, -16, joint + 14, -14);
  outline.bezierCurveTo(joint + 24, -11, joint + 30, -19, joint + 44, -15);
  outline.bezierCurveTo(joint + 54, -8, joint + 54, 8, joint + 44, 15);
  outline.bezierCurveTo(joint + 30, 19, joint + 24, 11, joint + 14, 14);
  outline.bezierCurveTo(joint + 4, 16, joint - (acoustic ? 0 : 9), 11, joint, 2.6);
  const spruce = acoustic ? grain('#c98f4e', '#8a5426', '#e8bd82', 411) : null;
  if (spruce) {
    spruce.wrapS = spruce.wrapT = THREE.RepeatWrapping;
    spruce.repeat.set(1 / 60, 1 / 30);
  }
  const bodyPaint = acoustic ? std({ map: spruce, roughness: 0.38 }) : std({ color: '#5a1214', roughness: 0.2, metalness: 0.25 });
  const body = mesh(new THREE.ExtrudeGeometry(outline, { depth: acoustic ? 9 : 3.6, bevelEnabled: true, bevelSize: 0.5, bevelThickness: 0.4, curveSegments: 24 }).rotateX(Math.PI / 2), bodyPaint);
  body.position.y = -1.1;
  if (acoustic) {
    at(mesh(new THREE.CircleGeometry(4.9, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#050304' })), 54, -0.66, 0);
    for (const [a, b, m] of [[4.9, 5.1, bone], [5.3, 5.9, dark], [6.05, 6.2, bone]] as const) at(mesh(new THREE.RingGeometry(a, b, 64).rotateX(-Math.PI / 2), m), 54, -0.65, 0);
  } else for (const x of [52, 58]) {
    at(mesh(new THREE.BoxGeometry(2, 0.9, 7.4), dark), x, -0.45, 0);
    for (let row = 0; row < rows; row++) at(mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.2, 16), metal), x, 0.05, stringZ(row, x, rows));
  }
  at(mesh(new THREE.BoxGeometry(1.6, 1.2, 8), acoustic ? rosewood : metal), BRIDGE_X + 0.7, -0.3, 0);

  /* Capo: open strings start here, and every fret number counts from it. */
  const openX = capo ? fretX(capo) : 0;
  if (capo) {
    const x = fretX(capo) - 0.55, w = boardWidth(x);
    const rubber = mesh(new THREE.CapsuleGeometry(0.34, w, 6, 14).rotateX(Math.PI / 2), dark);
    at(rubber, x, 0.55, 0);
    const bar = mesh(new THREE.BoxGeometry(0.85, 0.3, w + 1), metal);
    at(bar, x, 0.98, 0);
    at(mesh(new THREE.BoxGeometry(0.8, 3.4, 0.35), metal), x, -0.7, -w / 2 - 0.5);
    rubber.castShadow = bar.castShadow = true;
  }

  /* Strings: the metal itself, a bright core and a soft halo. */
  const haloMap = paint(4, 64, (g, w, h) => {
    const a = g.createLinearGradient(0, 0, 0, h);
    a.addColorStop(0, 'rgba(255,255,255,0)');
    a.addColorStop(0.5, 'rgba(255,255,255,1)');
    a.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = a;
    g.fillRect(0, 0, w, h);
  });
  const strings = Array.from({ length: rows }, (_, row) => {
    const r = 0.038 + row * (5 / Math.max(1, rows - 1)) * 0.0085, material = isWound(row) ? wound : metal;
    const tube = new DynamicTube(STRING_RINGS, 8, material);
    const core = new DynamicTube(STRING_RINGS, 6, new THREE.MeshBasicMaterial({ transparent: true, toneMapped: false, depthWrite: false }));
    const halo = mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ map: haloMap, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, side: THREE.DoubleSide }));
    const position = new THREE.BufferAttribute(new Float32Array(STRING_RINGS * 6), 3), uv = new Float32Array(STRING_RINGS * 4), index: number[] = [];
    for (let i = 0; i < STRING_RINGS; i++) {
      uv.set([0, 0, 0, 1], i * 4);
      if (i) index.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2, i * 2 - 1, i * 2 + 1);
    }
    halo.geometry.setAttribute('position', position);
    halo.geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    halo.geometry.setIndex(index);
    halo.frustumCulled = false;
    halo.renderOrder = 5;
    tube.mesh.castShadow = true;
    root.add(tube.mesh, core.mesh);
    // From the nut to its tuning post: six in line, or three a side.
    const slot = acoustic ? (row < rows / 2 ? row : rows - 1 - row) : row;
    const px = acoustic ? -4.2 - slot * 3.2 : -3.4 - slot * (9.2 / Math.max(1, rows - 1));
    const pz = acoustic ? (row < rows / 2 ? -1.9 : 1.9) : stringZ(row, 0, rows) * 1.15;
    rod([0, stringY(0), stringZ(row, 0, rows)], [px, headY(px) + 0.45, pz], r, material);
    at(mesh(new THREE.CylinderGeometry(0.27, 0.32, 1, 18), metal), px, headY(px) + 0.35, pz);
    const out = acoustic ? Math.sign(pz) : -1;
    const knob = mesh(new THREE.SphereGeometry(0.62, 18, 12), acoustic ? bone : metal);
    knob.scale.set(1, 0.45, 1.3);
    at(knob, px, headY(px) - 0.6, out * (headHalf(1) + 1));
    return { r, tube, core, halo, position, points: Array.from({ length: STRING_RINGS }, () => new THREE.Vector3()) };
  });

  /* Badges that always face the camera, cached by their looks. */
  const badges = new Map<string, THREE.SpriteMaterial>();
  const badge = (kind: BadgeKind, text: string, p: Palette) => {
    const id = `${kind}|${text}|${p.accent}`;
    const known = badges.get(id);
    if (known) return known;
    const wide = kind === 'tech';
    const map = paint(wide ? 384 : 192, 192, (g, w) => {
      const c = w / 2, r = 37;
      const disc = (fill: string | null, stroke: string, width: number, dash: number[] = []) => {
        g.beginPath();
        g.arc(c, 96, r, 0, Math.PI * 2);
        if (fill) { g.fillStyle = fill; g.fill(); }
        g.setLineDash(dash);
        g.strokeStyle = stroke;
        g.lineWidth = width;
        g.stroke();
      };
      let ink = '#d9d4ca', size = 48;
      if (kind === 'now') {
        const a = g.createRadialGradient(c, 96, r * 0.7, c, 96, 94);
        a.addColorStop(0, `${p.accent}e0`);
        a.addColorStop(0.35, `${p.deep}55`);
        a.addColorStop(1, `${p.deep}00`);
        g.fillStyle = a;
        g.fillRect(0, 0, 192, 192);
        disc(p.accent, '#fffaf0', 6);
        ink = p.ink;
      } else if (kind === 'hold') { disc('rgba(28,30,38,.94)', '#a9afbf', 5); ink = '#f0f1f5'; }
      else if (kind === 'next') { disc('rgba(20,19,22,.72)', '#f3ecdc', 5, [12, 8]); ink = '#f3ecdc'; }
      else if (kind === 'ring') disc(null, p.pale, 4);
      else if (kind === 'mute') size = 60;
      else if (wide) { ink = p.pale; size = 62; g.shadowColor = '#000'; g.shadowBlur = 14; }
      if (text) {
        g.fillStyle = ink;
        g.font = `700 ${text.length > 1 && !wide ? size * 0.85 : size}px system-ui,sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(text, c, 99);
      }
    });
    const m = new THREE.SpriteMaterial({ map, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false });
    badges.set(id, m);
    return m;
  };
  const pool: THREE.Sprite[] = [];
  let used = 0;
  const put = (kind: BadgeKind, text: string, p: Palette, x: number, y: number, z: number, size: number, order: number) => {
    const s = pool[used] ?? root.add((pool[used] = new THREE.Sprite())).children.at(-1)!;
    const sprite = s as THREE.Sprite;
    used++;
    sprite.material = badge(kind, text, p);
    sprite.visible = true;
    sprite.position.set(x, y, z);
    sprite.scale.set(kind === 'tech' ? size * 2 : size, size, 1);
    sprite.renderOrder = order;
  };

  /* Arcs for hammer-ons and pull-offs, lanes for slides. */
  const arcs = Array.from({ length: 4 }, () => {
    const tube = new DynamicTube(20, 6, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.9, depthTest: false, depthWrite: false, toneMapped: false }));
    tube.mesh.renderOrder = 11;
    root.add(tube.mesh);
    return tube;
  });
  const basic = (m: THREE.Mesh) => m.material as THREE.MeshBasicMaterial;

  /* ---------- Hand ---------- */
  const flesh = std({ color: '#c08e70', roughness: 0.62 });
  const nailMaterial = std({ color: '#e6bfae', roughness: 0.3 });
  // Only the fingertip warms up while it presses; the rest of the finger keeps its skin colour.
  const tipGlow = paint(64, 4, (g, w, h) => {
    const a = g.createLinearGradient(0, 0, w, 0);
    a.addColorStop(0.55, '#000');
    a.addColorStop(0.85, '#fff');
    g.fillStyle = a;
    g.fillRect(0, 0, w, h);
  });
  const fingers = [0, 1, 2, 3].map((k) => {
    const material = std({ color: '#c08e70', roughness: 0.62, emissiveMap: tipGlow }), tube = new DynamicTube(FINGER_RINGS, 16, material);
    const nail = mesh(new THREE.SphereGeometry(1, 16, 10), nailMaterial, handGroup);
    tube.mesh.castShadow = tube.mesh.receiveShadow = true;
    handGroup.add(tube.mesh);
    return { tube, nail, material, size: [0.94, 1, 0.95, 0.82][k] };
  });
  const thumb = new DynamicTube(FINGER_RINGS, 16, flesh);
  const palm = new THREE.Mesh(surface(() => [0, 0, 0], PALM_SIDES, PALM_RINGS - 1), flesh);
  palm.frustumCulled = false;
  for (const m of [thumb.mesh, palm]) {
    m.castShadow = m.receiveShadow = true;
    handGroup.add(m);
  }

  /** Smooth skin over the joints: knuckles a little thicker, and a round fingertip. */
  const clothe = (tube: DynamicTube, joints: Vec3[], radii: number[], size: number) => {
    const curve = new THREE.CatmullRomCurve3(joints.map(V), false, 'centripetal');
    const tip = V(joints.at(-1)!), before = V(joints.at(-2)!), along = tip.clone().sub(before).normalize();
    const body = FINGER_RINGS - 7, last = radii.at(-1)! * size;
    const points: THREE.Vector3[] = [], r: number[] = [];
    for (let i = 0; i < FINGER_RINGS; i++) {
      if (i < body) {
        const u = i / (body - 1), v = u * (joints.length - 1), j = Math.min(joints.length - 2, Math.floor(v)), f = v - j;
        points.push(curve.getPoint(u));
        r.push((radii[j] + (radii[j + 1] - radii[j]) * f) * size * (1 - 0.07 * Math.sin(Math.PI * f)));
      } else {
        const a = ((i - body + 1) / 7) * (Math.PI / 2);
        points.push(tip.clone().addScaledVector(along, last * Math.sin(a) * 0.8));
        r.push(Math.max(0.004, last * Math.cos(a)));
      }
    }
    tube.update(points, (i) => r[i]);
  };

  function drawPalm(pose: HandPose3d) {
    const k = pose.fingers.map((f) => V(f.mcp));
    const wrist = V(pose.wrist.at), elbow = V(pose.elbow);
    const across = k[3].clone().sub(k[0]).normalize();
    const middle = k[1].clone().add(k[2]).multiplyScalar(0.5);
    const back = new THREE.Vector3().crossVectors(across, middle.clone().sub(wrist)).normalize();
    if (back.y < 0) back.negate();
    // Across the knuckles from the index side to the little finger, a little past both.
    const knuckle = (u: number) => {
      const v = Math.max(0, Math.min(3, u * 3)), j = Math.min(2, Math.floor(v));
      return k[j].clone().lerp(k[j + 1], v - j).addScaledVector(across, (u - 0.5) * 1.3);
    };
    const position = palm.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < PALM_RINGS; i++) {
      const arm = i < 5;
      const t = arm ? i / 5 : (i - 5) / (PALM_RINGS - 6);
      const s = t * t * (3 - 2 * t);
      for (let j = 0; j <= PALM_SIDES; j++) {
        const a = (j / PALM_SIDES) * Math.PI * 2, c = Math.cos(a), n = -Math.sin(a);
        let p: THREE.Vector3;
        let thick: number;
        if (arm) {
          p = elbow.clone().lerp(wrist, t).addScaledVector(across, c * (3.3 - 0.9 * s));
          thick = 2.7 - 1.1 * s;
        } else {
          p = wrist.clone().addScaledVector(across, c * 2.4).lerp(knuckle(0.5 + 0.5 * c), t).addScaledVector(across, c * 0.7 * Math.sin(Math.PI * t));
          // Fuller over the ball of the thumb and the heel of the hand, thinner at the knuckles, closed at the end.
          thick = (1.6 - 0.65 * s + (n < 0 ? 0.55 * Math.sin(Math.PI * t) : 0)) * (i === PALM_RINGS - 1 ? 0.55 : 1);
        }
        p.addScaledVector(back, n * thick);
        position.setXYZ(i * (PALM_SIDES + 1) + j, p.x, p.y, p.z);
      }
    }
    position.needsUpdate = true;
    palm.geometry.computeVertexNormals();
  }

  const basis = new THREE.Matrix4();
  function drawHand(pose: HandPose3d, p: Palette) {
    drawPalm(pose);
    pose.fingers.forEach((f, k) => {
      const part = fingers[k], mcp = V(f.mcp), dip = V(f.dip), tip = V(f.tip);
      const heel = mcp.clone().lerp(V(pose.wrist.at), 0.22);
      clothe(part.tube, [heel.toArray() as Vec3, f.mcp, f.pip, f.dip, f.tip], [0.78, 0.98, 0.79, 0.67, 0.54], part.size);
      // The nail sits on the back of the last bone, on the outside of the finger's bend.
      const along = tip.clone().sub(dip).normalize();
      const outward = V(f.pip).sub(mcp.clone().lerp(tip, 0.5));
      outward.addScaledVector(along, -outward.dot(along)).normalize();
      const side = new THREE.Vector3().crossVectors(along, outward);
      part.nail.quaternion.setFromRotationMatrix(basis.makeBasis(side, outward, along));
      part.nail.position.copy(tip).addScaledVector(along, 0.02).addScaledVector(outward, 0.42 * part.size);
      part.nail.scale.set(0.36 * part.size, 0.14, 0.5 * part.size);
      const busy = f.press ? 0.45 : f.action === 'hammer' || f.action === 'pull' ? 0.22 : 0;
      part.material.emissive.set(p.deep);
      part.material.emissiveIntensity = busy;
    });
    const [cmc, mcp, ip, tip] = pose.thumb.joints;
    const heel = V(pose.wrist.at).lerp(V(cmc), 0.35).toArray() as Vec3;
    clothe(thumb, [heel, cmc, mcp, ip, tip], [1.25, 1.5, 1.05, 0.86, 0.66], 1);
  }

  /* ---------- Per frame ---------- */
  function drawString(s: StringState, p: Palette, reduced: boolean) {
    const part = strings[s.row], bend = s.push, pts = part.points;
    const stop = s.fret > 0 ? s.x : openX, near = 12;
    const ring = reduced ? 0 : 0.17 * s.energy * Math.cos(Math.min(s.age, 60) * Math.PI * 2 * (11.5 - s.row * 0.8));
    const pressY = s.fret > 0 ? 0.14 : stringY(stop);
    for (let i = 0; i < STRING_RINGS; i++) {
      const before = i < near, u = before ? i / (near - 1) : (i - near + 1) / (STRING_RINGS - near);
      const x = before ? u * stop : stop + u * (BRIDGE_X - stop);
      const pressed = before ? u : 1 - u;
      const y = stringY(x) + (pressY - stringY(stop)) * pressed;
      const wave = before ? 0 : ring * Math.sin(Math.PI * u);
      pts[i].set(x, y, stringZ(s.row, x, rows) + bend * pressed + wave);
    }
    part.tube.update(pts, () => part.r, (i) => pts[i].x * 7);
    const shine = s.lit ? Math.max(0.35, s.energy) : s.energy * 0.45;
    part.core.mesh.visible = part.halo.visible = shine > 0.02;
    if (shine <= 0.02) return;
    // Light only the sounding length.
    const live = (i: number) => pts[Math.max(i, near - 1)];
    const lit = pts.map((_, i) => live(i));
    part.core.update(lit, () => part.r * 1.25);
    basic(part.core.mesh).color.set(p.pale);
    basic(part.core.mesh).opacity = Math.min(1, shine * 1.15);
    const w = 0.16 + 0.26 * shine + Math.abs(ring) * 0.4;
    lit.forEach((v, i) => {
      part.position.setXYZ(i * 2, v.x, v.y + 0.04, v.z - w);
      part.position.setXYZ(i * 2 + 1, v.x, v.y + 0.04, v.z + w);
    });
    part.position.needsUpdate = true;
    basic(part.halo).color.set(p.deep);
    basic(part.halo).opacity = 0.2 + 0.65 * shine;
  }

  function drawNotes(plan: HandPlan, tick: number, bpm: number, states: StringState[], pose: HandPose3d, view: View) {
    const { timeline } = plan, { steps } = timeline, p = view.palette;
    const i = stepAt(steps, tick), step = steps[i], chord = segmentFor(timeline, tick)?.name;
    const seconds = (ticks: number) => (ticks / TICKS_PER_BEAT) * (60 / Math.max(20, bpm));
    const z = (row: number, x: number) => stringZ(row, x, rows);
    used = 0;
    let arc = 0;
    for (let n = capo + 1; n <= LAST_FRET; n++) {
      const x = (fretX(n - 1) + fretX(n)) / 2;
      put('plain', String(n - capo), p, x, -0.2, boardWidth(x) / 2 + 0.75, n > 15 ? 1.5 : 1.9, 6);
    }
    for (let row = 0; row < rows; row++) put('plain', pitchName(timeline.tuning[row]), p, -1.9, 0.3, z(row, 0) * 1.05, 1.35, 6);
    let light = 0;
    glow.position.set(0, 1.8, 0);
    const shown = new Set<string>();
    if (step && tick <= Math.max(step.end, steps[i + 1]?.tick ?? 0)) {
      for (const n of step.notes) {
        const s = states[n.row], age = seconds(tick - step.tick);
        const x = n.fret === 0 ? openX - 0.9 : s.x, zz = z(n.row, x) + s.push;
        shown.add(`${n.row}:${n.fret}`);
        put('now', dotText(view.labels, { ...n, fret: s.fret || n.fret }, timeline, chord), p, x, stringY(x) + 0.15, zz, 2, 14);
        if (!view.reduced && age < 0.4) put('ring', '', p, x, stringY(x) + 0.15, zz, 2 + age * (s.attack === 'H' ? 7 : 4), 13);
        glow.position.x += x / step.notes.length;
        glow.position.z += zz / step.notes.length;
        light = Math.max(light, s.energy);
        const arcTo = n.legato?.to ?? n.slideTo;
        if (arcTo !== undefined && arc < arcs.length) {
          // Slides run along the string; slurs jump over it.
          const from = n.fret ? fingerX(n.fret, capo) : openX, to = arcTo ? fingerX(arcTo, capo) : openX, high = n.legato ? 1.5 : 0.25;
          const grow = view.reduced ? 1 : Math.min(1, 0.05 + age / 0.25), tube = arcs[arc++];
          tube.update(Array.from({ length: 20 }, (_, k) => {
            const u = (k / 19) * grow, px = from + (to - from) * u;
            return new THREE.Vector3(px, stringY(px) + 0.5 + high * 4 * u * (1 - u), z(n.row, px) + 0.05);
          }), () => (n.legato ? 0.075 : 0.13));
          tube.mesh.visible = true;
          basic(tube.mesh).color.set(p.pale);
          put('tech', n.legato ? n.legato.kind : `${n.fret} → ${arcTo}`, p, (from + to) / 2, stringY(from) + high + (n.legato ? 1.3 : 2.2), z(n.row, from), 1.9, 15);
        }
        if (n.bend) put('tech', `↑ ${n.bend}`, p, x, stringY(x) + 2.1 + 0.25 * s.bend, zz, 1.9, 15);
      }
    }
    glow.color.set(p.deep);
    glow.intensity = light * 22;
    for (let k = arc; k < arcs.length; k++) arcs[k].mesh.visible = false;

    // Fingers that stay down without sounding: the held rest of the chord.
    for (const f of pose.fingers) {
      if (!f.press || f.fret === null || !f.rows) continue;
      for (let row = f.rows[0]; row <= f.rows[1]; row++) {
        const fret = Math.round(f.fret);
        if (shown.has(`${row}:${fret}`) || step?.notes.some((n) => n.row === row) || (states[row].fret > fret && states[row].energy > 0.02)) continue;
        shown.add(`${row}:${fret}`);
        put('hold', dotText(view.labels, { row, fret, finger: String(f.id) }, timeline, chord), p, f.tip[0], stringY(f.tip[0]) + 0.1, z(row, f.tip[0]) + states[row].push, 1.75, 12);
      }
    }
    const shape = shapeAt(timeline, tick);
    shape?.frets.forEach((fret, k) => {
      const row = rows - 1 - k;
      if (fret < 0 && !step?.notes.some((n) => n.row === row)) put('mute', '×', p, openX - 0.9, 0.3, z(row, 0), 1.7, 12);
    });
    // The next new position, with a ring that closes in on it.
    for (let k = i + 1, fresh = false; k < Math.min(steps.length, i + 9) && !fresh; k++) for (const n of steps[k].notes) {
      if (shown.has(`${n.row}:${n.fret}`)) continue;
      fresh = true;
      const x = n.fret ? fingerX(n.fret, capo) : openX - 0.9, wait = seconds(steps[k].tick - tick);
      put('next', dotText(view.labels, n, timeline, segmentFor(timeline, steps[k].tick)?.name), p, x, stringY(x) + 0.1, z(n.row, x), 1.75, 10);
      if (!view.reduced && wait > 0 && wait < 0.8) put('ring', '', p, x, stringY(x) + 0.1, z(n.row, x), 1.75 * (1 + wait), 9);
    }
    for (let k = used; k < pool.length; k++) pool[k].visible = false;
  }

  let size = '';
  return {
    render(plan, tick, bpm, view) {
      const w = canvas.clientWidth, h = canvas.clientHeight, ratio = Math.min(devicePixelRatio || 1, matchMedia('(pointer: coarse)').matches ? 1.5 : 2);
      if (!w || !h) return;
      if (size !== `${w}x${h}x${ratio}`) {
        size = `${w}x${h}x${ratio}`;
        renderer.setPixelRatio(ratio);
        renderer.setSize(w, h, false);
      }
      const states = stringStates(plan, tick, bpm), pose = handPoseAt(plan, tick, bpm, view.reduced);
      root.scale.x = view.leftHanded ? -1 : 1;
      for (const s of states) drawString(s, view.palette, view.reduced);
      handGroup.visible = view.hand;
      if (view.hand) drawHand(pose, view.palette);
      drawNotes(plan, tick, bpm, states, pose, view);

      const focus = cameraFocus(plan, tick, w < 600), spec = cinematicCamera(focus.center, focus.span, w / h, view.leftHanded);
      camera.aspect = w / h;
      camera.fov = spec.fov;
      camera.position.set(...spec.position);
      camera.up.set(...spec.up);
      camera.lookAt(...spec.target);
      camera.updateProjectionMatrix();
      background.set(view.palette.bg);
      fog.color.copy(background);
      fog.near = spec.distance + 14;
      fog.far = spec.distance + 70;
      const side = view.leftHanded ? -1 : 1, x = side * focus.center;
      key.position.set(x - side * 14, 32, 12);
      key.target.position.set(x, 0, 0);
      rim.position.set(x + side * 16, 12, -26);
      rim.target.position.set(x, 0, 0);
      renderer.render(scene, camera);
    },
    dispose() {
      const gone = new Set<{ dispose(): void }>([env, tipGlow, haloMap, winding, wood, ...(spruce ? [spruce] : [])]);
      for (const m of badges.values()) { gone.add(m); if (m.map) gone.add(m.map); }
      scene.traverse((o: THREE.Object3D) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) { gone.add(m.geometry); for (const x of [m.material].flat()) gone.add(x); }
      });
      frets.dispose();
      key.shadow.map?.dispose();
      gone.forEach((g) => g.dispose());
      renderer.dispose();
    },
  };
}

/* ---------- Scrolling tab ---------- */

function drawTab(canvas: HTMLCanvasElement, timeline: PoseTimeline, tick: number, p: Palette) {
  const w = canvas.clientWidth, h = canvas.clientHeight, ratio = Math.min(devicePixelRatio || 1, 2);
  const g = canvas.getContext('2d');
  if (!w || !h || !g) return;
  if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
  }
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.fillStyle = p.bg;
  g.fillRect(0, 0, w, h);
  const rows = timeline.tuning.length, gap = (h - 58) / Math.max(1, rows - 1), head = Math.max(70, w * 0.25), perBeat = w < 600 ? 66 : 88;
  const X = (t: number) => head + ((t - tick) / TICKS_PER_BEAT) * perBeat, Y = (row: number) => 34 + row * gap;
  const text = (t: string, x: number, y: number, color: string, size: number) => {
    g.fillStyle = color;
    g.font = `700 ${size}px system-ui,sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(t, x, y);
  };
  const line = (x1: number, y1: number, x2: number, y2: number, color: string, width: number) => {
    g.beginPath();
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    g.strokeStyle = color;
    g.lineWidth = width;
    g.stroke();
  };
  for (let row = 0; row < rows; row++) line(0, Y(row), w, Y(row), '#ffffff2e', 1);
  timeline.bars.forEach((b, i) => {
    const x = X(b.tick);
    if (x < -40 || x > w) return;
    line(x, Y(0), x, Y(rows - 1), '#ffffff66', 1.5);
    text(`bar ${i + 1}`, x + 22, h - 9, '#9aa0b0', 11);
  });
  line(head, 22, head, h - 18, p.accent, 2);
  for (const s of timeline.segments) {
    const x = X(s.tick);
    // The chord in force stays pinned at the playhead until the next one pushes it out.
    if (s.name && X(s.end) > head && x < w) text(s.name, Math.max(x, Math.min(head, X(s.end) - 30)), 12, '#eef0f7', 14);
  }
  const { steps } = timeline, now = stepAt(steps, tick), ahead = (w / perBeat) * TICKS_PER_BEAT;
  let from = now;
  while (from > 0 && X(steps[from].tick) > -60) from--;
  for (let i = from; i < steps.length && steps[i].tick < tick + ahead; i++) for (const n of steps[i].notes) {
    const x = X(steps[i].tick), y = Y(n.row), on = i === now && tick >= steps[i].tick && tick <= steps[i].end;
    const target = n.legato?.to ?? n.slideTo;
    if (target !== undefined) {
      const land = steps.slice(i + 1, i + 9).find((s) => s.notes.some((m) => m.row === n.row)), to = X(land?.tick ?? steps[i].end);
      if (n.legato) {
        g.beginPath();
        g.moveTo(x + 4, y - 11);
        g.quadraticCurveTo((x + to) / 2, y - 21, to - 4, y - 11);
        g.strokeStyle = p.accent;
        g.lineWidth = 1.5;
        g.stroke();
        text(n.legato.kind, (x + to) / 2, y - 21, p.accent, 10);
      } else line(x + 11, y + (target > n.fret ? 4 : -4), to - 11, y + (target > n.fret ? -4 : 4), p.accent, 2);
    }
    if (n.bend) {
      line(x + 12, y, x + 18, y - 10, p.accent, 1.5);
      text(n.bend, x + 30, y - 12, p.accent, 10);
    }
    g.beginPath();
    g.arc(x, y, 10, 0, Math.PI * 2);
    g.fillStyle = on ? p.accent : p.bg;
    g.fill();
    text(n.harmonic ? `<${n.fret}>` : String(n.fret), x, y + 0.5, on ? p.ink : '#eef0f7', 13);
  }
  g.fillStyle = p.bg;
  g.fillRect(0, 22, 26, h - 42);
  timeline.tuning.forEach((midi, row) => text(pitchName(midi), 13, Y(row), '#a4abc0', 12));
}

/* ---------- Component ---------- */

function useReducedMotion(forced: boolean | undefined) {
  const [system, setSystem] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => setSystem(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return forced ?? system;
}

export default function CinematicFretboard3D(props: CinematicFretboard3DProps) {
  const { timeline, skin = 'electric', theme = 'amber', labels = 'finger', leftHanded = false, showHand = true, showTab = true, className, style } = props;
  const reduced = useReducedMotion(props.reducedMotion);
  const plan = useMemo(() => planHand(timeline), [timeline]);
  const neck = useRef<HTMLCanvasElement>(null);
  const tab = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const palette = PALETTES[theme] ?? PALETTES.amber;

  // The frame loop reads the newest props from here, so changing one never rebuilds the scene.
  const live = useRef({ props, plan, palette, reduced, labels, leftHanded, showHand, showTab });
  live.current = { props, plan, palette, reduced, labels, leftHanded, showHand, showTab };

  useEffect(() => {
    const canvas = neck.current;
    if (!canvas) return;
    let scene: CinematicScene | null = null;
    try {
      scene = createScene(canvas, skin, plan.rows, plan.capo);
      setFailed(false);
    } catch (error) {
      console.warn('3D view unavailable', error);
      setFailed(true);
    }
    let frame = 0, drawn = '', lastPlan: HandPlan | null = null, lost = false;
    const run = () => {
      frame = requestAnimationFrame(run);
      const now = live.current;
      // One read of one clock: neck, markers, hand and tab can never disagree.
      const tick = Math.max(0, now.props.positionRef?.current ?? now.props.currentTick ?? 0);
      const bpm = now.props.bpm;
      const key = [tick, bpm, now.palette.accent, now.labels, now.leftHanded, now.reduced, now.showHand, now.showTab, canvas.clientWidth, canvas.clientHeight, tab.current?.clientWidth, tab.current?.clientHeight, devicePixelRatio, lost].join('|');
      if (key === drawn && lastPlan === now.plan) return;
      drawn = key;
      lastPlan = now.plan;
      if (scene && !lost) {
        try {
          scene.render(now.plan, tick, bpm, { leftHanded: now.leftHanded, palette: now.palette, labels: now.labels, reduced: now.reduced, hand: now.showHand });
        } catch (error) {
          console.error('3D rendering failed', error);
          scene = null;
          setFailed(true);
        }
      }
      const step = now.plan.timeline.steps[stepAt(now.plan.timeline.steps, tick)];
      if (tab.current) drawTab(tab.current, now.plan.timeline, now.reduced && step ? step.tick : tick, now.palette);
    };
    const onLost = (e: Event) => { e.preventDefault(); lost = true; };
    const onRestored = () => { lost = false; };
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);
    run();
    return () => {
      cancelAnimationFrame(frame);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      scene?.dispose();
    };
  }, [skin, plan.rows, plan.capo]);

  return (
    <div className={`cinematic${className ? ` ${className}` : ''}`} data-testid="cinematic" data-skin={skin} data-theme={theme} data-left={leftHanded} style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', minHeight: 320, background: palette.bg, ...style }}>
      {showTab && <canvas ref={tab} role="img" aria-label="Scrolling tablature" style={{ display: 'block', width: '100%', height: 164, flex: 'none' }} />}
      <canvas ref={neck} role="img" aria-label={`3D guitar neck with a suggested fretting hand${timeline.capo ? `, capo on fret ${timeline.capo}` : ''}`} style={{ display: failed ? 'none' : 'block', width: '100%', flex: 1, minHeight: 0 }} />
      {failed && <p role="status" style={{ margin: 'auto', color: '#d9d4ca' }}>The 3D view is not available on this device.</p>}
    </div>
  );
}
