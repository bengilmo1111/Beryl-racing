import { tyreWalls } from '../manfeild.js';
import { buildOtakiCattle } from '../otakiCattle.js';
import { otakiBridgeBarriers } from '../otakiBridge.js';
import { fenceBarriers } from '../fenceBarriers.js';
import { crossesOtakiFinish } from '../otakiFinish.js';
import { remutakaBarriers, remutakaBankBarriers, bounceOffBarriers } from '../remutakaBarriers.js';
import { crossesSummitFinish } from '../remutakaSummit.js';
import Phaser from 'phaser';
import { readBestTime, writeBestTime } from '../storage.js';
import { installDrivingReport } from '../diagnostics.js';
import { WORLD, TRACK, COLORS, STORAGE_KEY } from '../config.js';
import { getSelectedTrack } from '../tracks.js';
import { buildTrack, distanceToCenterline, surfaceAt } from '../track.js';
import { scatterScenery } from '../scenery.js';
import { buildStructures, structureObstacles } from '../structures.js';
import { buildTraffic } from '../traffic.js';
import { buildRivals } from '../rivals.js';
import { eastbourneCoast } from '../coast.js';
import { coastalProfile } from '../coastalProfile.js';
import { crossesRsaFinish } from '../arrival.js';
import { metres } from '../scale.js';
import { summerTrees } from '../eastbourneSummer.js';
import { Terrain } from '../terrain.js';
import { Car } from '../entities/Car.js';
import { Hud } from '../ui/Hud.js';
import { createFullscreenButton } from '../ui/fullscreen.js';
import { TouchControls, isTouchDevice } from '../ui/TouchControls.js';
import { createSoundButton } from '../ui/soundButton.js';
import { createHomeButton } from '../ui/homeButton.js';
import { createHornButton } from '../ui/hornButton.js';
import { startMusic, unlockAudio, isMuted } from '../audio/sound.js';
import { EngineSound } from '../audio/EngineSound.js';
import { TyreSound } from '../audio/TyreSound.js';
import { Horn } from '../audio/Horn.js';
import { CAR } from '../config.js';
import { FONT, uiScale, isCompact, formatTime } from '../ui/format.js';
import { nearestRoadPose, roadAhead, buildRouteProgress } from '../driveRoute.js';
import { showCoastalResults } from '../ui/CoastalResults.js';
import { chooseRecoveryPose, rememberSafeRecovery, missedCheckpoint } from '../recovery.js';
import { readBestSplits, writeBestSplits, bestComparison } from '../personalBest.js';

export class RaceScene extends Phaser.Scene {
  constructor() {
    super('Race');
  }

