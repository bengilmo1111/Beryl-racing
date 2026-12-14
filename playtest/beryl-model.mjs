// Guard the player-only body cache and geometry lifetime across race restarts.
import { readFile } from 'node:fs/promises';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Box3, Vector3 } from 'three';
import { prepareCoachwork } from '../src/render3d/berylCoachwork.js';
import assert from 'node:assert/strict';
import { buildBeryl, resetBerylGeometry } from '../src/render3d/beryl.js';
import { applyBerylPhotoPass } from '../src/render3d/berylPhotoPass.js';
const traffic = buildBeryl({ identity: false, bodyColor: 0xdd4444 });
const shell = traffic.chassis.getObjectByName('body-shell').geometry;
const original = Array.from(shell.attributes.position.array);
const player = applyBerylPhotoPass(buildBeryl({ photoBody: true }));
assert.notEqual(player.chassis.getObjectByName('body-shell').geometry, shell);
assert.deepEqual(Array.from(shell.attributes.position.array), original);
assert.equal(traffic.chassis.getObjectByName('body-shell').material.color.getHex(), 0xdd4444);
assert.equal(buildBeryl({identity:false}).chassis.getObjectByName('body-shell').geometry, shell);
assert.equal(player.chassis.getObjectByName('generic-rear-plate').visible, false);
assert.equal(player.chassis.getObjectByName('generic-rear-lettering').visible, false);
for (const rig of [traffic, player]) rig.root.traverse(o => {
  if (!o.isMesh) return;
  for (const attr of Object.values(o.geometry.attributes)) {
    assert.ok(attr.array.every(Number.isFinite), `Non-finite ${o.name} geometry`);
  }
});
// The new shape variant must not survive disposal at race teardown.
resetBerylGeometry();
const restarted = applyBerylPhotoPass(buildBeryl({photoBody:true}));
assert.notEqual(restarted.chassis.getObjectByName('body-shell').geometry,
  player.chassis.getObjectByName('body-shell').geometry);
assert.notEqual(buildBeryl().chassis.getObjectByName('body-shell').geometry, shell);
console.log('Beryl model PASS: player isolation, rear details, finite buffers and restart cache');

const bytes = await readFile(new URL('../public/assets/beryl-body.glb', import.meta.url));
const { scene } = await new GLTFLoader().parseAsync(bytes.buffer, '');
const coachwork = prepareCoachwork(scene);
assert.ok(coachwork.length <= 12, 'Batch Blender fittings by finish');
const triangles = coachwork.reduce((n, part) => n + part.geometry.index.count / 3, 0);
assert.ok(triangles < 40000, 'Player body geometry budget');
const makePlayer = () => applyBerylPhotoPass(buildBeryl({ coachwork }));
const imported = makePlayer();
assert.equal(imported.chassis.userData.coachwork, 'Blender');
assert.equal(imported.wheels.length, 4);
for (let i = 0; i < 4; i++) {
  const wheel = imported.wheels[i];
  assert.ok(wheel.position.equals(player.wheels[i].position));
  assert.equal(wheel.userData.steers, i < 2);
}
for (const name of ['MGS3-plate', 'front-MGS3-plate', 'Minor-1000-badge', 'sailor-and-signature']) {
  assert.ok(imported.chassis.getObjectByName(name)?.visible, name);
}
imported.root.updateMatrixWorld(true);
const bounds = new Box3().setFromObject(imported.chassis, true);
for (const wheel of imported.wheels) bounds.expandByObject(wheel, true);
const size = bounds.getSize(new Vector3());
assert.ok(size.x > 90 && size.x < 105 && size.y > 88 && size.y < 96 && size.z > 220 && size.z < 240);
imported.root.traverse(o => {
  if (!o.isMesh) return;
  for (const attr of Object.values(o.geometry.attributes)) assert.ok(attr.array.every(Number.isFinite));
  o.geometry.dispose();
});
assert.notEqual(makePlayer().chassis.getObjectByName('body-shell').geometry,
  imported.chassis.getObjectByName('body-shell').geometry);
console.log('Blender Beryl PASS', triangles, 'triangles in', coachwork.length, 'body meshes');
