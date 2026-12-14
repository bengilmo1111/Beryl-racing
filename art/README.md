# Beryl

Open `Beryl.blend` in Blender. The main scene contains the editable coachwork, window geometry, trim curves and hidden wheel arch cutters. The two Preview collections contain the game fittings, wheels and a studio setup. Render frame 1 for the full car.

## Editing the car

Keep the original origin, metre scale and wheel centres. The Blender bonnet points along positive Y. The fittings are a snapshot for checking alignment. Three.js attaches the moving wheels, grille, lamps, bumpers and owner markings at runtime. The player uses this model on every course. Traffic uses the procedural body.

To export hand edits, hide both Preview collections and keep the wireframe wheel cutters hidden. Export visible objects as glTF Binary with modifiers applied and +Y up to `public/assets/beryl-body.glb`. Preserve panel and material names. The game locates the rear badges and lights by casting rays at the metal and glass.

Run `node playtest/beryl-model.mjs` to check the asset. Run `BERYL_ART_VIEWS=1 npm run shots -- manfield:250` to inspect the result in the game.

## Rebuilding from code

Running the generator replaces both the master file and GLB. Save hand edits separately first. From the repository root with Node on PATH and project dependencies installed, run

```sh
/Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup --python-exit-code 1 --python scripts/build-beryl.py
```

The generator exports the body, then uses `scripts/beryl-fittings.mjs` to import a preview of the game's assembled trim and rolling stock into the master file. The markings atlas is packed into the Blender file. Tested with Blender 5.3.