  create() {
    this.resultsPanel = null;
    this.recoverButton = null;
    // Which course are we driving? Everything themed keys off this.
    this.def = getSelectedTrack();
    this.mode = this.def.mode; // 'circuit' (laps) | 'sprint' (one run)

    this.track = buildTrack();
    // Checkpoint capture tolerance. Generous relative to the road width so a
    // wide slide or a cut corner at the faster speeds still registers the gate —
    // checkpoints are spaced far enough apart (~1000px+) that this never trips
    // the next gate early.
    this.captureRadius = TRACK.roadWidth * 1.25;

    // The height field. Flat courses build nothing and answer 0, so they take no
    // extra work and — critically — no extra arithmetic in the physics step.
    this.terrain = new Terrain(this.track, WORLD, this.def);

    // Solid scenery Beryl bumps into: each is a {x, y, r} collision circle.
    //
    // Order matters and is fixed: resolveObstacles() walks this list every frame
    // and resolves contacts in order, so shuffling it moves recorded finish
    // positions. Seawall, then buildings, then the seeded scatter.
    this.obstacles = [];
    this.barriers = this.def.theme === 'remutaka'
      ? [...remutakaBarriers(this.track), ...remutakaBankBarriers(this.track)]
      : [];
    if (this.def.theme === 'manfield') this.barriers = tyreWalls(this.track);
    if (this.def.theme === 'eastbourne') this.placeSeawall();
    // Buildings are solid. Their footprints come from src/structures.js rather
    // than from the render themes, so what you can see and what you can hit are
    // the same list — render3d/ is a lazily-loaded chunk the simulation must not
    // depend on, which is exactly how the two drift apart.
    this.structures = buildStructures(this.def, this.track);
    for (const o of structureObstacles(this.structures)) this.obstacles.push(o);
    this.scenery = scatterScenery(this.track, this.def);
    this.cattle = this.def.theme === 'otaki' ? buildOtakiCattle(this.track, this.structures) : { cows: [], obstacles: [] };
    this.obstacles.push(...this.cattle.obstacles);
    if (this.def.theme === 'otaki') this.barriers.push(...fenceBarriers(this.scenery.props), ...otakiBridgeBarriers(this.track, this.def));
    for (const o of this.scenery.obstacles) this.obstacles.push(o);
    if (this.def.theme === 'eastbourne') {
      this.summerTrees = summerTrees(this.track, this.structures, this.scenery.trees);
      for (const tree of this.summerTrees) this.obstacles.push({ x: tree.x, y: tree.z, r: tree.r });
    }

    // Other cars on the road. Solid, but deliberately NOT in this.obstacles:
    // that list is fingerprinted by the determinism baselines and asserted to
    // clear the RSA finish, and neither claim survives moving cars being added
    // to it. Traffic is resolved as a second pass in resolveObstacles().
    this.traffic = buildTraffic(this.def, this.track);
    this.rivals = buildRivals(this.def, this.track);

    this.lastSkid = null;

    // Beryl.
    const s = this.track.start;
    this.car = new Car(this, s.x, s.y, s.rotation);
    this.scale.on('resize', this.onResize, this);
    this.events.once('shutdown', () => this.scale.off('resize', this.onResize, this));

    // Input.
    this.keys = this.input.keyboard.addKeys({
      up: Phaser.Input.Keyboard.KeyCodes.UP,
      down: Phaser.Input.Keyboard.KeyCodes.DOWN,
      left: Phaser.Input.Keyboard.KeyCodes.LEFT,
      right: Phaser.Input.Keyboard.KeyCodes.RIGHT,
      w: Phaser.Input.Keyboard.KeyCodes.W,
      a: Phaser.Input.Keyboard.KeyCodes.A,
      s: Phaser.Input.Keyboard.KeyCodes.S,
      d: Phaser.Input.Keyboard.KeyCodes.D,
      space: Phaser.Input.Keyboard.KeyCodes.SPACE,
      h: Phaser.Input.Keyboard.KeyCodes.H,
    });
    this.touch = isTouchDevice() ? new TouchControls(this) : null;

    // HUD + fullscreen + sound + the way home.
    this.hud = new Hud(this);
    if (this.rivals) this.hud.setPosition(this.rivals.position(), this.rivals.cars.length + 1);
    createFullscreenButton(this);
    createSoundButton(this);
    createHomeButton(this, () => this.goHome());
    this.best = readBestTime(STORAGE_KEY);
    if (this.best) this.hud.setBest(this.best);

    // There used to be a second, unzoomed UI camera here. It existed only
    // because the world camera followed Beryl and zoomed, which stranded the
    // HUD's input hit-areas out in world space and made the on-screen buttons
    // untappable. The world now lives on the Three.js canvas, so this scene's
    // display list is nothing but UI and cameras.main never scrolls or zooms —
    // screen space and world space are the same thing again.

    // Audio follows wall-clock AudioContext time, so deterministic harness runs
    // leave it disabled. The normal player path is unchanged.
    const harnessed = !!this.game.registry.get('__harness');
    if (!harnessed) {
      unlockAudio(this);
      startMusic(this);
    }
    this.tyres = harnessed ? null : new TyreSound(this.sound);
    this.events.once('shutdown', () => this.tyres && this.tyres.stop());
    this.engine = harnessed ? null : new EngineSound(this.sound, this.def.engine);
    this.events.once('shutdown', () => this.engine && this.engine.stop());
    // The horn. Same bargain as the engine: nothing at all under the harness,
    // and the on-screen button only exists if there is something to sound.
    this.horn = harnessed ? null : new Horn(this.sound);
    if (this.horn) {
      // On a phone the horn is the big round button above the throttle; on a
      // desktop it is an icon in the top-right row, next to the pointer that is
      // already up there. Neither device gets both.
      if (this.touch) this.touch.setHornAction(() => { if (!isMuted(this)) this.horn.play(); });
      else createHornButton(this, this.horn);
      this.events.once('shutdown', () => this.horn.stop());
    }
    // Silent audio used to be undiagnosable: EngineSound would find no
    // AudioContext, set ok = false, and every update after that was a no-op with
    // nothing anywhere saying so. Now it says so, and `window.__berylAudio()`
    // reports gear, revs and the context state from the console.
    if (this.engine) {
      if (!this.engine.ok) console.warn(`Beryl engine sound off: ${this.engine.status}`);
      window.__berylAudio = () => ({
        ...this.engine.describe(),
        horn: this.horn ? this.horn.describe() : null,
        muted: isMuted(this),
      });
      // ...and `?audio=debug` puts the same readout on the screen, because a
      // console is not a thing you have on a phone, and every report of silence
      // so far has had to be diagnosed by guessing at which of several things
      // went wrong. Off unless asked for, so it costs the player nothing.
      if (new URLSearchParams(window.location.search).get('audio') === 'debug') {
        this.audioReadout = this.add.text(12, this.scale.height - 26, '', {
          fontFamily: 'monospace', fontSize: '13px', color: '#ffe08a',
          backgroundColor: '#00000099', padding: { x: 6, y: 3 },
        }).setScrollFactor(0).setDepth(1000);
      }
    }

    // Lap state. `leaving` guards the way back to the title screen: this scene
    // instance is reused across restarts, so it has to be cleared here rather
    // than only set when the player goes home.
    this.leaving = false;
    this.lapNumber = 1;
    this.expected = 1;
    this.lapStartTime = 0;
    this.lastCompletionTimeMs = null;
    this.timing = false;
    this.finished = false;
    this.wasOnTrack = true;
    this.contactEvents = 0;
    this.hadContact = false;
    this.drivingReport = installDrivingReport(this, { ...CAR });

    // The 3D view of everything above. It reads car and track state and draws;
    // it never writes back into the simulation.
    //
    // Fetched from the registry rather than imported: BootScene dynamic-imports
    // the module so three.js lands in its own chunk, and a static import here
    // would drag it straight back into the default one.
    const render3d = this.game.registry.get('__render3d');
    this.world3d = render3d.createRaceWorld(this);

    this.createRecovery();
    this.runSplits = [];
    this.bestSplits = readBestSplits(STORAGE_KEY, this.best, this.track.checkpoints.length - (this.track.closed ? 0 : 1));
    this.hud.setSplit(null, 0, !!this.bestSplits);

    this.input.keyboard.once('keydown-ESC', () => this.goHome());
    this.watchForPauses();
    this.startCountdown();
  }

