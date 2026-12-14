// Blender panels in metres. Keep an unrendered template for restarts and
// give each race its own buffers, disposed alongside the rest of RaceWorld.
import { CubeTexture, DataTexture, MixOperation, SRGBColorSpace, DoubleSide, Mesh, MeshPhongMaterial, Float32BufferAttribute } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { UNITS_PER_METRE } from '../scale.js';

export async function loadCoachwork(url) {
  return prepareCoachwork((await new GLTFLoader().loadAsync(url)).scene);
}

export function prepareCoachwork(scene) {
  const batches = new Map();
  // Keep the surfaces used by the decal raycasts separate. Batch the other
  // fittings by finish instead of submitting every door pull and seal.
  const targets = ['body-shell', 'cabin-shell', 'rear-window', 'wing'];
  scene.updateMatrixWorld(true);
  scene.traverse(object => {
    if (!object.isMesh) return;
    const geometry = object.geometry.clone().applyMatrix4(object.matrixWorld);
    // The root already applies Beryl's narrow track to the wheel rig.
    geometry.scale(UNITS_PER_METRE / .86, UNITS_PER_METRE, UNITS_PER_METRE);
    const name = /^(Front|Rear)_wing/.test(object.name) ? 'wing' : object.name;
    const finish = object.material.name;
    if (finish === 'Glass') {
      const pos = geometry.attributes.position;
      const tint = [];
      for (let i = 0; i < pos.count; i++) {
        const t = Math.min(1, Math.max(0, (pos.getY(i) - 63) / 21));
        tint.push(.025 + .12*t, .055 + .25*t, .075 + .32*t);
      }
      geometry.setAttribute('color', new Float32BufferAttribute(tint, 3));
    }
    const key = targets.includes(name) ? name : finish;
    if (!batches.has(key)) batches.set(key, { finish, geometries: [] });
    batches.get(key).geometries.push(geometry);
  });
  const parts = [];
  for (const [name, { finish, geometries }] of batches) {
    const geometry = geometries.length === 1 ? geometries[0] : mergeGeometries(geometries);
    if (!geometry) throw new Error('Incompatible panels for ' + name);
    parts.push({ name, geometry, finish });
  }
  for (const key of targets) {
    if (!batches.has(key)) throw new Error('Missing panel ' + key);
  }
  return parts;
}

export function fitCoachwork(chassis, parts, materials) {
  const finishes = {
    Enamel: materials.body, Brightwork: materials.chrome, Coachline: materials.accent,
    Glass: materials.glass,
    Rubber: new MeshPhongMaterial({ color: 0x1d3037, shininess: 18 }),
    'Panel gap': new MeshPhongMaterial({ color: 0x09627a }),
  };
  for (const { name, geometry, finish } of parts) {
    const mesh = new Mesh(geometry.clone(), finishes[finish] || materials.body);
    mesh.material.side = DoubleSide;
    mesh.userData.coachwork = true;
    mesh.name = name;
    chassis.add(mesh);
  }
  chassis.userData.coachwork = 'Blender';
}

// A small static sky/ground probe. Reflections move with the camera without
// six extra scene renders per frame. This is shared by all player finishes.
export function addReflections(rig) {
  const size = 64;
  const faces = [];
  for (let face = 0; face < 6; face++) {
    const pixels = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
      const u = ((i % size) + .5) * 2 / size - 1;
      const v = (Math.floor(i / size) + .5) * 2 / size - 1;
      const y = (face === 2 ? 1 : face === 3 ? -1 : -v) / Math.hypot(u, v, 1);
      const sky = Math.max(0, 1 - y);
      const horizon = Math.exp(-((y - .08) ** 2) / .012);
      const colour = y < -.18 ? [36, 43, 49] : y < -.04 ? [10, 16, 21]
        : [55 + 78*sky, 117 + 52*sky, 180 + 22*sky].map(c => c + (252-c)*horizon);
      pixels.set([...colour, 255], i * 4);
    }
    faces.push(new DataTexture(pixels, size, size));
  }
  const env = new CubeTexture(faces);
  env.colorSpace = SRGBColorSpace;
  env.needsUpdate = true;
  rig.root.traverse(({ material }) => {
    if (!material?.isMeshPhongMaterial) return;
    const colour = material.color.getHex();
    const amount = colour === 0xdbe6e3 ? .86 : material.vertexColors ? .21
      : colour === 0x13bdf0 ? .105 : 0;
    if (!amount) return;
    material.envMap = env;
    material.combine = MixOperation;
    material.reflectivity = amount;
  });
  return env;
}
