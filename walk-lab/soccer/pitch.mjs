import * as T from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export function bytes(text) {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

// Z is up throughout the recorder and the renderer.
function field() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 2048;
  const c = canvas.getContext("2d");
  c.translate(1024, 1024);
  c.scale(512, 512);
  for (let i = -10; i < 10; i++) {
    c.fillStyle = i % 2 ? "#377e73" : "#34796f";
    c.fillRect(i * 0.25, -2, 0.251, 4);
  }
  c.lineWidth = 0.009;
  c.strokeStyle = "#dafff1b8";
  c.beginPath();
  c.arc(0.115, 0, 0.5, 0, 2 * Math.PI);
  c.stroke();
  c.beginPath();
  c.moveTo(0.115, -2);
  c.lineTo(0.115, 2);
  c.stroke();
  c.strokeRect(-0.92, -0.82, 2.52, 1.64);
  c.fillStyle = "#dffff1";
  c.beginPath();
  c.arc(0.115, 0, 0.012, 0, Math.PI * 2);
  c.fill();
  // Minor tick marks along a ten-centimetre ruler on the turf.
  for (let i = -5; i <= 11; i++) {
    c.fillStyle = "#cffaea99";
    c.fillRect(i * 0.1, -0.31, 0.002, i % 5 === 0 ? 0.022 : 0.011);
  }
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.offset.set(-1.5, -1.5);
  texture.anisotropy = 4;
  texture.repeat.set(4, 4);
  const pitch = new T.Mesh(
    new T.PlaneGeometry(16, 16),
    new T.MeshStandardMaterial({ map: texture, roughness: 1 }),
  );
  pitch.receiveShadow = true;
  return pitch;
}

function ballMesh(radius) {
  const shape = new T.SphereGeometry(radius, 108, 68);
  const pos = shape.getAttribute("position");
  const axes = new T.IcosahedronGeometry(1, 0).getAttribute("position");
  const points = [];
  for (let i = 0; i < axes.count; i++) {
    const direction = new T.Vector3().fromBufferAttribute(axes, i);
    if (!points.some((v) => v.distanceToSquared(direction) < 1e-6)) points.push(direction);
  }
  const colors = [];
  const n = new T.Vector3();
  const paint = new T.Color();
  for (let i = 0; i < pos.count; i++) {
    n.fromBufferAttribute(pos, i).normalize();
    const [first, second] = points.map((p) => n.dot(p)).sort((a, b) => b - a);
    paint.set(first > 0.93 ? 0x222839 : first - second < 0.028 ? 0xdd5016 : 0xff8327);
    colors.push(...paint.toArray());
  }
  shape.setAttribute("color", new T.Float32BufferAttribute(colors, 3));
  const mesh = new T.Mesh(shape, new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.59 }));
  mesh.castShadow = true;
  return mesh;
}

export function makeDarwin(scene, data, shell = 0x2246a2) {
  return data.bodies.map(({ name, parts }) => {
    const group = new T.Group();
    for (const { tris, rgba } of parts) {
      const p = Float32Array.from(new Int16Array(bytes(tris).buffer), (n) => n / data.meshScale);
      const geometry = new T.BufferGeometry();
      geometry.setAttribute("position", new T.BufferAttribute(p, 3));
      const dark = /NECK|ARM_HIGH|ANKLE1|THIGH1|PELVIS/.test(name) || rgba[0] < 0.1;
      const blue = /BODY|HEAD|ANKLE2/.test(name);
      const material = new T.MeshStandardMaterial({
        color: dark ? 0x273342 : blue ? shell : 0xe9eff7,
        roughness: 0.43,
        metalness: 0.16,
        side: T.DoubleSide,
      });
      const m = new T.Mesh(toCreasedNormals(geometry, 0.55), material);
      m.castShadow = m.receiveShadow = true;
      group.add(m);
    }
    scene.add(group);
    return group;
  });
}