  // Back to the course chooser, from ESC or the home button. The scene's own
  // shutdown handlers stop the engine, tyres, horn and music, so there is
  // nothing to wind down by hand — but a second call while Phaser is already
  // tearing the scene down is worth refusing.
  goHome() {
    if (this.leaving) return;
    this.leaving = true;
    this.scene.start('Title');
  }

  // The game can be paused out from under a race: the phone is turned portrait
  // (see src/viewport.js), or the tab goes to the background. Phaser stops
  // stepping this scene, and three things carry on regardless — the engine
  // note, a touch button being held down, and the clock the climb is timed
  // against.
  watchForPauses() {
    // When the pause began, in scene time, or null if we are not in one. The
    // clock keeps running while the game is paused, so every deadline held as
    // an absolute time has to be moved on by however long it lasted or the
    // player is charged for it — see the top of update().
    this.pausedAtTime = null;
    const onPause = () => {
      if (this.pausedAtTime === null) this.pausedAtTime = this.time.now;
      // Web Audio does not pause with the game; left alone the engine holds
      // one note for as long as the phone is sideways.
      if (this.engine) this.engine.silence();
      // And a finger that was on the gas never gets to let go of it.
      if (this.touch) this.touch.releaseAll();
    };
    const events = this.game.events;
    events.on(Phaser.Core.Events.PAUSE, onPause);
    this.events.once('shutdown', () => events.off(Phaser.Core.Events.PAUSE, onPause));
  }

  onResize() {
    // Keep the camera pull-back sensible if the device rotates or resizes.
    if (this.world3d) this.world3d.setCompact(isCompact(this));
    if (this.resultsPanel) {
      // Keep both actions visible on short phones and after a finished player
      // rotates or resizes. The card is authored around its local centre.
      this.resultsPanel.setPosition(this.scale.width / 2, this.scale.height / 2)
        .setScale(Math.min(1, (this.scale.width - 32) / 626, (this.scale.height - 32) / 406));
    }
    if (this.recoverButton) {
      const s = Math.max(0.8, Math.min(1, this.scale.height / 600));
      this.recoverButton.setText(this.touch ? 'RESET · +3s' : '↻  BACK ON ROAD')
        .setFontSize(this.touch ? 16 : 18)
        .setPadding(this.touch ? 8 : 18, this.touch ? 16 : 12);
      if (this.touch) this.recoverButton.setFixedSize(128, 56).setAlign('center');
      // Bottom centre — the one strip of a landscape phone that is not under a
      // thumb, with the steering bottom-left and the pedals and horn
      // bottom-right. It used to sit in the top-right corner, which is now a
      // row of icon buttons and no place for a control you hit in a hurry.
      this.recoverButton
        .setScale(s)
        .setPosition(this.scale.width / 2, this.scale.height - Math.round(14 * s));
    }
  }

  createRecovery() {
    this.lastSafe = { ...this.track.start };
    this.routeProgress = buildRouteProgress(this.track);
    this.coastProfile = this.def.theme === 'eastbourne' ? coastalProfile(this.track) : null;
    this.lastSafeExpected = 1;
    this.stuckSince = null;
    this.lastContactAt = -Infinity;
    this.offRoadSince = null;
    this.recoveryCount = 0;
    this.nextRecoveryAt = 0;
    this.routeUpdateAt = 0;
    this.previousBest = this.best;
    // Empty, but present from the countdown: the panel is a different height
    // with the progress rail in it, and growing as the flag drops is a flinch.
    if (!this.track.closed) this.hud.setProgress(0);
    this.recoverButton = this.add.text(0, 0, '↻  BACK ON ROAD', {
      fontFamily: FONT, fontSize: '18px', fontStyle: '700', color: '#c1e6d8',
      backgroundColor: '#153e40', padding: { x: 18, y: 12 },
    }).setOrigin(0.5, 1).setDepth(1000).setInteractive({ useHandCursor: true });
    this.recoverButton.setLetterSpacing(1);
    this.recoverButton.on('pointerover', () => this.recoverButton.setBackgroundColor('#36645d'));
    this.recoverButton.on('pointerout', () => this.recoverButton.setBackgroundColor('#153e40'));
    this.recoverButton.on('pointerup', () => this.recover());
    const recoverKey = (event) => { if (!event.repeat) this.recover(); };
    this.input.keyboard.on('keydown-R', recoverKey);
    this.events.once('shutdown', () => this.input.keyboard.off('keydown-R', recoverKey));
    this.recoverButton.setVisible(!this.touch && !this.rivals);
    this.onResize();
  }

