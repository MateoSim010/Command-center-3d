import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import type { ModelKind, SceneColor, SceneSpec } from './scene.js';

/**
 * The 3D engine for explanations and model files (M44, TDR 0050), loaded only when something is
 * shown in 3D. Draws on demand (no loop unless the view turns). Model files are parsed from
 * bytes already in the page: a glTF that points to other files is refused, never fetched.
 */

export interface LabelSpot {
  text: string;
  x: number;
  y: number;
  visible: boolean;
}

export interface ModelInfo {
  triangles: number;
  size: [number, number, number];
}

export class ModelError extends Error {
  constructor(readonly code: 'external' | 'unsupported' | 'empty' | 'unreadable') {
    super(code);
  }
}

const SLOT: Record<SceneColor, string> = {
  blue: '--acc-series-1',
  orange: '--acc-series-2',
  aqua: '--acc-series-3',
  yellow: '--acc-series-4',
  magenta: '--acc-series-5',
  green: '--acc-series-6',
  gray: '--acc-muted',
};

export function createViewer(
  canvas: HTMLCanvasElement,
  opts: { onFrame: (labels: LabelSpot[]) => void },
) {
  const css = getComputedStyle(canvas);
  const cssColor = (name: string, fallback: string) =>
    new THREE.Color(css.getPropertyValue(name).trim() || fallback);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 10_000);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = false;
  controls.listenToKeyEvents(canvas);
  controls.keyPanSpeed = 20;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x444455, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(3, 5, 4);
  scene.add(sun);
  const content = new THREE.Group();
  scene.add(content);
  let labels: { text: string; at: THREE.Vector3 }[] = [];
  let home = { position: new THREE.Vector3(3, 3, 3), target: new THREE.Vector3() };
  let turning = false;
  let frame = 0;
  let disposed = false;

  const render = () => {
    if (disposed) return;
    renderer.render(scene, camera);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    opts.onFrame(
      labels.map((l) => {
        const p = l.at.clone().project(camera);
        return {
          text: l.text,
          x: ((p.x + 1) / 2) * w,
          y: ((1 - p.y) / 2) * h,
          visible: p.z > -1 && p.z < 1 && Math.abs(p.x) <= 1.05 && Math.abs(p.y) <= 1.05,
        };
      }),
    );
  };
  const loop = () => {
    if (!turning || disposed) return;
    controls.update();
    render();
    frame = requestAnimationFrame(loop);
  };
  controls.addEventListener('change', () => {
    if (!turning) render();
  });

  const clear = () => {
    content.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) {
        const shape = o as THREE.Mesh<THREE.BufferGeometry, THREE.Material | THREE.Material[]>;
        shape.geometry.dispose();
        const mats = Array.isArray(shape.material) ? shape.material : [shape.material];
        mats.forEach((m) => m.dispose());
      }
    });
    content.clear();
    labels = [];
  };

  /** Points the camera at the content from a three-quarter view, at a fitting distance. */
  const frameContent = () => {
    const box = new THREE.Box3().setFromObject(content);
    if (box.isEmpty()) box.set(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const r = Math.max(sphere.radius, 0.001);
    const dist = (r / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2))) * 1.1;
    const dir = new THREE.Vector3(1, 0.8, 1.2).normalize();
    home = {
      position: sphere.center.clone().addScaledVector(dir, dist),
      target: sphere.center.clone(),
    };
    camera.near = dist / 1000;
    camera.far = dist * 100;
    camera.updateProjectionMatrix();
    controls.minDistance = r * 0.2;
    controls.maxDistance = dist * 10;
    resetView();
    return box;
  };

  function resetView() {
    camera.position.copy(home.position);
    controls.target.copy(home.target);
    controls.update();
    render();
  }

  const material = (color: THREE.Color, opacity = 1) =>
    new THREE.MeshStandardMaterial({
      color,
      roughness: 0.55,
      metalness: 0.05,
      transparent: opacity < 1,
      opacity,
    });

  return {
    showScene(spec: SceneSpec) {
      clear();
      const colors = Object.keys(SLOT) as SceneColor[];
      spec.objects.forEach((o, i) => {
        const r = o.radius ?? 0.5;
        const h = o.height ?? 1;
        const geometry =
          o.shape === 'box'
            ? new THREE.BoxGeometry(...(o.size ?? [1, 1, 1]))
            : o.shape === 'sphere'
              ? new THREE.SphereGeometry(r, 32, 16)
              : o.shape === 'cylinder'
                ? new THREE.CylinderGeometry(r, r, h, 32)
                : o.shape === 'cone'
                  ? new THREE.ConeGeometry(r, h, 32)
                  : o.shape === 'torus'
                    ? new THREE.TorusGeometry(r, r * 0.3, 16, 48)
                    : new THREE.PlaneGeometry(o.size?.[0] ?? 2, o.size?.[1] ?? 2).rotateX(
                        -Math.PI / 2,
                      );
        const color = cssColor(SLOT[o.color ?? colors[i % 6]!], '#8a8fa0');
        const mesh = new THREE.Mesh(geometry, material(color, o.opacity));
        if (o.shape === 'plane') mesh.material.side = THREE.DoubleSide;
        mesh.position.set(...o.at);
        if (o.rotate)
          mesh.rotation.set(
            ...(o.rotate.map(THREE.MathUtils.degToRad) as [number, number, number]),
          );
        content.add(mesh);
        if (o.label) {
          const top = new THREE.Box3().setFromObject(mesh);
          labels.push({ text: o.label, at: new THREE.Vector3(o.at[0], top.max.y, o.at[2]) });
        }
      });
      for (const a of spec.arrows) {
        const from = new THREE.Vector3(...a.from);
        const to = new THREE.Vector3(...a.to);
        const len = from.distanceTo(to);
        if (len === 0) continue;
        const arrow = new THREE.ArrowHelper(
          to.clone().sub(from).normalize(),
          from,
          len,
          cssColor(SLOT[a.color ?? 'gray'], '#8a8fa0'),
          Math.min(0.3 * len, 0.4),
          Math.min(0.15 * len, 0.2),
        );
        content.add(arrow);
        if (a.label) labels.push({ text: a.label, at: from.clone().add(to).multiplyScalar(0.5) });
      }
      const box = frameContent();
      // A faint floor grid gives a sense of up and size.
      const span = Math.max(...box.getSize(new THREE.Vector3()).toArray(), 1) * 2;
      const grid = new THREE.GridHelper(
        span,
        10,
        cssColor('--acc-border', '#232733'),
        cssColor('--acc-border', '#232733'),
      );
      grid.position.y = box.min.y;
      content.add(grid);
      render();
    },

    async showModel(bytes: ArrayBuffer, kind: ModelKind): Promise<ModelInfo> {
      clear();
      let object: THREE.Object3D;
      const blocked: string[] = [];
      const manager = new THREE.LoadingManager();
      // Only what is inside the file itself: anything else would be a request to some address.
      manager.setURLModifier((url) => {
        if (url.startsWith('data:') || url.startsWith('blob:')) return url;
        blocked.push(url);
        return 'data:application/octet-stream;base64,';
      });
      try {
        if (kind === 'stl') {
          const geometry = new STLLoader(manager).parse(bytes);
          geometry.computeVertexNormals();
          object = new THREE.Mesh(geometry, material(cssColor('--acc-series-1', '#338ced')));
        } else if (kind === 'obj') {
          object = new OBJLoader(manager).parse(new TextDecoder().decode(bytes));
          object.traverse((o) => {
            if (o instanceof THREE.Mesh)
              o.material = material(cssColor('--acc-series-1', '#338ced'));
          });
        } else {
          if (kind === 'gltf') {
            const json = JSON.parse(new TextDecoder().decode(bytes)) as {
              buffers?: { uri?: string }[];
              images?: { uri?: string }[];
            };
            const outside = [...(json.buffers ?? []), ...(json.images ?? [])].some(
              (b) => b.uri !== undefined && !b.uri.startsWith('data:'),
            );
            if (outside) throw new ModelError('external');
          }
          const gltf = await new GLTFLoader(manager).parseAsync(bytes, '');
          object = gltf.scene;
        }
      } catch (err) {
        if (err instanceof ModelError) throw err;
        const message = err instanceof Error ? err.message : '';
        throw new ModelError(
          /extension|draco|meshopt|ktx/i.test(message) ? 'unsupported' : 'unreadable',
        );
      }
      if (blocked.length) throw new ModelError('external');
      content.add(object);
      let triangles = 0;
      object.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          const g = o.geometry as THREE.BufferGeometry;
          triangles += (g.index ? g.index.count : (g.attributes.position?.count ?? 0)) / 3;
        }
      });
      if (triangles === 0) throw new ModelError('empty');
      const box = frameContent();
      const size = box.getSize(new THREE.Vector3());
      render();
      return { triangles: Math.round(triangles), size: [size.x, size.y, size.z] };
    },

    resetView,

    setTurning(on: boolean) {
      turning = on;
      controls.autoRotate = on;
      controls.autoRotateSpeed = 1.2;
      cancelAnimationFrame(frame);
      if (on) loop();
    },

    resize(width: number, height: number) {
      renderer.setSize(width, height, false);
      camera.aspect = width / Math.max(height, 1);
      camera.updateProjectionMatrix();
      render();
    },

    dispose() {
      disposed = true;
      cancelAnimationFrame(frame);
      controls.dispose();
      clear();
      renderer.dispose();
    },
  };
}

export type Viewer = ReturnType<typeof createViewer>;

export function hasWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') ?? c.getContext('webgl'));
  } catch {
    return false;
  }
}
