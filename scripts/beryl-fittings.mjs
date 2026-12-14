// Send the actual game rig to Blender for the master file's preview collection.
// The game only loads the coachwork. The moving parts stay owned by Three.js.
import { readFileSync } from 'node:fs';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { buildBeryl } from '../src/render3d/beryl.js';
import { prepareCoachwork } from '../src/render3d/berylCoachwork.js';
import { applyBerylPhotoPass } from '../src/render3d/berylPhotoPass.js';
import { UNITS_PER_METRE } from '../src/scale.js';

const bytes = readFileSync(new URL('../public/assets/beryl-body.glb', import.meta.url));
const { scene } = await new GLTFLoader().parseAsync(bytes.buffer, '');
const rig = applyBerylPhotoPass(buildBeryl({ coachwork: prepareCoachwork(scene) }));
rig.root.updateMatrixWorld(true);
const parts = [];
for (const [i, group] of [rig.chassis, ...rig.wheels].entries()) {
  group.traverseVisible(mesh => {
    if (!mesh.isMesh || mesh.userData.coachwork) return;
    const geo = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
    const pos = Array.from(geo.attributes.position.array, n => n / UNITS_PER_METRE);
    parts.push({
      name: mesh.name || (i ? 'Wheel ' + i : 'Fitting'),
      wheel: i,
      pos,
      index: geo.index ? Array.from(geo.index.array) : Array.from({ length: pos.length / 3 }, (_, j) => j),
      uv: mesh.material.transparent ? Array.from(geo.attributes.uv.array) : null,
      colour: mesh.material.color.toArray(),
      hex: mesh.material.color.getHexString(),
    });
  });
}
process.stdout.write(JSON.stringify(parts));