  recover() {
    if (!this.timing || this.finished || this.time.now < this.nextRecoveryAt) return;
    const safe = chooseRecoveryPose(this);
    if (!safe) { this.hud.showMessage('ROAD BLOCKED · TRY AGAIN'); return; }
    this.car.reset(safe.x, safe.y, safe.rotation);
    this.touch?.releaseAll();
    this.stuckSince = null;
    if (this.touch) this.recoverButton.setVisible(false);
    this.offRoadSince = null;
    this.lastSkid = null;
    this.lapStartTime -= 3000;
    this.recoveryCount++;
    this.nextRecoveryAt = this.time.now + 1500;
    this.world3d.chase.snap();
    this.hud.showMessage('BACK ON ROAD · +3s');
  }

  updateRouteHelp(time) {
    if (!this.timing || this.finished || time < this.routeUpdateAt) return;
    this.routeUpdateAt = time + 200;
    const pose = nearestRoadPose(this.track, this.car.x, this.car.y);
    if (!pose) return;
    const progress = this.routeProgress.at(pose);
    rememberSafeRecovery(this, pose, progress);
    const connector = pose.road.id !== 'primary';
    const headingError = Math.atan2(Math.sin(pose.rotation - this.car.rotation), Math.cos(pose.rotation - this.car.rotation));
    const missed = missedCheckpoint(this, progress);
    const missedHint = this.expected === 0 ? 'MISSED FINISH' : 'MISSED CHECKPOINT';
    const offRoad = pose.distance > pose.road.half + this.car.collideRadius;
    this.offRoadSince = offRoad ? (this.offRoadSince ?? time) : null;
    if (this.hadContact) this.lastContactAt = time;
    const stuck = time - this.lastContactAt < 1500 && Math.abs(this.car.speed) < CAR.maxSpeed * 0.12;
    this.stuckSince = stuck ? (this.stuckSince ?? time) : null;
    const needsRecovery = (this.offRoadSince !== null && time - this.offRoadSince > 1200)
      || (this.stuckSince !== null && time - this.stuckSince > 1000)
      || (!connector && Math.abs(headingError) > 1.8)
      || missed;
    if (this.touch || this.rivals) this.recoverButton.setVisible(needsRecovery && time >= this.nextRecoveryAt);
    const action = this.touch ? 'TAP RESET' : 'PRESS R TO RECOVER';
    const missedMessage = this.touch ? `${missedHint}\nTAP RESET` : `${missedHint} · ${action}`;
    const reverseHint = this.touch ? 'HOLD BRAKE TO REVERSE' : 'HOLD ↓ / S TO REVERSE';
    if (this.def.theme !== 'eastbourne') {
      if (!this.track.closed) this.hud.setProgress(Math.min(.99, Math.max(0, progress)));
      this.hud.setStatus(this.offRoadSince !== null && time - this.offRoadSince > 1200 ? `OFF ROAD · ${action}`
        : missed ? missedMessage
        : this.stuckSince !== null && time - this.stuckSince > 1000 ? reverseHint
        : !connector && Math.abs(headingError) > 1.8 ? `WRONG WAY · ${action}` : '');
      return;
    }
    // How far along goes on the panel's progress rail. The top of the screen
    // stays empty unless there is something to say: a standing "DAYS BAY · 41%"
    // is read once and then ignored, which makes the genuine warnings that
    // appear in the same place easy to ignore too.
    this.hud.setProgress(Math.min(0.99, Math.max(0, progress)));
    let hint = '';
    if (this.car.x < this.coastProfile(this.car.y).shoreX - metres(1)) {
      this.recover();
      return;
    }
    if (this.offRoadSince !== null && time - this.offRoadSince > 1200) {
      hint = `OFF ROAD · ${action}`;
    } else if (missed) {
      hint = missedMessage;
    }
    else if (this.stuckSince !== null && time - this.stuckSince > 1000) hint = reverseHint;
    else if (!connector && Math.abs(headingError) > 1.8) hint = this.touch ? 'WRONG WAY · TAP RESET' : 'TURN AROUND · OR BACK ON ROAD';
    else {
      const ahead = roadAhead(pose, Math.max(500, Math.abs(this.car.speed) * 1.4), connector && Math.abs(headingError) > Math.PI / 2 ? -1 : 1);
      const turn = Math.atan2(ahead.x - pose.x, -(ahead.y - pose.y)) - this.car.rotation;
      const bend = Math.atan2(Math.sin(turn), Math.cos(turn));
      if (Math.abs(bend) > 0.45 && this.car.speed > CAR.maxSpeed * 0.4) {
        hint = `EASE OFF · ${bend < 0 ? 'LEFT' : 'RIGHT'} BEND`;
      }
    }
    this.hud.setStatus(hint);
  }

  // --- Collision-only setpieces ----------------------------------------------
  //
  // The visuals for these live in src/render3d/. What stays here is the part the
  // simulation reads: the obstacle circles. Their positions and push order are
  // unchanged from the 2D build, because resolveObstacles() walks this list
  // every frame and the determinism baselines are pinned to it.

