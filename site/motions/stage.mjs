import * as T from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { makeDarwin } from "../../walk-lab/soccer/pitch.mjs";

function floor() {
  // World-space lines fade with distance. The starting position stays marked
  // even when following a clip that takes several steps.
  const mat = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    vertexShader: `varying vec2 p;
      void main(){p=position.xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `varying vec2 p;
      float line(float dist) {return 1.-smoothstep(0.,max(fwidth(dist),0.0001),abs(dist));}
      void main(){
        vec2 v=p*10.;
        vec2 d=abs(fract(v+.5)-.5)/max(fwidth(v),vec2(.001));
        float g=1.-min(1.,min(d.x,d.y));
        float r=length(p);
        float ring=line(r-.36)+.45*line(r-.375);
        float axes=max(line(p.x),line(p.y));
        float fade=1.-smoothstep(.22,1.85,r);
        float opacity=(.13*g+.14*axes+.6*ring)*fade;
        gl_FragColor=vec4(mix(vec3(.55,.71,.97),vec3(.32,.61,1.),min(1.,ring)),opacity);
      }`,
  });
  return new T.Mesh(new T.PlaneGeometry(6, 6), mat);
}

export function stage(canvas, model) {
  const renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(31, 1, 0.01, 12);
  camera.up.set(0, 0, 1);
  const orbit = new OrbitControls(camera, canvas);
  orbit.enablePan = false;
  orbit.minDistance = 0.48;
  orbit.maxDistance = 2.6;
  orbit.maxPolarAngle = Math.PI * 0.495;
  const key = new T.DirectionalLight(0xfff8ee, 2.45);
  key.position.set(1.35, -0.85, 2.1);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -1.15, right: 1.15, top: 1.15, bottom: -1.15, near: 0.1, far: 6 });
  key.shadow.normalBias = 0.00065;
  key.shadow.bias = -0.00015;
  const rim = new T.DirectionalLight(0x92bdff, 4);
  rim.position.set(-0.6, 1, 1.15);
  scene.add(key, rim, new T.HemisphereLight(0xf6faff, 0x9fb8ea, 1.8), floor());
  const shadow = new T.Mesh(new T.PlaneGeometry(6, 6), new T.ShadowMaterial({ opacity: 0.56 }));
  shadow.position.z = 0.0005;
  shadow.receiveShadow = true;
  shadow.renderOrder = 1;
  scene.add(shadow);
  const groups = makeDarwin(scene, model, 0x3561ed);
  const feet = [groups[14], groups[20]].map((obj) => {
    const m = new T.Mesh(
      new T.PlaneGeometry(0.27, 0.19),
      new T.ShaderMaterial({
        depthWrite: false,
        transparent: true,
        vertexShader:
          "varying vec2 v;void main(){v=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}",
        fragmentShader:
          "varying vec2 v;void main(){gl_FragColor=vec4(.0,.02,.075,.84*pow(max(0.,1.-2.*distance(v,vec2(.5))),1.5));}",
      }),
    );
    m.renderOrder = 2;
    scene.add(m);
    return { obj, m };
  });
  const root = new T.Vector3(0, 0, 0.227);
  const rotation = new T.Quaternion();
  let angle = "orbit",
    ready = false;
  function draw() {
    if (ready) renderer.render(scene, camera);
  }
  function view(name) {
    angle = name;
    const dir = name === "front" ? [1, 0, 0.095] : name === "side" ? [0, -1, 0.1] : [1, -0.59, 0.31];
    orbit.target.copy(root);
    camera.position
      .fromArray(dir)
      .normalize()
      .multiplyScalar(1.19 * Math.max(1, 0.97 / camera.aspect))
      .add(root);
    orbit.update();
    draw();
  }
  function resize() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    view(angle);
  }
  resize();
  new ResizeObserver(resize).observe(canvas);
  orbit.addEventListener("change", draw);
  const stride = groups.length * 7;
  function show({ poses, dt }, time) {
    const f = time / dt,
      frame = Math.min(Math.floor(f), poses.length / stride - 2),
      a = f - frame;
    for (const [i, g] of groups.entries()) {
      const u = frame * stride + i * 7,
        v = u + stride;
      for (let d = 0; d < 3; d++) g.position.setComponent(d, poses[u + d] * (1 - a) + poses[v + d] * a);
      g.quaternion.set(poses[u + 4], poses[u + 5], poses[u + 6], poses[u + 3]).normalize();
      g.quaternion.slerp(rotation.set(poses[v + 4], poses[v + 5], poses[v + 6], poses[v + 3]).normalize(), a);
    }
    for (const { obj, m } of feet) {
      m.position.set(obj.position.x, obj.position.y, 0.0008);
      m.visible = obj.position.z < 0.08;
    }
    const torso = groups[0].position;
    root.set(torso.x * 0.84, torso.y * 0.84, 0.227);
    camera.position.sub(orbit.target).add(root);
    orbit.target.copy(root);
    ready = true;
    draw();
  }
  return { show, view, stride };
}
