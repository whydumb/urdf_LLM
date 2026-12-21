import * as T from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { Robot } from "./rig";

export const views = ["원근 보기", "정면", "우측면", "후면", "위에서"] as const;
export type View = (typeof views)[number];

export function disposeTree(root: T.Object3D) {
  const mats = new Set<T.Material>();
  root.traverse((obj) => {
    if (!(obj instanceof T.Mesh || obj instanceof T.Line)) return;
    obj.geometry.dispose();
    if (obj instanceof T.InstancedMesh) obj.dispose();
    for (const m of [obj.material].flat()) mats.add(m);
  });
  mats.forEach((m) => {
    Object.values(m).forEach((v) => {
      if (v instanceof T.Texture) v.dispose();
    });
    m.dispose();
  });
}

export function createScene(host: HTMLElement, robot: Robot, onSelect: (index: number) => void) {
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false });
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(31, 1, 0.01, 80);
  const canvas = renderer.domElement;
  canvas.setAttribute("aria-label", robot.name + " 3D 관절 편집 화면");
  host.prepend(canvas);
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.95;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = false;
  controls.maxPolarAngle = Math.PI * 0.94;
  controls.minDistance = 0.5;
  controls.maxDistance = 11;
  controls.zoomSpeed = 0.8;
  const room = new RoomEnvironment();
  const pmrem = new T.PMREMGenerator(renderer);
  const env = pmrem.fromScene(room, 0.04);
  scene.environment = env.texture;
  scene.environmentIntensity = 0.76;
  room.dispose();
  pmrem.dispose();
  scene.add(new T.HemisphereLight(0xf6f8ff, 0xd6e1f4, 0.85));
  const sun = new T.DirectionalLight(0xfffafa, 2.05);
  sun.position.set(2.7, 4.6, 2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { top: 2, bottom: -2, left: -2, right: 2, near: 0.1, far: 15 });
  sun.shadow.normalBias = 0.003;
  scene.add(sun);
  const rim = new T.DirectionalLight(0xe6edff, 2.2);
  rim.position.set(-3, 1, -2);
  scene.add(rim);
  const grid = new T.GridHelper(22, 110, 0x98accc, 0xbcc9dd);
  grid.material.opacity = 0.59;
  grid.material.toneMapped = false;
  grid.material.transparent = true;
  grid.position.y = -0.003;
  scene.add(grid);
  scene.fog = new T.FogExp2(0xf0f4fa, 0.158);
  const floor = new T.Mesh(
    new T.PlaneGeometry(24, 24),
    new T.ShadowMaterial({ color: 0x354363, opacity: 0.19 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  const shadowCanvas = document.createElement("canvas");
  shadowCanvas.width = shadowCanvas.height = 128;
  const ctx = shadowCanvas.getContext("2d")!;
  const grad = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, "#1c2a4f85");
  grad.addColorStop(0.45, "#1d315932");
  grad.addColorStop(1, "#23325200");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const shadow = new T.Mesh(
    new T.PlaneGeometry(0.86, 1.18),
    new T.MeshBasicMaterial({
      map: new T.CanvasTexture(shadowCanvas),
      transparent: true,
      depthWrite: false,
      fog: false,
    }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.0005;
  scene.add(shadow);

  const root = robot.root;
  const wrapper = new T.Group();
  wrapper.add(root);
  scene.add(wrapper);
  const meshes: T.Mesh[] = [];
  const originals = new Set<T.Material>();
  const wire = new T.MeshBasicMaterial({
    color: 0x4558ac,
    wireframe: true,
    fog: false,
    transparent: true,
    opacity: 0.42,
  });
  const normals = new Map<T.Mesh, T.Material | T.Material[]>();
  root.traverse((obj) => {
    if (!(obj instanceof T.Mesh) || obj instanceof T.InstancedMesh) return;
    obj.castShadow = true;
    obj.receiveShadow = true;
    if (robot.id === "g1" || robot.id === "darwin") {
      const mat = obj.material;
      originals.add(mat);
      const dark =
        robot.id === "g1"
          ? mat.color.r < 0.4
          : /HEAD|BODY|ANKLE|NECK|ARM_HIGH/i.test(obj.parent?.parent?.name || "");
      obj.material = new T.MeshStandardMaterial({
        color: dark ? 0x202635 : 0xb4bece,
        side: T.DoubleSide,
        roughness: dark ? 0.32 : 0.36,
        metalness: dark ? 0.48 : 0.35,
        fog: false,
      });
    } else {
      for (const m of [obj.material].flat()) m.fog = false;
    }
    obj.geometry.computeBoundingBox();
    normals.set(obj, obj.material);
    meshes.push(obj);
  });
  originals.forEach((m) => m.dispose());
  const bounds = new T.Box3(),
    box = new T.Box3();
  function measure() {
    root.updateWorldMatrix(true, true);
    bounds.makeEmpty();
    for (const m of meshes) {
      if (m.geometry.boundingBox)
        bounds.union(box.copy(m.geometry.boundingBox).applyMatrix4(m.matrixWorld));
    }
    return bounds;
  }
  const size = measure().getSize(new T.Vector3());
  const span = Math.max(size.x, size.y, size.z) || 1;
  const scale = 1.65 / span;
  root.scale.multiplyScalar(scale);
  const center = measure().getCenter(new T.Vector3());
  wrapper.position.set(-center.x, -bounds.min.y, -center.z);
  const target = new T.Vector3(0, Math.max(0.28, (size.y * scale) / 2), 0);
  let selected = -1,
    scheduled = 0;
  const marker = host.querySelector<HTMLElement>("[data-marker]")!;

  const v = new T.Vector3(),
    inverse = new T.Quaternion();
  function draw() {
    scheduled = 0;
    renderer.render(scene, camera);
    const anchor = robot.anchors[selected];
    if (anchor) {
      anchor.getWorldPosition(v).project(camera);
      marker.style.left = (v.x + 1) * 50 + "%";
      marker.style.top = (1 - v.y) * 50 + "%";
      marker.hidden = Math.abs(v.z) > 1;
    } else marker.hidden = true;
    inverse.copy(camera.quaternion).invert();
    const axes = host.querySelectorAll<SVGLineElement>("[data-line]");
    const letters = host.querySelectorAll<SVGTextElement>("[data-axis]");
    axes.forEach((line, i) => {
      v.set(i === 0 ? 1 : 0, i === 2 ? 1 : 0, i === 1 ? -1 : 0).applyQuaternion(inverse);
      line.setAttribute("x2", String(35 + v.x * 21));
      line.setAttribute("y2", String(35 - v.y * 21));
      letters[i].setAttribute("x", String(35 + v.x * 29));
      letters[i].setAttribute("y", String(35 - v.y * 29 + 3));
      letters[i].style.opacity = Math.abs(v.z) > 0.97 ? "0" : "1";
    });
  }
  function invalidate() {
    if (!scheduled) scheduled = requestAnimationFrame(draw);
  }
  function pose(q: number[], index: number) {
    robot.setPose(q);
    if (robot.id === "g1" || robot.id === "darwin") wrapper.position.y -= measure().min.y;
    selected = index;
    invalidate();
  }
  let view: View = "원근 보기";
  function fit(next: View = view) {
    view = next;
    const dirs = [
      [1, 0.24, 0.43],
      [1, 0.03, 0],
      [0, 0.03, 1],
      [-1, 0.03, 0],
      [0.001, 1, 0],
    ];
    const distance = 4.13 / Math.min(1, Math.max(0.2, camera.aspect * 1.51));
    camera.position
      .fromArray(dirs[views.indexOf(view)])
      .normalize()
      .multiplyScalar(distance)
      .add(target);
    controls.target.copy(target);
    controls.update();
    invalidate();
  }
  function resize() {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    invalidate();
  }
  resize();
  fit();
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  controls.addEventListener("change", invalidate);
  const down = new T.Vector2();
  function start(e: PointerEvent) {
    down.set(e.clientX, e.clientY);
  }
  function pick(e: PointerEvent) {
    if (e.button !== 0 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
    const rect = canvas.getBoundingClientRect();
    const mouse = new T.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      1 - ((e.clientY - rect.top) / rect.height) * 2,
    );
    const ray = new T.Raycaster();
    ray.setFromCamera(mouse, camera);
    let part: T.Object3D | null = ray.intersectObjects(meshes, false)[0]?.object ?? null;
    while (part) {
      const i = robot.anchors.indexOf(part);
      if (i >= 0) {
        onSelect(i);
        return;
      }
      part = part.parent;
    }
  }
  canvas.addEventListener("pointerdown", start);
  canvas.addEventListener("pointerup", pick);
  return {
    pose,
    fit,
    grid(show: boolean) {
      grid.visible = show;
      invalidate();
    },
    wire(enabled: boolean) {
      normals.forEach((mat, m) => (m.material = enabled ? wire : mat));
      invalidate();
    },
    image() {
      scene.background = new T.Color(0xf0f4fa);
      renderer.render(scene, camera);
      const png = canvas.toDataURL("image/png");
      scene.background = null;
      invalidate();
      return png;
    },
    dispose() {
      cancelAnimationFrame(scheduled);
      observer.disconnect();
      canvas.removeEventListener("pointerdown", start);
      canvas.removeEventListener("pointerup", pick);
      controls.removeEventListener("change", invalidate);
      controls.dispose();
      sun.shadow.dispose();
      normals.forEach((mat, m) => (m.material = mat));
      wire.dispose();
      env.dispose();
      disposeTree(scene);
      renderer.dispose();
      canvas.remove();
    },
  };
}