  // Eastbourne's seawall, which makes the harbour visible but unreachable.
  //
  // Built by walking the line src/coast.js derives from the road itself, which
  // is also what the theme draws the wall from — so what you see and what you
  // hit are the same wall. It has been wrong twice: first derived from fractions
  // of the world (which landed near the drawn edging by luck, not agreement),
  // then from an authored shoreline that the rescale left hundreds of metres out
  // to sea.
  placeSeawall() {
    // The same walk render3d/themes/eastbourne.js draws the wall from, so what
    // stops the car and what the player sees it stop against are one polyline.
    const { wall } = eastbourneCoast(this.track);
    // Overlapping circles, so there is no gap to slip through. A metre and a
    // half of radius at two metres of spacing: the old wall was 0.55 m circles
    // every 0.86 m, which is four thousand obstacles to build one fence.
    const r = metres(1.5);
    const step = metres(2);
    for (let i = 0; i < wall.length - 1; i += 1) {
      const a = wall[i];
      const b = wall[i + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const steps = Math.max(1, Math.round(Math.hypot(dx, dz) / step));
      for (let s = 0; s < steps; s += 1) {
        const t = s / steps;
        this.obstacles.push({ x: a.x + dx * t, y: a.z + dz * t, r });
      }
    }
  }


  startCountdown() {
    const w = this.scale.width;
    const h = this.scale.height;
    const s = uiScale(this, 0.7, 1.15);
    const label = this.add
      .text(w / 2, h * 0.42, '3', {
        fontFamily: FONT,
        fontSize: `${Math.round(120 * s)}px`,
        fontStyle: '700',
        color: '#ffd166',
        stroke: '#15314b',
        strokeThickness: Math.round(10 * s),
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(1200);

    // A course can say something about itself before the flag drops. Manfeild
    // uses it to explain why a 1959 Morris Minor is about to do 220 km/h, which
    // is a question the player would otherwise reasonably ask.
    //
    // It sits above the count rather than replacing it, and fades with it, so
    // nobody has to read it twice.
    if (this.def.intro) {
      const intro = this.add
        .text(w / 2, h * 0.26, this.def.intro, {
          fontFamily: FONT,
          fontSize: `${Math.round(34 * s)}px`,
          fontStyle: '700',
          color: '#fff8e7',
          stroke: '#15314b',
          strokeThickness: Math.round(8 * s),
          align: 'center',
        })
        .setOrigin(0.5)
        .setScrollFactor(0)
        .setDepth(1200)
        .setScale(0.85);
      this.tweens.add({ targets: intro, scale: 1, duration: 320, ease: 'Back.out' });
      this.tweens.add({
        targets: intro,
        alpha: 0,
        delay: this.rivals ? 1450 : 2400,
        duration: 400,
        onComplete: () => intro.destroy(),
      });
    }

    const lights = this.rivals ? this.add.graphics().setScrollFactor(0).setDepth(1201) : null;
    const steps = ['3', '2', '1', 'GO!'];
    let i = 0;
    const tick = () => {
      if (lights) {
        label.setVisible(false);
        lights.clear().fillStyle(0x10212a, .94).fillRoundedRect(w/2-100*s, h*.38, 200*s, 68*s, 15*s);
        for (let j = 0; j < 3; j++) {
          lights.fillStyle(i === 3 ? 0x45ec97 : j <= i ? 0xff4337 : 0x434951)
            .fillCircle(w/2 + (j-1)*62*s, h*.38 + 34*s, 24*s);
        }
        if (i === 3) this.tweens.add({ targets: lights, alpha: 0, delay: 220, duration: 180, onComplete: () => lights.destroy() });
      }
      label.setText(steps[i]).setScale(0.6);
      this.tweens.add({ targets: label, scale: 1, duration: 200, ease: 'Back.out' });
      if (steps[i] === 'GO!') {
        label.setColor('#2ec4d6');
        this.timing = true;
        this.lapStartTime = this.time.now;
        this.tweens.add({ targets: label, alpha: 0, delay: 450, duration: 300, onComplete: () => label.destroy() });
        return;
      }
      i++;
      this.time.delayedCall(650, tick);
    };
    tick();
  }

  readInput() {
    if (!this.timing) return { steer: 0, throttle: 0, handbrake: false };
    if (this.harnessInput) {
      return {
        steer: this.harnessInput.steer,
        throttle: this.harnessInput.throttle - this.harnessInput.brake,
        handbrake: false,
      };
    }
    const k = this.keys;
    let steer = 0;
    if (k.left.isDown || k.a.isDown) steer -= 1;
    if (k.right.isDown || k.d.isDown) steer += 1;
    let throttle = 0;
    if (k.up.isDown || k.w.isDown) throttle = 1;
    else if (k.down.isDown || k.s.isDown) throttle = -1;
    let handbrake = k.space.isDown;

    if (this.touch) {
      const t = this.touch.getInput();
      steer = Phaser.Math.Clamp(steer + t.steer, -1, 1);
      if (throttle === 0) throttle = t.throttle;
      handbrake = handbrake || t.handbrake;
    }
    return { steer, throttle, handbrake };
  }

  update(time, delta) {
    if (this.harnessRenderOnly) return;
    if (this.pausedAtTime !== null) {
      const paused = time - this.pausedAtTime;
      this.pausedAtTime = null;
      // Move gameplay deadlines on by the pause, skipping any unset values.
      for (const key of ['lapStartTime', 'nextRecoveryAt', 'routeUpdateAt', 'offRoadSince']) {
        if (typeof this[key] === 'number') this[key] += paused;
      }
    }
    const dt = Math.min(delta / 1000, 0.05);
    const input = this.finished && this.def.theme === 'otaki'
      ? { throttle: 0, brake: 1, steer: 0 } : this.readInput();
    // Stashed for the 3D layer, which steers Beryl's front wheels with it. Read
    // only for rendering — this has no effect on the simulation.
    this.lastInput = input;

    const dist = distanceToCenterline(this.car.x, this.car.y, this.track.centerline);
    const onTrack = dist <= this.track.half;
    const surface = surfaceAt(this.car.x, this.car.y, this.track);

    // Slope along Beryl's heading. Flat courses return a hard 0, which the guard
    // in Car.update uses to skip the gravity term entirely.
    const f = this.car.forward;
    const grade = CAR.arcade
      ? this.terrain.roadGradeAlong(this.car.x, this.car.y, f.x, f.y)
      : this.terrain.gradeAlong(this.car.x, this.car.y, f.x, f.y);

    if (this.finished && (this.def.theme === 'eastbourne' || this.def.theme === 'otaki' || this.track.summit)) {
      // Short controlled roll into the parking area; never coast into the grass.
      const decay = Math.exp(-10 * dt);
      this.car.vx *= decay;
      this.car.vy *= decay;
    }
    const beforeMovement = { x: this.car.x, y: this.car.y };
    // Traffic moves before contacts are resolved, so Beryl is pushed out of
    // where the other car is now rather than where it was last frame.
    if (this.traffic) this.traffic.update(dt);
    this.car.update(dt, input, onTrack, surface, grade);
    this.touch?.setReversing(this.car.speed < -CAR.maxSpeed * .01);
    if (this.rivals && this.timing) {
      this.rivals.update(dt, this.car);
      this.hud.updateCircuit();
      this.hud.setPosition(this.rivals.position(), this.rivals.cars.length + 1);
    }
    this.resolveObstacles(beforeMovement);
    this.applyFx(onTrack, input, surface);
    this.tyres?.update({
      speed: Math.abs(this.car.speed) / CAR.maxSpeed,
      sliding: this.car.drifting || (input.handbrake && Math.abs(this.car.speed) > CAR.maxSpeed * 0.3),
      onTrack, surface, muted: isMuted(this) || this.finished,
    });

    // The horn, on H. Read as a fresh press rather than as "is down", because
    // the operating system repeats a held key thirty times a second and each
    // one of those would be a honk.
    if (!this.finished && this.horn && Phaser.Input.Keyboard.JustDown(this.keys.h) && !isMuted(this)) {
      this.horn.play();
    }

    if (this.engine) {
      // Grade goes in as well as speed and throttle. It is computed above for
      // the physics anyway, and it is what lets her sound like she is labouring
      // up the Remutaka climb at a steady speed — see the note in EngineSound.
      const speedRatio = Math.abs(this.car.speed) / CAR.maxSpeed;
      this.engine.update(speedRatio, input.throttle, isMuted(this), grade);
      if (this.audioReadout) {
        const d = this.engine.describe();
        const hornSource = this.horn ? this.horn.describe().source : 'none';
        this.audioReadout.setText(
          `${d.status} | ctx ${d.contextState}${d.waitingForGesture ? ' (waiting for a touch)' : ''}`
          + ` | ${d.voice} voice, ${d.cylinders}cyl gear ${d.gear} ${d.rpm}rpm`
          + ` | horn ${hornSource}${isMuted(this) ? ' | MUTED' : ''}`
        );
        this.audioReadout.setY(this.scale.height - 26);
      }
    }

    if (this.timing) {
      this.hud.setCurrent(time - this.lapStartTime);
      this.hud.updateSplit(time);
      this.checkLap(beforeMovement);
      this.updateRouteHelp(time);
    }
    if (this.drivingReport && !this.finished) {
      const c = this.car;
      this.drivingReport.trace.record({ timeMs: time, deltaMs: delta, dt, input,
        x: c.x, y: c.y, rotation: c.rotation, vx: c.vx, vy: c.vy,
        speed: c.speed, steer: c.steer, onTrack, surface, grade,
        nextCheckpoint: this.expected, timing: this.timing,
        contacts: this.contactEvents, recoveries: this.recoveryCount || 0 });
    }
  }

  // Everything solid Beryl can run into: the scenery, and the other cars.
  resolveObstacles(beforeMovement = this.car) {
    // Scenery first, in its fixed order, then the other cars on the road. The
    // static list is walked exactly as it always was, so a course with no
    // traffic resolves bit-for-bit identically to before traffic existed.
    let contact = this.pushOutOf(this.obstacles);
    if (this.traffic) contact = this.pushOutOf(this.traffic.collisionCircles()) || contact;
    if (this.rivals) contact = this.pushOutOf(this.rivals.collisionCircles()) || contact;
    if (this.barriers?.length) contact = bounceOffBarriers(this.car, this.barriers, beforeMovement) || contact;
    if (contact && !this.hadContact) this.contactEvents++;
    this.hadContact = contact;
    this.car.sync();
  }

  // Push Beryl out of every circle in `circles` she is overlapping and kill the
  // velocity that drove her in, so she bumps and slides along trees, tyres,
  // bales and other cars instead of driving through them. Reports whether she
  // touched any of them.
  pushOutOf(circles) {
    let contact = false;
    const car = this.car;
    const cr = car.collideRadius;
    const f = car.forward;
    const ax = f.x * car.axleOffset;
    const ay = f.y * car.axleOffset;
    const offsets = [
      [ax, ay],
      [-ax, -ay],
    ];
    for (const o of circles) {
      const min = o.r + cr;
      const min2 = min * min;
      for (const off of offsets) {
        const px = car.x + off[0];
        const py = car.y + off[1];
        const dx = px - o.x;
        const dy = py - o.y;
        const d2 = dx * dx + dy * dy;
        if (d2 >= min2 || d2 === 0) continue;
        contact = true;
        const d = Math.sqrt(d2);
        const nx = dx / d;
        const ny = dy / d;
        car.x += nx * (min - d);
        car.y += ny * (min - d);
        const vn = car.vx * nx + car.vy * ny;
        if (vn < 0) {
          car.vx -= vn * nx;
          car.vy -= vn * ny;
          if (CAR.arcade) {
            // A small comic rebound; preserve motion along a glancing contact.
            car.vx -= vn * nx * 0.12;
            car.vy -= vn * ny * 0.12;
          }
        }
      }
    }
    return contact;
  }

  applyFx(onTrack, input, surface) {
    const car = this.car;
    const axle = car.rearAxle();
    // Speed gates scale with the course's top speed, so both the slow coastal
    // dash and the fast circuit trigger skids/dust/shake at sensible paces.
    const fxSpeed = CAR.maxSpeed * 0.3;
    const shakeSpeed = CAR.maxSpeed * 0.6;

    // Skid marks when drifting or handbraking on tarmac. This only decides
    // *where* a mark belongs; the 3D layer owns how it is drawn. Note this is a
    // pure data write inside update(), so headless simulation stays draw-free.
    if (onTrack && (car.drifting || (input.handbrake && Math.abs(car.speed) > fxSpeed))) {
      if (this.lastSkid && this.world3d) {
        this.world3d.addSkid(this.lastSkid, axle);
      }
      this.lastSkid = { left: { ...axle.left }, right: { ...axle.right } };
    } else {
      this.lastSkid = null;
    }

    // Smoke on drift; dusty puffs off-track, and kicked up on gravel at pace.
    if (this.world3d) {
      if (car.drifting && onTrack) {
        this.world3d.emitSmoke(axle.center, 2);
      } else if ((!onTrack || surface === 'gravel') && Math.abs(car.speed) > fxSpeed) {
        this.world3d.emitDust(axle.center, 1);
      }
    }

    // Speed now widens the chase camera's FOV and pulls it back, in place of the
    // old top-down zoom-out (see render3d/chaseCamera.js).

    // A little kick when you drop onto the grass. The old 2D shake amplitude was
    // a fraction of the viewport; the 3D equivalent is in world units.
    if (this.wasOnTrack && !onTrack && Math.abs(car.speed) > shakeSpeed && this.world3d) {
      this.world3d.shake(120, 2.4);
    }
    this.wasOnTrack = onTrack;
  }

  checkLap(beforeMovement = this.car) {
    if (this.finished) return;
    const cps = this.track.checkpoints;
    if (this.def.theme === 'eastbourne' && this.expected === cps.length - 1) {
      if (crossesRsaFinish(this.track, beforeMovement, this.car)) this.finishSprint();
      return;
    }
    if (this.def.theme === 'otaki' && this.expected === cps.length - 1) {
      if (crossesOtakiFinish(this.track, beforeMovement, this.car)) this.finishSprint();
      return;
    }
    if (this.track.summit && this.expected === cps.length - 1) {
      if (crossesSummitFinish(this.track, beforeMovement, this.car)) this.finishSprint();
      return;
    }
    const target = cps[this.expected];
    const d = Phaser.Math.Distance.Between(this.car.x, this.car.y, target.x, target.y);
    if (d > this.captureRadius) return;

    if (this.mode === 'circuit' || this.expected < cps.length - 1) this.recordSplit();
    if (this.mode === 'circuit') {
      // Closed loop: gate 0 is the start/finish line. Crossing it after all the
      // ordered gates records a lap and starts the next one.
      if (this.expected === 0) {
        this.recordLap();
        this.expected = 1;
      } else {
        this.expected = (this.expected + 1) % cps.length;
      }
    } else {
      // Open route: reaching the final gate ends the run.
      if (this.expected === cps.length - 1) this.finishSprint();
      else this.expected += 1;
    }
  }

  recordSplit() {
    const elapsed = this.time.now - this.lapStartTime;
    const index = this.runSplits.length;
    this.runSplits.push(elapsed);
    const best = this.bestSplits?.[index];
    this.hud.setSplit(best == null ? elapsed : elapsed - best, index + 1, best != null);
  }

  saveSplits(time) {
    this.bestSplits = [...this.runSplits];
    writeBestSplits(STORAGE_KEY, time, this.bestSplits);
  }

  // Circuit: record a completed lap and keep racing (no results overlay).
  recordLap() {
    const now = this.time.now;
    const lapMs = now - this.lapStartTime;
    this.lastCompletionTimeMs = lapMs;
    this.lapStartTime = now;
    this.hud.setLast(lapMs);

    if (!this.best || lapMs < this.best) {
      this.best = lapMs;
      writeBestTime(STORAGE_KEY, lapMs);
      this.saveSplits(lapMs);
      this.hud.setBest(lapMs);
      this.hud.showMessage('NEW BEST LAP!', '#ffd166');
      this.cameras.main.flash(240, 255, 209, 102);
    } else {
      this.hud.showMessage(bestComparison(lapMs, this.previousBest), '#fff8e7');
    }

    this.previousBest = this.best;
    this.runSplits = [];
    this.recoveryCount = 0;
    this.lapNumber += 1;
    this.hud.setLap(this.lapNumber);
  }

  // Sprint: crossing the finish ends the run and shows the results overlay.
  finishSprint() {
    if (this.finished) return;
    this.recordSplit();
    this.finished = true;
    this.recoverButton?.setVisible(false);
    this.touch?.setEnabled(false);
    this.timing = false;
    this.hud.setStatus('');
    this.hud.setProgress(1);
    const now = this.time.now;
    const lapMs = now - this.lapStartTime;
    this.lastCompletionTimeMs = lapMs;
    this.lapStartTime = now;
    this.hud.setLast(lapMs);

    if (!this.best || lapMs < this.best) {
      this.best = lapMs;
      writeBestTime(STORAGE_KEY, lapMs);
      this.saveSplits(lapMs);
      this.hud.setBest(lapMs);
      this.hud.showMessage('NEW BEST TIME!', '#ffd166');
      this.cameras.main.flash(240, 255, 209, 102);
    } else {
      this.hud.showMessage('RUN COMPLETE', '#fff8e7');
    }

    this.time.delayedCall(this.def.theme === 'eastbourne' ? 2200 : 700, () => this.showResults(lapMs));
  }

  showResults(timeMs) {
    // The finish announcement has done its job by the time the result card
    // appears. Leaving it alive makes NEW BEST TIME ghost through the card's
    // translucent background, particularly on the shorter non-coastal delay.
    this.hud.clearMessage();
    if (this.def.theme === 'eastbourne') {
      this.recoverButton?.setVisible(false);
      showCoastalResults(this, timeMs, this.previousBest);
      return;
    }
    const w = this.scale.width;
    const h = this.scale.height;
    const copy = this.def.results || {
      title: 'RUN COMPLETE!',
      message: 'Nicely done.',
      retryLabel: '↻  RACE AGAIN',
    };
    const panel = this.add.container(w / 2, h / 2).setDepth(1400);
    const bg = this.add.graphics();
    bg.fillStyle(COLORS.ink, 0.96);
    bg.lineStyle(5, COLORS.sunshine, 1);
    bg.fillRoundedRect(-310, -200, 620, 400, 30);
    bg.strokeRoundedRect(-310, -200, 620, 400, 30);
    const title = this.add.text(0, -135, copy.title, {
      fontFamily: FONT, fontSize: '48px', fontStyle: '700', color: '#ffd166',
    }).setOrigin(0.5);
    const message = this.add.text(0, -68, copy.message, {
      fontFamily: FONT, fontSize: '25px', color: '#fff8e7', align: 'center',
    }).setOrigin(0.5);
    const time = this.add.text(0, -12, formatTime(timeMs), {
      fontFamily: FONT, fontSize: '42px', fontStyle: '700', color: '#2ec4d6',
    }).setOrigin(0.5);
    const summary = [bestComparison(timeMs, this.previousBest)];
    if (this.recoveryCount) summary.push(`Includes ${this.recoveryCount * 3}s for road recovery.`);
    const comparison = this.add.text(0, 38, summary.join('\n'), {
      fontFamily: FONT, fontSize: '18px', fontStyle: '700', color: '#c1e6d8', align: 'center',
    }).setOrigin(0.5);
    const retry = this.add.text(0, 99, copy.retryLabel, {
      fontFamily: FONT, fontSize: '30px', fontStyle: '700', color: '#15314b',
      backgroundColor: '#ffd166', padding: { x: 28, y: 14 },
    }).setOrigin(0.5).setInteractive({ useHandCursor: true });
    retry.on('pointerup', () => this.scene.restart());
    const change = this.add.text(0, 160, 'CHANGE COURSE', {
      fontFamily: FONT, fontSize: '22px', fontStyle: '700', color: '#fff8e7',
      backgroundColor: '#15314bcc', padding: { x: 20, y: 10 },
    }).setOrigin(0.5).setInteractive({ useHandCursor: true });
    change.on('pointerup', () => this.scene.start('Title'));
    panel.add([bg, title, message, time, comparison, retry, change]);
    this.resultsPanel = panel;
    this.onResize();
  }
}