export function pitch(canvas, data) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  const scene = new T.Scene();
  scene.background = new T.Color(0xdaede8);
  scene.fog = new T.FogExp2(0xe6f4fe, 0.13);
  scene.add(field());
  const camera = new T.PerspectiveCamera(29, 1, 0.012, 14);
  camera.up.set(0, 0, 1);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.minDistance = 0.52;
  controls.maxDistance = 3.7;
  controls.maxPolarAngle = Math.PI * 0.47;
  const light = new T.DirectionalLight(0xfff8e8, 2.35);
  light.position.set(-0.9, -1, 2.2);
  light.castShadow = true;
  light.shadow.mapSize.set(1024, 1024);
  Object.assign(light.shadow.camera, { left: -1.1, right: 1.1, bottom: -1.1, top: 1.1, near: 0.1, far: 5 });
  light.shadow.normalBias = 0.0007;
  light.shadow.bias = -0.00013;
  light.shadow.radius = 3;
  scene.add(light);
  const fill = new T.DirectionalLight(0xf1f4ff, 1.4);
  fill.position.set(1.1, 0.7, 1.4);
  scene.add(new T.HemisphereLight(0xeaf3ff, 0xbedbcf, 1.55), fill);
  const groups = makeDarwin(scene, data);
  const ball = ballMesh(data.radius);
  groups.push(ball);
  scene.add(ball);

  const shadows = [groups[14], groups[20], ball].map((obj) => {
    const mat = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader:
        "varying vec2 v;void main(){v=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}",
      fragmentShader:
        "varying vec2 v;void main(){gl_FragColor=vec4(.01,.055,.09,.57*pow(max(0.,1.-2.*distance(v,vec2(.5))),1.6));}",
    });
    const m = new T.Mesh(new T.PlaneGeometry(obj === ball ? 0.147 : 0.255, obj === ball ? 0.147 : 0.19), mat);
    scene.add(m);
    return { obj, m };
  });
  let view = "angle", paired = false, current = null;
  let shift = 0,
    dolly = 1;
  function setView(which) {
    view = which;
    const dir =
      which === "top" ? [0.001, -0.003, 1] : which === "side" ? [0.001, -1, 0.12] : [0.64, -1, 0.46];
    controls.target.set(0.098 + shift, 0, which === "top" ? 0 : 0.205);
    camera.position
      .fromArray(dir)
      .normalize()
      .multiplyScalar((which === "top" ? 1.52 : 1.32) * dolly * Math.max(1, 0.97 / camera.aspect))
      .add(controls.target);
    controls.update();
    render();
  }
  function render() {
    if (!current) return;
    const {values, other, i, a} = current;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const mid = Math.floor(w / 2);
    renderer.setScissorTest(paired);
    // Both halves use identical view and tracking transforms.
    function draw(values, left, width) {
      pose(values,i,a);
      renderer.setViewport(left,0,width,h);
      renderer.setScissor(left,0,width,h);
      renderer.render(scene, camera);
    }
    if (paired && other) draw(other,0,mid);
    draw(values,paired ? mid : 0,paired ? w-mid : w);
  }
  function resize() {
    camera.aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight) / (paired ? 2 : 1);
    camera.updateProjectionMatrix();
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    setView(view);
  }
  resize();
  new ResizeObserver(resize).observe(canvas);
  controls.addEventListener("change", render);
  const rot = new T.Quaternion();
  function pose(values, i, a) {
    const stride = groups.length * 7;
    for (const [n, obj] of groups.entries()) {
      const k = i * stride + n * 7,
        j = k + stride;
      for (let d = 0; d < 3; d++)
        obj.position.setComponent(d, (values[k + d] * (1 - a) + values[j + d] * a) * 0.0001);
      obj.quaternion.set(values[k + 4], values[k + 5], values[k + 6], values[k + 3]).normalize();
      obj.quaternion.slerp(
        rot.set(values[j + 4], values[j + 5], values[j + 6], values[j + 3]).normalize(),
        a,
      );
    }
    for (const { obj, m } of shadows) m.position.set(obj.position.x, obj.position.y, 0.0006);
  }
  function sample(values, i, a, other) {
    current = {values, other, i, a};
    if (paired !== Boolean(other)) {
      paired = Boolean(other);
      resize();
    }
    const stride = groups.length*7;
    const at = (i+1)*stride - 7;
    const ballX = track => (track[at]*(1-a)+track[at+stride]*a)*.0001;
    const following = Math.max(0, Math.max(ballX(values),other ? ballX(other) : 0) - 0.196) * 0.52;
    const zoom = 1 + following * (camera.aspect < 1.25 ? 1.78 : 1.1);
    camera.position
      .sub(controls.target)
      .multiplyScalar(zoom / dolly)
      .add(controls.target);
    dolly = zoom;
    controls.target.x += following - shift;
    camera.position.x += following - shift;
    shift = following;
    render();
  }
  return { sample, setView };
}
